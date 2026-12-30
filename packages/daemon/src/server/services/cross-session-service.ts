import { join } from "node:path";
import {
  TurnReceiptCollector,
  validateCrossSessionHop,
  type CrossSessionLiveStatus,
} from "@batten/core";
import type { RuntimeInstance } from "@batten/protocol";
import { buildInitialHistoryFromBranchNodes } from "../helpers/turn-prompt";
import type {
  CrossSessionMessageInput,
  CrossSessionMessageResult,
  CrossSessionOperationInput,
  CrossSessionOperationResult,
  DaemonContext,
} from "../types";
import { runCrossSessionOperation } from "./cross-session-ops";
import { createTurnAccumulatorState, persistTurnEvent } from "./turn-persistence";

export function createCrossSessionService(ctx: DaemonContext) {
  const { config, state, services, ops } = ctx;

  const resolveCliBridgeCommand = (): string => {
    const cliBinary = Bun.which("batten");
    if (cliBinary) {
      return "batten";
    }
    const scriptPath = join(config.daemonSrcDir, "../../../apps/cli/src/main.ts");
    const quotedPath = scriptPath.includes(" ") ? `"${scriptPath}"` : scriptPath;
    return `bun ${quotedPath}`;
  };

  const getThreadLiveStatus = (targetThreadId: string): CrossSessionLiveStatus => {
    const isRunning = Array.from(state.activeTurns).some((scopeKey) =>
      scopeKey.startsWith(`${targetThreadId}:`),
    );
    let pendingApprovalCount = 0;
    for (const entry of state.pendingApprovals.values()) {
      if (entry.request.threadId === targetThreadId) {
        pendingApprovalCount += 1;
      }
    }
    const runningTaskCount = services.backgroundRegistry.list({
      threadId: targetThreadId,
      includeFinished: false,
    }).length;
    const latestGoal = services.store.getLatestGoalRun(targetThreadId);
    const activeGoalStatus =
      latestGoal && (latestGoal.status === "running" || latestGoal.status === "paused")
        ? latestGoal.status
        : null;
    const liveState: CrossSessionLiveStatus["state"] =
      pendingApprovalCount > 0 ? "waiting_approval" : isRunning ? "running" : "idle";
    return {
      state: liveState,
      pendingApprovalCount,
      runningTaskCount,
      activeGoalStatus,
    };
  };

  const cancelThreadTurnsInternal = async (
    targetThreadId: string,
    cancelReason: "user_stopped" | "redirect",
  ): Promise<number> => {
    if (cancelReason === "redirect") {
      state.redirectCancelThreads.add(targetThreadId);
    }
    let cancelledCount = 0;
    for (const [key, instance] of state.activeInstances) {
      if (key.startsWith(`${targetThreadId}:`)) {
        await instance.cancel();
        cancelledCount += 1;
      }
    }
    ops.clearPendingApprovalsForScope(targetThreadId);
    const isThreadTurnActive = (): boolean =>
      Array.from(state.activeTurns).some((scopeKey) => scopeKey.startsWith(`${targetThreadId}:`));
    if (isThreadTurnActive()) {
      const waitDeadlineMs = Date.now() + 500;
      while (Date.now() < waitDeadlineMs && isThreadTurnActive()) {
        await new Promise((resolveWait) => setTimeout(resolveWait, 25));
      }
    }
    if (!isThreadTurnActive()) {
      services.store.reconcileInterruptedTurns(cancelReason, targetThreadId);
      state.redirectCancelThreads.delete(targetThreadId);
    }
    return cancelledCount;
  };

  const executeCrossSessionTargetTurn = async (input: {
    targetThreadId: string;
    targetBranchId: string;
    fromThreadId?: string;
    fromBranchId?: string;
    fromTitle: string;
    message: string;
    mode: "send" | "interrupt";
    depth: number;
    callChain: string[];
    notifyOnComplete: boolean;
    timeoutMs: number;
    signal?: AbortSignal;
  }): Promise<{
    ok: boolean;
    status: "completed" | "cancelled" | "failed";
    replyText: string;
    errorMessage?: string;
    nodeId?: string;
  }> => {
    const targetThread = services.store.getThread(input.targetThreadId);
    if (!targetThread) {
      return {
        ok: false,
        status: "failed",
        replyText: "",
        errorMessage: "Target session not found.",
      };
    }
    const scopeKey = `${input.targetThreadId}:${input.targetBranchId}`;
    const { profiles } = ops.loadProviderSnapshot();
    const chosenProfile =
      (targetThread.lastProfileId
        ? profiles.find((entry) => entry.id === targetThread.lastProfileId && entry.enabled)
        : undefined) ??
      (state.currentSettings.defaultProfileId
        ? profiles.find(
            (entry) => entry.id === state.currentSettings.defaultProfileId && entry.enabled,
          )
        : undefined) ??
      profiles.find((entry) => entry.enabled);
    if (!chosenProfile) {
      return {
        ok: false,
        status: "failed",
        replyText: "",
        errorMessage: "No enabled provider available for target session.",
      };
    }
    const chosenModel = targetThread.lastModel ?? chosenProfile.defaultModel;
    const crossSessionPayload = {
      fromThreadId: input.fromThreadId ?? null,
      fromTitle: input.fromTitle,
      mode: input.mode,
      depth: input.depth,
    };
    const userNode = services.store.appendNode({
      threadId: input.targetThreadId,
      branchId: input.targetBranchId,
      kind: "user_message",
      profileId: chosenProfile.id,
      model: chosenModel ?? null,
      searchText: input.message,
      payload: {
        text: input.message,
        crossSession: crossSessionPayload,
      },
    });
    ops.broadcast({
      type: "node_appended",
      threadId: input.targetThreadId,
      branchId: input.targetBranchId,
      node: userNode,
    });

    state.activeTurns.add(scopeKey);
    state.activeCrossSessionMeta.set(scopeKey, {
      depth: input.depth,
      callChain: input.callChain,
      mentionedThreadIds: new Set(input.fromThreadId ? [input.fromThreadId] : []),
    });
    const startedAt = performance.now();
    const acc = createTurnAccumulatorState();
    let timedOut = false;
    const receiptCollector = new TurnReceiptCollector();
    let targetInstance: RuntimeInstance | null = null;
    const abortCancel = () => {
      void targetInstance?.cancel().catch(() => {});
    };
    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      abortCancel();
    }, input.timeoutMs);
    input.signal?.addEventListener("abort", abortCancel, { once: true });

    try {
      targetInstance = await ops.getOrCreateInstance(
        input.targetThreadId,
        input.targetBranchId,
        chosenProfile.id,
        targetThread.workingDirectory,
      );
      const historyNodes = services.store
        .getBranchNodes(input.targetThreadId, input.targetBranchId)
        .slice(0, -1);
      const initialHistory =
        targetInstance.profile.driver === "native-llm"
          ? buildInitialHistoryFromBranchNodes(historyNodes)
          : undefined;
      await targetInstance.startTurn(
        {
          threadId: input.targetThreadId,
          branchId: input.targetBranchId,
          prompt: input.message,
          workingDirectory: targetThread.workingDirectory,
          model: chosenModel,
          reasoningEffort: targetThread.lastEffort ?? state.currentSettings.defaultEffort,
          mode: state.currentSettings.defaultMode,
          initialHistory,
          systemPromptAppend: `Cross-session context: This message was sent from session "${input.fromTitle}"${input.fromThreadId ? ` (${input.fromThreadId})` : ""}. Answer concisely and clearly.`,
        },
        (event) => {
          persistTurnEvent(event, {
            store: services.store,
            receiptCollector,
            state: acc,
            threadId: input.targetThreadId,
            branchId: input.targetBranchId,
            profileId: chosenProfile.id,
            model: chosenModel,
            maxToolOutputChars: config.maxToolOutputChars,
          });
          ops.broadcast(event);
        },
      );
      if (timedOut) {
        acc.finalStatus = "failed";
        acc.finalErrorMessage = `Timed out waiting for session '${targetThread.title}' after ${Math.round(input.timeoutMs / 1000)}s.`;
      }
      const trimmedReply = acc.assistantText.trim();
      const finalizedReceipt = receiptCollector.finalize();
      const assistantPayload: Record<string, unknown> = {
        text: trimmedReply,
        status: acc.finalStatus,
        durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
        crossSession: crossSessionPayload,
      };
      if (acc.reasoningText.length > 0) assistantPayload["reasoning"] = acc.reasoningText;
      if (acc.finalUsage) assistantPayload["usage"] = acc.finalUsage;
      if (acc.finalErrorMessage) assistantPayload["errorMessage"] = acc.finalErrorMessage;
      if (finalizedReceipt.totalActions > 0) assistantPayload["receipt"] = finalizedReceipt;
      const assistantNode = services.store.appendNode({
        threadId: input.targetThreadId,
        branchId: input.targetBranchId,
        kind: "assistant_message",
        profileId: chosenProfile.id,
        model: chosenModel ?? null,
        searchText: trimmedReply,
        payload: assistantPayload,
      });
      ops.broadcast({
        type: "node_appended",
        threadId: input.targetThreadId,
        branchId: input.targetBranchId,
        node: assistantNode,
      });
      if (finalizedReceipt.totalActions > 0) {
        ops.broadcast({
          type: "turn_receipt",
          threadId: input.targetThreadId,
          branchId: input.targetBranchId,
          nodeId: assistantNode.id,
          receipt: finalizedReceipt,
        });
      }
      if (input.notifyOnComplete && input.fromThreadId && input.fromBranchId) {
        const summaryText = acc.finalErrorMessage
          ? `Session '${targetThread.title}' failed: ${acc.finalErrorMessage}`
          : trimmedReply.slice(0, 1200) || "(completed with no text reply)";
        ops.enqueueThreadWakeup(
          input.fromThreadId,
          input.fromBranchId,
          summaryText,
          `session:${targetThread.id}`,
        );
      }
      return {
        ok: acc.finalStatus === "completed" && !acc.finalErrorMessage,
        status: acc.finalStatus,
        replyText: trimmedReply,
        errorMessage: acc.finalErrorMessage,
        nodeId: assistantNode.id,
      };
    } catch (turnError) {
      const errorMessage = turnError instanceof Error ? turnError.message : String(turnError);
      if (input.notifyOnComplete && input.fromThreadId && input.fromBranchId) {
        ops.enqueueThreadWakeup(
          input.fromThreadId,
          input.fromBranchId,
          `Session '${targetThread.title}' failed: ${errorMessage}`,
          `session:${targetThread.id}`,
        );
      }
      return { ok: false, status: "failed", replyText: acc.assistantText.trim(), errorMessage };
    } finally {
      clearTimeout(timeoutTimer);
      input.signal?.removeEventListener("abort", abortCancel);
      state.activeTurns.delete(scopeKey);
      state.activeCrossSessionMeta.delete(scopeKey);
      ops.clearPendingApprovalsForScope(input.targetThreadId, input.targetBranchId);
      ops.drainPendingWakeups(input.targetThreadId, input.targetBranchId);
    }
  };

  const dispatchCrossSessionMessage = async (
    input: CrossSessionMessageInput,
  ): Promise<CrossSessionMessageResult> => {
    const targetThread = services.store.getThread(input.targetThreadId);
    if (!targetThread) {
      return { ok: false, content: `Target session '${input.targetThreadId}' not found.` };
    }
    const sourceThread = input.sourceThreadId ? services.store.getThread(input.sourceThreadId) : null;
    const sourceBranchId = input.sourceBranchId ?? sourceThread?.activeBranchId;
    const sourceMeta =
      input.sourceThreadId && sourceBranchId
        ? state.activeCrossSessionMeta.get(`${input.sourceThreadId}:${sourceBranchId}`)
        : undefined;
    const currentDepth = sourceMeta?.depth ?? 0;
    const currentChain =
      sourceMeta?.callChain ?? (input.sourceThreadId ? [input.sourceThreadId] : []);

    const hopCheck = validateCrossSessionHop({
      sourceThreadId: input.sourceThreadId ?? "",
      targetThreadId: targetThread.id,
      depth: currentDepth,
      callChain: currentChain,
      waitForReply: input.waitForReply,
    });
    if (!hopCheck.ok) {
      return { ok: false, content: hopCheck.error, targetTitle: targetThread.title };
    }

    const fromTitle = sourceThread?.title ?? (input.sourceThreadId || "external");
    const targetBranchId = targetThread.activeBranchId;
    const targetScopeKey = `${targetThread.id}:${targetBranchId}`;
    const nextDepth = currentDepth + 1;
    const nextCallChain = [...currentChain, targetThread.id];

    if (input.mode === "note") {
      const noteNode = services.store.appendNode({
        threadId: targetThread.id,
        branchId: targetBranchId,
        kind: "user_message",
        profileId: targetThread.lastProfileId,
        model: targetThread.lastModel,
        searchText: input.message,
        payload: {
          text: input.message,
          crossSession: {
            fromThreadId: input.sourceThreadId ?? null,
            fromTitle,
            mode: "note",
            depth: nextDepth,
          },
        },
      });
      ops.broadcast({
        type: "node_appended",
        threadId: targetThread.id,
        branchId: targetBranchId,
        node: noteNode,
      });
      return {
        ok: true,
        targetTitle: targetThread.title,
        nodeId: noteNode.id,
        content: `Added passive note to session '${targetThread.title}' (${targetThread.id}).`,
      };
    }

    const timeoutMs = Math.max(5_000, Math.min(300_000, input.timeoutSeconds * 1000));
    if (input.mode === "interrupt" && state.activeTurns.has(targetScopeKey)) {
      await cancelThreadTurnsInternal(targetThread.id, "redirect");
    }

    if (state.activeTurns.has(targetScopeKey)) {
      if (!input.waitForReply) {
        ops.enqueueThreadWakeup(
          targetThread.id,
          targetBranchId,
          `[From session "${fromTitle}"${input.sourceThreadId ? ` (${input.sourceThreadId})` : ""}]\n${input.message}`,
          input.sourceThreadId ? `session:${input.sourceThreadId}` : "cross_session",
        );
        return {
          ok: true,
          queued: true,
          targetTitle: targetThread.title,
          content: `Target session '${targetThread.title}' is busy; queued message for delivery when its current turn finishes.`,
        };
      }
      const waitSlotDeadline = Date.now() + Math.min(timeoutMs, 30_000);
      while (Date.now() < waitSlotDeadline && state.activeTurns.has(targetScopeKey)) {
        if (input.signal?.aborted) {
          return {
            ok: false,
            targetTitle: targetThread.title,
            content: "Cancelled while waiting for target session.",
          };
        }
        await new Promise((resolveWait) => setTimeout(resolveWait, 100));
      }
      if (state.activeTurns.has(targetScopeKey)) {
        return {
          ok: false,
          targetTitle: targetThread.title,
          content: `Target session '${targetThread.title}' is currently busy. Use mode='interrupt' or waitForReply=false.`,
        };
      }
    }

    if (input.waitForReply) {
      const outcome = await executeCrossSessionTargetTurn({
        targetThreadId: targetThread.id,
        targetBranchId,
        fromThreadId: input.sourceThreadId,
        fromBranchId: sourceBranchId,
        fromTitle,
        message: input.message,
        mode: input.mode,
        depth: nextDepth,
        callChain: nextCallChain,
        notifyOnComplete: false,
        timeoutMs,
        signal: input.signal,
      });
      if (!outcome.ok) {
        return {
          ok: false,
          targetTitle: targetThread.title,
          replyText: outcome.replyText,
          nodeId: outcome.nodeId,
          content: `Session '${targetThread.title}' failed: ${outcome.errorMessage ?? outcome.status}${outcome.replyText ? `\nPartial reply:\n${outcome.replyText}` : ""}`,
        };
      }
      return {
        ok: true,
        targetTitle: targetThread.title,
        replyText: outcome.replyText,
        nodeId: outcome.nodeId,
        content: `Reply from session '${targetThread.title}' (${targetThread.id}):\n${outcome.replyText || "(no text reply)"}`,
      };
    }

    void executeCrossSessionTargetTurn({
      targetThreadId: targetThread.id,
      targetBranchId,
      fromThreadId: input.sourceThreadId,
      fromBranchId: sourceBranchId,
      fromTitle,
      message: input.message,
      mode: input.mode,
      depth: nextDepth,
      callChain: nextCallChain,
      notifyOnComplete: input.notifyOnComplete,
      timeoutMs,
    });
    return {
      ok: true,
      targetTitle: targetThread.title,
      content: input.notifyOnComplete
        ? `Dispatched message to session '${targetThread.title}' (${targetThread.id}). You will be woken up when it finishes.`
        : `Dispatched message to session '${targetThread.title}' (${targetThread.id}).`,
    };
  };

  const executeCrossSessionOperation = (
    input: CrossSessionOperationInput,
  ): Promise<CrossSessionOperationResult> => runCrossSessionOperation(ctx, input);

  return {
    resolveCliBridgeCommand,
    getThreadLiveStatus,
    cancelThreadTurnsInternal,
    dispatchCrossSessionMessage,
    executeCrossSessionOperation,
  };
}
