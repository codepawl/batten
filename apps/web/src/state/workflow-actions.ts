import { produce } from "solid-js/store";
import {
  answerNativeQuestion,
  cancelThreadGoal,
  cancelThreadSwarm,
  commitThreadGit,
  discardWorktree,
  fetchGitShipStatus,
  fetchThreadNodes,
  mergeWorktree,
  pauseThreadGoal as pauseThreadGoalApi,
  pushThreadGitPr,
  resumeThreadGoal as resumeThreadGoalApi,
  revertThreadDiffHunk,
  runCritic,
  runThreadGoal,
  runThreadSwarm,
  runVerify,
  timeTravelRedo,
  timeTravelUndo,
  undoChanges,
} from "../lib/api";
import { formatReviewCommentRef } from "../lib/review-comments";
import {
  buildConciseSummaryChipText,
  normalizePendingNativeQuestion,
} from "../lib/widget-state";
import type {
  ConfirmModalState,
  DiffCommentItem,
  PendingNativeQuestion,
  QuotedReplyState,
  SubmittedQuestionRecord,
  SwarmPreset,
} from "../lib/types";
import { basenameOfPath } from "./dom-preferences";
import type { BattenState, ShowToastFn, StoreSetState } from "./types";

export interface WorkflowActionsDeps {
  state: BattenState;
  setState: StoreSetState;
  showToast: ShowToastFn;
  refreshDiff: (threadId: string) => Promise<void>;
  refreshThreads: () => Promise<void>;
  refreshActivity: () => Promise<void>;
  requestConfirmation: (modal: ConfirmModalState) => void;
  recordSubmittedQuestion: (
    record: SubmittedQuestionRecord,
    options?: { persist?: boolean },
  ) => void;
}

