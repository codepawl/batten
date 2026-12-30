import type { FollowUpBehavior } from "@batten/protocol";
import { produce } from "solid-js/store";
import { ApiError, cancelTurn, fetchHealth, startTurn } from "../lib/api";
import {
  enqueueThreadPrompt,
  removeThreadQueuedPrompt,
  saveQueuedPromptsToStorage,
  takeCoalescedThreadPrompts,
  type QueuedPromptItem,
  type QueuedPromptsByThread,
} from "../lib/prompt-queue";
import type { SessionModelChoice } from "../lib/session-model";
import type { ReasoningEffort } from "../lib/types";
import type { BattenState, ShowToastFn, StoreSetState } from "./types";

export interface PromptQueueDeps {
  state: BattenState;
  setState: StoreSetState;
  localSubmittingThreadIds: Set<string>;
  showToast: ShowToastFn;
  recordRecentSelection: (choice: SessionModelChoice) => void;
  updateLocalThreadModelFields: (
    threadId: string,
    profileId: string,
    model: string,
    effort: ReasoningEffort,
  ) => void;
  submitPrompt: (
    explicitText?: string,
    options?: {
      retryFromUserNodeId?: string;
      midTurnBehavior?: FollowUpBehavior;
      hiddenUserPrompt?: boolean;
    },
  ) => Promise<void>;
}

const safeSessionStorage = (): Storage | null =>
  typeof sessionStorage !== "undefined" ? sessionStorage : null;

