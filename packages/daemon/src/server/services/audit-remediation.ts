import {
  collectLiveDiff,
  detectGitRepoRoot,
  estimateTokenCostUsd,
  runAuditRemediationWaves,
  runVerifyGate,
  type AuditFindingTransitionUpdate,
  type ThreadRecord,
} from "@batten/core";
import type {
  AuditFindingRecord,
  AuditRunRecord,
  RuntimeProfile,
  SwarmPreset,
  SwarmRunRecord,
  TokenUsage,
} from "@batten/protocol";
import type { DaemonContext } from "../types";
import { captureAuditSnapshot } from "./audit-runner";
import { startSwarmRun } from "./swarm-runner";

const MAX_SWARM_GOAL_CHARS = 3900;

export interface AuditRemediationOptions {
  findingIds?: string[];
  threadId?: string;
  preset?: SwarmPreset;
  maxParallelWorkers?: number;
  plannerProviderId?: string;
  plannerModel?: string;
  workerProviderId?: string;
  workerModel?: string;
  verifierProviderId?: string;
  verifierModel?: string;
}

export type AuditRemediationResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; error: string; message: string };

export function validateSwarmGitRepo(workingDirectory: string):
  | { ok: true; repoRoot: string }
  | { ok: false; error: "swarm_requires_git_repo"; message: string } {
  const repoRoot = detectGitRepoRoot(workingDirectory);
  if (!repoRoot) {
    return {
      ok: false,
      error: "swarm_requires_git_repo",
      message: "Swarm requires a git repository with at least one commit so each worker runs in an isolated worktree.",
    };
  }
  const headCheck = Bun.spawnSync(["git", "-C", repoRoot, "rev-parse", "--verify", "HEAD"], { stdout: "pipe", stderr: "pipe" });
  if (headCheck.exitCode !== 0) {
    return {
      ok: false,
      error: "swarm_requires_git_repo",
      message: "Swarm requires a git repository with at least one commit (valid HEAD) so each worker runs in an isolated worktree.",
    };
  }
  return { ok: true, repoRoot };
}

export function buildCompactSwarmGoal(runId: string, findings: AuditFindingRecord[]): string {
  const header = `Remediate audit findings from ${runId}:`;
  const lines: string[] = [header];
  let currentLength = header.length;

  for (let i = 0; i < findings.length; i += 1) {
    const f = findings[i]!;
    const cleanTitle = f.title.replace(/\s+/g, " ").trim().slice(0, 120);
    const line = `- [${f.id}] ${f.priority} ${f.file}:${f.line} - ${cleanTitle}`;
    const remaining = findings.length - (i + 1);
    const suffix = remaining > 0 ? `\n(+${remaining} more; audit run ${runId})` : "";
    if (currentLength + 1 + line.length + suffix.length > MAX_SWARM_GOAL_CHARS) {
      const truncationNotice = `(+${findings.length - i} more; audit run ${runId})`;
      if (currentLength + 1 + truncationNotice.length <= MAX_SWARM_GOAL_CHARS) {
        lines.push(truncationNotice);
      }
      break;
    }
    lines.push(line);
    currentLength += 1 + line.length;
  }

  const combined = lines.join("\n");
  if (combined.length <= MAX_SWARM_GOAL_CHARS) return combined;
  const fallbackNotice = `\n(+more; audit run ${runId})`;
  return `${combined.slice(0, MAX_SWARM_GOAL_CHARS - fallbackNotice.length)}${fallbackNotice}`;
}

function selectActionableFindings(allFindings: AuditFindingRecord[], requestedIds?: string[]): AuditFindingRecord[] {
  const isActionable = (f: AuditFindingRecord) => f.status === "open" || f.status === "reopened";
  if (requestedIds && requestedIds.length > 0) {
    const idSet = new Set(requestedIds);
    return allFindings.filter((f) => idSet.has(f.id) && isActionable(f));
  }
  return allFindings.filter((f) => f.selected && isActionable(f));
}

