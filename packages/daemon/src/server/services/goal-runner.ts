import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import {
  captureTurnSnapshot,
  collectLiveDiff,
  detectGitRepoRoot,
  estimateTokenCostUsd,
  parseSkepticJson,
  restoreTurnSnapshot,
  runLifecycleHooks,
  runReplayFork,
  runVerifiedGoal,
  runVerifyGate,
  type VerifiedGoalRoundRecord,
} from "@batten/core";
import {
  resolveBackupModel,
  resolveCrossCheckModel,
  type ReasoningEffort,
  type RuntimeProfile,
  type TokenUsage,
} from "@batten/protocol";
import type { DaemonContext } from "../types";

export interface LaunchGoalRunParams {
  threadId: string;
  branchId: string;
  workingDirectory: string;
  chosenProfile: RuntimeProfile;
  goalRunId: string;
  goalCreatedAt: string;
  goalText: string;
  maxRounds: number;
  maxDurationMinutes: number | null;
  maxBudgetUsd: number | null;
  useReplayFork: boolean;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  allowTestEdits?: boolean;
  startRound?: number;
  initialSpentUsd?: number;
  initialRounds?: VerifiedGoalRoundRecord[];
}

export function launchGoalRun(ctx: DaemonContext, params: LaunchGoalRunParams): void {
  const { config, state, services, ops } = ctx;
  const {
    threadId,
    branchId,
    workingDirectory,
    chosenProfile,
    goalRunId,
    goalCreatedAt,
    goalText,
    maxRounds,
    maxDurationMinutes,
    maxBudgetUsd,
    useReplayFork,
    model,
    reasoningEffort,
    allowTestEdits,
    startRound = 1,
    initialSpentUsd = 0,
    initialRounds = [],
  } = params;
  const abortController = new AbortController();
  state.activeGoalControllers.set(threadId, abortController);
  state.pausedGoalThreads.delete(threadId);

  const persistLedger = (ledgerPayload: Record<string, unknown>) => {
    services.store.upsertGoalRun({
      id: goalRunId,
      threadId,
      branchId,
      goal: goalText,
      status: String(ledgerPayload["status"] ?? "running"),
      maxRounds,
      maxDurationMinutes,
      maxBudgetUsd,
      spentUsd:
        typeof ledgerPayload["spentUsd"] === "number"
          ? ledgerPayload["spentUsd"]
          : initialSpentUsd,
      ledgerJson: JSON.stringify(ledgerPayload),
      createdAt: goalCreatedAt,
      updatedAt: new Date().toISOString(),
    });
    const node = services.store.appendNode({
      threadId,
      branchId,
      kind: "goal_ledger",
      profileId: chosenProfile.id,
      model: model ?? chosenProfile.defaultModel ?? null,
      searchText: `${goalText} ${String(ledgerPayload["status"] ?? "")}`,
      payload: ledgerPayload,
    });
    ops.broadcast({
      type: "goal_round_updated",
      threadId,
      branchId,
      nodeId: node.id,
      ledger: ledgerPayload,
    });
  };

  persistLedger({
    goal: goalText,
    status: "running",
    maxRounds,
    maxDurationMinutes,
    maxBudgetUsd,
    spentUsd: initialSpentUsd,
    replayFork: useReplayFork,
    roundsRun: initialRounds.length,
    rollbackCount: initialRounds.filter((entry) => entry.rolledBack).length,
    tamperedTestFiles: [],
    siblingGaps: [],
    rounds: initialRounds,
    reason:
      startRound > 1
        ? `Resuming verified goal loop from round ${startRound}.`
        : useReplayFork
          ? "Running 2 parallel replay-fork branches."
          : "Starting verified goal loop.",
    updatedAt: new Date().toISOString(),
  });

  const executeGoalLoop = async (targetDir: string, pdrHints: string[] = []) => {
    const readyProfiles = ops
      .loadProviderSnapshot()
      .statuses.filter((status) => status.ready)
      .map((status) => status.profile);
    const primaryModel = model ?? chosenProfile.defaultModel;
    const backupTarget =
      state.currentSettings.smartModeEnabled || state.currentSettings.escalationProfileId
        ? resolveBackupModel({
            primaryProfileId: chosenProfile.id,
            primaryModel,
            configuredProfileId: state.currentSettings.escalationProfileId,
            configuredModel: state.currentSettings.escalationModel,
            readyProfiles,
          })
        : null;
    const skepticTarget = resolveCrossCheckModel({
      builderProfileId: chosenProfile.id,
      builderModel: primaryModel,
      configuredProfileId:
        state.currentSettings.criticProfileId ?? state.currentSettings.escalationProfileId,
      configuredModel:
        state.currentSettings.criticModel ?? state.currentSettings.escalationModel,
      readyProfiles,
    });

    const runWorkerTurn = async (
      promptText: string,
      workerModel?: string,
      options?: { readOnly?: boolean; focus?: boolean; profile?: RuntimeProfile },
    ) => {
      const targetProfile = options?.profile ?? chosenProfile;
      const resolvedWorkerModel = workerModel ?? model ?? targetProfile.defaultModel;
      const instance = await services.driverRegistry.createInstance(targetProfile, {
        workingDirectory: targetDir,
      });
      const editedFiles = new Set<string>();
      let summary = "";
      let editSeq = 0;
      let turnUsage: TokenUsage | undefined;
      const onGoalAbort = () => {
        void instance.cancel().catch(() => {});
      };
      abortController.signal.addEventListener("abort", onGoalAbort, { once: true });
      try {
        if (abortController.signal.aborted) {
          return {
            summary: "Cancelled by user.",
            editedFiles: [],
            hadEdits: false,
            lastEditSeq: 0,
            abortedContradiction: true,
            contradictionReason: "Cancelled by user.",
          };
        }
        await instance.startTurn(
          {
            threadId,
            branchId,
            prompt: promptText,
            workingDirectory: targetDir,
            model: resolvedWorkerModel,
            reasoningEffort,
            readOnly: options?.readOnly,
            focus: options?.focus,
            mode: options?.readOnly ? "ask" : "auto",
          },
          (event) => {
            if (event.type === "text_delta") {
              summary += event.delta;
            } else if (event.type === "file_diff") {
              editedFiles.add(event.filePath);
              editSeq += 1;
            } else if (event.type === "turn_completed" && event.usage) {
              turnUsage = event.usage;
            }
            ops.broadcast(event);
          },
        );
      } finally {
        abortController.signal.removeEventListener("abort", onGoalAbort);
        await instance.dispose().catch(() => {});
      }
      let estimatedCostUsd = 0;
      let tokensUsed = 0;
      if (turnUsage) {
        tokensUsed = turnUsage.inputTokens + turnUsage.outputTokens;
        const estimate = estimateTokenCostUsd({
          model: resolvedWorkerModel,
          driver: targetProfile.driver,
          profileId: targetProfile.id,
          inputTokens: turnUsage.inputTokens,
          outputTokens: turnUsage.outputTokens,
          cachedTokens: turnUsage.cachedTokens,
        });
        estimatedCostUsd = estimate.costUsd ?? 0;
      }
      return {
        summary: summary.trim().slice(0, 1200) || "Completed worker round.",
        editedFiles: Array.from(editedFiles),
        hadEdits: editedFiles.size > 0,
        lastEditSeq: editSeq,
        tokensUsed,
        estimatedCostUsd,
      };
    };

    const snapshots = new Map<string, string>();
    return await runVerifiedGoal({
      goal: goalText,
      workingDirectory: targetDir,
      maxRounds,
      maxDurationMinutes: maxDurationMinutes ?? undefined,
      maxBudgetUsd: maxBudgetUsd ?? undefined,
      startRound,
      initialSpentUsd,
      initialRounds,
      shouldPause: () => state.pausedGoalThreads.has(threadId),
      onRoundComplete: (roundState) => {
        persistLedger({
          goal: goalText,
          status: roundState.status,
          maxRounds,
          maxDurationMinutes,
          maxBudgetUsd,
          spentUsd: roundState.spentUsd,
          replayFork: useReplayFork,
          roundsRun: roundState.rounds.length,
          rollbackCount: roundState.rounds.filter((entry) => entry.rolledBack).length,
          tamperedTestFiles: [],
          siblingGaps: [],
          rounds: roundState.rounds,
          reason: `Round ${roundState.round}/${maxRounds} (${roundState.status}).`,
          updatedAt: new Date().toISOString(),
        });
      },
      allowTestEdits,
      pdrHints,
      runWorker: async (workerInput) => {
        if (abortController.signal.aborted) {
          return {
            summary: "Cancelled by user.",
            editedFiles: [],
            hadEdits: false,
            abortedContradiction: true,
            contradictionReason: "Cancelled by user.",
          };
        }
        const parts = [
          `[Verified Goal Round ${workerInput.round}/${maxRounds}]`,
          `Goal: ${workerInput.goal}`,
        ];
        if (workerInput.lastErrorSummary) {
          parts.push(`Previous failure summary: ${workerInput.lastErrorSummary}`);
        }
        if (workerInput.rawVerifyOutput) {
          parts.push(`Raw verify output:\n${workerInput.rawVerifyOutput.slice(0, 6000)}`);
        }
        if (workerInput.pdrHints && workerInput.pdrHints.length > 0) {
          parts.push(`Prior branch hints:\n${workerInput.pdrHints.join("\n")}`);
        }
        const escalateThisRound = workerInput.round >= 2 && Boolean(backupTarget);
        return await runWorkerTurn(
          parts.join("\n\n"),
          escalateThisRound ? backupTarget!.model : undefined,
          escalateThisRound ? { profile: backupTarget!.profile } : undefined,
        );
      },
      runVerify: async (dir) => {
        if (abortController.signal.aborted) {
          return {
            passed: false,
            exitCode: 130,
            passedCount: 0,
            failedCount: 0,
            output: "Cancelled by user.",
          };
        }
        const gateHook = await runLifecycleHooks(
          dir,
          "goal_gate",
          { goal: goalText, threadId },
          { dataDirectory: config.dataDirectory, env: ops.resolveEffectiveEnv() },
        );
        if (!gateHook.allowed) {
          return {
            passed: false,
            exitCode: 1,
            passedCount: 0,
            failedCount: 1,
            output: gateHook.denyMessage ?? "Blocked by goal_gate hook.",
          };
        }
        const report = await runVerifyGate({
          workingDirectory: dir,
          traceBus: services.traceBus,
          threadId,
          branchId,
          autoDetect: true,
        });
        const passedCount = report.results.filter((entry) => entry.passed).length;
        const failedCount = report.results.length - passedCount;
        const output = report.results
          .map((entry) => `${entry.name}: ${entry.passed ? "PASS" : "FAIL"}\n${entry.outputTail}`)
          .join("\n---\n");
        return {
          passed: report.passed,
          exitCode: report.passed ? 0 : 1,
          passedCount,
          failedCount,
          output,
        };
      },
      getChangedFiles: async (dir) => {
        try {
          return collectLiveDiff(dir).files.map((entry) => entry.filePath);
        } catch {
          return [];
        }
      },
      getGitDiff: async (dir) => {
        try {
          return collectLiveDiff(dir)
            .files.map((entry) => entry.patch)
            .join("\n")
            .slice(0, 24_000);
        } catch {
          return "";
        }
      },
      captureSnapshot: async (dir) => {
        const safeSnapshotDir = threadId.replace(/[^a-zA-Z0-9_-]/g, "_") || "thread";
        const snap = captureTurnSnapshot(
          dir,
          threadId,
          join(config.dataDirectory, "tmp", "snapshots", safeSnapshotDir),
        );
        if (snap) {
          snapshots.set(snap.ref, snap.ref);
          return snap.ref;
        }
        return `snap-${randomUUID().slice(0, 8)}`;
      },
      rollbackSnapshot: async (dir, snapshotId) => {
        if (snapshotId.startsWith("git-tree:")) {
          restoreTurnSnapshot(dir, snapshotId, join(config.dataDirectory, "tmp", "snapshots", "restore"));
        }
      },
      runSkeptic: async (skepticInput) => {
        if (abortController.signal.aborted) {
          return parseSkepticJson(
            '{"verdict":"APPROVE","siblingGaps":[],"styleNotes":["Cancelled"]}',
          );
        }
        const skepticText = await runWorkerTurn(
          `Act as a strict code skeptic. Review ONLY the goal, diff, and verify output below (no author rationale). Return JSON ONLY: {"verdict":"APPROVE"|"REJECT","brokenInvariant":"...","counterexample":"...","siblingGaps":[],"styleNotes":[]}.\nGoal: ${skepticInput.goal}\nChanged files: ${skepticInput.changedFiles.join(", ")}\nDiff:\n${skepticInput.gitDiff.slice(0, 8000)}\nVerify:\n${skepticInput.verifyOutput.slice(0, 3000)}`,
          skepticTarget?.model,
          {
            readOnly: true,
            focus: true,
            ...(skepticTarget ? { profile: skepticTarget.profile } : {}),
          },
        );
        return parseSkepticJson(skepticText.summary);
      },
    });
  };

  const goalPromise = (async () => {
    let finalStatus = "failed";
    let finalRoundsRun = initialRounds.length;
    let finalSpentUsd = initialSpentUsd;
    let finalReason = "";
    try {
      let finalResult;
      if (useReplayFork && startRound === 1 && detectGitRepoRoot(workingDirectory)) {
        const forkOutcome = await runReplayFork({
          candidateCount: 2,
          createWorkspace: async (branchIndex) => {
            const forkLease = services.workspaceManager.acquire({
              threadId: `${threadId}-goal-b${branchIndex}`,
              workingDirectory,
              requestedMode: "auto-worktree",
            });
            return forkLease.effectiveDirectory;
          },
          runBranch: async ({ workingDirectory: branchDir, pdrHints }) => {
            const goalResult = await executeGoalLoop(branchDir, pdrHints);
            const diffBytes = collectLiveDiff(branchDir).files.reduce(
              (sum, entry) => sum + entry.patch.length,
              0,
            );
            return { goalResult, diffBytes };
          },
          cleanupWorkspace: async (branchDir, isWinner) => {
            const matchEntry = Array.from(
              { length: 2 },
              (_, index) => `${threadId}-goal-b${index + 1}`,
            ).find(
              (id) => services.workspaceManager.getLease(id)?.effectiveDirectory === branchDir,
            );
            if (!matchEntry) {
              return;
            }
            if (isWinner) {
              try {
                services.workspaceManager.mergeWorktree(matchEntry);
              } catch {
                // Keep winner worktree available if merge conflicts occur.
              }
            } else {
              services.workspaceManager.release(matchEntry);
            }
          },
        });
        if (forkOutcome.winner) {
          const winnerLeaseId = `${threadId}-goal-b${forkOutcome.winner.branchIndex}`;
          services.workspaceManager.release(winnerLeaseId);
        }
        finalResult =
          forkOutcome.winner?.goalResult ?? (await executeGoalLoop(workingDirectory));
      } else {
        finalResult = await executeGoalLoop(workingDirectory);
      }
      finalStatus = finalResult.status;
      finalRoundsRun = finalResult.roundsRun;
      finalSpentUsd = finalResult.spentUsd ?? initialSpentUsd;
      finalReason = finalResult.reason;
      persistLedger({
        goal: goalText,
        maxRounds,
        maxDurationMinutes,
        maxBudgetUsd,
        spentUsd: finalSpentUsd,
        replayFork: useReplayFork,
        ...finalResult,
        updatedAt: new Date().toISOString(),
      });
      if (
        finalResult.status === "verified" &&
        (finalResult.tamperedTestFiles?.length ?? 0) === 0 &&
        finalResult.roundsRun >= 2
      ) {
        services.learningEngine.recordVerifiedLesson({
          projectKey: resolve(workingDirectory),
          threadId,
          kind: "episode",
          failureSignature: `goal:${goalText.toLowerCase().slice(0, 64)}`,
          title: `Goal verified: ${goalText.slice(0, 80)}`,
          content: `Verified goal passed in ${finalResult.roundsRun} rounds: ${finalResult.reason.slice(0, 300)}`,
          provenance: "verified_run",
          verifyPassed: true,
          tamperedTests: false,
        });
      }
    } catch (goalError) {
      finalReason = goalError instanceof Error ? goalError.message : String(goalError);
      persistLedger({
        goal: goalText,
        status: "failed",
        maxRounds,
        maxDurationMinutes,
        maxBudgetUsd,
        spentUsd: finalSpentUsd,
        replayFork: useReplayFork,
        roundsRun: finalRoundsRun,
        rollbackCount: 0,
        tamperedTestFiles: [],
        siblingGaps: [],
        rounds: initialRounds,
        reason: finalReason,
        updatedAt: new Date().toISOString(),
      });
    } finally {
      state.activeGoalControllers.delete(threadId);
      state.pausedGoalThreads.delete(threadId);
      state.activeGoalPromises.delete(threadId);
      ops.broadcast({
        type: "goal_completed",
        threadId,
        branchId,
        goal: goalText,
        status: finalStatus,
        roundsRun: finalRoundsRun,
        spentUsd: finalSpentUsd,
        reason: finalReason,
      });
    }
  })();
  state.activeGoalPromises.set(threadId, goalPromise);
  void goalPromise;
}
