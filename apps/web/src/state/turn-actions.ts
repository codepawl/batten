import type { FollowUpBehavior } from "@batten/protocol";
import { produce } from "solid-js/store";
import {
  ApiError,
  cancelTurn,
  compactThread,
  createThread,
  fetchThreadNodes,
  resolveApproval,
  startTurn,
} from "../lib/api";
import { formatAnnotationsForPrompt } from "../lib/image-annotations";
import type { SessionModelChoice } from "../lib/session-model";
import type { ApprovalDecisionAction, ReasoningEffort } from "../lib/types";
import type { BattenState, ShowToastFn, StoreSetState } from "./types";

export interface TurnActionsDeps {
  state: BattenState;
  setState: StoreSetState;
  localSubmittingThreadIds: Set<string>;
  showToast: ShowToastFn;
  tryHandleSlashCommand: (rawDraftText: string) => Promise<boolean>;
  flushAllPendingThreadMoves: () => Promise<void>;
  clearComposerAttachments: (revokeUrls?: boolean) => void;
  clearImageAnnotations: (revokeUrls?: boolean) => void;
  recordRecentSelection: (choice: SessionModelChoice) => void;
  updateLocalThreadModelFields: (
    threadId: string,
    profileId: string,
    model: string,
    effort: ReasoningEffort,
  ) => void;
  refreshThreads: () => Promise<void>;
  openThread: (
    threadId: string,
    options?: { skipHistory?: boolean; branchId?: string },
  ) => Promise<void>;
  enqueueQueuedPrompt: (threadId: string, text: string) => void;
  removeFirstMatchingQueuedPrompt: (threadId: string, text: string) => void;
  interruptAndSendPrompt: (threadId: string, text: string, removeItemId?: string) => Promise<void>;
}

