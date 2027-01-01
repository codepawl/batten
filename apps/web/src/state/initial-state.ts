import { DEFAULT_INSPECTOR_TAB_IDS } from "../lib/inspector-tabs";
import { readStoredPanelWidth } from "../lib/panel-resize";
import { loadQueuedPromptsFromStorage } from "../lib/prompt-queue";
import { readCachedUsageReport } from "../lib/quota-indicator";
import { loadRecentModels } from "../lib/session-model";
import { DEFAULT_SETTINGS, readStoredPinnedInspectorTabs } from "./dom-preferences";
import type { BattenState } from "./types";

function readStringArrayFromStorage(key: string): string[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === "string")
      : [];
  } catch {
    return [];
  }
}

function readStringRecordArrayFromStorage(key: string): Record<string, string[]> {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, string[]> = {};
    for (const [entryKey, list] of Object.entries(parsed as Record<string, unknown>)) {
      if (Array.isArray(list)) {
        result[entryKey] = list.filter((entry): entry is string => typeof entry === "string");
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function createInitialState(): BattenState {
  return {
    booting: true,
    authRequired: false,
    authError: null,
    connectionState: "connected",
    reconnectSeconds: 0,
    view: "new-thread",
    settingsTab: "providers",
    sidebarOpen: (() => {
      try {
        if (typeof window !== "undefined" && window.innerWidth < 768) {
          return false;
        }
        return localStorage.getItem("batten-sidebar") !== "closed";
      } catch {
        return true;
      }
    })(),
    sidebarAutoCollapsed: false,
    sidebarWidth: readStoredPanelWidth("left"),
    sidebarWillCollapse: false,
    inspectorOpen: false,
    inspectorWidth: readStoredPanelWidth("right"),
    inspectorWillCollapse: false,
    inspectorTab: "diff",
    openInspectorTabIds: [...DEFAULT_INSPECTOR_TAB_IDS],
    activeInspectorTabId: "diff",
    pinnedInspectorTabIds: readStoredPinnedInspectorTabs(),
    dismissedInspectorTabIds: [],
    closedInspectorTabs: [],
    openFileViews: {},
    terminalOpen: false,
    navHistory: [{ view: "new-thread", threadId: null, settingsTab: "providers" }],
    navIndex: 0,
    threads: [],
    branchesByThread: {},
    activeThreadId: null,
    activeBranchId: null,
    nodes: [],
    streamingTurn: null,
    runningThreadIds: {},
    interruptingThreadIds: {},
    threadStatusById: {},
    queuedPromptsByThread: loadQueuedPromptsFromStorage(
      typeof sessionStorage !== "undefined" ? sessionStorage : null,
    ),
    pendingApprovals: [],
    liveDiff: null,
    gitShipStatus: null,
    diffComments: [],
    latestVerify: null,
    latestCritic: null,
    goalLedger: null,
    goalRunning: false,
    pendingNativeQuestion: null,
    verifyRunning: false,
    criticRunning: false,
    threadLoading: false,
    diffLoading: false,
    tracesLoading: false,
    traces: [],
    traceSummary: null,
    traceScope: "thread",
    updateAvailable: false,
    initialBuildId: null,
    activeSubagentId: null,
    threadTasks: [],
    tasksLoading: false,
    backgroundTasks: [],
    schedules: [],
    activeGoalsByThread: {},
    swarmsByThread: {},
    auditRunsByKey: {},
    activeAuditRunIdByKey: {},
    auditFindingsByRunId: {},
    auditLoading: false,
    auditActionPending: false,
    activeProjectInspection: null,
    promptSuggestionsByThread: {},
    dismissedPromptSuggestionKeys: {},
    maxConcurrentBackgroundTasks: 4,
    activityBarOpenToken: 0,
    activeFileView: null,
    fileViewLoading: false,
    activeArtifactView: null,
    settingsProjectDirectory: null,
    metrics: null,
    health: null,
    providers: null,
    mcpDrift: null,
    webSearchStatus: null,
    settingsScrollTarget: null,
    usageReport: readCachedUsageReport(),
    usageWindow: "7d",
    usageLoading: false,
    settings: DEFAULT_SETTINGS,
    pendingTerminalCommand: null,
    composerDraft: "",
    draggingThread: null,
    quotedReply: null,
    quotedSnippets: [],
    selectedProfileId: "",
    selectedModel: "",
    selectedEffort: "medium",
    selectedMode: "auto",
    recentModels: loadRecentModels(),
    newThreadDirectory: "",
    newThreadWorkspaceMode: "default",
    newThreadProjectInfo: null,
    knownProjects: [],
    installedSkills: [],
    composerAttachments: [],
    composerAnnotations: [],
    annotatorTarget: null,
    pinnedProjectKeys: readStringArrayFromStorage("batten-pinned-projects"),
    projectOrder: readStringArrayFromStorage("batten.sidebar.projectOrder"),
    threadOrderByGroup: readStringRecordArrayFromStorage("batten.sidebar.threadOrderByGroup"),
    bookmarkedTurnNodeIdsByThread: readStringRecordArrayFromStorage("batten-turn-bookmarks"),
    dismissedQuestionNodeIds: {},
    escalatedWidgetsByScope: {},
    activeWidgetIdByScope: {},
    submittedQuestionsByScope: {},
    cmdkOpen: false,
    recordingShortcut: false,
    modelPopoverOpen: false,
    quickAddOpen: false,
    moreMenuOpen: false,
    appMenuOpen: false,
    browserConnectorModalOpen: false,
    quickStartModalOpen: false,
    showAllSettingsTabs: false,
    createProjectModalOpen: false,
    renameModal: null,
    moveFolderModal: null,
    confirmModal: null,
    contextMenu: null,
    toast: null,
    toastAction: null,
  };
}
