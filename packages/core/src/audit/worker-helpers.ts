import type {
  AuditArchitectureReport,
  AuditFindingRecord,
  AuditInventory,
  AuditLens,
  AuditRepoGraph,
  AuditShard,
  RuntimeInstance,
  RuntimeProfile,
  TokenUsage,
} from "@batten/protocol";
import { estimateTokenCostUsd } from "../model-pricing";
import { buildArchitectPrompt, parseArchitectJson } from "./architect";

export const DEFAULT_AUDIT_WORKER_TIMEOUT_MS = 240_000;
export const DEFAULT_AUDIT_MAX_CONCURRENCY = 3;

const MAX_PROMPT_FILES_CONTEXT = 25;
const MAX_PROMPT_SYMBOLS_PER_FILE = 10;

export const AUDIT_LENS_GUIDANCE: Record<AuditLens, string> = {
  bugs: "Focus on logic bugs, unhandled edge cases, race conditions, null/undefined dereferences, off-by-one errors, resource leaks, and incorrect error handling.",
  missing_features:
    "Focus on incomplete implementations, stubbed/TODO-critical paths, missing validation/error recovery, missing lifecycle cleanup, and partial feature wiring.",
  security:
    "Focus on security weaknesses: injection, path traversal, auth/origin/authorization gaps, secret exposure, unsafe deserialization, SSRF, and privilege escalation.",
  perf_bloat:
    "Focus on performance bottlenecks, N+1 or synchronous blocking I/O on hot paths, unbounded caches/memory growth, redundant work, and dead/bloated code.",
};

export function resolveAuditShardConcurrency(
  driver: RuntimeProfile["driver"],
  shardCount: number,
  maxConcurrency?: number,
): number {
  if (shardCount <= 0) {
    return 1;
  }
  const maxForDriver =
    driver === "stream-cli"
      ? 1
      : driver === "acp" || driver === "codex-rpc"
        ? 2
        : DEFAULT_AUDIT_MAX_CONCURRENCY;
  return Math.max(1, Math.min(maxConcurrency ?? maxForDriver, shardCount));
}

