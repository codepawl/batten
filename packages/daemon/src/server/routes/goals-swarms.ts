import { randomUUID } from "node:crypto";
import { detectGitRepoRoot, type VerifiedGoalRoundRecord } from "@batten/core";
import type { RuntimeProfile } from "@batten/protocol";
import { parseJsonBody } from "../http-utils";
import { RunGoalBodySchema, SwarmRunBodySchema } from "../schemas";
import { launchGoalRun } from "../services/goal-runner";
import { startSwarmRun } from "../services/swarm-runner";
import type { DaemonContext, RouteRequestContext } from "../types";

export async function handleGoalsSwarmsRoutes(
  ctx: DaemonContext,
  req: RouteRequestContext,
): Promise<Response | undefined> {
  const { state, services, ops } = ctx;
  const { request, pathname, reply } = req;

  const goalRunMatch = /^\/api\/threads\/([^/]+)\/goal\/run$/.exec(pathname);
  if (goalRunMatch && request.method === "POST") {
    const threadId = decodeURIComponent(goalRunMatch[1] ?? "");
    const thread = services.store.getThread(threadId);
    if (!thread) {
      return reply({ error: "thread_not_found" }, 404);
    }
    if (state.activeGoalControllers.has(threadId)) {
      return reply({ error: "goal_already_running" }, 409);
    }
    const bodyResult = await parseJsonBody(request, RunGoalBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    const { profiles } = ops.loadProviderSnapshot();
    const chosenProfile =
      (bodyResult.data.profileId
        ? profiles.find((entry) => entry.id === bodyResult.data.profileId)
        : undefined) ??
      profiles.find((entry) => entry.id === state.currentSettings.defaultProfileId) ??
      profiles.find((entry) => entry.enabled);
    if (!chosenProfile) {
      return reply({ error: "provider_not_found" }, 404);
    }
    const goalText = bodyResult.data.goal;
    const maxRounds = bodyResult.data.maxRounds ?? 3;
    const useReplayFork = Boolean(bodyResult.data.replayFork);
    launchGoalRun(ctx, {
      threadId,
      branchId: thread.activeBranchId,
      workingDirectory: thread.workingDirectory,
      chosenProfile,
      goalRunId: `goal-${randomUUID().slice(0, 8)}`,
      goalCreatedAt: new Date().toISOString(),
      goalText,
      maxRounds,
      maxDurationMinutes: bodyResult.data.maxDurationMinutes ?? null,
      maxBudgetUsd: bodyResult.data.maxBudgetUsd ?? null,
      useReplayFork,
      model: bodyResult.data.model,
      reasoningEffort: bodyResult.data.reasoningEffort,
      allowTestEdits: bodyResult.data.allowTestEdits,
    });
    return reply(
      { ok: true, status: "started", goal: goalText, maxRounds, replayFork: useReplayFork },
      202,
    );
  }

  const goalPauseMatch = /^\/api\/threads\/([^/]+)\/goal\/pause$/.exec(pathname);
  if (goalPauseMatch && request.method === "POST") {
    const threadId = decodeURIComponent(goalPauseMatch[1] ?? "");
    if (!state.activeGoalControllers.has(threadId)) {
      return reply({ error: "goal_not_running" }, 404);
    }
    state.pausedGoalThreads.add(threadId);
    return reply({ ok: true, status: "pausing" });
  }

  const goalResumeMatch = /^\/api\/threads\/([^/]+)\/goal\/resume$/.exec(pathname);
  if (goalResumeMatch && request.method === "POST") {
    const threadId = decodeURIComponent(goalResumeMatch[1] ?? "");
    if (state.activeGoalControllers.has(threadId)) {
      return reply({ error: "goal_already_running" }, 409);
    }
    const thread = services.store.getThread(threadId);
    if (!thread) {
      return reply({ error: "thread_not_found" }, 404);
    }
    const latestGoal = services.store.getLatestGoalRun(threadId);
    if (!latestGoal || latestGoal.status !== "paused") {
      return reply({ error: "goal_not_paused" }, 404);
    }
    const { profiles } = ops.loadProviderSnapshot();
    const chosenProfile =
      (thread.lastProfileId
        ? profiles.find((entry) => entry.id === thread.lastProfileId && entry.enabled)
        : undefined) ??
      profiles.find((entry) => entry.id === state.currentSettings.defaultProfileId) ??
      profiles.find((entry) => entry.enabled);
    if (!chosenProfile) {
      return reply({ error: "provider_not_found" }, 404);
    }
    let parsedRounds: VerifiedGoalRoundRecord[] = [];
    try {
      const parsedLedger = JSON.parse(latestGoal.ledgerJson) as {
        rounds?: VerifiedGoalRoundRecord[];
      };
      if (Array.isArray(parsedLedger.rounds)) {
        parsedRounds = parsedLedger.rounds;
      }
    } catch {
      parsedRounds = [];
    }
    const startRound = parsedRounds.length + 1;
    launchGoalRun(ctx, {
      threadId,
      branchId: latestGoal.branchId || thread.activeBranchId,
      workingDirectory: thread.workingDirectory,
      chosenProfile,
      goalRunId: latestGoal.id,
      goalCreatedAt: latestGoal.createdAt,
      goalText: latestGoal.goal,
      maxRounds: latestGoal.maxRounds,
      maxDurationMinutes: latestGoal.maxDurationMinutes,
      maxBudgetUsd: latestGoal.maxBudgetUsd,
      useReplayFork: false,
      model: thread.lastModel ?? undefined,
      reasoningEffort: thread.lastEffort ?? undefined,
      startRound,
      initialSpentUsd: latestGoal.spentUsd,
      initialRounds: parsedRounds,
    });
    return reply({ ok: true, status: "resumed", startRound }, 202);
  }

  const goalCancelMatch = /^\/api\/threads\/([^/]+)\/goal\/cancel$/.exec(pathname);
  if (goalCancelMatch && request.method === "POST") {
    const threadId = decodeURIComponent(goalCancelMatch[1] ?? "");
    state.pausedGoalThreads.delete(threadId);
    const controller = state.activeGoalControllers.get(threadId);
    if (!controller) {
      return reply({ ok: true, cancelled: false });
    }
    controller.abort();
    state.activeGoalControllers.delete(threadId);
    const pendingGoal = state.activeGoalPromises.get(threadId);
    if (pendingGoal) {
      await Promise.race([
        pendingGoal.catch(() => {}),
        new Promise((resolveWait) => setTimeout(resolveWait, 2000)),
      ]);
    }
    return reply({ ok: true, cancelled: true });
  }

  const swarmListMatch = /^\/api\/threads\/([^/]+)\/swarm$/.exec(pathname);
  if (swarmListMatch && request.method === "GET") {
    const threadId = decodeURIComponent(swarmListMatch[1] ?? "");
    if (!services.store.getThread(threadId)) {
      return reply({ error: "thread_not_found" }, 404);
    }
    return reply({ runs: state.threadSwarms.get(threadId) ?? [] });
  }

  const swarmCancelMatch = /^\/api\/threads\/([^/]+)\/swarm\/([^/]+)\/cancel$/.exec(pathname);
  if (swarmCancelMatch && request.method === "POST") {
    const threadId = decodeURIComponent(swarmCancelMatch[1] ?? "");
    const swarmId = decodeURIComponent(swarmCancelMatch[2] ?? "");
    const controller = state.activeSwarmControllers.get(`${threadId}:${swarmId}`);
    if (!controller) {
      return reply({ ok: true, cancelled: false });
    }
    controller.abort();
    state.activeSwarmControllers.delete(`${threadId}:${swarmId}`);
    return reply({ ok: true, cancelled: true });
  }

  const swarmRunMatch = /^\/api\/threads\/([^/]+)\/swarm\/run$/.exec(pathname);
  if (swarmRunMatch && request.method === "POST") {
    const threadId = decodeURIComponent(swarmRunMatch[1] ?? "");
    const thread = services.store.getThread(threadId);
    if (!thread) {
      return reply({ error: "thread_not_found" }, 404);
    }
    const parsedBody = await parseJsonBody(request, SwarmRunBodySchema);
    if (!parsedBody.ok) {
      return reply({ error: parsedBody.error }, 400);
    }
    const workingDirectory = thread.workingDirectory;
    if (!detectGitRepoRoot(workingDirectory)) {
      return reply(
        {
          error: "swarm_requires_git_repo",
          message:
            "Swarm requires a git repository with at least one commit so each worker runs in an isolated worktree.",
        },
        400,
      );
    }
    const catalog = ops.loadProviderSnapshot();
    const enabledProfiles = catalog.profiles.filter((entry) => entry.enabled);
    if (enabledProfiles.length === 0) {
      return reply({ error: "no_enabled_provider" }, 400);
    }
    const activeProfile =
      enabledProfiles.find((entry) => entry.id === thread.lastProfileId) ?? enabledProfiles[0]!;
    const pickProfile = (requestedId: string | undefined, fallback: RuntimeProfile) =>
      (requestedId ? enabledProfiles.find((entry) => entry.id === requestedId) : undefined) ??
      fallback;
    const plannerProfile = pickProfile(parsedBody.data.plannerProviderId, activeProfile);
    const alternateProfile =
      enabledProfiles.find((entry) => entry.id !== plannerProfile.id) ?? plannerProfile;
    const workerProfile = pickProfile(parsedBody.data.workerProviderId, activeProfile);
    const verifierProfile = pickProfile(parsedBody.data.verifierProviderId, alternateProfile);
    const preset =
      parsedBody.data.preset ??
      (state.currentSettings.experienceProfile === "guided"
        ? "guided_auto"
        : state.currentSettings.experienceProfile === "pro"
          ? "pro_custom"
          : "builder_balanced");
    const plannerModel =
      parsedBody.data.plannerModel ??
      (plannerProfile.id === thread.lastProfileId && thread.lastModel
        ? thread.lastModel
        : plannerProfile.defaultModel);
    const workerModel =
      parsedBody.data.workerModel ??
      (workerProfile.id === thread.lastProfileId && thread.lastModel
        ? thread.lastModel
        : workerProfile.defaultModel);
    const verifierModel = parsedBody.data.verifierModel ?? verifierProfile.defaultModel;
    const maxParallelWorkers =
      parsedBody.data.maxParallelWorkers ?? (preset === "guided_auto" ? 2 : 3);

    const initialRecord = startSwarmRun(ctx, {
      threadId,
      branchId: thread.activeBranchId,
      workingDirectory,
      goal: parsedBody.data.goal,
      preset,
      plannerProfile,
      plannerModel,
      workerProfile,
      workerModel,
      verifierProfile,
      verifierModel,
      maxParallelWorkers,
    });
    return reply({ ok: true, swarm: initialRecord }, 202);
  }

  return undefined;
}
