import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { ReasoningEffortSchema, type CommandOutcome } from "@batten/protocol";
import type { TraceBus } from "./trace-bus";

export const VerifyCheckConfigSchema = z.object({
  name: z.string().min(1),
  command: z.array(z.string().min(1)).min(1),
  cwd: z.string().min(1).optional(),
  timeoutMs: z.number().int().positive().max(600_000).default(60_000),
  required: z.boolean().default(true),
});

export type VerifyCheckConfig = z.infer<typeof VerifyCheckConfigSchema>;

export const VerifyCriticConfigSchema = z.object({
  enabled: z.boolean().default(false),
  profile: z.string().min(1).default("agy-main"),
  model: z.string().min(1).default("gemini-helium"),
  effort: ReasoningEffortSchema.default("low"),
  mode: z.enum(["static", "tools"]).default("static"),
});

export type VerifyCriticConfig = z.infer<typeof VerifyCriticConfigSchema>;

export const VerifyConfigSchema = z.object({
  checks: z.array(VerifyCheckConfigSchema).default([]),
  critic: VerifyCriticConfigSchema.optional(),
});

export type VerifyConfig = z.infer<typeof VerifyConfigSchema>;

export interface VerifyCheckResult {
  name: string;
  command: string[];
  required: boolean;
  passed: boolean;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  outputTail: string;
}

export interface VerifyGateReport {
  passed: boolean;
  configFound: boolean;
  configPath: string;
  criticConfig?: VerifyCriticConfig;
  results: VerifyCheckResult[];
  commandOutcomes: CommandOutcome[];
  totalDurationMs: number;
}

export interface RunVerifyGateInput {
  workingDirectory: string;
  configPath?: string;
  traceBus?: TraceBus | null;
  threadId?: string;
  branchId?: string;
}

const MAX_OUTPUT_TAIL_CHARS = 2000;
const decoder = new TextDecoder();

function tailOutput(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= MAX_OUTPUT_TAIL_CHARS) {
    return trimmed;
  }
  return trimmed.slice(trimmed.length - MAX_OUTPUT_TAIL_CHARS);
}

export function loadVerifyConfig(
  workingDirectory: string,
  explicitConfigPath?: string,
): { found: true; configPath: string; config: VerifyConfig } | { found: false; configPath: string } {
  const configPath = explicitConfigPath ?? join(resolve(workingDirectory), ".batten", "verify.toml");
  if (!existsSync(configPath)) {
    return { found: false, configPath };
  }
  const rawToml = readFileSync(configPath, "utf8");
  const parsed = Bun.TOML.parse(rawToml);
  const config = VerifyConfigSchema.parse(parsed);
  return { found: true, configPath, config };
}

async function runSingleCheck(
  check: VerifyCheckConfig,
  workingDirectory: string,
): Promise<VerifyCheckResult> {
  const checkCwd = check.cwd ? resolve(workingDirectory, check.cwd) : resolve(workingDirectory);
  const startedAt = performance.now();
  let timedOut = false;

  const subprocess = Bun.spawn(check.command, {
    cwd: checkCwd,
    stdout: "pipe",
    stderr: "pipe",
  });

  const timeoutHandle = setTimeout(() => {
    timedOut = true;
    try {
      subprocess.kill();
    } catch {
      // Ignore already-exited subprocess.
    }
  }, check.timeoutMs);

  try {
    const [exitCode, stdoutBytes, stderrBytes] = await Promise.all([
      subprocess.exited,
      new Response(subprocess.stdout).arrayBuffer(),
      new Response(subprocess.stderr).arrayBuffer(),
    ]);
    const stdoutText = decoder.decode(stdoutBytes);
    const stderrText = decoder.decode(stderrBytes);
    const combinedOutput = [stdoutText, stderrText].filter((part) => part.trim().length > 0).join("\n");
    const passed = !timedOut && exitCode === 0;
    return {
      name: check.name,
      command: check.command,
      required: check.required,
      passed,
      exitCode: timedOut ? null : exitCode,
      timedOut,
      durationMs: Number((performance.now() - startedAt).toFixed(3)),
      outputTail: tailOutput(combinedOutput),
    };
  } finally {
    clearTimeout(timeoutHandle);
  }
}

export async function runVerifyGate(input: RunVerifyGateInput): Promise<VerifyGateReport> {
  const totalStartedAt = performance.now();
  const loaded = loadVerifyConfig(input.workingDirectory, input.configPath);
  if (!loaded.found) {
    input.traceBus?.emit({
      kind: "verify_gate",
      threadId: input.threadId,
      branchId: input.branchId,
      durationMs: 0,
      outcome: "skipped",
      detail: "missing .batten/verify.toml",
    });
    return {
      passed: true,
      configFound: false,
      configPath: loaded.configPath,
      results: [],
      commandOutcomes: [],
      totalDurationMs: 0,
    };
  }

  const results: VerifyCheckResult[] = [];
  for (const check of loaded.config.checks) {
    const result = await runSingleCheck(check, input.workingDirectory);
    results.push(result);
  }

  const commandOutcomes: CommandOutcome[] = results.map((result) => ({
    command: result.command.join(" "),
    status: result.passed ? "pass" : "fail",
    summary: result.timedOut
      ? `${result.name}: timed out`
      : `${result.name}: exit ${result.exitCode ?? "unknown"}`,
  }));

  const passed = results.every((result) => !result.required || result.passed);
  const totalDurationMs = Number((performance.now() - totalStartedAt).toFixed(3));

  input.traceBus?.emit({
    kind: "verify_gate",
    threadId: input.threadId,
    branchId: input.branchId,
    durationMs: totalDurationMs,
    outcome: passed ? "pass" : "fail",
    detail: `${results.filter((entry) => entry.passed).length}/${results.length} passed`,
  });

  return {
    passed,
    configFound: true,
    configPath: loaded.configPath,
    criticConfig: loaded.config.critic,
    results,
    commandOutcomes,
    totalDurationMs,
  };
}