export function createWorkflowActionsSlice(deps: WorkflowActionsDeps) {
  const {
    state,
    setState,
    showToast,
    refreshDiff,
    refreshThreads,
    refreshActivity,
    requestConfirmation,
    recordSubmittedQuestion,
  } = deps;

  const addDiffComment = (item: Omit<DiffCommentItem, "id">): void => {
    const id = `dc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setState("diffComments", (previous) => [...previous, { ...item, id }]);
    showToast(`Added comment on ${formatReviewCommentRef(item, { basename: true })}`);
  };

  const removeDiffComment = (commentId: string): void => {
    setState("diffComments", (previous) => previous.filter((entry) => entry.id !== commentId));
  };

  const addQuotedSnippet = (snippet: Omit<QuotedReplyState, "id">): void => {
    const id = `qs-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const isDuplicate = state.quotedSnippets.some(
      (entry) =>
        entry.filePath === snippet.filePath &&
        entry.lineStart === snippet.lineStart &&
        entry.lineEnd === snippet.lineEnd &&
        entry.rawText === snippet.rawText,
    );
    if (!isDuplicate) {
      setState("quotedSnippets", (previous) => [...previous, { ...snippet, id }]);
    }
    showToast(`Quoted ${snippet.sourceLabel || "selection"}`);
    queueMicrotask(() => {
      const editor = document.querySelector<HTMLElement>(
        '[contenteditable][role="textbox"]',
      );
      if (!editor) {
        return;
      }
      editor.focus();
      const selection = window.getSelection();
      if (!selection) {
        return;
      }
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      selection.removeAllRanges();
      selection.addRange(range);
    });
  };

  const removeQuotedSnippet = (snippetId: string): void => {
    setState("quotedSnippets", (previous) => previous.filter((entry) => entry.id !== snippetId));
  };

  const refreshGitShipStatus = async (threadId: string): Promise<void> => {
    try {
      const status = await fetchGitShipStatus(threadId);
      if (state.activeThreadId === threadId) {
        setState("gitShipStatus", status);
      }
    } catch {
      // Ignore transient status fetch failures.
    }
  };

  const handleRevertDiffHunk = async (
    threadId: string,
    filePath: string,
    hunkPatch: string,
  ): Promise<void> => {
    try {
      await revertThreadDiffHunk(threadId, filePath, hunkPatch);
      showToast("Reverted hunk");
      await refreshDiff(threadId);
      void refreshGitShipStatus(threadId);
    } catch (revertError) {
      showToast(revertError instanceof Error ? revertError.message : "Failed to revert hunk");
    }
  };

  const confirmRevertDiffHunk = (
    threadId: string,
    filePath: string,
    rawHunkPatch: string,
  ): void => {
    requestConfirmation({
      title: "Revert hunk?",
      description: `Restore this diff hunk in "${filePath}" to its previous state. This overwrites the current lines on disk.`,
      confirmLabel: "Revert hunk",
      tone: "danger",
      onConfirm: () => handleRevertDiffHunk(threadId, filePath, rawHunkPatch),
    });
  };

  const handleGitCommit = async (threadId: string, message: string): Promise<boolean> => {
    try {
      const result = await commitThreadGit(threadId, { message });
      showToast(`Committed ${result.sha ?? ""} on ${result.branch ?? "branch"}`.trim());
      await refreshDiff(threadId);
      void refreshGitShipStatus(threadId);
      return true;
    } catch (commitError) {
      showToast(commitError instanceof Error ? commitError.message : "Commit failed");
      return false;
    }
  };

  const handleGitPushPr = async (
    threadId: string,
    input: { title?: string; body?: string; draft?: boolean; createPr?: boolean },
  ): Promise<void> => {
    try {
      const result = await pushThreadGitPr(threadId, input);
      if (result.prUrl) {
        showToast(`PR created: ${result.prUrl}`);
        void navigator.clipboard?.writeText(result.prUrl);
      } else if (result.error) {
        showToast(result.error);
      } else {
        showToast(`Pushed ${result.branch ?? "branch"}`);
      }
      void refreshGitShipStatus(threadId);
    } catch (pushError) {
      showToast(pushError instanceof Error ? pushError.message : "Push failed");
    }
  };

  const handleTimeTravelUndo = async (
    threadId: string,
    targetUserNodeId?: string,
  ): Promise<void> => {
    try {
      const result = await timeTravelUndo(threadId, targetUserNodeId);
      setState("nodes", result.nodes);
      setState("composerDraft", result.promptText);
      showToast(
        result.filesRestored
          ? "Undid turn and restored files to composer"
          : "Undid turn and restored prompt to composer",
      );
      await refreshDiff(threadId);
      void refreshGitShipStatus(threadId);
    } catch (undoError) {
      showToast(undoError instanceof Error ? undoError.message : "Nothing to undo");
    }
  };

  const handleTimeTravelRedo = async (threadId: string): Promise<void> => {
    try {
      const result = await timeTravelRedo(threadId);
      setState("nodes", result.nodes);
      showToast(result.filesRestored ? "Redid turn and restored files" : "Redid turn");
      await refreshDiff(threadId);
      void refreshGitShipStatus(threadId);
    } catch (redoError) {
      showToast(redoError instanceof Error ? redoError.message : "Nothing to redo");
    }
  };

  const startGoal = async (
    threadId: string,
    goalText: string,
    options?: {
      maxRounds?: number;
      maxBudgetUsd?: number;
      maxDurationMinutes?: number;
      replayFork?: boolean;
    },
  ): Promise<void> => {
    setState("goalRunning", true);
    try {
      await runThreadGoal(threadId, {
        goal: goalText,
        maxRounds: options?.maxRounds ?? 3,
        maxBudgetUsd: options?.maxBudgetUsd,
        maxDurationMinutes: options?.maxDurationMinutes,
        replayFork: options?.replayFork,
        profileId: state.selectedProfileId || undefined,
        model: state.selectedModel || undefined,
        reasoningEffort: state.selectedEffort,
      });
      showToast(
        options?.replayFork
          ? "Started replay-fork /goal (2 branches)"
          : "Started verified /goal loop",
      );
    } catch (goalError) {
      setState("goalRunning", false);
      showToast(goalError instanceof Error ? goalError.message : "Failed to start /goal");
    }
  };

  const stopGoal = async (threadId: string): Promise<void> => {
    try {
      await cancelThreadGoal(threadId);
      setState("goalRunning", false);
      showToast("Stopping /goal...");
    } catch (stopError) {
      showToast(stopError instanceof Error ? stopError.message : "Failed to stop /goal");
    }
  };

  const pauseThreadGoal = async (threadId: string): Promise<void> => {
    try {
      await pauseThreadGoalApi(threadId);
      showToast("Pausing /goal after current round...");
      await refreshActivity();
    } catch (pauseError) {
      showToast(pauseError instanceof Error ? pauseError.message : "Failed to pause /goal");
    }
  };

  const resumeThreadGoal = async (threadId: string): Promise<void> => {
    try {
      await resumeThreadGoalApi(threadId);
      if (state.activeThreadId === threadId) {
        setState("goalRunning", true);
      }
      showToast("Resuming /goal...");
      await refreshActivity();
    } catch (resumeError) {
      showToast(resumeError instanceof Error ? resumeError.message : "Failed to resume /goal");
    }
  };

  const startSwarm = async (
    threadId: string,
    goalText: string,
    options?: {
      preset?: SwarmPreset;
      maxParallelWorkers?: number;
      plannerProviderId?: string;
      plannerModel?: string;
      workerProviderId?: string;
      workerModel?: string;
      verifierProviderId?: string;
      verifierModel?: string;
    },
  ): Promise<void> => {
    const defaultPreset: SwarmPreset =
      state.settings.experienceProfile === "guided"
        ? "guided_auto"
        : state.settings.experienceProfile === "pro"
          ? "pro_custom"
          : "builder_balanced";
    try {
      const response = await runThreadSwarm(threadId, {
        goal: goalText,
        preset: options?.preset ?? defaultPreset,
        maxParallelWorkers: options?.maxParallelWorkers,
        plannerProviderId: options?.plannerProviderId,
        plannerModel: options?.plannerModel,
        workerProviderId: options?.workerProviderId,
        workerModel: options?.workerModel,
        verifierProviderId: options?.verifierProviderId,
        verifierModel: options?.verifierModel,
      });
      setState(
        produce((draft) => {
          const existing = draft.swarmsByThread[threadId] ?? [];
          draft.swarmsByThread[threadId] = [
            response.swarm,
            ...existing.filter((entry) => entry.id !== response.swarm.id),
          ].slice(0, 10);
        }),
      );
      showToast(
        state.settings.experienceProfile === "guided"
          ? "Started deep check and build"
          : "Started cross-vendor swarm",
      );
    } catch (swarmError) {
      showToast(swarmError instanceof Error ? swarmError.message : "Failed to start /swarm");
    }
  };

  const stopSwarm = async (threadId: string, swarmId: string): Promise<void> => {
    try {
      await cancelThreadSwarm(threadId, swarmId);
      showToast("Stopping swarm...");
    } catch (stopError) {
      showToast(stopError instanceof Error ? stopError.message : "Failed to stop swarm");
    }
  };

  const submitNativeQuestionAnswer = async (
    question: PendingNativeQuestion,
    answer: string,
    metadata?: {
      selections?: SubmittedQuestionRecord["selections"];
      questions?: SubmittedQuestionRecord["questions"];
      summaryChipText?: string;
      status?: "submitted" | "skipped";
      modelAnswer?: string;
    },
  ): Promise<void> => {
    setState("pendingNativeQuestion", null);
    const trimmedAnswer = answer.trim();
    const resolvedStatus: "submitted" | "skipped" =
      metadata?.status ?? (trimmedAnswer.length > 0 ? "submitted" : "skipped");
    recordSubmittedQuestion(
      {
        id: question.questionId,
        threadId: question.threadId,
        branchId: question.branchId || state.activeBranchId || "main",
        questions: metadata?.questions ?? normalizePendingNativeQuestion(question),
        selections: metadata?.selections ?? {},
        formattedAnswer: answer,
        summaryChipText:
          metadata?.summaryChipText ?? buildConciseSummaryChipText(answer, resolvedStatus),
        status: resolvedStatus,
        submittedAt: new Date().toISOString(),
      },
      { persist: true },
    );
    try {
      await answerNativeQuestion(
        question.threadId,
        question.questionId,
        metadata?.modelAnswer ?? answer,
      );
    } catch (answerError) {
      showToast(answerError instanceof Error ? answerError.message : "Failed to submit answer");
    }
  };

  const triggerVerify = async (threadId: string): Promise<void> => {
    setState("verifyRunning", true);
    try {
      const verifyResponse = await runVerify(threadId);
      const report = verifyResponse.report;
      setState("latestVerify", report);
      if (report.results.length > 0 && state.activeThreadId === threadId) {
        const nodeResponse = await fetchThreadNodes(threadId, state.activeBranchId ?? undefined);
        if (state.activeThreadId === threadId) {
          setState("nodes", nodeResponse.nodes);
        }
      }
      const lookingAtDiff = state.inspectorOpen && state.inspectorTab === "diff";
      if (!lookingAtDiff) {
        if (report.results.length === 0) {
          showToast("No runnable checks detected");
        } else {
          showToast(report.passed ? "Checks passed" : "Checks failed");
        }
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Verify failed");
    } finally {
      setState("verifyRunning", false);
    }
  };

  const triggerCritic = async (threadId: string): Promise<void> => {
    setState("criticRunning", true);
    try {
      const criticResponse = await runCritic(threadId);
      setState("latestCritic", criticResponse.review);
      const lookingAtDiff = state.inspectorOpen && state.inspectorTab === "diff";
      if (!lookingAtDiff) {
        const verdict: string =
          criticResponse.review.verdict ?? criticResponse.review.status ?? "error";
        if (verdict === "skipped") {
          showToast("No changes to review");
        } else if (verdict === "clean") {
          showToast("Review: clean");
        } else if (verdict === "bug" || verdict === "bugs_found") {
          showToast("Review: issues found");
        } else {
          showToast("Review failed");
        }
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Code review failed");
    } finally {
      setState("criticRunning", false);
    }
  };

  const undoThreadOrFile = async (threadId: string, filePath?: string): Promise<void> => {
    try {
      await undoChanges(threadId, filePath);
      await refreshDiff(threadId);
      showToast(filePath ? `Reverted ${basenameOfPath(filePath)}` : "Restored snapshot");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Undo failed");
    }
  };

  const handleMergeWorktree = async (threadId: string): Promise<void> => {
    try {
      const mergeResponse = await mergeWorktree(threadId);
      showToast(mergeResponse.message);
      await refreshDiff(threadId);
      await refreshThreads();
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Merge failed");
    }
  };

  const handleDiscardWorktree = async (threadId: string): Promise<void> => {
    try {
      await discardWorktree(threadId);
      showToast("Worktree discarded");
      await refreshDiff(threadId);
      await refreshThreads();
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Discard failed");
    }
  };

  return {
    addDiffComment,
    removeDiffComment,
    addQuotedSnippet,
    removeQuotedSnippet,
    refreshGitShipStatus,
    handleRevertDiffHunk,
    confirmRevertDiffHunk,
    handleGitCommit,
    handleGitPushPr,
    handleTimeTravelUndo,
    handleTimeTravelRedo,
    startGoal,
    stopGoal,
    pauseThreadGoal,
    resumeThreadGoal,
    startSwarm,
    stopSwarm,
    submitNativeQuestionAnswer,
    triggerVerify,
    triggerCritic,
    undoThreadOrFile,
    handleMergeWorktree,
    handleDiscardWorktree,
  };
}
