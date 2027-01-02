// house-lint-disable-file code/large-file -- cohesive audit runner orchestration
import { randomUUID } from "node:crypto";
import { lstatSync, readdirSync, rmSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import {
  analyzeRepoGraph,
  buildAuditShards,
  collectRepoInventoryFallback,
  detectGitRepoRoot,
  estimateTokenCostUsd,
  parseWorkerAuditJson,
  runStaticAuditChecks,
  synthesizeAuditFindings,
  verifyWorkerFindingOnDisk,
  type VerifiedWorkerFinding,
} from "@batten/core";
import type {
  AuditInventory,
  AuditLens,
  AuditRunRecord,
  AuditRunStatus,
  AuditShard,
  AuditSnapshot,
  RuntimeProfile,
  TokenUsage,
} from "@batten/protocol";
import type { DaemonContext } from "../types";

const DEFAULT_WORKER_TIMEOUT_MS = 240_000;
const DEFAULT_MAX_CONCURRENCY = 3;
const MAX_PROMPT_FILES_CONTEXT = 25;
const MAX_PROMPT_SYMBOLS_PER_FILE = 10;
const NON_GIT_SKIP_DIRS = new Set([".git", ".batten", "node_modules", "dist", "target", ".next", ".worktrees"]);

export interface CaptureAuditSnapshotOptions {
  hotspotLoc?: number;
  threadId?: string;
  skipVerifyChecks?: boolean;
}

export interface StartAuditRunInput {
  threadId?: string | null;
  workingDirectory: string;
  profile: RuntimeProfile;
  model: string;
  lenses: AuditLens[];
  hotspotLoc?: number;
  minShardFiles?: number;
  maxShardFiles?: number;
  maxShardLoc?: number;
  staticOnly?: boolean;
  workerTimeoutMs?: number;
  maxConcurrency?: number;
}

interface WorkspaceBaseline {
  isGitRepo: boolean;
  repoRoot: string | null;
  gitStatus: Map<string, string>;
  fileStats: Map<string, string>;
}

const LENS_GUIDANCE: Record<AuditLens, string> = {
  bugs: "Focus on logic bugs, unhandled edge cases, race conditions, null/undefined dereferences, off-by-one errors, resource leaks, and incorrect error handling.",
  missing_features:
    "Focus on incomplete implementations, stubbed/TODO-critical paths, missing validation/error recovery, missing lifecycle cleanup, and partial feature wiring.",
  security:
    "Focus on security weaknesses: injection, path traversal, auth/origin/authorization gaps, secret exposure, unsafe deserialization, SSRF, and privilege escalation.",
  perf_bloat:
    "Focus on performance bottlenecks, N+1 or synchronous blocking I/O on hot paths, unbounded caches/memory growth, redundant work, and dead/bloated code.",
};

function isExternalCliDriver(driver: RuntimeProfile["driver"]): boolean {
  return driver === "acp" || driver === "codex-rpc" || driver === "stream-cli";
}

function statSignature(absPath: string): string | null {
  try {
    const st = lstatSync(absPath);
    return st.isDirectory() ? null : `${st.size}:${Math.trunc(st.mtimeMs)}`;
  } catch {
    return null;
  }
}

function captureGitStatusMap(repoRoot: string): Map<string, string> {
  const result = new Map<string, string>();
  const proc = Bun.spawnSync(["git", "-C", repoRoot, "status", "--porcelain", "-uall"], { stdout: "pipe", stderr: "pipe" });
  if (proc.exitCode !== 0) return result;
  for (const rawLine of new TextDecoder().decode(proc.stdout).split(/\r?\n/)) {
    if (rawLine.length < 4) continue;
    const statusCode = rawLine.slice(0, 2);
    let relPath = rawLine.slice(3).trim();
    const renameArrow = relPath.indexOf(" -> ");
    if (renameArrow >= 0) relPath = relPath.slice(renameArrow + 4).trim();
    relPath = relPath.replace(/^"|"$/g, "").replaceAll("\\", "/");
    if (relPath) result.set(relPath, statusCode);
  }
  return result;
}

function walkWorkspaceStatMap(rootDir: string, maxFiles = 5000): Map<string, string> {
  const resolvedRoot = resolve(rootDir);
  const stats = new Map<string, string>();
  const stack = [resolvedRoot];
  let visited = 0;

  while (stack.length > 0 && visited < maxFiles) {
    const current = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (visited >= maxFiles) break;
      const absPath = join(current, entry.name);
      if (entry.isDirectory()) {
        if (!NON_GIT_SKIP_DIRS.has(entry.name)) stack.push(absPath);
        continue;
      }
      if (!entry.isFile() && !entry.isSymbolicLink()) continue;
      const sig = statSignature(absPath);
      if (sig) {
        stats.set(relative(resolvedRoot, absPath).replaceAll("\\", "/"), sig);
        visited += 1;
      }
    }
  }
  return stats;
}