function resolveOrCreateAuditThread(
  ctx: DaemonContext,
  run: AuditRunRecord,
  requestedThreadId?: string,
): { ok: true; thread: ThreadRecord; run: AuditRunRecord } | { ok: false; status: number; error: string; message: string } {
  const { services, ops } = ctx;
  if (requestedThreadId) {
    const found = services.store.getThread(requestedThreadId);
    if (!found) {
      return { ok: false, status: 404, error: "thread_not_found", message: `Thread '${requestedThreadId}' was not found.` };
    }
    return { ok: true, thread: found, run };
  }
  if (run.threadId) {
    const existing = services.store.getThread(run.threadId);
    if (existing) return { ok: true, thread: existing, run };
  }
  const created = services.store.createThread({
    title: `Audit Remediation (${run.id})`,
    workingDirectory: run.workingDirectory,
    lastProfileId: run.driverProfileId || null,
    lastModel: run.model || null,
  });
  const updatedRun = services.store.updateAuditRun(run.id, { threadId: created.id }) ?? run;
  ops.broadcast({ type: "audit_updated", runId: updatedRun.id, threadId: updatedRun.threadId, run: updatedRun });
  return { ok: true, thread: created, run: updatedRun };
}

function resolveRemediationProfiles(
  ctx: DaemonContext,
  run: AuditRunRecord,
  thread: ThreadRecord,
  options: AuditRemediationOptions,
) {
  const { state, ops } = ctx;
  const catalog = ops.loadProviderSnapshot();
  const enabledProfiles = catalog.profiles.filter((entry) => entry.enabled);
  if (enabledProfiles.length === 0) {
    return { ok: false as const, status: 400, error: "no_enabled_provider", message: "No enabled runtime provider is available." };
  }
  const activeProfile =
    enabledProfiles.find((entry) => entry.id === thread.lastProfileId) ??
    enabledProfiles.find((entry) => entry.id === run.driverProfileId) ??
    enabledProfiles[0]!;
  const pickProfile = (requestedId: string | undefined, fallback: RuntimeProfile) =>
    (requestedId ? enabledProfiles.find((entry) => entry.id === requestedId) : undefined) ?? fallback;
  const plannerProfile = pickProfile(options.plannerProviderId, activeProfile);
  const alternateProfile = enabledProfiles.find((entry) => entry.id !== plannerProfile.id) ?? plannerProfile;
  const workerProfile = pickProfile(options.workerProviderId, activeProfile);
  const verifierProfile = pickProfile(options.verifierProviderId, alternateProfile);
  const preset: SwarmPreset =
    options.preset ??
    (state.currentSettings.experienceProfile === "guided"
      ? "guided_auto"
      : state.currentSettings.experienceProfile === "pro"
        ? "pro_custom"
        : "builder_balanced");
  const resolveModel = (p: RuntimeProfile, explicit?: string) =>
    explicit ??
    (p.id === thread.lastProfileId && thread.lastModel
      ? thread.lastModel
      : p.id === run.driverProfileId && run.model
        ? run.model
        : p.defaultModel);

  return {
    ok: true as const,
    preset,
    plannerProfile,
    plannerModel: resolveModel(plannerProfile, options.plannerModel),
    workerProfile,
    workerModel: resolveModel(workerProfile, options.workerModel),
    verifierProfile,
    verifierModel: options.verifierModel ?? verifierProfile.defaultModel,
    maxParallelWorkers: options.maxParallelWorkers ?? (preset === "guided_auto" ? 2 : 3),
  };
}

function broadcastAuditState(ctx: DaemonContext, runId: string, findings?: AuditFindingRecord[]): void {
  const { services, ops } = ctx;
  try {
    const latestRun = services.store.getAuditRun(runId);
    if (findings) {
      ops.broadcast({ type: "audit_findings_updated", runId, threadId: latestRun?.threadId ?? null, findings });
    }
    if (latestRun) {
      ops.broadcast({ type: "audit_updated", runId: latestRun.id, threadId: latestRun.threadId, run: latestRun });
    }
  } catch {
    // Store may be closed during daemon shutdown.
  }
}

