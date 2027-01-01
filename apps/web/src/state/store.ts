import { createRoot } from "solid-js";
import { createStore } from "solid-js/store";
import type { ToastAction } from "../lib/types";
import { createActivityDataSlice } from "./activity-data";
import { createAuditActionsSlice } from "./audit-actions";
import { createBootstrapSlice } from "./bootstrap";
import { createComposerMediaSlice } from "./composer-media";
import { createInitialState } from "./initial-state";
import { createInspectorFileViewsSlice } from "./inspector-file-views";
import { createInspectorTabsSlice } from "./inspector-tabs";
import { createModelSelectionSlice } from "./model-selection";
import { createNavigationSlice } from "./navigation";
import { createProjectsSlice } from "./projects";
import { createPromptQueueSlice } from "./prompt-queue";
import { createFolderModalsSlice } from "./folder-modals";
import { createSettingsActionsSlice } from "./settings-actions";
import { createSlashCommandHandler } from "./slash-commands";
import { createThreadCacheSlice } from "./thread-cache";
import { createThreadMovesSlice } from "./thread-moves";
import { createTurnActionsSlice } from "./turn-actions";
import type { BattenState } from "./types";
import { createWidgetSyncSlice } from "./widget-sync";
import { createWorkflowActionsSlice } from "./workflow-actions";
import { createWsEventsSlice } from "./ws-events";

export type { BattenState } from "./types";
export {
  applyChatWidthPreference,
  applyFontSizePreference,
  applyThemePreference,
  basenameOfPath,
  normalizePathForCompare,
  suppressTransitionsDuringThemeSwitch,
} from "./dom-preferences";