function captureWorkspaceBaseline(workingDirectory: string, inventory: AuditInventory): WorkspaceBaseline {
  const resolvedDir = resolve(workingDirectory);
  const repoRoot = detectGitRepoRoot(resolvedDir);
  if (repoRoot) {
    const gitStatus = captureGitStatusMap(repoRoot);
    const fileStats = new Map<string, string>();
    for (const file of inventory.files) {
      const abs = resolve(resolvedDir, file.path);
      const sig = statSignature(abs);
      if (sig) fileStats.set(relative(repoRoot, abs).replaceAll("\\", "/"), sig);
    }
    for (const rel of gitStatus.keys()) {
      const sig = statSignature(resolve(repoRoot, rel));
      if (sig) fileStats.set(rel, sig);
    }
    return { isGitRepo: true, repoRoot, gitStatus, fileStats };
  }
  return { isGitRepo: false, repoRoot: null, gitStatus: new Map(), fileStats: walkWorkspaceStatMap(resolvedDir) };
}

function checkAndRevertWorkspaceMutations(workingDirectory: string, baseline: WorkspaceBaseline): boolean {
  const resolvedDir = resolve(workingDirectory);
  if (baseline.isGitRepo && baseline.repoRoot) {
    const repoRoot = baseline.repoRoot;
    const currentStatus = captureGitStatusMap(repoRoot);
    const mutated = new Set<string>();
    for (const [relPath, statusCode] of currentStatus) {
      const currentSig = statSignature(resolve(repoRoot, relPath));
      if (baseline.gitStatus.get(relPath) !== statusCode || currentSig !== baseline.fileStats.get(relPath)) {
        mutated.add(relPath);
      }
    }
    for (const [relPath, baseSig] of baseline.fileStats) {
      if (!mutated.has(relPath) && statSignature(resolve(repoRoot, relPath)) !== baseSig) mutated.add(relPath);
    }
    if (mutated.size === 0) return false;
    for (const relPath of mutated) {
      if (baseline.gitStatus.has(relPath)) continue;
      if (currentStatus.get(relPath) === "??") {
        try {
          rmSync(resolve(repoRoot, relPath), { recursive: true, force: true });
        } catch {
          // Best-effort cleanup of newly created untracked file.
        }
      } else {
        Bun.spawnSync(["git", "-C", repoRoot, "checkout", "--", relPath], { stdout: "pipe", stderr: "pipe" });
      }
    }
    return true;
  }

  const currentStats = walkWorkspaceStatMap(resolvedDir);
  const mutated: string[] = [];
  for (const [relPath, sig] of currentStats) {
    if (baseline.fileStats.get(relPath) !== sig) mutated.push(relPath);
  }
  for (const relPath of baseline.fileStats.keys()) {
    if (!currentStats.has(relPath)) mutated.push(relPath);
  }
  for (const relPath of mutated) {
    if (!baseline.fileStats.has(relPath)) {
      try {
        rmSync(resolve(resolvedDir, relPath), { recursive: true, force: true });
      } catch {
        // Best-effort cleanup.
      }
    }
  }
  return mutated.length > 0;
}

