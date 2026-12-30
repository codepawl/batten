import {
  buildImmutableTier0Prompt,
  formatSessionTranscript,
  planContextCompaction,
} from "@batten/core";
import { formatProviderDisplayName } from "@batten/protocol";
import { runCompactionCheckpoint } from "../../compaction-runner";
import { parseJsonBody, parseOptionalJsonBody } from "../http-utils";
import {
  AnswerQuestionBodySchema,
  CancelTurnBodySchema,
  CompactThreadBodySchema,
  CrossMessageBodySchema,
  CrossOperateBodySchema,
  StartTurnBodySchema,
} from "../schemas";
import { handleStartTurn } from "../services/turn-runner";
import type { DaemonContext, RouteRequestContext } from "../types";

export async function handleTurnsCompactionRoutes(
  ctx: DaemonContext,
  req: RouteRequestContext,
): Promise<Response | undefined> {
  const { state, services, ops } = ctx;
  const { request, requestUrl, pathname, reply } = req;

  const turnsMatch = /^\/api\/threads\/([^/]+)\/turns$/.exec(pathname);
  if (turnsMatch && request.method === "POST") {
    const threadId = decodeURIComponent(turnsMatch[1] ?? "");
    const thread = services.store.getThread(threadId);
    if (!thread) {
      return reply({ error: "thread_not_found" }, 404);
    }
    const bodyResult = await parseJsonBody(request, StartTurnBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    const waitForCompletion = requestUrl.searchParams.get("wait") === "true";
    return await handleStartTurn(ctx, threadId, bodyResult.data, waitForCompletion, reply);
  }

  const compactMatch = /^\/api\/threads\/([^/]+)\/compact$/.exec(pathname);
  if (compactMatch && request.method === "POST") {
    const threadId = decodeURIComponent(compactMatch[1] ?? "");
    const thread = services.store.getThread(threadId);
    if (!thread) {
      return reply({ error: "thread_not_found" }, 404);
    }
    const bodyResult = await parseJsonBody(request, CompactThreadBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    const branchId = thread.activeBranchId;
    const currentNodes = services.store.getBranchNodes(threadId, branchId);
    const providerSnapshot = ops.loadProviderSnapshot();
    const latestNodeWithProfile = [...currentNodes]
      .reverse()
      .find((entry) => Boolean(entry.profileId));
    const activeProfileId =
      bodyResult.data.profileId ??
      latestNodeWithProfile?.profileId ??
      state.currentSettings.defaultProfileId ??
      null;
    const activeProfile = activeProfileId
      ? (providerSnapshot.statuses.find((status) => status.profile.id === activeProfileId)
          ?.profile ?? null)
      : null;
    const latestNodeWithModel = [...currentNodes]
      .reverse()
      .find((entry) => Boolean(entry.model));
    const activeModel =
      bodyResult.data.model ??
      latestNodeWithModel?.model ??
      activeProfile?.defaultModel ??
      null;

    if (activeProfile && activeProfile.driver !== "native-llm") {
      let activeInstance = state.activeInstances.get(`${threadId}:${activeProfile.id}`);
      if (!activeInstance) {
        for (const [instanceKey, candidate] of state.activeInstances) {
          if (
            instanceKey.startsWith(`${threadId}:`) &&
            candidate.profile.id === activeProfile.id
          ) {
            activeInstance = candidate;
            break;
          }
        }
      }
      if (activeInstance?.compactThread && activeInstance.vendorSessionId) {
        const nativeResult = await activeInstance.compactThread();
        if (nativeResult.compacted) {
          const summary = nativeResult.summary ?? "Context compacted natively";
          const node = services.store.appendNode({
            threadId,
            branchId,
            kind: "compaction_checkpoint",
            profileId: activeProfile.id,
            model: activeModel ?? activeProfile.defaultModel ?? null,
            searchText: summary,
            payload: {
              summary,
              delegated: true,
              driver: activeProfile.driver,
              createdAt: new Date().toISOString(),
            },
          });
          ops.broadcast({
            type: "context_compacted",
            threadId,
            branchId,
            nodeId: node.id,
            summary,
            tokensBefore: 0,
            tokensAfter: 0,
          });
          return reply({
            ok: true,
            compacted: true,
            delegated: true,
            node,
          });
        }
      }
      return reply({
        ok: true,
        compacted: false,
        delegated: true,
        reason: `Compaction is managed natively by ${formatProviderDisplayName(activeProfile)}.`,
      });
    }

    const plan = planContextCompaction(currentNodes, {
      keepRecentTokens: bodyResult.data.keepRecentTokens,
      minOlderNodes: 2,
    });
    if (!plan.shouldCompact) {
      return reply({ ok: true, compacted: false, reason: "Nothing to compact yet." });
    }
    const readyProfiles = providerSnapshot.statuses
      .filter((status) => status.ready)
      .map((status) => status.profile);
    const checkpoint = await runCompactionCheckpoint({
      olderNodes: plan.olderNodes,
      tokensBefore: plan.tokensBefore,
      compactionModel: state.currentSettings.compactionModel,
      readyProfiles,
      env: ops.resolveEffectiveEnv(),
      fallbackProfileId: activeProfile?.id ?? state.currentSettings.defaultProfileId,
      activeProfileId,
      activeModel,
      systemPrompt: buildImmutableTier0Prompt(),
    });
    const node = services.store.appendNode({
      threadId,
      branchId,
      kind: "compaction_checkpoint",
      profileId: activeProfile?.id ?? state.currentSettings.defaultProfileId,
      model: checkpoint.modelUsed ?? null,
      searchText: checkpoint.goal,
      payload: checkpoint as unknown as Record<string, unknown>,
    });
    await ops.invalidateBranchInstances(threadId, branchId, { clearHibernated: true });
    ops.broadcast({
      type: "context_compacted",
      threadId,
      branchId,
      nodeId: node.id,
      summary: checkpoint.summary,
      tokensBefore: checkpoint.tokensBefore,
      tokensAfter: checkpoint.tokensAfter,
    });
    return reply({
      ok: true,
      compacted: true,
      node,
      checkpoint,
    });
  }

  const listQuestionsMatch = /^\/api\/threads\/([^/]+)\/questions$/.exec(pathname);
  if (listQuestionsMatch && request.method === "GET") {
    const threadId = decodeURIComponent(listQuestionsMatch[1] ?? "");
    const branchId = requestUrl.searchParams.get("branchId")?.trim() || null;
    const questions = Array.from(state.pendingQuestions.values())
      .map((entry) => entry.request)
      .filter(
        (entry) =>
          entry.threadId === threadId &&
          (!branchId || (entry.branchId || "main") === branchId),
      );
    return reply({ questions });
  }

  const answerQuestionMatch = /^\/api\/threads\/([^/]+)\/questions\/([^/]+)\/answer$/.exec(
    pathname,
  );
  if (answerQuestionMatch && request.method === "POST") {
    const threadId = decodeURIComponent(answerQuestionMatch[1] ?? "");
    const questionId = decodeURIComponent(answerQuestionMatch[2] ?? "");
    const pending = state.pendingQuestions.get(questionId);
    if (!pending || pending.request.threadId !== threadId) {
      return reply({ error: "question_not_found" }, 404);
    }
    const bodyResult = await parseJsonBody(request, AnswerQuestionBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    const trimmedAnswer = bodyResult.data.answer.trim();
    const submissionNote = services.store.appendNode({
      threadId: pending.request.threadId,
      branchId: pending.request.branchId,
      kind: "system_note",
      profileId: null,
      model: null,
      searchText: trimmedAnswer || "Skipped question",
      payload: {
        subtype: "asking_submission",
        questionId: pending.request.questionId,
        questions: pending.request.questions,
        answer: bodyResult.data.answer,
        status: trimmedAnswer.length > 0 ? "submitted" : "skipped",
        submittedAt: new Date().toISOString(),
      },
    });
    ops.broadcast({
      type: "node_appended",
      threadId: pending.request.threadId,
      branchId: pending.request.branchId,
      node: submissionNote,
    });
    pending.resolve(bodyResult.data.answer);
    return reply({ ok: true, questionId });
  }

  const promptSuggestionMatch = /^\/api\/threads\/([^/]+)\/prompt-suggestion$/.exec(pathname);
  if (promptSuggestionMatch && request.method === "GET") {
    const threadId = decodeURIComponent(promptSuggestionMatch[1] ?? "");
    const thread = services.store.getThread(threadId);
    if (!thread) {
      return reply({ error: "thread_not_found" }, 404);
    }
    const record = services.promptSuggestionCoordinator.get(threadId);
    return reply({
      suggestion: record?.text ?? null,
      branchId: record?.branchId ?? null,
      turnId: record?.turnId ?? null,
    });
  }

  const snapshotMatch = /^\/api\/threads\/([^/]+)\/snapshot$/.exec(pathname);
  if (snapshotMatch && request.method === "GET") {
    const threadId = decodeURIComponent(snapshotMatch[1] ?? "");
    const targetThread = services.store.getThread(threadId);
    if (!targetThread) {
      return reply({ error: "thread_not_found" }, 404);
    }
    const includeParam = requestUrl.searchParams.get("include") ?? "all";
    const include =
      includeParam === "messages" ||
      includeParam === "diffs" ||
      includeParam === "tasks" ||
      includeParam === "all"
        ? includeParam
        : "all";
    const rawLimit = Number(requestUrl.searchParams.get("limit") ?? "20");
    const limit = Number.isFinite(rawLimit) ? rawLimit : 20;
    const rawBefore = requestUrl.searchParams.get("beforeIndex");
    const beforeIndex =
      rawBefore !== null && Number.isFinite(Number(rawBefore)) ? Number(rawBefore) : undefined;
    const search = requestUrl.searchParams.get("search") ?? undefined;
    const branchId = requestUrl.searchParams.get("branchId") ?? undefined;
    const liveStatus = ops.getThreadLiveStatus(threadId);
    const formatted = formatSessionTranscript(services.store, threadId, {
      branchId,
      include,
      limit,
      beforeIndex,
      search,
      liveStatus,
    });
    if (!formatted.ok) {
      return reply({ error: formatted.error }, 404);
    }
    return reply({
      ok: true,
      thread: formatted.thread,
      branchId: formatted.branchId,
      liveStatus,
      totalMessages: formatted.totalMessages,
      returnedMessages: formatted.returnedMessages,
      nextBeforeIndex: formatted.nextBeforeIndex,
      text: formatted.text,
    });
  }

  const crossMessageMatch = /^\/api\/threads\/([^/]+)\/cross-message$/.exec(pathname);
  if (crossMessageMatch && request.method === "POST") {
    const targetThreadId = decodeURIComponent(crossMessageMatch[1] ?? "");
    const bodyResult = await parseJsonBody(request, CrossMessageBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    const outcome = await ops.dispatchCrossSessionMessage({
      sourceThreadId: bodyResult.data.fromThreadId,
      sourceBranchId: bodyResult.data.fromBranchId,
      targetThreadId,
      message: bodyResult.data.message,
      mode: bodyResult.data.mode ?? "send",
      waitForReply: bodyResult.data.waitForReply ?? false,
      notifyOnComplete: bodyResult.data.notifyOnComplete ?? false,
      timeoutSeconds: bodyResult.data.timeoutSeconds ?? 120,
    });
    return reply(outcome, outcome.ok ? 200 : 400);
  }

  const crossOperateMatch = /^\/api\/threads\/([^/]+)\/cross-operate$/.exec(pathname);
  if (crossOperateMatch && request.method === "POST") {
    const targetThreadId = decodeURIComponent(crossOperateMatch[1] ?? "");
    const bodyResult = await parseJsonBody(request, CrossOperateBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    const outcome = await ops.executeCrossSessionOperation({
      sourceThreadId: bodyResult.data.fromThreadId,
      sourceBranchId: bodyResult.data.fromBranchId,
      targetThreadId,
      action: bodyResult.data.action,
      label: bodyResult.data.label,
      direction: bodyResult.data.direction ?? "pull",
    });
    return reply(outcome, outcome.ok ? 200 : 400);
  }

  const cancelMatch = /^\/api\/threads\/([^/]+)\/cancel$/.exec(pathname);
  if (cancelMatch && request.method === "POST") {
    const threadId = decodeURIComponent(cancelMatch[1] ?? "");
    const bodyResult = await parseOptionalJsonBody(request, CancelTurnBodySchema);
    const cancelReason: "user_stopped" | "redirect" =
      bodyResult.ok && bodyResult.data.reason === "redirect" ? "redirect" : "user_stopped";
    const cancelledCount = await ops.cancelThreadTurnsInternal(threadId, cancelReason);
    return reply({ ok: true, cancelledCount });
  }

  return undefined;
}
