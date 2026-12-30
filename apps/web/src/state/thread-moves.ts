import { onCleanup } from "solid-js";
import { produce } from "solid-js/store";
import { fetchThreadNodes, patchThread } from "../lib/api";
import {
  classifyThreadMove,
  reorderIdList,
  type DropInsertPosition,
} from "../lib/sidebar-list";
import {
  resolveProjectDisplayDirectory,
  type AppSettings,
  type ConfirmModalState,
} from "../lib/types";
import { basenameOfPath, normalizeDirectoryKey } from "./dom-preferences";
import type { BattenState, ShowToastFn, StoreSetState } from "./types";

interface PendingThreadMove {
  threadId: string;
  previousDirectory: string;
  targetDirectory: string;
  previousOrderByGroup: Record<string, string[]>;
  targetLabel: string;
  timer: ReturnType<typeof setTimeout>;
}

const THREAD_MOVE_UNDO_WINDOW_MS = 5000;

export interface ThreadMovesDeps {
  state: BattenState;
  setState: StoreSetState;
  showToast: ShowToastFn;
  isScratchDirectory: (directory: string | null | undefined) => boolean;
  refreshThreads: () => Promise<void>;
  requestConfirmation: (modal: ConfirmModalState) => void;
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>;
}

export function createThreadMovesSlice(deps: ThreadMovesDeps) {
  const {
    state,
    setState,
    showToast,
    isScratchDirectory,
    refreshThreads,
    requestConfirmation,
    updateSettings,
  } = deps;

  const pendingThreadMoves = new Map<string, PendingThreadMove>();

  const persistProjectOrder = (nextOrder: string[]): void => {
    setState("projectOrder", nextOrder);
    try {
      localStorage.setItem("batten.sidebar.projectOrder", JSON.stringify(nextOrder));
    } catch {
      // Ignore storage quota failures.
    }
  };

  const persistThreadOrderByGroup = (nextMap: Record<string, string[]>): void => {
    setState("threadOrderByGroup", nextMap);
    try {
      localStorage.setItem("batten.sidebar.threadOrderByGroup", JSON.stringify(nextMap));
    } catch {
      // Ignore storage quota failures.
    }
  };

  const reorderProjects = (
    currentKeys: readonly string[],
    draggedKey: string,
    targetKey: string,
    position: DropInsertPosition,
  ): void => {
    const nextOrder = reorderIdList(state.projectOrder, currentKeys, draggedKey, targetKey, position);
    persistProjectOrder(nextOrder);
  };

  const reorderThreadsInGroup = (
    groupKey: string,
    currentIds: readonly string[],
    draggedId: string,
    targetId: string,
    position: DropInsertPosition,
  ): void => {
    const saved = state.threadOrderByGroup[groupKey] ?? [];
    const nextList = reorderIdList(saved, currentIds, draggedId, targetId, position);
    persistThreadOrderByGroup({ ...state.threadOrderByGroup, [groupKey]: nextList });
  };

  const resolveThreadDirectoryLabel = (directory: string): string => {
    if (!directory.trim() || isScratchDirectory(directory)) {
      return "General";
    }
    return basenameOfPath(resolveProjectDisplayDirectory(directory)) || directory;
  };

  const applyOptimisticThreadMove = (
    threadId: string,
    targetDirectory: string,
    targetGroupKey?: string,
    targetCurrentIds?: readonly string[],
    targetThreadId?: string,
    position: DropInsertPosition = "before",
  ): void => {
    setState(
      produce((draft) => {
        const entry = draft.threads.find((thread) => thread.id === threadId);
        if (entry) {
          entry.workingDirectory = targetDirectory;
        }
      }),
    );
    if (targetGroupKey) {
      const existingList = state.threadOrderByGroup[targetGroupKey] ?? [];
      const currentIds = targetCurrentIds ?? [];
      const nextList = targetThreadId
        ? reorderIdList(existingList, currentIds, threadId, targetThreadId, position)
        : Array.from(new Set([threadId, ...existingList, ...currentIds]));
      persistThreadOrderByGroup({ ...state.threadOrderByGroup, [targetGroupKey]: nextList });
    }
  };

  const commitPendingThreadMove = async (threadId: string): Promise<void> => {
    const pending = pendingThreadMoves.get(threadId);
    if (!pending) {
      return;
    }
    clearTimeout(pending.timer);
    pendingThreadMoves.delete(threadId);
    try {
      await patchThread(threadId, { workingDirectory: pending.targetDirectory });
      await refreshThreads();
    } catch (error) {
      setState(
        produce((draft) => {
          const entry = draft.threads.find((thread) => thread.id === threadId);
          if (entry) {
            entry.workingDirectory = pending.previousDirectory;
          }
        }),
      );
      persistThreadOrderByGroup(pending.previousOrderByGroup);
      showToast(error instanceof Error ? error.message : "Failed to move session");
    }
  };

  const flushAllPendingThreadMoves = async (): Promise<void> => {
    const ids = Array.from(pendingThreadMoves.keys());
    if (ids.length === 0) {
      return;
    }
    await Promise.all(ids.map((id) => commitPendingThreadMove(id)));
  };

  const cancelPendingThreadMove = (threadId: string): void => {
    const pending = pendingThreadMoves.get(threadId);
    if (!pending) {
      return;
    }
    clearTimeout(pending.timer);
    pendingThreadMoves.delete(threadId);
    setState(
      produce((draft) => {
        const entry = draft.threads.find((thread) => thread.id === threadId);
        if (entry) {
          entry.workingDirectory = pending.previousDirectory;
        }
      }),
    );
    persistThreadOrderByGroup(pending.previousOrderByGroup);
    showToast("Move cancelled");
  };

  if (typeof window !== "undefined") {
    const handleUnloadFlush = () => {
      void flushAllPendingThreadMoves();
    };
    window.addEventListener("beforeunload", handleUnloadFlush);
    onCleanup(() => {
      window.removeEventListener("beforeunload", handleUnloadFlush);
      for (const pending of pendingThreadMoves.values()) {
        clearTimeout(pending.timer);
      }
      pendingThreadMoves.clear();
    });
  }

  const resolveThreadHasMessages = async (
    threadId: string,
    branchId: string,
  ): Promise<boolean> => {
    if (threadId === state.activeThreadId) {
      return state.nodes.length > 0;
    }
    try {
      const response = await fetchThreadNodes(threadId, branchId);
      return response.totalCount > 0 || response.nodes.length > 0;
    } catch {
      return true;
    }
  };

  const requestMoveThread = async (input: {
    threadId: string;
    targetDirectory: string;
    targetGroupKey?: string;
    targetCurrentIds?: readonly string[];
    targetThreadId?: string;
    position?: DropInsertPosition;
  }): Promise<void> => {
    const thread = state.threads.find((entry) => entry.id === input.threadId);
    if (!thread) {
      return;
    }
    const existingPending = pendingThreadMoves.get(input.threadId);
    const effectiveTarget =
      input.targetDirectory.trim() || state.health?.defaultScratchDirectory || "";
    if (!effectiveTarget) {
      showToast("Target folder is unavailable");
      return;
    }
    const baselineDirectory = existingPending?.previousDirectory ?? thread.workingDirectory;
    const baselineOrder =
      existingPending?.previousOrderByGroup ?? { ...state.threadOrderByGroup };
    const sameAsCurrent =
      normalizeDirectoryKey(effectiveTarget) === normalizeDirectoryKey(thread.workingDirectory);
    const returnsToOrigin =
      Boolean(existingPending) &&
      normalizeDirectoryKey(effectiveTarget) === normalizeDirectoryKey(baselineDirectory);

    if (returnsToOrigin) {
      cancelPendingThreadMove(input.threadId);
      if (input.targetGroupKey) {
        const existingList = state.threadOrderByGroup[input.targetGroupKey] ?? [];
        const currentIds = input.targetCurrentIds ?? [];
        const nextList = input.targetThreadId
          ? reorderIdList(
              existingList,
              currentIds,
              input.threadId,
              input.targetThreadId,
              input.position ?? "before",
            )
          : Array.from(new Set([input.threadId, ...existingList, ...currentIds]));
        persistThreadOrderByGroup({ ...state.threadOrderByGroup, [input.targetGroupKey]: nextList });
      }
      return;
    }

    const sourceIsGeneral = isScratchDirectory(baselineDirectory);
    const targetIsGeneral = isScratchDirectory(effectiveTarget);
    const isRunning = Boolean(state.runningThreadIds[input.threadId]);
    const confirmEnabled = state.settings.confirmMoveThreadBetweenProjects !== false;
    const needsMessageCheck =
      !sameAsCurrent && !isRunning && !sourceIsGeneral && !targetIsGeneral && confirmEnabled;
    const hasMessages = needsMessageCheck
      ? await resolveThreadHasMessages(thread.id, thread.activeBranchId)
      : false;

    const decision = classifyThreadMove({
      sameDirectory: sameAsCurrent && !existingPending,
      isRunning,
      sourceIsGeneral,
      targetIsGeneral,
      hasMessages,
      confirmEnabled,
    });

    if (decision === "noop") {
      return;
    }
    if (decision === "block_running") {
      showToast("Wait for the current turn to finish or stop it before moving.");
      return;
    }

    const sourceLabel = resolveThreadDirectoryLabel(baselineDirectory);
    const targetLabel = resolveThreadDirectoryLabel(effectiveTarget);

    const scheduleDelayedMove = () => {
      if (existingPending) {
        clearTimeout(existingPending.timer);
        pendingThreadMoves.delete(input.threadId);
      }
      applyOptimisticThreadMove(
        input.threadId,
        effectiveTarget,
        input.targetGroupKey,
        input.targetCurrentIds,
        input.targetThreadId,
        input.position,
      );
      const timer = setTimeout(() => {
        void commitPendingThreadMove(input.threadId);
      }, THREAD_MOVE_UNDO_WINDOW_MS);
      pendingThreadMoves.set(input.threadId, {
        threadId: input.threadId,
        previousDirectory: baselineDirectory,
        targetDirectory: effectiveTarget,
        previousOrderByGroup: baselineOrder,
        targetLabel,
        timer,
      });
      showToast(`Moved to ${targetLabel}`, {
        durationMs: THREAD_MOVE_UNDO_WINDOW_MS,
        action: {
          label: "Undo",
          onClick: () => cancelPendingThreadMove(input.threadId),
        },
      });
    };

    if (decision === "confirm") {
      requestConfirmation({
        title: `Move session to ${targetLabel}?`,
        description: `Changes the working directory from ${sourceLabel} to ${targetLabel}. Any warm session resets and a handoff checkpoint is added to this thread.`,
        confirmLabel: "Move",
        cancelLabel: "Cancel",
        tone: "default",
        checkboxLabel: "Don't ask again",
        onConfirm: async (confirmOptions) => {
          if (confirmOptions?.checkboxChecked) {
            void updateSettings({ confirmMoveThreadBetweenProjects: false });
          }
          if (existingPending) {
            clearTimeout(existingPending.timer);
            pendingThreadMoves.delete(input.threadId);
          }
          applyOptimisticThreadMove(
            input.threadId,
            effectiveTarget,
            input.targetGroupKey,
            input.targetCurrentIds,
            input.targetThreadId,
            input.position,
          );
          try {
            await patchThread(input.threadId, { workingDirectory: effectiveTarget });
            await refreshThreads();
            showToast(`Moved to ${targetLabel}`);
          } catch (error) {
            setState(
              produce((draft) => {
                const entry = draft.threads.find((item) => item.id === input.threadId);
                if (entry) {
                  entry.workingDirectory = baselineDirectory;
                }
              }),
            );
            persistThreadOrderByGroup(baselineOrder);
            showToast(error instanceof Error ? error.message : "Failed to move session");
          }
        },
      });
      return;
    }

    scheduleDelayedMove();
  };

  const moveThreadToGroup = async (
    threadId: string,
    targetDirectory: string,
    targetGroupKey: string,
    targetCurrentIds: readonly string[],
    targetThreadId?: string,
    position: DropInsertPosition = "before",
  ): Promise<void> => {
    await requestMoveThread({
      threadId,
      targetDirectory,
      targetGroupKey,
      targetCurrentIds,
      targetThreadId,
      position,
    });
  };

  return {
    reorderProjects,
    reorderThreadsInGroup,
    flushAllPendingThreadMoves,
    requestMoveThread,
    moveThreadToGroup,
  };
}
