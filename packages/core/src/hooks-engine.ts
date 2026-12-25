import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";

export const HookEventSchema = z.enum(["pre_tool", "post_edit", "turn_end", "goal_gate"]);
export type HookEvent = z.infer<typeof HookEventSchema>;

export const HookEntrySchema = z.object({
  name: z.string().min(1),
  event: HookEventSchema,
  command: z.array(z.string().min(1)).min(1),
  matcher: z.string().min(1).optional(),
  timeoutMs: z.number().int().min(100).max(10_000).default(10_000),
});
export type HookEntry = z.infer<typeof HookEntrySchema>;

export const HooksConfigSchema = z.object({
  hooks: z.array(HookEntrySchema).default([]),
});
export type HooksConfig = z.infer<typeof HooksConfigSchema>;

export interface LoadedHooksStatus {
  projectPath: string;
  projectExists: boolean;
  projectHash: string | null;
  projectTrusted: boolean;
  projectHooks: HookEntry[];
  globalHooks: HookEntry[];
}

export interface HookExecutionResult {
  hookName: string;
  event: HookEvent;
  decision: "allow" | "deny";
  message?: string;
  extraContext?: string;
  exitCode: number | null;
  timedOut: boolean;
}

const MAX_HOOK_TIMEOUT_MS = 10_000;
const decoder = new TextDecoder();

function computeSha256(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

function canonicalizePath(rawPath: string): string {
  try {
    return realpathSync(rawPath).replace(/\\/g, "/").toLowerCase();
  } catch {
    return resolve(rawPath).replace(/\\/g, "/").toLowerCase();
  }
}

function readTrustStore(trustFilePath: string): Record<string, string> {
  if (!existsSync(trustFilePath)) {
    return {};
  }
  try {
    const parsed = JSON.parse(readFileSync(trustFilePath, "utf8")) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, string>;
    }
  } catch {
    // Ignore malformed trust file.
  }
  return {};
}

function writeTrustStore(trustFilePath: string, data: Record<string, string>): void {
  mkdirSync(dirname(trustFilePath), { recursive: true });
  writeFileSync(trustFilePath, JSON.stringify(data, null, 2), "utf8");
}

function parseHooksTomlFile(filePath: string): { entries: HookEntry[]; hash: string } | null {
  if (!existsSync(filePath)) {
    return null;
  }
  try {
    const rawText = readFileSync(filePath, "utf8");
    const parsed = Bun.TOML.parse(rawText);
    const validated = HooksConfigSchema.safeParse(parsed);
    if (!validated.success) {
      return { entries: [], hash: computeSha256(rawText) };
    }
    return {
      entries: validated.data.hooks,
      hash: computeSha256(rawText),
    };
  } catch {
    return null;
  }
}

export function defaultTrustStorePath(dataDirectory?: string): string {
  return join(dataDirectory ?? join(homedir(), ".batten"), "trusted-hooks.json");
}

export function defaultGlobalHooksPath(dataDirectory?: string): string {
  return join(dataDirectory ?? join(homedir(), ".batten"), "hooks.toml");
}

export function inspectProjectHooks(
  workingDirectory: string,
  options?: { dataDirectory?: string; trustStorePath?: string; globalHooksPath?: string },
): LoadedHooksStatus {
  const projectPath = join(workingDirectory, ".batten", "hooks.toml");
  const projectParsed = parseHooksTomlFile(projectPath);
  const globalPath = options?.globalHooksPath ?? defaultGlobalHooksPath(options?.dataDirectory);
  const globalParsed = parseHooksTomlFile(globalPath);
  const trustPath = options?.trustStorePath ?? defaultTrustStorePath(options?.dataDirectory);
  const trustStore = readTrustStore(trustPath);
  const canonicalKey = canonicalizePath(workingDirectory);
  const trustedHash = trustStore[canonicalKey];
  const projectTrusted = Boolean(projectParsed && trustedHash && trustedHash === projectParsed.hash);

  return {
    projectPath,
    projectExists: Boolean(projectParsed),
    projectHash: projectParsed?.hash ?? null,
    projectTrusted,
    projectHooks: projectParsed?.entries ?? [],
    globalHooks: globalParsed?.entries ?? [],
  };
}

export function setProjectHooksTrust(
  workingDirectory: string,
  trusted: boolean,
  options?: { dataDirectory?: string; trustStorePath?: string },
): LoadedHooksStatus {
  const trustPath = options?.trustStorePath ?? defaultTrustStorePath(options?.dataDirectory);
  const status = inspectProjectHooks(workingDirectory, options);
  const store = readTrustStore(trustPath);
  const canonicalKey = canonicalizePath(workingDirectory);

  if (trusted && status.projectHash) {
    store[canonicalKey] = status.projectHash;
  } else {
    delete store[canonicalKey];
  }
  writeTrustStore(trustPath, store);
  return inspectProjectHooks(workingDirectory, options);
}

