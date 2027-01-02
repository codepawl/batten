import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import {
  analyzeRepoGraph,
  buildAuditShards,
  buildShardAuditPrompt,
  buildShardRetrySuffix,
  collectRepoInventoryFallback,
  DEFAULT_AUDIT_WORKER_TIMEOUT_MS,
  estimateTokenCostUsd,
  parseWorkerAuditJson,
  resolveAuditShardConcurrency,
  runArchitectPass,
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
import {
  captureWorkspaceBaseline,
  checkAndRevertWorkspaceMutations,
} from "./audit-workspace-guard";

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
  architect?: boolean;
  workerTimeoutMs?: number;
  maxConcurrency?: number;
}

function isExternalCliDriver(driver: RuntimeProfile["driver"]): boolean {
  return driver === "acp" || driver === "codex-rpc" || driver === "stream-cli";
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
        const workerTimeoutMs = Math.max(1_000, input.workerTimeoutMs ?? DEFAULT_AUDIT_WORKER_TIMEOUT_MS);
        const isStreamCli = input.profile.driver === "stream-cli";
        const isGuardedExternalCli = isExternalCliDriver(input.profile.driver) && !isStreamCli;
        // Stream-CLI has no interactive approval hook, so serialize it for per-shard mutation attribution.
        // ACP/Codex enforce readOnly via AutoApprovalEngine, so run up to 2 shards in parallel with a run-level revert guard.
        const concurrency = resolveAuditShardConcurrency(
          input.profile.driver,
          currentShards.length,
          input.maxConcurrency,
        );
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
            const retrySuffix = buildShardRetrySuffix(lastDeniedApprovalCount);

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

      if (input.architect && snapshot.repoGraph && !abortController.signal.aborted) {
        const archResult = await runArchitectPass({
          runId,
          workingDirectory: resolvedDir,
          profile: input.profile,
          model: input.model,
          inventory: snapshot.inventory,
          repoGraph: snapshot.repoGraph,
          findings: persistedFindings,
          createInstance: (profile, options) => services.driverRegistry.createInstance(profile, options),
          timeoutMs: input.workerTimeoutMs,
          signal: abortController.signal,
        });
        totalCostUsd = Number((totalCostUsd + archResult.costUsd).toFixed(6));
        if (archResult.report) {
          snapshot.architectureReport = archResult.report;
        }
      }

      if (abortController.signal.aborted) {
        finalizeRun("cancelled", "Audit cancelled.", { snapshot });
        return;
      }

      finalizeRun("ready", null, { snapshot });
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