export function buildShardAuditPrompt(shard: AuditShard, inventory: AuditInventory): string {
  const fileInfoByPath = new Map(inventory.files.map((f) => [f.path, f]));
  const fileLines = shard.files.slice(0, MAX_PROMPT_FILES_CONTEXT).map((filePath) => {
    const info = fileInfoByPath.get(filePath);
    if (!info) return `- ${filePath}`;
    const hotspotTag = info.isHotspot ? " [HOTSPOT]" : "";
    const symbols = info.symbols
      .slice(0, MAX_PROMPT_SYMBOLS_PER_FILE)
      .map((s) => `${s.kind}:${s.name}@L${s.line}`)
      .join(", ");
    return symbols
      ? `- ${filePath} (${info.loc} LOC${hotspotTag}) symbols: ${symbols}`
      : `- ${filePath} (${info.loc} LOC${hotspotTag})`;
  });
  const shardFileSet = new Set(shard.files);
  const relevantTodos = inventory.todos
    .filter((t) => shardFileSet.has(t.file))
    .slice(0, 20)
    .map((t) => `- ${t.file}:${t.line} [${t.kind}] ${t.text}`);

  return [
    `You are performing a READ-ONLY code audit on module "${shard.moduleName}" (${shard.files.length} file(s), ${shard.totalLoc} LOC) through lens "${shard.lens}".`,
    AUDIT_LENS_GUIDANCE[shard.lens],
    "RULES:",
    "1. Do NOT modify files and do NOT run any shell/terminal commands (not even read-only commands like rg, grep, git, or ls; shell execution is denied in audit mode and terminates the turn). Use only built-in file reading tools on the listed shard files.",
    "2. Only report issues you directly verified in the files on disk. Every finding MUST cite a real relative file path and a valid 1-based line number.",
    '3. Return ONLY valid JSON matching: {"findings":[{"title":"short title","description":"concrete explanation","file":"relative/path.ts","line":12,"lineEnd":14,"snippet":"exact line(s)","priority":"P0|P1|P2|P3","severity":"critical|high|medium|low","rootCauseKey":"optional-key","ownedPaths":["relative/path.ts"]}]}',
    '4. If there are no genuine issues for this lens in these files, return {"findings":[]}.',
    `Shard files:\n${fileLines.join("\n")}`,
    relevantTodos.length > 0 ? `Markers in shard:\n${relevantTodos.join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function buildShardRetrySuffix(lastDeniedApprovalCount: number): string {
  return lastDeniedApprovalCount > 0
    ? '\n\nIMPORTANT: Your previous attempt called a blocked tool or shell command which terminated the turn early. Do NOT call any shell/command tools (no rg, grep, git, or bash). Use ONLY file-reading tools on the listed shard files and return ONLY a single valid JSON object matching {"findings":[...]} with no extra prose.'
    : '\n\nIMPORTANT: Your previous attempt returned an empty or invalid JSON response. Do NOT call shell/command tools. Return ONLY a single valid JSON object matching {"findings":[...]} with no extra prose.';
}

export interface RunArchitectPassInput {
  runId: string;
  workingDirectory: string;
  profile: RuntimeProfile;
  model: string;
  inventory: AuditInventory;
  repoGraph: AuditRepoGraph;
  findings: AuditFindingRecord[];
  createInstance: (
    profile: RuntimeProfile,
    options: { workingDirectory: string },
  ) => Promise<RuntimeInstance>;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface RunArchitectPassResult {
  report: AuditArchitectureReport | null;
  costUsd: number;
  error: string | null;
}

export async function runArchitectPass(
  input: RunArchitectPassInput,
): Promise<RunArchitectPassResult> {
  const timeoutMs = Math.max(1_000, input.timeoutMs ?? DEFAULT_AUDIT_WORKER_TIMEOUT_MS);
  const basePrompt = buildArchitectPrompt({
    workingDirectory: input.workingDirectory,
    inventory: input.inventory,
    repoGraph: input.repoGraph,
    findings: input.findings,
  });

  let totalCostUsd = 0;
  let lastError: string | null = null;
  let lastDeniedCount = 0;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (input.signal?.aborted) {
      return { report: null, costUsd: totalCostUsd, error: "Audit cancelled." };
    }

    let archText = "";
    let archStatus: "completed" | "cancelled" | "failed" | null = null;
    let archError: string | null = null;
    let archUsage: TokenUsage = {
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      cacheHitPercent: 0,
    };
    let deniedCount = 0;

    const retryNote =
      attempt === 0
        ? ""
        : lastDeniedCount > 0
          ? "\n\nIMPORTANT: Your previous response called a blocked shell/command tool which ended the turn early. Do NOT call any shell/command tools. Return ONLY the single valid JSON object matching the schema."
          : "\n\nIMPORTANT: Your previous response was empty or invalid JSON. Do NOT call any shell/command tools. Return ONLY the single valid JSON object matching the schema.";

    try {
      const instance = await input.createInstance(input.profile, {
        workingDirectory: input.workingDirectory,
      });
      if (input.signal?.aborted) {
        await instance.dispose().catch(() => {});
        return { report: null, costUsd: totalCostUsd, error: "Audit cancelled." };
      }

      let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
      let onAbort: (() => void) | undefined;

      try {
        const guardPromise = new Promise<never>((_, reject) => {
          timeoutTimer = setTimeout(() => {
            void instance.cancel().catch(() => {});
            reject(new Error(`Architect pass timed out after ${timeoutMs}ms`));
          }, timeoutMs);
          if (input.signal) {
            onAbort = () => {
              if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
              void instance.cancel().catch(() => {});
              reject(new Error("Audit cancelled."));
            };
            if (input.signal.aborted) {
              onAbort();
              return;
            }
            input.signal.addEventListener("abort", onAbort, { once: true });
          }
        });

        const turnPromise = instance.startTurn(
          {
            threadId: attempt === 0 ? `${input.runId}-architect` : `${input.runId}-architect-retry${attempt}`,
            branchId: "main",
            prompt: `${basePrompt}${retryNote}`,
            workingDirectory: input.workingDirectory,
            model: input.model,
            mode: "plan",
            readOnly: true,
            focus: true,
            timeoutMs,
          },
          (event) => {
            if (event.type === "text_delta") {
              archText += event.delta;
            } else if (event.type === "turn_completed") {
              archStatus = event.status;
              if (event.usage) archUsage = event.usage;
              if (event.errorMessage) archError = event.errorMessage;
            } else if (event.type === "approval_requested") {
              deniedCount += 1;
              void instance
                .resolveApproval({
                  approvalId: event.request.approvalId,
                  action: "deny_and_continue",
                  decidedBy: "guard",
                  decidedAt: new Date().toISOString(),
                })
                .catch(() => {});
            }
          },
        );
        turnPromise.catch(() => {});
        await Promise.race([turnPromise, guardPromise]);
      } finally {
        if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
        if (onAbort && input.signal) {
          input.signal.removeEventListener("abort", onAbort);
        }
        await instance.dispose().catch(() => {});
      }

      const est = estimateTokenCostUsd({
        model: input.model,
        driver: input.profile.driver,
        profileId: input.profile.id,
        inputTokens: archUsage.inputTokens,
        outputTokens: archUsage.outputTokens,
        cachedTokens: archUsage.cachedTokens,
      });
      totalCostUsd = Number((totalCostUsd + (est.costUsd ?? 0)).toFixed(6));

      if (archStatus === "failed" || archStatus === "cancelled") {
        lastError =
          archError ||
          (archStatus === "cancelled"
            ? "Architect pass was cancelled or timed out."
            : "Architect pass failed.");
        if (attempt === 1 || archError) {
          break;
        }
        lastDeniedCount = deniedCount;
        continue;
      }

      const parsed = parseArchitectJson(archText, input.model);
      if (parsed.ok) {
        return { report: parsed.report, costUsd: totalCostUsd, error: null };
      }
      lastError = parsed.error;
      lastDeniedCount = deniedCount;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      break;
    }
  }

  return { report: null, costUsd: totalCostUsd, error: lastError };
}
