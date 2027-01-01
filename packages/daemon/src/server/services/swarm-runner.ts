import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import {
  collectLiveDiff,
  estimateTokenCostUsd,
  parseSwarmVerifierJson,
  runCrossVendorSwarm,
  runVerifyGate,
} from "@batten/core";
import type {
  RuntimeProfile,
  SwarmPreset,
  SwarmRunRecord,
  TokenUsage,
} from "@batten/protocol";
import type { DaemonContext } from "../types";

export interface StartSwarmRunInput {
  threadId: string;
  branchId: string;
  workingDirectory: string;
  goal: string;
  preset: SwarmPreset;
  plannerProfile: RuntimeProfile;
  plannerModel: string;
  workerProfile: RuntimeProfile;
  workerModel: string;
  verifierProfile: RuntimeProfile;
  verifierModel: string;
  maxParallelWorkers: number;
  onComplete?: (swarm: SwarmRunRecord) => void | Promise<void>;
  onError?: (error: Error) => void | Promise<void>;
}

export function startSwarmRun(ctx: DaemonContext, input: StartSwarmRunInput): SwarmRunRecord {
  const { state, services, ops } = ctx;
  const {
    threadId,
    branchId,
    workingDirectory,
    goal,
    preset,
    plannerProfile,
    plannerModel,
    workerProfile,
    workerModel,
    verifierProfile,
    verifierModel,
    maxParallelWorkers,
  } = input;
  const swarmId = `swarm-${randomUUID().slice(0, 8)}`;
  const abortController = new AbortController();
  state.activeSwarmControllers.set(`${threadId}:${swarmId}`, abortController);

  const upsertSwarmSnapshot = (snapshot: SwarmRunRecord) => {
    const existingList = state.threadSwarms.get(threadId) ?? [];
    const nextList = [snapshot, ...existingList.filter((entry) => entry.id !== snapshot.id)].slice(
      0,
      10,
    );
    state.threadSwarms.set(threadId, nextList);
    ops.broadcast({
      type: "swarm_update",
      threadId,
      branchId,
      swarm: snapshot,
    });
  };

  const runSingleRoleTurn = async (options: {
    profile: RuntimeProfile;
    model: string;
    targetDirectory: string;
    prompt: string;
    readOnly: boolean;
    focus?: boolean;
    signal?: AbortSignal;
  }): Promise<{ text: string; costUsd: number }> => {
    const instance = await services.driverRegistry.createInstance(options.profile, {
      workingDirectory: options.targetDirectory,
    });
    let outputText = "";
    let usage: TokenUsage = {
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      cacheHitPercent: 0,
    };
    const onAbort = () => {
      void instance.cancel().catch(() => {});
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      await instance.startTurn(
        {
          threadId: `${threadId}-${swarmId}`,
          branchId,
          prompt: options.prompt,
          workingDirectory: options.targetDirectory,
          model: options.model,
          readOnly: options.readOnly,
          focus: options.focus,
          mode: options.readOnly ? "ask" : "auto",
        },
        (event) => {
          if (event.type === "text_delta") {
            outputText += event.delta;
          } else if (event.type === "turn_completed" && event.usage) {
            usage = event.usage;
          }
        },
      );
    } finally {
      options.signal?.removeEventListener("abort", onAbort);
      await instance.dispose().catch(() => {});
    }
    const estimated = estimateTokenCostUsd({
      model: options.model,
      driver: options.profile.driver,
      profileId: options.profile.id,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cachedTokens: usage.cachedTokens,
    });
    return { text: outputText.trim(), costUsd: estimated.costUsd ?? 0 };
  };

  const nowIso = new Date().toISOString();
  const initialRecord: SwarmRunRecord = {
    id: swarmId,
    threadId,
    branchId,
    goal,
    preset,
    status: "planning",
    plannerProviderId: plannerProfile.id,
    plannerModel,
    workerProviderId: workerProfile.id,
    workerModel,
    verifierProviderId: verifierProfile.id,
    verifierModel,
    maxParallelWorkers,
    workers: [],
    mergedBranches: [],
    blockedBranches: [],
    totalCostUsd: 0,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  upsertSwarmSnapshot(initialRecord);

  const baseCommitProc = Bun.spawnSync(["git", "-C", workingDirectory, "rev-parse", "HEAD"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const baseCommitSha =
    baseCommitProc.exitCode === 0 ? new TextDecoder().decode(baseCommitProc.stdout).trim() : null;

  void runCrossVendorSwarm({
    id: swarmId,
    threadId,
    branchId,
    goal,
    preset,
    plannerProviderId: plannerProfile.id,
    plannerModel,
    workerProviderId: workerProfile.id,
    workerModel,
    verifierProviderId: verifierProfile.id,
    verifierModel,
    maxParallelWorkers,
    signal: abortController.signal,
    onUpdate: upsertSwarmSnapshot,
    runPlanner: async ({ goal: plannerGoal, maxWorkers, signal }) => {
      const plannerPrompt = [
        "You are the Swarm Planner. Split the goal into disjoint parallel tasks so workers editing isolated git worktrees do not conflict.",
        `Return ONLY valid JSON: {"tasks":[{"role":"short-slug","title":"Short title","prompt":"Concrete instructions","ownedPaths":["path/file.ts"]}]}`,
        `Maximum tasks: ${maxWorkers}.`,
        `Goal: ${plannerGoal}`,
      ].join("\n");
      const outcome = await runSingleRoleTurn({
        profile: plannerProfile,
        model: plannerModel,
        targetDirectory: workingDirectory,
        prompt: plannerPrompt,
        readOnly: true,
        focus: true,
        signal,
      });
      return { rawText: outcome.text, costUsd: outcome.costUsd };
    },
    createWorktree: async (workerId) => {
      const lease = services.workspaceManager.acquire({
        threadId: `${threadId}-${workerId}`,
        workingDirectory,
        requestedMode: "auto-worktree",
      });
      return {
        worktreeThreadId: lease.threadId,
        worktreePath: lease.effectiveDirectory,
        branchName: lease.branchName,
      };
    },
    runWorker: async ({ task, worktreeDirectory, signal }) => {
      const workerPrompt = [
        `[Swarm Worker: ${task.role}] ${task.title}`,
        task.ownedPaths.length > 0 ? `Focus files: ${task.ownedPaths.join(", ")}` : "",
        task.prompt,
        "Commit your changes in this worktree before finishing if you modified files.",
      ]
        .filter(Boolean)
        .join("\n");
      const outcome = await runSingleRoleTurn({
        profile: workerProfile,
        model: workerModel,
        targetDirectory: worktreeDirectory,
        prompt: workerPrompt,
        readOnly: false,
        signal,
      });
      const statusCheck = Bun.spawnSync(["git", "-C", worktreeDirectory, "status", "--porcelain"], {
        stdout: "pipe",
        stderr: "pipe",
      });
      if (new TextDecoder().decode(statusCheck.stdout).trim().length > 0) {
        Bun.spawnSync(["git", "-C", worktreeDirectory, "add", "-A"], {
          stdout: "pipe",
          stderr: "pipe",
        });
        Bun.spawnSync(
          ["git", "-C", worktreeDirectory, "commit", "-m", `swarm(${task.role}): ${task.title}`],
          { stdout: "pipe", stderr: "pipe" },
        );
      }
      return {
        summary: outcome.text.slice(0, 600) || "Worker finished.",
        costUsd: outcome.costUsd,
      };
    },
    inspectDiff: async (worktreeDirectory) => {
      const diffReport = collectLiveDiff(worktreeDirectory);
      if (diffReport.files.length > 0) {
        return {
          diffFilesCount: diffReport.files.length,
          additions: diffReport.files.reduce((sum, entry) => sum + entry.additions, 0),
          deletions: diffReport.files.reduce((sum, entry) => sum + entry.deletions, 0),
          patchText: diffReport.files
            .map((entry) => entry.patch)
            .join("\n")
            .slice(0, 8000),
        };
      }
      if (baseCommitSha) {
        const numstatProc = Bun.spawnSync(
          ["git", "-C", worktreeDirectory, "diff", "--numstat", baseCommitSha, "HEAD"],
          { stdout: "pipe", stderr: "pipe" },
        );
        const patchProc = Bun.spawnSync(
          ["git", "-C", worktreeDirectory, "diff", "--diff-algorithm=histogram", baseCommitSha, "HEAD"],
          { stdout: "pipe", stderr: "pipe" },
        );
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
        threadId,
        branchId,
      });
      if (report.results.length === 0) {
        return { passed: true, summary: "No default verify checks detected." };
      }
      return {
        passed: report.passed,
        summary: report.passed
          ? `${report.results.length} verify checks passed.`
          : report.results
              .filter((entry) => !entry.passed)
              .map((entry) => `${entry.name}: exit ${entry.exitCode ?? "timeout"}`)
              .join(", "),
      };
    },
    runVerifier: async ({ goal: verifyGoal, workers, combinedDiff, signal }) => {
      const workerLines = workers
        .map(
          (worker) =>
            `- ${worker.role} (${worker.verifyPassed ? "PASS" : "FAIL"}): ${worker.verifySummary}`,
        )
        .join("\n");
      const verifierPrompt = [
        "You are the independent Cross-Vendor Verifier for a parallel git worktree swarm.",
        `Return ONLY valid JSON: {"verdict":"pass|warn|fail","summary":"1-2 sentence verdict","blockedWorkerIds":[]}`,
        `Goal: ${verifyGoal}`,
        `Workers:\n${workerLines}`,
        combinedDiff ? `Combined diff:\n${combinedDiff}` : "No diff produced.",
      ].join("\n\n");
      const outcome = await runSingleRoleTurn({
        profile: verifierProfile,
        model: verifierModel,
        targetDirectory: workingDirectory,
        prompt: verifierPrompt,
        readOnly: true,
        focus: true,
        signal,
      });
      const parsed = parseSwarmVerifierJson(outcome.text);
      return { ...parsed, costUsd: outcome.costUsd };
    },
    mergeWorktree: async (worktreeThreadId) => {
      services.workspaceManager.mergeWorktree(worktreeThreadId);
    },
    releaseWorktree: async (worktreeThreadId) => {
      services.workspaceManager.release(worktreeThreadId, { force: true });
    },
  })
    .then(async (finalRecord) => {
      state.activeSwarmControllers.delete(`${threadId}:${swarmId}`);
      if (
        finalRecord.status === "completed" &&
        finalRecord.mergedBranches.length > 0 &&
        finalRecord.blockedBranches.length === 0
      ) {
        services.learningEngine.recordVerifiedLesson({
          projectKey: resolve(workingDirectory),
          threadId,
          kind: "episode",
          failureSignature: `swarm:${finalRecord.goal.toLowerCase().slice(0, 64)}`,
          title: `Swarm verified: ${finalRecord.goal.slice(0, 80)}`,
          content: `Swarm merged ${finalRecord.mergedBranches.length} verified worktree branch(es). ${finalRecord.verifierSummary ?? ""}`
            .trim()
            .slice(0, 400),
          provenance: "verified_run",
          verifyPassed: true,
          tamperedTests: false,
        });
      }
      try {
        services.store.appendNode({
          threadId,
          branchId,
          kind: "system_note",
          profileId: plannerProfile.id,
          model: plannerModel,
          searchText: `swarm ${finalRecord.status} ${finalRecord.goal}`,
          payload: {
            text: `Swarm ${finalRecord.status}: ${finalRecord.mergedBranches.length} merged, ${finalRecord.blockedBranches.length} blocked. ${finalRecord.verifierSummary ?? ""}`.trim(),
            swarmId: finalRecord.id,
          },
        });
      } catch {
        // Store may already be closed during daemon shutdown.
      }
      try {
        await input.onComplete?.(finalRecord);
      } catch {
        // Do not propagate hook errors as swarm execution errors.
      }
    })
    .catch(async (swarmError) => {
      state.activeSwarmControllers.delete(`${threadId}:${swarmId}`);
      const err = swarmError instanceof Error ? swarmError : new Error(String(swarmError));
      upsertSwarmSnapshot({
        ...initialRecord,
        status: "failed",
        error: err.message,
        updatedAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
      });
      try {
        await input.onError?.(err);
      } catch {
        // Ignore hook error on failure path.
      }
    });

  return initialRecord;
}