export function handoffAuditToSwarm(
  ctx: DaemonContext,
  run: AuditRunRecord,
  options: AuditRemediationOptions = {},
): AuditRemediationResult<{ swarm: SwarmRunRecord; findings: AuditFindingRecord[]; threadId: string }> {
  const { services } = ctx;
  const gitCheck = validateSwarmGitRepo(run.workingDirectory);
  if (!gitCheck.ok) return { ok: false, status: 400, error: gitCheck.error, message: gitCheck.message };

  const targetFindings = selectActionableFindings(services.store.listAuditFindings(run.id), options.findingIds);
  if (targetFindings.length === 0) {
    return { ok: false, status: 400, error: "no_actionable_findings", message: "No open or reopened findings selected for remediation." };
  }

  const threadResult = resolveOrCreateAuditThread(ctx, run, options.threadId);
  if (!threadResult.ok) return threadResult;
  const { thread } = threadResult;

  const profileResult = resolveRemediationProfiles(ctx, threadResult.run, thread, options);
  if (!profileResult.ok) return profileResult;

  const targetIds = targetFindings.map((f) => f.id);
  const swarm = startSwarmRun(ctx, {
    threadId: thread.id,
    branchId: thread.activeBranchId,
    workingDirectory: run.workingDirectory,
    goal: buildCompactSwarmGoal(run.id, targetFindings),
    preset: profileResult.preset,
    plannerProfile: profileResult.plannerProfile,
    plannerModel: profileResult.plannerModel,
    workerProfile: profileResult.workerProfile,
    workerModel: profileResult.workerModel,
    verifierProfile: profileResult.verifierProfile,
    verifierModel: profileResult.verifierModel,
    maxParallelWorkers: Math.min(6, profileResult.maxParallelWorkers),
    onComplete: (finalSwarm) => {
      const cleanMerged =
        finalSwarm.status === "completed" &&
        finalSwarm.mergedBranches.length > 0 &&
        finalSwarm.blockedBranches.length === 0;
      const updated = services.store.transitionAuditFindingsStatus(
        run.id,
        targetIds,
        cleanMerged
          ? { status: "verified", swarmId: finalSwarm.id, reopenedReason: null }
          : {
              status: "reopened",
              swarmId: finalSwarm.id,
              reopenedReason:
                finalSwarm.verifierSummary ||
                finalSwarm.error ||
                (finalSwarm.status === "cancelled" ? "Swarm remediation cancelled." : "Swarm did not merge verified changes."),
            },
      );
      broadcastAuditState(ctx, run.id, updated);
    },
    onError: (err) => {
      const updated = services.store.transitionAuditFindingsStatus(run.id, targetIds, {
        status: "reopened",
        reopenedReason: err.message,
      });
      broadcastAuditState(ctx, run.id, updated);
    },
  });

  const fixingFindings = services.store.transitionAuditFindingsStatus(run.id, targetIds, {
    status: "fixing",
    swarmId: swarm.id,
    reopenedReason: null,
  });
  broadcastAuditState(ctx, run.id, fixingFindings);
  return { ok: true, data: { swarm, findings: fixingFindings, threadId: thread.id } };
}