export function createTurnActionsSlice(deps: TurnActionsDeps) {
  const {
    state,
    setState,
    localSubmittingThreadIds,
    showToast,
    tryHandleSlashCommand,
    flushAllPendingThreadMoves,
    clearComposerAttachments,
    clearImageAnnotations,
    recordRecentSelection,
    updateLocalThreadModelFields,
    refreshThreads,
    openThread,
    enqueueQueuedPrompt,
    removeFirstMatchingQueuedPrompt,
    interruptAndSendPrompt,
  } = deps;

  const appendComposerDraft = (snippet: string): void => {
    const trimmed = snippet.trim();
    if (!trimmed) {
      return;
    }
    setState("composerDraft", (previous) =>
      previous.trim().length > 0 ? `${previous.trim()}\n${trimmed}` : trimmed,
    );
  };

  const handleCompactThread = async (threadId: string): Promise<void> => {
    try {
      const result = await compactThread(threadId, {
        profileId: state.selectedProfileId,
        model: state.selectedModel,
      });
      if (!result.compacted) {
        showToast(result.reason ?? "Nothing to compact yet");
        return;
      }
      if (result.node) {
        setState("nodes", (previous) => [...previous, result.node!]);
      }
      showToast(
        result.delegated
          ? (result.reason ?? "Compacted natively by provider")
          : "Compacted conversation context",
      );
    } catch (compactError) {
      showToast(compactError instanceof Error ? compactError.message : "Failed to compact");
    }
  };

  const submitPrompt = async (
    explicitText?: string,
    options?: {
      retryFromUserNodeId?: string;
      midTurnBehavior?: FollowUpBehavior;
      hiddenUserPrompt?: boolean;
      retryOnConflict?: boolean;
    },
  ): Promise<void> => {
    const rawDraftText = (explicitText ?? state.composerDraft).trim();
    const pendingAttachments = explicitText ? [] : state.composerAttachments;
    const pendingAnnotations = explicitText ? [] : state.composerAnnotations;
    if (!rawDraftText && pendingAttachments.length === 0 && pendingAnnotations.length === 0) {
      return;
    }
    if (
      pendingAttachments.some((entry) => entry.staging) ||
      pendingAnnotations.some((entry) => entry.staging)
    ) {
      showToast("Waiting for attachments to finish staging...");
      return;
    }
    const failedAttachment = pendingAttachments.find((entry) => entry.error || !entry.stagedPath);
    if (failedAttachment) {
      showToast(`Remove failed attachment: ${failedAttachment.name}`);
      return;
    }
    const failedAnnotation = pendingAnnotations.find((entry) => entry.error);
    if (failedAnnotation) {
      showToast(`Remove failed comment on: ${failedAnnotation.imageName}`);
      return;
    }
    if (rawDraftText === "/clear") {
      setState("composerDraft", "");
      setState("quotedReply", null);
      clearComposerAttachments();
      clearImageAnnotations();
      return;
    }
    await flushAllPendingThreadMoves();
    if (await tryHandleSlashCommand(rawDraftText)) {
      return;
    }

    const pendingQuote = explicitText ? null : state.quotedReply;
    const pendingDiffComments = explicitText ? [] : state.diffComments;
    const quotePrefix = pendingQuote ? `> ${pendingQuote.preview}\n\n` : "";
    const diffCommentBlock =
      pendingDiffComments.length > 0
        ? `[Inline diff comments]\n${pendingDiffComments
            .map(
              (item) =>
                `- ${item.filePath}:${item.lineNumber} (\`${item.codeLine.trim().slice(0, 80)}\`): ${item.comment}`,
            )
            .join("\n")}`
        : "";
    const attachmentRefs = pendingAttachments
      .filter((entry) => Boolean(entry.stagedPath))
      .map((entry) =>
        entry.isImage
          ? `[Attached image: ${entry.stagedPath}]`
          : `[Attached file: ${entry.stagedPath}]`,
      );
    const annotationBlock = formatAnnotationsForPrompt(pendingAnnotations);
    const promptText = [
      quotePrefix + rawDraftText,
      diffCommentBlock,
      ...attachmentRefs,
      annotationBlock,
    ]
      .filter(Boolean)
      .join("\n\n");

    if (!state.selectedProfileId) {
      showToast("Connect an AI provider in Settings first");
      return;
    }

    if (state.streamingTurn && state.view === "thread" && state.activeThreadId) {
      const behavior = options?.midTurnBehavior ?? state.settings.followUpBehavior ?? "queue";
      const activeId = state.activeThreadId;
      if (behavior === "interrupt") {
        setState("composerDraft", "");
        setState("quotedReply", null);
        clearComposerAttachments();
        clearImageAnnotations();
        await interruptAndSendPrompt(activeId, promptText);
        return;
      }
      enqueueQueuedPrompt(activeId, promptText);
      setState("composerDraft", "");
      setState("quotedReply", null);
      clearComposerAttachments();
      clearImageAnnotations();
      return;
    }

    const savedAttachments = [...pendingAttachments];
    const savedAnnotations = [...pendingAnnotations];
    setState("composerDraft", "");
    setState("quotedReply", null);
    setState("diffComments", []);
    clearComposerAttachments(false);
    clearImageAnnotations(false);

    if (state.view === "new-thread" || !state.activeThreadId) {
      const targetDir = state.newThreadDirectory.trim();
      let optimisticId = "";
      try {
        const title = promptText.slice(0, 64);
        const created = await createThread({
          title,
          lastProfileId: state.selectedProfileId,
          lastModel: state.selectedModel || undefined,
          lastEffort: state.selectedEffort,
          ...(targetDir
            ? {
                workingDirectory: targetDir,
                ...(state.newThreadWorkspaceMode === "auto-worktree"
                  ? { workspaceMode: "auto-worktree" as const }
                  : {}),
              }
            : state.health?.defaultScratchDirectory
              ? { workingDirectory: state.health.defaultScratchDirectory }
              : {}),
        });
        recordRecentSelection({
          profileId: state.selectedProfileId,
          model: state.selectedModel,
          effort: state.selectedEffort,
        });
        setState("newThreadWorkspaceMode", "default");
        await refreshThreads();
        await openThread(created.thread.id);
        optimisticId = `optimistic-user-${Date.now()}`;
        setState("nodes", (previous) => [
          ...previous,
          {
            id: optimisticId,
            threadId: created.thread.id,
            branchId: created.thread.activeBranchId,
            parentId: previous[previous.length - 1]?.id ?? null,
            kind: "user_message",
            profileId: state.selectedProfileId,
            model: state.selectedModel || null,
            createdAt: new Date().toISOString(),
            searchText: promptText,
            payload: { text: promptText },
          },
        ]);
        setState(
          produce((draft) => {
            draft.runningThreadIds[created.thread.id] = true;
            delete draft.threadStatusById[created.thread.id];
          }),
        );
        setState("streamingTurn", {
          threadId: created.thread.id,
          branchId: created.thread.activeBranchId,
          turnId: "pending",
          profileId: state.selectedProfileId,
          model: state.selectedModel,
          effort: state.selectedEffort,
          promptText,
          startedAtMs: Date.now(),
          text: "",
          reasoning: "",
          tools: [],
          subagents: [],
          compactedCount: 0,
        });
        await startTurn(created.thread.id, {
          profileId: state.selectedProfileId,
          prompt: promptText,
          model: state.selectedModel || undefined,
          reasoningEffort: state.selectedEffort,
          mode: state.selectedMode,
          branchId: created.thread.activeBranchId,
        });
        const nodeResponse = await fetchThreadNodes(
          created.thread.id,
          created.thread.activeBranchId,
        );
        setState("nodes", nodeResponse.nodes);
      } catch (error) {
        if (optimisticId) {
          setState("nodes", (previous) => previous.filter((entry) => entry.id !== optimisticId));
        }
        if (state.activeThreadId) {
          const failedThreadId = state.activeThreadId;
          setState(
            produce((draft) => {
              delete draft.runningThreadIds[failedThreadId];
              draft.threadStatusById[failedThreadId] = "error";
            }),
          );
        }
        setState("streamingTurn", null);
        setState("composerDraft", rawDraftText);
        if (pendingQuote) {
          setState("quotedReply", pendingQuote);
        }
        if (savedAttachments.length > 0) {
          setState("composerAttachments", savedAttachments);
        }
        if (savedAnnotations.length > 0) {
          setState("composerAnnotations", savedAnnotations);
        }
        showToast(error instanceof Error ? error.message : "Failed to start thread");
      }
      return;
    }

    const threadId = state.activeThreadId;
    const retryFromUserNodeId = options?.retryFromUserNodeId;
    const isHiddenUserPrompt = Boolean(options?.hiddenUserPrompt);
    const previousNodesSnapshot = retryFromUserNodeId ? [...state.nodes] : null;
    const optimisticId =
      retryFromUserNodeId || isHiddenUserPrompt ? "" : `optimistic-user-${Date.now()}`;
    if (retryFromUserNodeId) {
      const anchorIndex = state.nodes.findIndex((entry) => entry.id === retryFromUserNodeId);
      if (anchorIndex >= 0) {
        setState("nodes", state.nodes.slice(0, anchorIndex + 1));
      }
    } else if (!isHiddenUserPrompt) {
      setState("nodes", (previous) => [
        ...previous,
        {
          id: optimisticId,
          threadId,
          branchId: state.activeBranchId ?? "",
          parentId: previous[previous.length - 1]?.id ?? null,
          kind: "user_message",
          profileId: state.selectedProfileId,
          model: state.selectedModel || null,
          createdAt: new Date().toISOString(),
          searchText: promptText,
          payload: { text: promptText },
        },
      ]);
    }
    setState(
      produce((draft) => {
        draft.runningThreadIds[threadId] = true;
        delete draft.threadStatusById[threadId];
      }),
    );
    setState("streamingTurn", {
      threadId,
      branchId: state.activeBranchId ?? "",
      turnId: "pending",
      profileId: state.selectedProfileId,
      model: state.selectedModel,
      effort: state.selectedEffort,
      promptText,
      startedAtMs: Date.now(),
      text: "",
      reasoning: "",
      tools: [],
      subagents: [],
      compactedCount: 0,
    });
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
      const startPayload = {
        profileId: state.selectedProfileId,
        prompt: promptText,
        model: state.selectedModel || undefined,
        reasoningEffort: state.selectedEffort,
        mode: state.selectedMode,
        branchId: state.activeBranchId ?? undefined,
        ...(retryFromUserNodeId ? { retryFromUserNodeId } : {}),
        ...(isHiddenUserPrompt ? { hiddenUserPrompt: true } : {}),
        smartMode: state.settings.smartModeEnabled,
        backupProfileId: state.settings.escalationProfileId, backupModel: state.settings.escalationModel,
        crossCheck: state.settings.crossCheckEnabled,
        checkerProfileId: state.settings.criticProfileId, checkerModel: state.settings.criticModel,
      };
      const maxConflictAttempts = options?.retryOnConflict ? 6 : 0;
      for (let attempt = 0; ; attempt += 1) {
        try {
          await startTurn(threadId, startPayload);
          break;
        } catch (startError) {
          if (
            startError instanceof ApiError &&
            startError.status === 409 &&
            attempt < maxConflictAttempts
          ) {
            await new Promise((resolve) => setTimeout(resolve, 120));
            continue;
          }
          throw startError;
        }
      }
      removeFirstMatchingQueuedPrompt(threadId, promptText);
      const nodeResponse = await fetchThreadNodes(threadId, state.activeBranchId ?? undefined);
      setState("nodes", nodeResponse.nodes);
    } catch (error) {
      if (previousNodesSnapshot) {
        setState("nodes", previousNodesSnapshot);
      } else if (optimisticId) {
        setState("nodes", (previous) => previous.filter((entry) => entry.id !== optimisticId));
      }
      if (error instanceof ApiError && error.status === 409) {
        if (state.streamingTurn?.threadId === threadId && state.streamingTurn.turnId === "pending") {
          setState("streamingTurn", null);
        }
        if (options?.retryOnConflict) {
          showToast("Previous turn is still stopping. Try again in a moment.");
          return;
        }
        const existingQueue = state.queuedPromptsByThread[threadId] ?? [];
        const lastQueued = existingQueue[existingQueue.length - 1];
        if (!lastQueued || lastQueued.text.trim() !== promptText.trim()) {
          enqueueQueuedPrompt(threadId, promptText);
        }
        return;
      }
      setState(
        produce((draft) => {
          delete draft.runningThreadIds[threadId];
          draft.threadStatusById[threadId] = "error";
        }),
      );
      setState("streamingTurn", null);
      if (!isHiddenUserPrompt) {
        setState("composerDraft", rawDraftText);
      }
      if (pendingQuote) {
        setState("quotedReply", pendingQuote);
      }
      if (savedAttachments.length > 0) {
        setState("composerAttachments", savedAttachments);
      }
      if (savedAnnotations.length > 0) {
        setState("composerAnnotations", savedAnnotations);
      }
      showToast(error instanceof Error ? error.message : "Failed to send prompt");
    } finally {
      localSubmittingThreadIds.delete(threadId);
    }
  };

  const stopThreadTurn = async (threadId: string): Promise<void> => {
    try {
      await cancelTurn(threadId);
    } catch {
      // Continue clearing local running indicator cleanly.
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
    showToast("Turn stopped");
  };

  const stopActiveTurn = async (): Promise<void> => {
    const threadId = state.activeThreadId;
    if (!threadId) {
      return;
    }
    try {
      await cancelTurn(threadId);
      setState("pendingApprovals", (previous) =>
        previous.filter((entry) => entry.threadId !== threadId),
      );
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to cancel");
    }
  };

  const restartActiveTurnWithSelection = async (): Promise<void> => {
    const activeStream = state.streamingTurn;
    const threadId = state.activeThreadId;
    if (!activeStream || !threadId || activeStream.threadId !== threadId) {
      return;
    }
    const lastUserNode = [...state.nodes].reverse().find((node) => node.kind === "user_message");
    const fallbackPrompt =
      typeof lastUserNode?.payload["text"] === "string" ? lastUserNode.payload["text"] : "";
    const promptToRestart = (activeStream.promptText ?? fallbackPrompt).trim();
    setState("modelPopoverOpen", false);
    try {
      await cancelTurn(threadId, { reason: "redirect" });
    } catch {
      // Proceed cleanly even if the turn already finished.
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
    let canonicalNodes = state.nodes;
    try {
      const refreshed = await fetchThreadNodes(threadId, state.activeBranchId ?? undefined);
      canonicalNodes = refreshed.nodes;
      if (state.activeThreadId === threadId) {
        setState("nodes", refreshed.nodes);
      }
    } catch {
      // Fall back to cached nodes if refresh fails.
    }
    const canonicalLastUser = [...canonicalNodes]
      .reverse()
      .find((node) => node.kind === "user_message");
    const retryNodeId =
      canonicalLastUser && !canonicalLastUser.id.startsWith("optimistic-")
        ? canonicalLastUser.id
        : undefined;
    const canonicalPrompt =
      typeof canonicalLastUser?.payload["text"] === "string"
        ? canonicalLastUser.payload["text"].trim()
        : "";
    const resolvedPrompt = promptToRestart || canonicalPrompt;
    if (resolvedPrompt.length > 0 && state.activeThreadId === threadId) {
      await submitPrompt(resolvedPrompt, {
        ...(retryNodeId ? { retryFromUserNodeId: retryNodeId } : {}),
        retryOnConflict: true,
      });
    }
  };

  const decideApproval = async (
    approvalId: string,
    action: ApprovalDecisionAction,
  ): Promise<void> => {
    try {
      await resolveApproval(approvalId, action);
      setState("pendingApprovals", (previous) =>
        previous.filter((entry) => entry.approvalId !== approvalId),
      );
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to resolve approval");
    }
  };

  const getActivePromptSuggestion = (threadId: string | null): string | null => {
    if (!threadId || !state.settings.promptSuggestionsEnabled) {
      return null;
    }
    const record = state.promptSuggestionsByThread[threadId];
    if (!record || !record.text) {
      return null;
    }
    const dismissKey = `${threadId}\0${record.turnId ?? record.text}`;
    if (state.dismissedPromptSuggestionKeys[dismissKey]) {
      return null;
    }
    return record.text;
  };

  const dismissPromptSuggestion = (threadId: string | null): void => {
    if (!threadId) {
      return;
    }
    const record = state.promptSuggestionsByThread[threadId];
    if (!record) {
      return;
    }
    const dismissKey = `${threadId}\0${record.turnId ?? record.text}`;
    setState(
      produce((draft) => {
        draft.dismissedPromptSuggestionKeys[dismissKey] = true;
      }),
    );
  };

  return {
    appendComposerDraft,
    handleCompactThread,
    submitPrompt,
    stopThreadTurn,
    stopActiveTurn,
    restartActiveTurnWithSelection,
    decideApproval,
    getActivePromptSuggestion,
    dismissPromptSuggestion,
  };
}