export function createPromptQueueSlice(deps: PromptQueueDeps) {
  const {
    state,
    setState,
    localSubmittingThreadIds,
    showToast,
    recordRecentSelection,
    updateLocalThreadModelFields,
    submitPrompt,
  } = deps;

  let queueWatchdogTimer: ReturnType<typeof setInterval> | null = null;
  let reconcilingQueues = false;

  const syncQueueWatchdog = (queues: QueuedPromptsByThread): void => {
    const hasQueued = Object.values(queues).some((items) => items.length > 0);
    if (hasQueued && !queueWatchdogTimer && typeof setInterval !== "undefined") {
      queueWatchdogTimer = setInterval(() => {
        if (typeof document !== "undefined" && document.hidden) {
          return;
        }
        void reconcileQueuedPrompts();
      }, 3000);
    } else if (!hasQueued && queueWatchdogTimer) {
      clearInterval(queueWatchdogTimer);
      queueWatchdogTimer = null;
    }
  };

  const setQueuedPromptsMap = (next: QueuedPromptsByThread): void => {
    setState("queuedPromptsByThread", next);
    saveQueuedPromptsToStorage(safeSessionStorage(), next);
    syncQueueWatchdog(next);
  };

  const getQueuedPrompts = (threadId: string | null | undefined): QueuedPromptItem[] => {
    if (!threadId) {
      return [];
    }
    return state.queuedPromptsByThread[threadId] ?? [];
  };

  const enqueueQueuedPrompt = (threadId: string, text: string): void => {
    const next = enqueueThreadPrompt(state.queuedPromptsByThread, threadId, text);
    setQueuedPromptsMap(next);
  };

  const removeQueuedPrompt = (threadId: string, itemId: string): void => {
    const next = removeThreadQueuedPrompt(state.queuedPromptsByThread, threadId, itemId);
    setQueuedPromptsMap(next);
  };

  const removeFirstMatchingQueuedPrompt = (threadId: string, text: string): void => {
    const trimmed = text.trim();
    if (!threadId || !trimmed) {
      return;
    }
    const existing = state.queuedPromptsByThread[threadId] ?? [];
    const matched = existing.find((entry) => entry.text.trim() === trimmed);
    if (matched) {
      removeQueuedPrompt(threadId, matched.id);
    }
  };

  const drainQueuedPromptsForThread = async (threadId: string): Promise<void> => {
    if (localSubmittingThreadIds.has(threadId)) {
      return;
    }
    const { combinedText, next } = takeCoalescedThreadPrompts(state.queuedPromptsByThread, threadId);
    if (!combinedText) {
      return;
    }
    setQueuedPromptsMap(next);
    if (state.activeThreadId === threadId && state.view === "thread") {
      await submitPrompt(combinedText, { midTurnBehavior: "queue" });
      return;
    }
    const threadRecord = state.threads.find((entry) => entry.id === threadId);
    if (!threadRecord || !state.selectedProfileId) {
      return;
    }
    localSubmittingThreadIds.add(threadId);
    recordRecentSelection({
      profileId: state.selectedProfileId,
      model: state.selectedModel,
      effort: state.selectedEffort,
    });
    updateLocalThreadModelFields(
      threadId,
      state.selectedProfileId,
      state.selectedModel,
      state.selectedEffort,
    );
    try {
      await startTurn(threadId, {
        profileId: state.selectedProfileId,
        prompt: combinedText,
        model: state.selectedModel || undefined,
        reasoningEffort: state.selectedEffort,
        mode: state.selectedMode,
        branchId: threadRecord.activeBranchId || undefined,
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        enqueueQueuedPrompt(threadId, combinedText);
      }
    } finally {
      localSubmittingThreadIds.delete(threadId);
    }
  };

  const reconcileQueuedPrompts = async (): Promise<void> => {
    const queuedThreadIds = Object.keys(state.queuedPromptsByThread).filter(
      (threadId) => (state.queuedPromptsByThread[threadId]?.length ?? 0) > 0,
    );
    if (queuedThreadIds.length === 0 || reconcilingQueues) {
      return;
    }
    reconcilingQueues = true;
    try {
      const health = await fetchHealth();
      const activeIds = new Set(health.activeTurnThreadIds ?? []);
      for (const threadId of queuedThreadIds) {
        if (
          !activeIds.has(threadId) &&
          !localSubmittingThreadIds.has(threadId) &&
          !state.interruptingThreadIds[threadId]
        ) {
          setState(
            produce((draft) => {
              delete draft.runningThreadIds[threadId];
            }),
          );
          if (state.streamingTurn?.threadId === threadId) {
            setState("streamingTurn", null);
          }
          await drainQueuedPromptsForThread(threadId);
        }
      }
    } catch {
      // Transient health check failure; watchdog will retry on next tick.
    } finally {
      reconcilingQueues = false;
    }
  };

  const isInterruptingThread = (threadId: string | null | undefined): boolean => {
    if (!threadId) {
      return false;
    }
    return Boolean(state.interruptingThreadIds[threadId]);
  };

  const interruptAndSendPrompt = async (
    threadId: string,
    text: string,
    removeItemId?: string,
  ): Promise<void> => {
    const trimmed = text.trim();
    if (!threadId || !trimmed) {
      return;
    }
    if (state.interruptingThreadIds[threadId] || localSubmittingThreadIds.has(threadId)) {
      return;
    }
    if (removeItemId) {
      removeQueuedPrompt(threadId, removeItemId);
    } else {
      removeFirstMatchingQueuedPrompt(threadId, trimmed);
    }
    localSubmittingThreadIds.add(threadId);
    setState(
      produce((draft) => {
        draft.interruptingThreadIds[threadId] = true;
        draft.pendingApprovals = draft.pendingApprovals.filter(
          (entry) => entry.threadId !== threadId,
        );
        if (draft.streamingTurn?.threadId === threadId) {
          draft.streamingTurn = null;
        }
      }),
    );
    recordRecentSelection({
      profileId: state.selectedProfileId,
      model: state.selectedModel,
      effort: state.selectedEffort,
    });
    updateLocalThreadModelFields(
      threadId,
      state.selectedProfileId,
      state.selectedModel,
      state.selectedEffort,
    );
    try {
      await cancelTurn(threadId, { reason: "redirect" }).catch(() => {});
      const deadlineMs = Date.now() + 3000;
      while (Date.now() < deadlineMs) {
        try {
          const health = await fetchHealth();
          const activeIds = health.activeTurnThreadIds ?? [];
          if (!activeIds.includes(threadId)) {
            break;
          }
        } catch {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      setState(
        produce((draft) => {
          delete draft.runningThreadIds[threadId];
          draft.pendingApprovals = draft.pendingApprovals.filter(
            (entry) => entry.threadId !== threadId,
          );
          if (draft.streamingTurn?.threadId === threadId) {
            draft.streamingTurn = null;
          }
        }),
      );
      if (state.activeThreadId === threadId && state.view === "thread") {
        await submitPrompt(trimmed, { midTurnBehavior: "queue" });
        return;
      }
      const threadRecord = state.threads.find((entry) => entry.id === threadId);
      if (!threadRecord || !state.selectedProfileId) {
        return;
      }
      try {
        await startTurn(threadId, {
          profileId: state.selectedProfileId,
          prompt: trimmed,
          model: state.selectedModel || undefined,
          reasoningEffort: state.selectedEffort,
          mode: state.selectedMode,
          branchId: threadRecord.activeBranchId || undefined,
        });
        removeFirstMatchingQueuedPrompt(threadId, trimmed);
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) {
          const existingQueue = state.queuedPromptsByThread[threadId] ?? [];
          const lastQueued = existingQueue[existingQueue.length - 1];
          if (!lastQueued || lastQueued.text.trim() !== trimmed) {
            enqueueQueuedPrompt(threadId, trimmed);
          }
        } else {
          showToast(error instanceof Error ? error.message : "Failed to send prompt");
        }
      }
    } finally {
      localSubmittingThreadIds.delete(threadId);
      setState(
        produce((draft) => {
          delete draft.interruptingThreadIds[threadId];
        }),
      );
    }
  };

  if (Object.keys(state.queuedPromptsByThread).length > 0) {
    syncQueueWatchdog(state.queuedPromptsByThread);
  }

  return {
    getQueuedPrompts,
    enqueueQueuedPrompt,
    removeQueuedPrompt,
    removeFirstMatchingQueuedPrompt,
    drainQueuedPromptsForThread,
    reconcileQueuedPrompts,
    isInterruptingThread,
    interruptAndSendPrompt,
  };
}