function createBattenStore() {
  const [state, setState] = createStore<BattenState>(createInitialState());
  const localSubmittingThreadIds = new Set<string>();
  let toastTimer: ReturnType<typeof setTimeout> | null = null;

  const showToast = (
    message: string,
    options?: { action?: ToastAction; durationMs?: number },
  ): void => {
    setState("toast", message);
    setState("toastAction", options?.action ?? null);
    if (toastTimer) {
      clearTimeout(toastTimer);
    }
    const timeoutMs = options?.durationMs ?? (options?.action ? 5000 : 3200);
    toastTimer = setTimeout(() => {
      setState("toast", null);
      setState("toastAction", null);
    }, timeoutMs);
  };

  const dismissToast = (): void => {
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    setState("toast", null);
    setState("toastAction", null);
  };

  const threadCache = createThreadCacheSlice({ state });
  const modelSelection = createModelSelectionSlice({ state, setState });

  const activity = createActivityDataSlice({
    state,
    setState,
    showToast,
    upsertCachedThread: threadCache.upsertCachedThread,
    pickDefaultProvider: modelSelection.pickDefaultProvider,
    triggerVerify: (threadId) => workflows.triggerVerify(threadId),
  });

  const inspectorTabs = createInspectorTabsSlice({
    state,
    setState,
    showToast,
    refreshDiff: activity.refreshDiff,
    refreshTraces: activity.refreshTraces,
    refreshThreadTasks: activity.refreshThreadTasks,
    refreshActivity: activity.refreshActivity,
    refreshBackgroundTasks: activity.refreshBackgroundTasks,
    openFileLink: (filePath, options) => fileViews.openFileLink(filePath, options),
  });

  const fileViews = createInspectorFileViewsSlice({
    state,
    setState,
    showToast,
    openInspectorTab: inspectorTabs.openInspectorTab,
    closeInspectorTab: inspectorTabs.closeInspectorTab,
    openSettings: (tab) => navigation.openSettings(tab),
    refreshDiff: activity.refreshDiff,
  });

  const widgetSync = createWidgetSyncSlice({
    state,
    setState,
    openInspectorTab: inspectorTabs.openInspectorTab,
  });

  const projects = createProjectsSlice({
    state,
    setState,
    showToast,
    refreshThreads: activity.refreshThreads,
    refreshSkills: activity.refreshSkills,
    openNewThread: (directory) => navigation.openNewThread(directory),
    openThread: (threadId, options) => navigation.openThread(threadId, options),
  });

  const auditActions = createAuditActionsSlice({
    state,
    setState,
    showToast,
    isScratchDirectory: projects.isScratchDirectory,
    openInspectorTab: inspectorTabs.openInspectorTab,
  });

  const navigation = createNavigationSlice({
    state,
    setState,
    showToast,
    readCachedThread: threadCache.readCachedThread,
    upsertCachedThread: threadCache.upsertCachedThread,
    getInflightThreadPrefetch: threadCache.getInflightThreadPrefetch,
    applySelectionLocally: modelSelection.applySelectionLocally,
    setPendingThreadModelRestoreId: modelSelection.setPendingThreadModelRestoreId,
    applyLastGlobalSelectionIfAvailable: modelSelection.applyLastGlobalSelectionIfAvailable,
    updateLocalThreadModelFields: modelSelection.updateLocalThreadModelFields,
    syncDerivedWidgetAndQuestionState: widgetSync.syncDerivedWidgetAndQuestionState,
    syncActiveTabState: inspectorTabs.syncActiveTabState,
    refreshActivity: activity.refreshActivity,
    refreshDiff: activity.refreshDiff,
    refreshAuditForThread: auditActions.refreshAuditForThread,
    refreshThreadTasks: activity.refreshThreadTasks,
    refreshTraces: activity.refreshTraces,
    refreshProviders: activity.refreshProviders,
    refreshMcp: activity.refreshMcp,
    refreshWebSearchStatus: activity.refreshWebSearchStatus,
    refreshUsage: activity.refreshUsage,
    isScratchDirectory: projects.isScratchDirectory,
    selectNewThreadProject: projects.selectNewThreadProject,
  });

  const composerMedia = createComposerMediaSlice({
    state,
    setState,
    showToast,
    closeAllPopovers: (except) => folderModals.closeAllPopovers(except),
  });

  const workflows = createWorkflowActionsSlice({
    state,
    setState,
    showToast,
    refreshDiff: activity.refreshDiff,
    refreshThreads: activity.refreshThreads,
    refreshActivity: activity.refreshActivity,
    requestConfirmation: (modal) => folderModals.requestConfirmation(modal),
    recordSubmittedQuestion: widgetSync.recordSubmittedQuestion,
  });

  const tryHandleSlashCommand = createSlashCommandHandler({
    state,
    setState,
    showToast,
    openNewThread: navigation.openNewThread,
    openSettings: navigation.openSettings,
    openInspectorTab: inspectorTabs.openInspectorTab,
    openSchedulePanel: activity.openSchedulePanel,
    handleTimeTravelUndo: workflows.handleTimeTravelUndo,
    handleTimeTravelRedo: workflows.handleTimeTravelRedo,
    handleCompactThread: (threadId) => turnActions.handleCompactThread(threadId),
    createThreadSchedule: activity.createThreadSchedule,
    startSwarm: workflows.startSwarm,
    startGoal: workflows.startGoal,
    triggerVerify: workflows.triggerVerify,
    triggerCritic: workflows.triggerCritic,
    startAudit: auditActions.startAudit,
    handleQuickFork: projects.handleQuickFork,
  });

  const threadMoves = createThreadMovesSlice({
    state,
    setState,
    showToast,
    isScratchDirectory: projects.isScratchDirectory,
    refreshThreads: activity.refreshThreads,
    requestConfirmation: (modal) => folderModals.requestConfirmation(modal),
    updateSettings: (patch) => settingsActions.updateSettings(patch),
  });

  const promptQueue = createPromptQueueSlice({
    state,
    setState,
    localSubmittingThreadIds,
    showToast,
    recordRecentSelection: modelSelection.recordRecentSelection,
    updateLocalThreadModelFields: modelSelection.updateLocalThreadModelFields,
    submitPrompt: (text, options) => turnActions.submitPrompt(text, options),
  });

  const turnActions = createTurnActionsSlice({
    state,
    setState,
    localSubmittingThreadIds,
    showToast,
    tryHandleSlashCommand,
    flushAllPendingThreadMoves: threadMoves.flushAllPendingThreadMoves,
    clearComposerAttachments: composerMedia.clearComposerAttachments,
    clearImageAnnotations: composerMedia.clearImageAnnotations,
    recordRecentSelection: modelSelection.recordRecentSelection,
    updateLocalThreadModelFields: modelSelection.updateLocalThreadModelFields,
    refreshThreads: activity.refreshThreads,
    openThread: navigation.openThread,
    enqueueQueuedPrompt: promptQueue.enqueueQueuedPrompt,
    removeFirstMatchingQueuedPrompt: promptQueue.removeFirstMatchingQueuedPrompt,
    interruptAndSendPrompt: promptQueue.interruptAndSendPrompt,
  });

  const settingsActions = createSettingsActionsSlice({
    state,
    setState,
    showToast,
    openThread: navigation.openThread,
    decideApproval: turnActions.decideApproval,
    submitPrompt: turnActions.submitPrompt,
    refreshProviders: activity.refreshProviders,
    openTerminalTab: inspectorTabs.openTerminalTab,
  });

  const folderModals = createFolderModalsSlice({
    state,
    setState,
    showToast,
    openNewThread: navigation.openNewThread,
    selectNewThreadProject: projects.selectNewThreadProject,
    refreshProjects: projects.refreshProjects,
    updateSettings: settingsActions.updateSettings,
    requestMoveThread: threadMoves.requestMoveThread,
    isScratchDirectory: projects.isScratchDirectory,
    handleThreadDelete: projects.handleThreadDelete,
    handleDeleteProvider: settingsActions.handleDeleteProvider,
    handleDiscardWorktree: workflows.handleDiscardWorktree,
    handleMergeWorktree: workflows.handleMergeWorktree,
    undoThreadOrFile: workflows.undoThreadOrFile,
    archiveProjectThreads: projects.archiveProjectThreads,
    resetAllKeybindings: settingsActions.resetAllKeybindings,
  });

  const wsEvents = createWsEventsSlice({
    state,
    setState,
    localSubmittingThreadIds,
    showToast,
    upsertCachedThread: threadCache.upsertCachedThread,
    refreshMcp: activity.refreshMcp,
    refreshWebSearchStatus: activity.refreshWebSearchStatus,
    refreshActivity: activity.refreshActivity,
    refreshThreads: activity.refreshThreads,
    refreshDiff: activity.refreshDiff,
    refreshThreadTasks: activity.refreshThreadTasks,
    refreshTraces: activity.refreshTraces,
    refreshUsage: activity.refreshUsage,
    syncDerivedWidgetAndQuestionState: widgetSync.syncDerivedWidgetAndQuestionState,
    escalateWidget: widgetSync.escalateWidget,
    extractLatestReports: navigation.extractLatestReports,
    drainQueuedPromptsForThread: promptQueue.drainQueuedPromptsForThread,
    reconcileQueuedPrompts: promptQueue.reconcileQueuedPrompts,
    dispatchSystemNotification: settingsActions.dispatchSystemNotification,
    handleAuditWsUpdated: auditActions.handleAuditWsUpdated,
    handleAuditFindingsWsUpdated: auditActions.handleAuditFindingsWsUpdated,
  });

  const bootstrap = createBootstrapSlice({
    state,
    setState,
    showToast,
    pickDefaultProvider: modelSelection.pickDefaultProvider,
    refreshActivity: activity.refreshActivity,
    refreshProjects: projects.refreshProjects,
    refreshSkills: activity.refreshSkills,
    refreshMcp: activity.refreshMcp,
    refreshWebSearchStatus: activity.refreshWebSearchStatus,
    refreshUsage: activity.refreshUsage,
    startSocket: wsEvents.startSocket,
    openThread: navigation.openThread,
    openSettings: navigation.openSettings,
    syncUrlForState: navigation.syncUrlForState,
  });

  return {
    state,
    setState,
    showToast,
    dismissToast,
    releaseTransientMemory: bootstrap.releaseTransientMemory,
    bootstrap: bootstrap.bootstrap,
    unlockWithToken: bootstrap.unlockWithToken,
    refreshProviders: activity.refreshProviders,
    refreshMcp: activity.refreshMcp,
    refreshUsage: activity.refreshUsage,
    refreshThreads: activity.refreshThreads,
    refreshProjects: projects.refreshProjects,
    refreshSkills: activity.refreshSkills,
    selectNewThreadProject: projects.selectNewThreadProject,
    addComposerFiles: composerMedia.addComposerFiles,
    removeComposerAttachment: composerMedia.removeComposerAttachment,
    clearComposerAttachments: composerMedia.clearComposerAttachments,
    openImageAnnotator: composerMedia.openImageAnnotator,
    closeImageAnnotator: composerMedia.closeImageAnnotator,
    addImageAnnotation: composerMedia.addImageAnnotation,
    updateImageAnnotationComment: composerMedia.updateImageAnnotationComment,
    removeImageAnnotation: composerMedia.removeImageAnnotation,
    clearImageAnnotations: composerMedia.clearImageAnnotations,
    isScratchDirectory: projects.isScratchDirectory,
    resolveThreadTitle: projects.resolveThreadTitle,
    applyExperienceProfile: settingsActions.applyExperienceProfile,
    refreshDiff: activity.refreshDiff,
    getActiveThreadAuditRuns: auditActions.getActiveThreadAuditRuns,
    getActiveAuditRun: auditActions.getActiveAuditRun,
    getActiveAuditFindings: auditActions.getActiveAuditFindings,
    refreshAuditForThread: auditActions.refreshAuditForThread,
    selectAuditRun: auditActions.selectAuditRun,
    startAudit: auditActions.startAudit,
    cancelAudit: auditActions.cancelAudit,
    toggleFindingSelected: auditActions.toggleFindingSelected,
    bulkSelectFindings: auditActions.bulkSelectFindings,
    handoffToSwarm: auditActions.handoffToSwarm,
    startWaveRemediation: auditActions.startWaveRemediation,
    prefetchThread: threadCache.prefetchThread,
    refreshTraces: activity.refreshTraces,
    setTraceScope: activity.setTraceScope,
    openSubagentInspector: inspectorTabs.openSubagentInspector,
    refreshThreadTasks: activity.refreshThreadTasks,
    addThreadTask: activity.addThreadTask,
    patchThreadTask: activity.patchThreadTask,
    removeThreadTask: activity.removeThreadTask,
    refreshBackgroundTasks: activity.refreshBackgroundTasks,
    refreshActivity: activity.refreshActivity,
    cancelSchedule: activity.cancelSchedule,
    togglePauseSchedule: activity.togglePauseSchedule,
    openSchedulePanel: activity.openSchedulePanel,
    createThreadSchedule: activity.createThreadSchedule,
    sendBackgroundTaskInput: activity.sendBackgroundTaskInput,
    loadBackgroundTaskLogs: activity.loadBackgroundTaskLogs,
    stopBackgroundTask: activity.stopBackgroundTask,
    appendComposerDraft: turnActions.appendComposerDraft,
    addDiffComment: workflows.addDiffComment,
    removeDiffComment: workflows.removeDiffComment,
    addQuotedSnippet: workflows.addQuotedSnippet,
    removeQuotedSnippet: workflows.removeQuotedSnippet,
    refreshGitShipStatus: workflows.refreshGitShipStatus,
    handleRevertDiffHunk: workflows.handleRevertDiffHunk,
    confirmRevertDiffHunk: workflows.confirmRevertDiffHunk,
    handleGitCommit: workflows.handleGitCommit,
    handleGitPushPr: workflows.handleGitPushPr,
    handleTimeTravelUndo: workflows.handleTimeTravelUndo,
    handleTimeTravelRedo: workflows.handleTimeTravelRedo,
    handleCompactThread: turnActions.handleCompactThread,
    startGoal: workflows.startGoal,
    stopGoal: workflows.stopGoal,
    startSwarm: workflows.startSwarm,
    stopSwarm: workflows.stopSwarm,
    pauseThreadGoal: workflows.pauseThreadGoal,
    resumeThreadGoal: workflows.resumeThreadGoal,
    submitNativeQuestionAnswer: workflows.submitNativeQuestionAnswer,
    openFileViewer: fileViews.openFileViewer,
    openFileLink: fileViews.openFileLink,
    saveFileView: fileViews.saveFileView,
    closeFileView: fileViews.closeFileView,
    triggerRevealFile: fileViews.triggerRevealFile,
    openFileContextMenu: fileViews.openFileContextMenu,
    openInspectorTab: inspectorTabs.openInspectorTab,
    openTerminalTab: inspectorTabs.openTerminalTab,
    toggleTerminalTab: inspectorTabs.toggleTerminalTab,
    openInspectorNewTab: inspectorTabs.openInspectorNewTab,
    selectInspectorTab: inspectorTabs.selectInspectorTab,
    toggleInspector: inspectorTabs.toggleInspector,
    closeInspectorTab: inspectorTabs.closeInspectorTab,
    closeOtherInspectorTabs: inspectorTabs.closeOtherInspectorTabs,
    closeInspectorTabsToRight: inspectorTabs.closeInspectorTabsToRight,
    togglePinInspectorTab: inspectorTabs.togglePinInspectorTab,
    moveInspectorTab: inspectorTabs.moveInspectorTab,
    reorderInspectorTab: inspectorTabs.reorderInspectorTab,
    reopenClosedInspectorTab: inspectorTabs.reopenClosedInspectorTab,
    resetInspectorTabs: inspectorTabs.resetInspectorTabs,
    reloadInspectorTab: inspectorTabs.reloadInspectorTab,
    openInspectorTabContextMenu: inspectorTabs.openInspectorTabContextMenu,
    openArtifactViewer: fileViews.openArtifactViewer,
    openProjectSettings: fileViews.openProjectSettings,
    saveDetectedVerifyConfig: activity.saveDetectedVerifyConfig,
    refreshConnectionStatus: bootstrap.refreshConnectionStatus,
    refreshWebSearchStatus: activity.refreshWebSearchStatus,
    resolvedDefaultProfileId: modelSelection.resolvedDefaultProfileId,
    openThread: navigation.openThread,
    openNewThread: navigation.openNewThread,
    selectSessionModel: modelSelection.selectSessionModel,
    selectSessionEffort: modelSelection.selectSessionEffort,
    openSettings: navigation.openSettings,
    closeSettings: navigation.closeSettings,
    handlePopState: navigation.handlePopState,
    navigateHistory: navigation.navigateHistory,
    submitPrompt: turnActions.submitPrompt,
    getQueuedPrompts: promptQueue.getQueuedPrompts,
    removeQueuedPrompt: promptQueue.removeQueuedPrompt,
    isInterruptingThread: promptQueue.isInterruptingThread,
    interruptAndSendPrompt: promptQueue.interruptAndSendPrompt,
    stopActiveTurn: turnActions.stopActiveTurn,
    restartActiveTurnWithSelection: turnActions.restartActiveTurnWithSelection,
    decideApproval: turnActions.decideApproval,
    triggerVerify: workflows.triggerVerify,
    triggerCritic: workflows.triggerCritic,
    undoThreadOrFile: workflows.undoThreadOrFile,
    handleMergeWorktree: workflows.handleMergeWorktree,
    handleDiscardWorktree: workflows.handleDiscardWorktree,
    updateSettings: settingsActions.updateSettings,
    adjustUiZoom: settingsActions.adjustUiZoom,
    reorderProjects: threadMoves.reorderProjects,
    reorderThreadsInGroup: threadMoves.reorderThreadsInGroup,
    moveThreadToGroup: threadMoves.moveThreadToGroup,
    requestMoveThread: threadMoves.requestMoveThread,
    toggleNotifications: settingsActions.toggleNotifications,
    sendTestDesktopNotification: settingsActions.sendTestDesktopNotification,
    handleDesktopNotificationResponse: settingsActions.handleDesktopNotificationResponse,
    toggleMcpServer: settingsActions.toggleMcpServer,
    updateKeybinding: settingsActions.updateKeybinding,
    resetAllKeybindings: settingsActions.resetAllKeybindings,
    addAlwaysAllowRule: settingsActions.addAlwaysAllowRule,
    updateAlwaysAllowRule: settingsActions.updateAlwaysAllowRule,
    compactStorage: settingsActions.compactStorage,
    exportAllData: settingsActions.exportAllData,
    openManualFolderModal: folderModals.openManualFolderModal,
    runCommandInTerminal: settingsActions.runCommandInTerminal,
    consumePendingTerminalCommand: settingsActions.consumePendingTerminalCommand,
    pickWorkspaceFolder: folderModals.pickWorkspaceFolder,
    pickFolderPath: folderModals.pickFolderPath,
    pickFolderPaths: folderModals.pickFolderPaths,
    createProject: folderModals.createProject,
    pickDefaultWorkspaceFolder: folderModals.pickDefaultWorkspaceFolder,
    setDefaultWorkspaceFolder: folderModals.setDefaultWorkspaceFolder,
    moveThreadToPickedFolder: folderModals.moveThreadToPickedFolder,
    triggerOpenFolderPath: folderModals.triggerOpenFolderPath,
    triggerOpenExternal: folderModals.triggerOpenExternal,
    handleToggleSidebar: settingsActions.handleToggleSidebar,
    setSidebarWidth: settingsActions.setSidebarWidth,
    setInspectorWidth: settingsActions.setInspectorWidth,
    reconcilePanelWidthsForViewport: settingsActions.reconcilePanelWidthsForViewport,
    resetSidebarWidth: settingsActions.resetSidebarWidth,
    resetInspectorWidth: settingsActions.resetInspectorWidth,
    handleQuickFork: projects.handleQuickFork,
    handleSwitchBranch: projects.handleSwitchBranch,
    handleThreadPatch: projects.handleThreadPatch,
    handleThreadDelete: projects.handleThreadDelete,
    togglePinProject: projects.togglePinProject,
    getThreadTurnBookmarks: projects.getThreadTurnBookmarks,
    toggleTurnBookmark: projects.toggleTurnBookmark,
    dismissQuestionNode: widgetSync.dismissQuestionNode,
    escalateWidget: widgetSync.escalateWidget,
    openWidgetInspector: widgetSync.openWidgetInspector,
    setActiveWidgetId: widgetSync.setActiveWidgetId,
    recordSubmittedQuestion: widgetSync.recordSubmittedQuestion,
    toggleThreadUnread: projects.toggleThreadUnread,
    stopThreadTurn: turnActions.stopThreadTurn,
    archiveProjectThreads: projects.archiveProjectThreads,
    handleDeleteProvider: settingsActions.handleDeleteProvider,
    requestConfirmation: folderModals.requestConfirmation,
    confirmDeleteThread: folderModals.confirmDeleteThread,
    confirmDeleteProvider: folderModals.confirmDeleteProvider,
    confirmDiscardWorktree: folderModals.confirmDiscardWorktree,
    confirmMergeWorktree: folderModals.confirmMergeWorktree,
    confirmUndoChanges: folderModals.confirmUndoChanges,
    confirmArchiveProject: folderModals.confirmArchiveProject,
    confirmResetAllKeybindings: folderModals.confirmResetAllKeybindings,
    closeAllPopovers: folderModals.closeAllPopovers,
    getActivePromptSuggestion: turnActions.getActivePromptSuggestion,
    dismissPromptSuggestion: turnActions.dismissPromptSuggestion,
  };
}

export const battenStore = createRoot(() => createBattenStore());