function buildShardAuditPrompt(shard: AuditShard, inventory: AuditInventory): string {
  const fileInfoByPath = new Map(inventory.files.map((f) => [f.path, f]));
  const fileLines = shard.files.slice(0, MAX_PROMPT_FILES_CONTEXT).map((filePath) => {
    const info = fileInfoByPath.get(filePath);
    if (!info) return `- ${filePath}`;
    const hotspotTag = info.isHotspot ? " [HOTSPOT]" : "";
    const symbols = info.symbols.slice(0, MAX_PROMPT_SYMBOLS_PER_FILE).map((s) => `${s.kind}:${s.name}@L${s.line}`).join(", ");
    return symbols ? `- ${filePath} (${info.loc} LOC${hotspotTag}) symbols: ${symbols}` : `- ${filePath} (${info.loc} LOC${hotspotTag})`;
  });
  const shardFileSet = new Set(shard.files);
  const relevantTodos = inventory.todos
    .filter((t) => shardFileSet.has(t.file))
    .slice(0, 20)
    .map((t) => `- ${t.file}:${t.line} [${t.kind}] ${t.text}`);

  return [
    `You are performing a READ-ONLY code audit on module "${shard.moduleName}" (${shard.files.length} file(s), ${shard.totalLoc} LOC) through lens "${shard.lens}".`,
    LENS_GUIDANCE[shard.lens],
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

export async function captureAuditSnapshot(
  ctx: DaemonContext,
  workingDirectory: string,
  options: CaptureAuditSnapshotOptions = {},
): Promise<AuditSnapshot> {
  const { state, services } = ctx;
  const resolvedDir = resolve(workingDirectory);
  let source: "native" | "fallback" = "fallback";
  let inventory: AuditInventory | null = null;

  if (state.currentSettings.useNativeGuard && services.guardClient.isAvailable()) {
    const guardResult = await services.guardClient.inventory({ root: resolvedDir, hotspotLoc: options.hotspotLoc }).catch(() => null);
    if (guardResult?.available && guardResult.inventory) {
      inventory = guardResult.inventory;
      source = "native";
    }
  }
  if (!inventory) {
    inventory = collectRepoInventoryFallback(resolvedDir, { hotspotLoc: options.hotspotLoc });
    source = "fallback";
  }

  const staticChecks = await runStaticAuditChecks(resolvedDir, {
    inventory,
    skipVerifyChecks: options.skipVerifyChecks,
    traceBus: services.traceBus,
    threadId: options.threadId,
  });

  const repoGraph = analyzeRepoGraph(resolvedDir, inventory);

  return {
    capturedAt: new Date().toISOString(),
    workingDirectory: resolvedDir.replaceAll("\\", "/"),
    source,
    inventory,
    staticChecks: {
      passed: staticChecks.passed,
      durationMs: staticChecks.durationMs,
      results: staticChecks.results,
      findings: staticChecks.findings,
    },
    repoGraph,
  };
}

export function startAuditRun(ctx: DaemonContext, input: StartAuditRunInput): AuditRunRecord {
  const { state, services, ops } = ctx;
  const resolvedDir = resolve(input.workingDirectory);
  const runId = `audit-${randomUUID().slice(0, 8)}`;
  const abortController = new AbortController();
  state.activeAuditControllers.set(runId, abortController);

  const initialRun = services.store.createAuditRun({
    id: runId,
    threadId: input.threadId ?? null,
    workingDirectory: resolvedDir,
    status: "snapshotting",
    lenses: input.lenses,
    driverProfileId: input.profile.id,
    model: input.model,
  });

  const broadcastRun = (run: AuditRunRecord | null) => {
    if (!run) return;
    ops.broadcast({ type: "audit_updated", runId: run.id, threadId: run.threadId, run });
  };
  broadcastRun(initialRun);

  const runPromise = (async () => {
    let currentShards: AuditShard[] = [];
    let rejectedFindingsCount = 0;
    let totalCostUsd = 0;

    const finalizeRun = (status: AuditRunStatus, error: string | null, extra?: { snapshot?: AuditSnapshot | null }) => {
      try {
        broadcastRun(
          services.store.updateAuditRun(runId, {
            status,
            shards: currentShards,
            rejectedFindingsCount,
            totalCostUsd,
            error,
            completedAt: new Date().toISOString(),
            ...(extra?.snapshot !== undefined ? { snapshot: extra.snapshot } : {}),
          }),
        );
      } catch {
        // Store may already be closed during daemon shutdown.
      }
    };

    try {
      const snapshot = await captureAuditSnapshot(ctx, resolvedDir, {
        hotspotLoc: input.hotspotLoc,
        threadId: input.threadId ?? undefined,
      });
      if (abortController.signal.aborted) {
        finalizeRun("cancelled", "Audit cancelled.", { snapshot });
        return;
      }

      if (!input.staticOnly) {
        currentShards = buildAuditShards(snapshot.inventory, {
          lenses: input.lenses,
          minShardFiles: input.minShardFiles,
          maxShardFiles: input.maxShardFiles,
          maxShardLoc: input.maxShardLoc,
          workerProviderId: input.profile.id,
          workerModel: input.model,
        });
      }
      broadcastRun(
        services.store.updateAuditRun(runId, {
          status: currentShards.length > 0 ? "auditing" : "synthesizing",
          snapshot,
          shards: currentShards,
        }),
      );

      const workerFindings: Array<{ finding: VerifiedWorkerFinding; lens: AuditLens; reportedBy: string }> = [];

      if (currentShards.length > 0) {
        const workerTimeoutMs = Math.max(1_000, input.workerTimeoutMs ?? DEFAULT_WORKER_TIMEOUT_MS);
        const isStreamCli = input.profile.driver === "stream-cli";
        const isGuardedExternalCli = isExternalCliDriver(input.profile.driver) && !isStreamCli;
        // Stream-CLI has no interactive approval hook, so serialize it for per-shard mutation attribution.
        // ACP/Codex enforce readOnly via AutoApprovalEngine, so run up to 2 shards in parallel with a run-level revert guard.
        const maxForDriver = isStreamCli ? 1 : isGuardedExternalCli ? 2 : DEFAULT_MAX_CONCURRENCY;
        const concurrency = Math.max(1, Math.min(input.maxConcurrency ?? maxForDriver, currentShards.length));
        const runBaseline = isGuardedExternalCli
          ? captureWorkspaceBaseline(resolvedDir, snapshot.inventory)
          : null;

        let nextIndex = 0;
        const executeOneShard = async (shardIndex: number): Promise<void> => {
          const shard = currentShards[shardIndex]!;
          if (abortController.signal.aborted) return;

          const baseline = isStreamCli ? captureWorkspaceBaseline(resolvedDir, snapshot.inventory) : null;
          shard.status = "running";
          broadcastRun(services.store.updateAuditRun(runId, { shards: currentShards }));

          const basePrompt = buildShardAuditPrompt(shard, snapshot.inventory);
          const maxAttempts = 2;
          let lastDeniedApprovalCount = 0;

          for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
            let outputText = "";
            let usage: TokenUsage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0, cacheHitPercent: 0 };
            let turnStatus: "completed" | "cancelled" | "failed" | null = null;
            let turnError: string | null = null;
            let timedOut = false;
            let deniedApprovalCount = 0;
            const retrySuffix =
              lastDeniedApprovalCount > 0
                ? '\n\nIMPORTANT: Your previous attempt called a blocked tool or shell command which terminated the turn early. Do NOT call any shell/command tools (no rg, grep, git, or bash). Use ONLY file-reading tools on the listed shard files and return ONLY a single valid JSON object matching {"findings":[...]} with no extra prose.'
                : '\n\nIMPORTANT: Your previous attempt returned an empty or invalid JSON response. Do NOT call shell/command tools. Return ONLY a single valid JSON object matching {"findings":[...]} with no extra prose.';

            try {
              if (abortController.signal.aborted) return;
              const activeInstance = await services.driverRegistry.createInstance(input.profile, { workingDirectory: resolvedDir });
              if (abortController.signal.aborted) {
                await activeInstance.dispose().catch(() => {});
                return;
              }
              let shardTimeoutTimer: ReturnType<typeof setTimeout> | undefined;
              let onAbort: (() => void) | undefined;

              try {
                const timeoutPromise = new Promise<never>((_, reject) => {
                  shardTimeoutTimer = setTimeout(() => {
                    timedOut = true;
                    void activeInstance.cancel().catch(() => {});
                    reject(new Error(`Shard timed out after ${workerTimeoutMs}ms`));
                  }, workerTimeoutMs);
                  onAbort = () => {
                    if (shardTimeoutTimer !== undefined) clearTimeout(shardTimeoutTimer);
                    void activeInstance.cancel().catch(() => {});
                    reject(new Error("Audit cancelled."));
                  };
                  if (abortController.signal.aborted) {
                    onAbort();
                    return;
                  }
                  abortController.signal.addEventListener("abort", onAbort, { once: true });
                });

                const turnPromise = activeInstance.startTurn(
                  {
                    threadId: attempt === 0 ? `${runId}-${shard.id}` : `${runId}-${shard.id}-retry${attempt}`,
                    branchId: "main",
                    prompt: attempt === 0 ? basePrompt : `${basePrompt}${retrySuffix}`,
                    workingDirectory: resolvedDir,
                    model: input.model,
                    mode: "plan",
                    readOnly: true,
                    focus: true,
                    timeoutMs: workerTimeoutMs,
                  },
                  (event) => {
                    if (event.type === "text_delta") {
                      outputText += event.delta;
                    } else if (event.type === "turn_completed") {
                      turnStatus = event.status;
                      if (event.usage) usage = event.usage;
                      if (event.errorMessage) turnError = event.errorMessage;
                    } else if (event.type === "approval_requested") {
                      deniedApprovalCount += 1;
                      void activeInstance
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
                await Promise.race([turnPromise, timeoutPromise]);
              } finally {
                if (shardTimeoutTimer !== undefined) clearTimeout(shardTimeoutTimer);
                if (onAbort) abortController.signal.removeEventListener("abort", onAbort);
                await activeInstance.dispose().catch(() => {});
              }

              const estimate = estimateTokenCostUsd({
                model: input.model,
                driver: input.profile.driver,
                profileId: input.profile.id,
                inputTokens: usage.inputTokens,
                outputTokens: usage.outputTokens,
                cachedTokens: usage.cachedTokens,
              });
              totalCostUsd = Number((totalCostUsd + (estimate.costUsd ?? 0)).toFixed(6));

              if (baseline && checkAndRevertWorkspaceMutations(resolvedDir, baseline)) {
                shard.status = "failed";
                shard.findingCount = 0;
                shard.error = "read_only_violation: worker mutated workspace files";
                break;
              }
              if (abortController.signal.aborted) {
                return;
              }
              if (turnStatus === "failed" || turnStatus === "cancelled") {
                shard.status = "failed";
                shard.findingCount = 0;
                shard.error =
                  turnError ||
                  (turnStatus === "cancelled"
                    ? "Worker turn was cancelled or timed out."
                    : "Worker turn failed.");
                break;
              }
              const parsed = parseWorkerAuditJson(outputText);
              if (!parsed.ok) {
                if (attempt + 1 < maxAttempts) {
                  lastDeniedApprovalCount = deniedApprovalCount;
                  continue;
                }
                shard.status = "failed";
                shard.findingCount = 0;
                shard.error = parsed.error ?? "Invalid worker JSON output.";
                break;
              }
              let verifiedCount = 0;
              for (const rawFinding of parsed.findings) {
                const verified = verifyWorkerFindingOnDisk(resolvedDir, rawFinding);
                if (!verified.valid) {
                  rejectedFindingsCount += 1;
                  continue;
                }
                verifiedCount += 1;
                workerFindings.push({
                  finding: verified.finding,
                  lens: shard.lens,
                  reportedBy: `${input.profile.id}:${input.model}:${shard.lens}`,
                });
              }
              shard.status = "completed";
              shard.findingCount = verifiedCount;
              shard.error = null;
              break;
            } catch (shardError) {
              if (baseline && checkAndRevertWorkspaceMutations(resolvedDir, baseline)) {
                shard.status = "failed";
                shard.findingCount = 0;
                shard.error = "read_only_violation: worker mutated workspace files";
              } else if (!abortController.signal.aborted) {
                shard.status = "failed";
                shard.findingCount = 0;
                shard.error = timedOut
                  ? `Shard timed out after ${workerTimeoutMs}ms`
                  : shardError instanceof Error
                    ? shardError.message
                    : String(shardError);
              }
              break;
            }
          }

          if (!abortController.signal.aborted) {
            broadcastRun(
              services.store.updateAuditRun(runId, { shards: currentShards, rejectedFindingsCount, totalCostUsd }),
            );
          }
        };

        const workers = Array.from({ length: concurrency }, async () => {
          while (!abortController.signal.aborted) {
            const idx = nextIndex;
            nextIndex += 1;
            if (idx >= currentShards.length) break;
            await executeOneShard(idx);
          }
        });
        await Promise.all(workers);

        if (runBaseline && checkAndRevertWorkspaceMutations(resolvedDir, runBaseline)) {
          workerFindings.length = 0;
          for (const shard of currentShards) {
            if (shard.status === "completed") {
              shard.status = "failed";
              shard.findingCount = 0;
              shard.error = "read_only_violation: worker mutated workspace files";
            }
          }
          if (!abortController.signal.aborted) {
            broadcastRun(
              services.store.updateAuditRun(runId, { shards: currentShards, rejectedFindingsCount, totalCostUsd }),
            );
          }
        }
      }

      if (abortController.signal.aborted) {
        finalizeRun("cancelled", "Audit cancelled.");
        return;
      }

      const allShardsFailed = currentShards.length > 0 && currentShards.every((s) => s.status === "failed");
      if (allShardsFailed && snapshot.staticChecks.findings.length === 0) {
        finalizeRun("failed", `All ${currentShards.length} audit shard(s) failed.`);
        return;
      }

      broadcastRun(
        services.store.updateAuditRun(runId, { status: "synthesizing", shards: currentShards, rejectedFindingsCount, totalCostUsd }),
      );

      const synthesized = synthesizeAuditFindings({
        runId,
        threadId: input.threadId ?? null,
        workingDirectory: resolvedDir,
        staticFindings: snapshot.staticChecks.findings,
        workerFindings,
      });
      const persistedFindings = synthesized.length > 0 ? services.store.upsertAuditFindings(synthesized) : [];

      finalizeRun("ready", null);
      ops.broadcast({
        type: "audit_findings_updated",
        runId,
        threadId: input.threadId ?? null,
        findings: persistedFindings,
      });
    } catch (auditError) {
      if (abortController.signal.aborted) {
        finalizeRun("cancelled", "Audit cancelled.");
      } else {
        finalizeRun("failed", auditError instanceof Error ? auditError.message : String(auditError));
      }
    } finally {
      state.activeAuditControllers.delete(runId);
      state.activeAuditPromises.delete(runId);
    }
  })();

  state.activeAuditPromises.set(runId, runPromise);
  void runPromise;
  return initialRun;
}