export function startAuditWaveRemediation(
  ctx: DaemonContext,
  run: AuditRunRecord,
  options: AuditRemediationOptions = {},
): AuditRemediationResult<{ run: AuditRunRecord; threadId: string }> {
  const { state, services, ops } = ctx;
  const gitCheck = validateSwarmGitRepo(run.workingDirectory);
  if (!gitCheck.ok) return { ok: false, status: 400, error: gitCheck.error, message: gitCheck.message };
  if (state.activeAuditControllers.has(run.id)) {
    return { ok: false, status: 409, error: "audit_already_running", message: "Audit or remediation is already running for this run." };
  }

  const targetFindings = selectActionableFindings(services.store.listAuditFindings(run.id), options.findingIds);
  if (targetFindings.length === 0) {
    return { ok: false, status: 400, error: "no_actionable_findings", message: "No open or reopened findings selected for wave remediation." };
  }

  const threadResult = resolveOrCreateAuditThread(ctx, run, options.threadId);
  if (!threadResult.ok) return threadResult;
  const { thread } = threadResult;

  const profileResult = resolveRemediationProfiles(ctx, threadResult.run, thread, options);
  if (!profileResult.ok) return profileResult;

  const abortController = new AbortController();
  state.activeAuditControllers.set(run.id, abortController);
  const startedRun =
    services.store.updateAuditRun(run.id, { status: "remediating", error: null, completedAt: null }) ?? threadResult.run;
  broadcastAuditState(ctx, run.id);

  const runRoleTurn = async (params: {
    profile: RuntimeProfile;
    model: string;
    cwd: string;
    prompt: string;
    readOnly: boolean;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<{ text: string; costUsd: number }> => {
    const instance = await services.driverRegistry.createInstance(params.profile, { workingDirectory: params.cwd });
    let outputText = "";
    let usage: TokenUsage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0, cacheHitPercent: 0 };
    const onAbort = () => {
      void instance.cancel().catch(() => {});
    };
    params.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      await instance.startTurn(
        {
          threadId: `${thread.id}-${run.id}`,
          branchId: thread.activeBranchId,
          prompt: params.prompt,
          workingDirectory: params.cwd,
          model: params.model,
          mode: params.readOnly ? "plan" : "auto",
          readOnly: params.readOnly,
          focus: params.readOnly,
          timeoutMs: params.timeoutMs,
        },
        (event) => {
          if (event.type === "text_delta") {
            outputText += event.delta;
          } else if (event.type === "turn_completed" && event.usage) {
            usage = event.usage;
          } else if (params.readOnly && event.type === "approval_requested") {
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
    } finally {
      params.signal?.removeEventListener("abort", onAbort);
      await instance.dispose().catch(() => {});
    }
    const estimate = estimateTokenCostUsd({
      model: params.model,
      driver: params.profile.driver,
      profileId: params.profile.id,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cachedTokens: usage.cachedTokens,
    });
    return { text: outputText.trim(), costUsd: estimate.costUsd ?? 0 };
  };

  const baseCommitProc = Bun.spawnSync(["git", "-C", run.workingDirectory, "rev-parse", "HEAD"], { stdout: "pipe", stderr: "pipe" });
  const baseCommitSha = baseCommitProc.exitCode === 0 ? new TextDecoder().decode(baseCommitProc.stdout).trim() : null;

  const remediationPromise = (async () => {
    try {
      const result = await runAuditRemediationWaves({
        runId: run.id,
        threadId: thread.id,
        branchId: thread.activeBranchId,
        workingDirectory: run.workingDirectory,
        findings: targetFindings,
        preset: profileResult.preset,
        plannerProviderId: profileResult.plannerProfile.id,
        plannerModel: profileResult.plannerModel,
        workerProviderId: profileResult.workerProfile.id,
        workerModel: profileResult.workerModel,
        verifierProviderId: profileResult.verifierProfile.id,
        verifierModel: profileResult.verifierModel,
        maxParallelWorkers: profileResult.maxParallelWorkers,
        baselineStaticFindings: run.snapshot?.staticChecks.findings ?? [],
        signal: abortController.signal,
        traceBus: services.traceBus,
        createWorktree: async (workerId) => {
          const lease = services.workspaceManager.acquire({
            threadId: `${thread.id}-${workerId}`,
            workingDirectory: run.workingDirectory,
            requestedMode: "auto-worktree",
          });
          return { worktreeThreadId: lease.threadId, worktreePath: lease.effectiveDirectory, branchName: lease.branchName };
        },
        runWorker: async ({ task, worktreeDirectory, signal }) => {
          const prompt = [
            `[Audit Wave Worker: ${task.role}] ${task.title}`,
            task.ownedPaths.length > 0 ? `Owned paths: ${task.ownedPaths.join(", ")}` : "",
            task.prompt,
            "Commit your changes in this worktree before finishing if you modified files.",
          ]
            .filter(Boolean)
            .join("\n");
          const outcome = await runRoleTurn({
            profile: profileResult.workerProfile,
            model: profileResult.workerModel,
            cwd: worktreeDirectory,
            prompt,
            readOnly: false,
            signal,
          });
          const statusCheck = Bun.spawnSync(["git", "-C", worktreeDirectory, "status", "--porcelain"], { stdout: "pipe", stderr: "pipe" });
          if (new TextDecoder().decode(statusCheck.stdout).trim().length > 0) {
            Bun.spawnSync(["git", "-C", worktreeDirectory, "add", "-A"], { stdout: "pipe", stderr: "pipe" });
            Bun.spawnSync(["git", "-C", worktreeDirectory, "commit", "-m", `audit(${task.role}): ${task.title}`], { stdout: "pipe", stderr: "pipe" });
          }
          return { summary: outcome.text.slice(0, 600) || "Worker finished.", costUsd: outcome.costUsd };
        },
        inspectDiff: async (worktreeDirectory) => {
          const diffReport = collectLiveDiff(worktreeDirectory);
          if (diffReport.files.length > 0) {
            return {
              diffFilesCount: diffReport.files.length,
              additions: diffReport.files.reduce((sum, entry) => sum + entry.additions, 0),
              deletions: diffReport.files.reduce((sum, entry) => sum + entry.deletions, 0),
              patchText: diffReport.files.map((entry) => entry.patch).join("\n").slice(0, 8000),
            };
          }
          if (baseCommitSha) {
            const numstatProc = Bun.spawnSync(["git", "-C", worktreeDirectory, "diff", "--numstat", baseCommitSha, "HEAD"], { stdout: "pipe", stderr: "pipe" });
            const patchProc = Bun.spawnSync(["git", "-C", worktreeDirectory, "diff", "--diff-algorithm=histogram", baseCommitSha, "HEAD"], { stdout: "pipe", stderr: "pipe" });
            if (numstatProc.exitCode === 0 && patchProc.exitCode === 0) {
              const numstatText = new TextDecoder().decode(numstatProc.stdout).trim();
              const patchText = new TextDecoder().decode(patchProc.stdout).slice(0, 8000);
              const rows = numstatText ? numstatText.split(/\r?\n/).filter((l) => l.trim().length > 0) : [];
              let additions = 0;
              let deletions = 0;
              for (const row of rows) {
                const parts = row.split(/\t+/);
                const add = Number.parseInt(parts[0] ?? "0", 10);
                const del = Number.parseInt(parts[1] ?? "0", 10);
                if (Number.isFinite(add)) additions += add;
                if (Number.isFinite(del)) deletions += del;
              }
              return { diffFilesCount: rows.length, additions, deletions, patchText };
            }
          }
          return { diffFilesCount: 0, additions: 0, deletions: 0, patchText: "" };
        },
        runVerify: async (worktreeDirectory) => {
          const report = await runVerifyGate({
            workingDirectory: worktreeDirectory,
            autoDetect: true,
            traceBus: services.traceBus,
            threadId: thread.id,
            branchId: thread.activeBranchId,
          });
          if (report.results.length === 0) return { passed: true, summary: "No default verify checks detected." };
          return {
            passed: report.passed,
            summary: report.passed
              ? `${report.results.length} verify checks passed.`
              : report.results.filter((entry) => !entry.passed).map((entry) => `${entry.name}: exit ${entry.exitCode ?? "timeout"}`).join(", "),
          };
        },
        criticAdapter: {
          runReview: async (prompt, criticOpts) => {
            const outcome = await runRoleTurn({
              profile: profileResult.verifierProfile,
              model: criticOpts.model || profileResult.verifierModel,
              cwd: criticOpts.workingDirectory,
              prompt,
              readOnly: true,
              timeoutMs: criticOpts.timeoutMs,
              signal: abortController.signal,
            });
            return outcome.text;
          },
        },
        mergeWorktree: async (worktreeThreadId) => {
          services.workspaceManager.mergeWorktree(worktreeThreadId);
        },
        releaseWorktree: async (worktreeThreadId) => {
          services.workspaceManager.release(worktreeThreadId, { force: true });
        },
        runPostSnapshot: async (dir) =>
          captureAuditSnapshot(ctx, dir, { hotspotLoc: run.snapshot?.inventory.hotspotThresholdLoc, threadId: thread.id }),
        onFindingsTransition: (updates: AuditFindingTransitionUpdate[]) => {
          const grouped = new Map<string, { ids: string[]; status: AuditFindingTransitionUpdate["status"]; swarmId?: string | null; waveIndex?: number | null; reopenedReason?: string | null }>();
          for (const u of updates) {
            const key = `${u.status}\0${u.swarmId ?? ""}\0${u.waveIndex ?? ""}\0${u.reopenedReason ?? ""}`;
            const bucket = grouped.get(key) ?? { ids: [], status: u.status, swarmId: u.swarmId, waveIndex: u.waveIndex, reopenedReason: u.reopenedReason };
            bucket.ids.push(u.findingId);
            grouped.set(key, bucket);
          }
          const updatedFindings: AuditFindingRecord[] = [];
          for (const group of grouped.values()) {
            updatedFindings.push(
              ...services.store.transitionAuditFindingsStatus(run.id, group.ids, {
                status: group.status,
                swarmId: group.swarmId,
                waveIndex: group.waveIndex,
                reopenedReason: group.reopenedReason,
              }),
            );
          }
          broadcastAuditState(ctx, run.id, updatedFindings);
        },
        onWaveUpdate: (_wave, waves) => {
          services.store.updateAuditRun(run.id, { waves });
          broadcastAuditState(ctx, run.id);
        },
        onSwarmUpdate: (swarmSnapshot) => {
          const existing = state.threadSwarms.get(thread.id) ?? [];
          state.threadSwarms.set(thread.id, [swarmSnapshot, ...existing.filter((s) => s.id !== swarmSnapshot.id)].slice(0, 10));
          ops.broadcast({ type: "swarm_update", threadId: thread.id, branchId: thread.activeBranchId, swarm: swarmSnapshot });
        },
      });

      const finalFindings = services.store.listAuditFindings(run.id);
      services.store.updateAuditRun(run.id, {
        status: result.status,
        waves: result.waves,
        postSnapshot: result.postSnapshot,
        totalCostUsd: Number((run.totalCostUsd + result.totalCostUsd).toFixed(6)),
        error:
          result.status === "failed"
            ? "One or more findings failed remediation or post-snapshot verification."
            : result.status === "cancelled"
              ? "Remediation cancelled."
              : null,
        completedAt: new Date().toISOString(),
      });
      broadcastAuditState(ctx, run.id, finalFindings);
    } catch (remediationError) {
      try {
        services.store.updateAuditRun(run.id, {
          status: abortController.signal.aborted ? "cancelled" : "failed",
          error: remediationError instanceof Error ? remediationError.message : String(remediationError),
          completedAt: new Date().toISOString(),
        });
        broadcastAuditState(ctx, run.id);
      } catch {
        // Store may be closed during shutdown.
      }
    } finally {
      state.activeAuditControllers.delete(run.id);
      state.activeAuditPromises.delete(run.id);
    }
  })();

  state.activeAuditPromises.set(run.id, remediationPromise);
  void remediationPromise;
  return { ok: true, data: { run: startedRun, threadId: thread.id } };
}