function matchesHook(hook: HookEntry, targetLabel?: string): boolean {
  if (!hook.matcher || !targetLabel) {
    return true;
  }
  try {
    return new RegExp(hook.matcher, "i").test(targetLabel);
  } catch {
    return targetLabel.toLowerCase().includes(hook.matcher.toLowerCase());
  }
}

export async function runLifecycleHooks(
  workingDirectory: string,
  event: HookEvent,
  payload: Record<string, unknown>,
  options?: {
    targetLabel?: string;
    dataDirectory?: string;
    trustStorePath?: string;
    globalHooksPath?: string;
    env?: Record<string, string>;
  },
): Promise<{
  allowed: boolean;
  denyMessage?: string;
  extraContext: string[];
  results: HookExecutionResult[];
}> {
  const status = inspectProjectHooks(workingDirectory, options);
  const activeHooks: HookEntry[] = [
    ...status.globalHooks,
    ...(status.projectTrusted ? status.projectHooks : []),
  ].filter((hook) => hook.event === event && matchesHook(hook, options?.targetLabel));

  if (activeHooks.length === 0) {
    return { allowed: true, extraContext: [], results: [] };
  }

  const serializedPayload = JSON.stringify({ event, workingDirectory, ...payload });
  const results: HookExecutionResult[] = [];
  const extraContext: string[] = [];

  for (const hook of activeHooks) {
    const timeoutMs = Math.min(MAX_HOOK_TIMEOUT_MS, Math.max(100, hook.timeoutMs ?? MAX_HOOK_TIMEOUT_MS));
    let subprocess: Bun.Subprocess<"pipe", "pipe", "pipe">;
    try {
      subprocess = Bun.spawn(hook.command, {
        cwd: workingDirectory,
        env: options?.env,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      });
    } catch (spawnError) {
      const errorMessage = spawnError instanceof Error ? spawnError.message : String(spawnError);
      results.push({
        hookName: hook.name,
        event,
        decision: event === "pre_tool" || event === "goal_gate" ? "deny" : "allow",
        message: errorMessage,
        exitCode: null,
        timedOut: false,
      });
      if (event === "pre_tool" || event === "goal_gate") {
        return { allowed: false, denyMessage: `Hook '${hook.name}' failed to start: ${errorMessage}`, extraContext, results };
      }
      continue;
    }

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        subprocess.kill();
      } catch {
        // Ignore exited hook process.
      }
    }, timeoutMs);

    try {
      subprocess.stdin.write(serializedPayload);
      subprocess.stdin.end();
      const [exitCode, stdoutBytes, stderrBytes] = await Promise.all([
        subprocess.exited,
        new Response(subprocess.stdout).arrayBuffer(),
        new Response(subprocess.stderr).arrayBuffer(),
      ]);
      const stdoutText = decoder.decode(stdoutBytes).trim();
      const stderrText = decoder.decode(stderrBytes).trim();

      let parsedOutput: { decision?: "allow" | "deny"; message?: string; extraContext?: string } = {};
      if (stdoutText.startsWith("{")) {
        try {
          parsedOutput = JSON.parse(stdoutText) as typeof parsedOutput;
        } catch {
          // Treat non-JSON stdout as plain message.
        }
      }

      const blockingEvent = event === "pre_tool" || event === "goal_gate";
      const explicitDeny = parsedOutput.decision === "deny";
      const exitDenied = blockingEvent && (timedOut || exitCode !== 0);
      const decision: "allow" | "deny" = explicitDeny || exitDenied ? "deny" : "allow";
      const message =
        parsedOutput.message ??
        (stderrText || (timedOut ? `Hook timed out after ${timeoutMs}ms` : undefined));

      if (parsedOutput.extraContext?.trim()) {
        extraContext.push(parsedOutput.extraContext.trim());
      }

      results.push({
        hookName: hook.name,
        event,
        decision,
        message,
        extraContext: parsedOutput.extraContext,
        exitCode,
        timedOut,
      });

      if (decision === "deny") {
        return {
          allowed: false,
          denyMessage: message || `Blocked by hook '${hook.name}'.`,
          extraContext,
          results,
        };
      }
    } finally {
      clearTimeout(timer);
    }
  }

  return { allowed: true, extraContext, results };
}
