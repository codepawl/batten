import {
  ChatWidgetPayloadSchema,
  clampEffortToSupported,
  resolveModelSupportedEfforts,
  type ExperienceProfile,
  type FollowUpBehavior,
  type ShortcutActionId,
} from "@batten/protocol";
import { createRoot, onCleanup } from "solid-js";
import { createStore, produce } from "solid-js/store";
import { playAgentSound } from "../lib/agent-sounds";
import { getExperienceProfileMeta } from "../lib/experience-profile";
import { releaseMarkdownWorkerCache } from "../lib/markdown-client";
import type { DraggedSessionPayload } from "../lib/session-dnd";
import {
  enqueueThreadPrompt,
  loadQueuedPromptsFromStorage,
  removeThreadQueuedPrompt,
  saveQueuedPromptsToStorage,
  takeCoalescedThreadPrompts,
  type QueuedPromptItem,
  type QueuedPromptsByThread,
} from "../lib/prompt-queue";
import {
  applyUiZoomPreference,
  clampUiZoom,
  formatUiZoomPercent,
  stepUiZoom,
} from "../lib/ui-zoom";
import {
  classifyThreadMove,
  reorderIdList,
  type DropInsertPosition,
} from "../lib/sidebar-list";
import { readCachedUsageReport, writeCachedUsageReport } from "../lib/quota-indicator";
import {
  loadLastGlobalModel,
  loadRecentModels,
  pushRecentModel,
  resolveThreadModelSelection,
  saveLastGlobalModel,
  saveRecentModels,
  type RecentModelEntry,
  type SessionModelChoice,
} from "../lib/session-model";
import {
  clampStoredPanelWidth,
  LEFT_PANEL,
  persistPanelWidth,
  readStoredPanelWidth,
  reconcileBothPanelWidths,
  RIGHT_PANEL,
} from "../lib/panel-resize";
import {
  parseGoalSlashCommand,
  parseLoopSlashCommand,
  parseSwarmSlashCommand,
} from "../lib/slash-parsers";
import {
  formatAnnotationsForPrompt,
  type AnnotatorTarget,
  type ComposerImageAnnotation,
  type ImageAnnotationRect,
} from "../lib/image-annotations";
import {
  addAlwaysAllowRule as addAlwaysAllowRuleApi,
  answerNativeQuestion,
  ApiError,
  cancelThreadGoal,
  cancelThreadSwarm,
  cancelTurn,
  pauseThreadGoal as pauseThreadGoalApi,
  resumeThreadGoal as resumeThreadGoalApi,
  commitThreadGit,
  compactStorage as compactStorageApi,
  compactThread,
  connectDaemonSocket,
  createAuthSession,
  createThread,
  deleteProvider,
  deleteThread,
  discardWorktree,
  fetchGitShipStatus,
  formatApiErrorMessage,
  pushThreadGitPr,
  revertThreadDiffHunk,
  runThreadGoal,
  runThreadSwarm,
  timeTravelRedo,
  timeTravelUndo,
  execTerminalCommand,
  extractAndExchangeHashToken,
  fetchApprovals,
  createThreadTask,
  deleteThreadTask,
  cancelScheduleApi,
  createScheduleApi,
  fetchActivity,
  sendBackgroundTaskInputApi,
  fetchBackgroundTaskLogs,
  fetchBackgroundTasks,
  pauseScheduleApi,
  resumeScheduleApi,
  fetchHealth,
  fetchLiveDiff,
  fetchMcpDrift,
  fetchMetrics,
  fetchPendingQuestions,
  fetchProjects,
  fetchProviders,
  fetchSettings,
  fetchSkills,
  fetchThreadNodes,
  fetchThreadPromptSuggestion,
  fetchThreads,
  fetchThreadSwarms,
  fetchThreadTasks,
  fetchTraces,
  fetchUsage,
  fetchWebSearchStatus,
  type WebSearchStatusResponse,
  forkThread,
  initVerifyConfig,
  inspectProject,
  killBackgroundTask,
  killTerminalCommand,
  mergeWorktree,
  openExternal,
  openFolder,
  patchSettings,
  patchThread,
  pickFolder,
  readLocalFile,
  resolveApproval,
  revealOrOpenFile,
  runCritic,
  runVerify,
  saveProvider,
  saveProviderSecret,
  stageAttachment,
  startTurn,
  switchBranch,
  undoChanges,
  updateAlwaysAllowRule as updateAlwaysAllowRuleApi,
  updateProjectConfig,
  updateThreadTask,
} from "../lib/api";
import {
  buildConciseSummaryChipText,
  buildWidgetScopeKey,
  extractStaticEscalatedWidgets,
  loadPersistedSubmittedQuestions,
  loadPersistedWidgetEscalations,
  markWidgetEscalatedOnce,
  normalizePendingNativeQuestion,
  persistSubmittedQuestion,
  persistWidgetEscalation,
  reconstructSubmittedQuestionsFromNodes,
} from "../lib/widget-state";
import { evaluateWidgetEscalation } from "../lib/widget-escalation";
import { sanitizeWidgetHtmlAndCss } from "../lib/widget-sanitizer";
import {
  buildFileTabId,
  closeOtherTabsFromList,
  closeTabFromList,
  closeTabsToRightFromList,
  DEFAULT_INSPECTOR_TAB_IDS,
  enforceMaxFileTabs,
  isFileTabId,
  MAX_OPEN_FILE_TABS,
  moveTabInOrder,
  reorderInspectorTabsByDrag,
  NEW_TAB_ID,
  openNewTabEntry,
  openOrReplaceNewTab,
  orderInspectorTabs,
  pushClosedTabHistory,
  reconcileCanonicalFileTab,
  tabKindFromId,
  type ClosedInspectorTab,
} from "../lib/inspector-tabs";
import {
  resolveProjectDisplayDirectory,
  type ActiveView,
  type AppSettings,
  type ApprovalDecisionAction,
  type ApprovalRequest,
  type ApprovalTelemetrySummary,
  type ArtifactView,
  type BackgroundTaskRecord,
  type BranchRecord,
  type ChatWidgetPayload,
  type ComposerAttachment,
  type ConfirmModalState,
  type ToastAction,
  type ConnectionState,
  type ContextMenuState,
  type CriticReviewResult,
  type DaemonMetrics,
  type DiffCommentItem,
  type EscalatedWidgetEntry,
  type ExecutionMode,
  type GitShipStatusResponse,
  type GoalLedgerState,
  type SwarmPreset,
  type SwarmRunRecord,
  type HealthResponse,
  type InspectorTab,
  type LiveDiffResponse,
  type McpDriftResponse,
  type PendingNativeQuestion,
  type PermissionRulesReport,
  type ProjectInspection,
  type ProjectListEntry,
  type ProviderCatalogResponse,
  type QuotedReplyState,
  type ReasoningEffort,
  type RuntimeProfile,
  type ScheduleRecord,
  type SessionNode,
  type SettingsTab,
  type SkillEntry,
  type StreamingTurnState,
  type SubmittedQuestionRecord,
  type TerminalLine,
  type ThemePreference,
  type ThreadRecord,
  type ThreadTask,
  type ThreadTaskStatus,
  type TraceEvent,
  type TurnReceiptView,
  type UsageReport,
  type UsageWindow,
  type WorkspaceFileView,
  type VerifyGateReport,
  type WidgetEscalationReason,
} from "../lib/types";

const MAX_TERMINAL_LINES = 2000;

interface NavEntry {
  view: ActiveView;
  threadId: string | null;
  settingsTab: SettingsTab;
}

export interface BattenState {
  booting: boolean;
  authRequired: boolean;
  authError: string | null;
  connectionState: ConnectionState;
  reconnectSeconds: number;
  view: ActiveView;
  settingsTab: SettingsTab;
  sidebarOpen: boolean;
  sidebarAutoCollapsed: boolean;
  sidebarWidth: number;
  sidebarWillCollapse: boolean;
  inspectorOpen: boolean;
  inspectorWidth: number;
  inspectorWillCollapse: boolean;
  inspectorTab: InspectorTab;
  openInspectorTabIds: string[];
  activeInspectorTabId: string;
  pinnedInspectorTabIds: string[];
  dismissedInspectorTabIds: string[];
  closedInspectorTabs: ClosedInspectorTab[];
  openFileViews: Record<string, WorkspaceFileView>;
  terminalOpen: boolean;
  navHistory: NavEntry[];
  navIndex: number;
  threads: ThreadRecord[];
  branchesByThread: Record<string, BranchRecord[]>;
  activeThreadId: string | null;
  activeBranchId: string | null;
  nodes: SessionNode[];
  streamingTurn: StreamingTurnState | null;
  runningThreadIds: Record<string, boolean>;
  interruptingThreadIds: Record<string, boolean>;
  threadStatusById: Record<string, "done" | "error">;
  queuedPromptsByThread: QueuedPromptsByThread;
  pendingApprovals: ApprovalRequest[];
  liveDiff: LiveDiffResponse | null;
  gitShipStatus: GitShipStatusResponse | null;
  diffComments: DiffCommentItem[];
  latestVerify: VerifyGateReport | null;
  latestCritic: CriticReviewResult | null;
  goalLedger: GoalLedgerState | null;
  goalRunning: boolean;
  pendingNativeQuestion: PendingNativeQuestion | null;
  verifyRunning: boolean;
  criticRunning: boolean;
  threadLoading: boolean;
  diffLoading: boolean;
  tracesLoading: boolean;
  traces: TraceEvent[];
  traceSummary: ApprovalTelemetrySummary | null;
  traceScope: "thread" | "all";
  updateAvailable: boolean;
  initialBuildId: string | null;
  activeSubagentId: string | null;
  threadTasks: ThreadTask[];
  tasksLoading: boolean;
  backgroundTasks: BackgroundTaskRecord[];
  schedules: ScheduleRecord[];
  activeGoalsByThread: Record<string, GoalLedgerState>;
  swarmsByThread: Record<string, SwarmRunRecord[]>;
  promptSuggestionsByThread: Record<
    string,
    { branchId: string; turnId: string | null; text: string } | null
  >;
  dismissedPromptSuggestionKeys: Record<string, boolean>;
  maxConcurrentBackgroundTasks: number;
  activityBarOpenToken: number;
  activeFileView: WorkspaceFileView | null;
  fileViewLoading: boolean;
  activeArtifactView: ArtifactView | null;
  settingsProjectDirectory: string | null;
  metrics: DaemonMetrics | null;
  health: HealthResponse | null;
  providers: ProviderCatalogResponse | null;
  mcpDrift: McpDriftResponse["report"] | null;
  webSearchStatus: WebSearchStatusResponse | null;
  settingsScrollTarget: string | null;
  usageReport: UsageReport | null;
  usageWindow: UsageWindow;
  usageLoading: boolean;
  settings: AppSettings;
  terminalLines: TerminalLine[];
  activeTerminalExecId: string | null;
  pendingTerminalCommand: {
    id: number;
    command: string;
    stageOnly: boolean;
    threadId: string | null;
  } | null;
  composerDraft: string;
  draggingThread: DraggedSessionPayload | null;
  quotedReply: QuotedReplyState | null;
  selectedProfileId: string;
  selectedModel: string;
  selectedEffort: ReasoningEffort;
  selectedMode: ExecutionMode;
  recentModels: RecentModelEntry[];
  newThreadDirectory: string;
  newThreadWorkspaceMode: "default" | "auto-worktree";
  newThreadProjectInfo: ProjectInspection | null;
  knownProjects: ProjectListEntry[];
  installedSkills: SkillEntry[];
  composerAttachments: ComposerAttachment[];
  composerAnnotations: ComposerImageAnnotation[];
  annotatorTarget: AnnotatorTarget | null;
  pinnedProjectKeys: string[];
  projectOrder: string[];
  threadOrderByGroup: Record<string, string[]>;
  bookmarkedTurnNodeIdsByThread: Record<string, string[]>;
  dismissedQuestionNodeIds: Record<string, boolean>;
  escalatedWidgetsByScope: Record<string, EscalatedWidgetEntry[]>;
  activeWidgetIdByScope: Record<string, string | null>;
  submittedQuestionsByScope: Record<string, Record<string, SubmittedQuestionRecord>>;
  cmdkOpen: boolean;
  recordingShortcut: boolean;
  modelPopoverOpen: boolean;
  quickAddOpen: boolean;
  moreMenuOpen: boolean;
  appMenuOpen: boolean;
  browserConnectorModalOpen: boolean;
  quickStartModalOpen: boolean;
  showAllSettingsTabs: boolean;
  createProjectModalOpen: boolean;
  renameModal: { threadId: string; currentTitle: string } | null;
  moveFolderModal: {
    mode?: "new-thread" | "move-thread";
    threadId?: string;
    currentDirectory: string;
  } | null;
  confirmModal: ConfirmModalState | null;
  contextMenu: ContextMenuState | null;
  toast: string | null;
  toastAction: ToastAction | null;
}

const DEFAULT_SETTINGS: AppSettings = {
  experienceProfile: "builder",
  onboardingCompleted: false,
  sandboxMode: "auto",
  autoVerifyAfterEdit: true,
  defaultMode: "auto",
  defaultProfileId: null,
  defaultModel: null,
  defaultEffort: "medium",
  defaultWorkingDirectory: null,
  theme: "system",
  notifications: true,
  sendShortcut: "enter",
  followUpBehavior: "queue",
  fontSize: "default",
  chatWidth: "compact",
  uiZoom: 1,
  agentSound: false,
  agentSoundPreset: "chime",
  agentSoundCustomDataUrl: null,
  autoJudgeEnabled: true,
  autoJudgeModelId: null,
  autoJudgeBackend: "auto",
  autoJudgeApiModel: null,
  autoApprovalStrictness: "balanced",
  autoJudgeCacheEnabled: true,
  defaultShell: "auto",
  useNativeGuard: true,
  guardBinaryPath: null,
  toolPathOverrides: {},
  customEnvVars: {},
  disabledMcpServers: [],
  keybindings: {},
  disabledGuardRules: [],
  readRepoAgentsMd: false,
  contextBudgetTokens: 16_000,
  defaultStrategy: "direct",
  escalationProfileId: null,
  escalationModel: null,
  webSearchProvider: "auto",
  searxngUrl: null,
  autoCompactEnabled: true,
  compactThresholdRatio: 0.75,
  compactionModel: null,
  preventSleepWhileRunning: true,
  confirmMoveThreadBetweenProjects: true,
  remoteAccessEnabled: false,
  backgroundCronWhenClosed: false,
  maxConcurrentBackgroundTasks: 4,
  backgroundModelProfileId: null,
  backgroundModel: null,
  promptSuggestionsEnabled: true,
};

let themeSwitchFrameOne: number | null = null;
let themeSwitchFrameTwo: number | null = null;

export function suppressTransitionsDuringThemeSwitch(): void {
  if (typeof document === "undefined" || document.hidden) {
    return;
  }
  const root = document.documentElement;
  if (themeSwitchFrameOne !== null) {
    cancelAnimationFrame(themeSwitchFrameOne);
    themeSwitchFrameOne = null;
  }
  if (themeSwitchFrameTwo !== null) {
    cancelAnimationFrame(themeSwitchFrameTwo);
    themeSwitchFrameTwo = null;
  }
  root.classList.add("batten-theme-switching");
  const clearFrames = () => {
    if (themeSwitchFrameOne !== null) {
      cancelAnimationFrame(themeSwitchFrameOne);
      themeSwitchFrameOne = null;
    }
    if (themeSwitchFrameTwo !== null) {
      cancelAnimationFrame(themeSwitchFrameTwo);
      themeSwitchFrameTwo = null;
    }
    root.classList.remove("batten-theme-switching");
  };
  const onVisibilityChange = () => {
    if (document.hidden) {
      clearFrames();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
  };
  document.addEventListener("visibilitychange", onVisibilityChange, { once: true });
  themeSwitchFrameOne = requestAnimationFrame(() => {
    themeSwitchFrameOne = null;
    themeSwitchFrameTwo = requestAnimationFrame(() => {
      themeSwitchFrameTwo = null;
      root.classList.remove("batten-theme-switching");
      document.removeEventListener("visibilitychange", onVisibilityChange);
    });
  });
}

export function applyThemePreference(theme: ThemePreference): void {
  suppressTransitionsDuringThemeSwitch();
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (theme === "system") {
    try {
      localStorage.removeItem("batten-theme");
    } catch {
      // Ignore storage errors.
    }
    delete document.documentElement.dataset.theme;
    if (meta) {
      meta.setAttribute("content", "light dark");
    }
    void document.documentElement.offsetHeight;
    return;
  }
  try {
    localStorage.setItem("batten-theme", theme);
  } catch {
    // Ignore storage errors.
  }
  document.documentElement.dataset.theme = theme;
  if (meta) {
    meta.setAttribute("content", theme);
  }
  void document.documentElement.offsetHeight;
}

export function applyFontSizePreference(fontSize: AppSettings["fontSize"]): void {
  if (typeof document === "undefined") {
    return;
  }
  if (!fontSize || fontSize === "default") {
    delete document.documentElement.dataset.fontSize;
    return;
  }
  document.documentElement.dataset.fontSize = fontSize;
}

export function applyChatWidthPreference(chatWidth: AppSettings["chatWidth"]): void {
  if (typeof document === "undefined") {
    return;
  }
  if (!chatWidth || chatWidth === "compact") {
    delete document.documentElement.dataset.chatWidth;
    return;
  }
  document.documentElement.dataset.chatWidth = chatWidth;
}

function playAgentDoneSound(
  preset: AppSettings["agentSoundPreset"],
  customDataUrl: AppSettings["agentSoundCustomDataUrl"],
): void {
  playAgentSound(preset ?? "chime", customDataUrl ?? null);
}

export function basenameOfPath(rawPath: string): string {
  const cleaned = rawPath.replace(/[\\/]+$/, "");
  const segments = cleaned.split(/[\\/]/);
  return segments[segments.length - 1] || rawPath || "project";
}

export function normalizePathForCompare(rawPath: string): string {
  let normalized = rawPath.replace(/\\/g, "/");
  if (/^[a-zA-Z]:\//.test(normalized)) {
    normalized = normalized.toLowerCase();
  }
  if (normalized.length > 1 && !/^[a-z]:\/$/.test(normalized)) {
    normalized = normalized.replace(/\/+$/, "");
  }
  return normalized;
}

const PINNED_INSPECTOR_TABS_KEY = "batten.inspectorPinnedTabs";

function readStoredPinnedInspectorTabs(): string[] {
  if (typeof localStorage === "undefined") {
    return [];
  }
  try {
    const raw = localStorage.getItem(PINNED_INSPECTOR_TABS_KEY);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter(
      (entry): entry is string =>
        typeof entry === "string" && entry.length > 0 && !isFileTabId(entry) && entry !== NEW_TAB_ID,
    );
  } catch {
    return [];
  }
}

function writeStoredPinnedInspectorTabs(pinnedIds: string[]): void {
  if (typeof localStorage === "undefined") {
    return;
  }
  try {
    const coreOnly = pinnedIds.filter((id) => !isFileTabId(id) && id !== NEW_TAB_ID);
    localStorage.setItem(PINNED_INSPECTOR_TABS_KEY, JSON.stringify(coreOnly));
  } catch {
    // Ignore storage quota errors.
  }
}

function createBattenStore() {
  const [state, setState] = createStore<BattenState>({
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
    terminalLines: [],
    activeTerminalExecId: null,
    pendingTerminalCommand: null,
    composerDraft: "",
    draggingThread: null,
    quotedReply: null,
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
    pinnedProjectKeys: (() => {
      try {
        const raw = localStorage.getItem("batten-pinned-projects");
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
    })(),
    projectOrder: (() => {
      try {
        const raw = localStorage.getItem("batten.sidebar.projectOrder");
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
    })(),
    threadOrderByGroup: (() => {
      try {
        const raw = localStorage.getItem("batten.sidebar.threadOrderByGroup");
        if (!raw) {
          return {};
        }
        const parsed = JSON.parse(raw) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return {};
        }
        const sanitized: Record<string, string[]> = {};
        for (const [groupKey, list] of Object.entries(parsed as Record<string, unknown>)) {
          if (Array.isArray(list)) {
            sanitized[groupKey] = list.filter((entry): entry is string => typeof entry === "string");
          }
        }
        return sanitized;
      } catch {
        return {};
      }
    })(),
    bookmarkedTurnNodeIdsByThread: (() => {
      try {
        const raw = localStorage.getItem("batten-turn-bookmarks");
        if (!raw) {
          return {};
        }
        const parsed = JSON.parse(raw) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return {};
        }
        const result: Record<string, string[]> = {};
        for (const [threadId, nodeList] of Object.entries(parsed as Record<string, unknown>)) {
          if (Array.isArray(nodeList)) {
            result[threadId] = nodeList.filter((entry): entry is string => typeof entry === "string");
          }
        }
        return result;
      } catch {
        return {};
      }
    })(),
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
  });

  let socketHandle: { close: () => void } | null = null;
  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectTickTimer: ReturnType<typeof setInterval> | null = null;
  let queueWatchdogTimer: ReturnType<typeof setInterval> | null = null;
  let reconcilingQueues = false;
  const localSubmittingThreadIds = new Set<string>();
  let nextTerminalLineId = 1;
  let activeThreadLoadId = 0;
  const MAX_CACHED_THREADS = 15;
  const PREFETCH_FRESH_MS = 15_000;
  interface CachedThreadEntry {
    nodes: SessionNode[];
    liveDiff: LiveDiffResponse | null;
    threadTasks: ThreadTask[] | null;
    fetchedAt: number;
  }
  const threadSessionCache = new Map<string, CachedThreadEntry>();
  const inflightThreadPrefetches = new Map<string, Promise<SessionNode[] | null>>();
  const threadCacheKey = (threadId: string, branchId?: string | null): string =>
    `${threadId}::${branchId ?? "default"}`;
  const readCachedThread = (
    threadId: string,
    branchId?: string | null,
  ): CachedThreadEntry | null => {
    const key = threadCacheKey(threadId, branchId);
    const entry = threadSessionCache.get(key);
    if (!entry) {
      return null;
    }
    threadSessionCache.delete(key);
    threadSessionCache.set(key, entry);
    return entry;
  };
  const upsertCachedThread = (
    threadId: string,
    branchId: string | null | undefined,
    patch: Partial<CachedThreadEntry>,
  ): void => {
    const key = threadCacheKey(threadId, branchId);
    const existing = threadSessionCache.get(key);
    const next: CachedThreadEntry = {
      nodes: patch.nodes ?? existing?.nodes ?? [],
      liveDiff: patch.liveDiff !== undefined ? patch.liveDiff : (existing?.liveDiff ?? null),
      threadTasks:
        patch.threadTasks !== undefined ? patch.threadTasks : (existing?.threadTasks ?? null),
      fetchedAt: patch.fetchedAt ?? existing?.fetchedAt ?? Date.now(),
    };
    if (existing) {
      threadSessionCache.delete(key);
    }
    threadSessionCache.set(key, next);
    while (threadSessionCache.size > MAX_CACHED_THREADS) {
      const oldestKey = threadSessionCache.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      threadSessionCache.delete(oldestKey);
    }
  };
  const prefetchThread = (threadId: string): void => {
    if (!threadId || state.activeThreadId === threadId) {
      return;
    }
    const targetThread = state.threads.find((entry) => entry.id === threadId);
    const branchId = targetThread?.activeBranchId ?? null;
    const key = threadCacheKey(threadId, branchId);
    const cached = threadSessionCache.get(key);
    if (cached && cached.nodes.length > 0 && Date.now() - cached.fetchedAt < PREFETCH_FRESH_MS) {
      return;
    }
    if (inflightThreadPrefetches.has(key)) {
      return;
    }
    const pendingFetch = fetchThreadNodes(threadId, branchId ?? undefined)
      .then((nodeRes) => {
        upsertCachedThread(threadId, branchId, {
          nodes: nodeRes.nodes,
          fetchedAt: Date.now(),
        });
        return nodeRes.nodes;
      })
      .catch(() => null)
      .finally(() => {
        inflightThreadPrefetches.delete(key);
      });
    inflightThreadPrefetches.set(key, pendingFetch);
  };
  let activeDiffLoadId = 0;
  let activeTracesLoadId = 0;
  let lastGlobalSelection: SessionModelChoice | null = loadLastGlobalModel();
  let pendingThreadModelRestoreId: string | null = null;
  const autoEscalatedWidgetKeys = new Set<string>();

  const applySelectionLocally = (choice: SessionModelChoice): void => {
    setState("selectedProfileId", choice.profileId);
    setState("selectedModel", choice.model);
    setState("selectedEffort", choice.effort);
  };

  const recordRecentSelection = (choice: SessionModelChoice): void => {
    lastGlobalSelection = choice;
    saveLastGlobalModel(choice);
    const nextRecent = pushRecentModel(state.recentModels, choice);
    setState("recentModels", nextRecent);
    saveRecentModels(nextRecent);
  };

  const updateLocalThreadModelFields = (
    threadId: string,
    profileId: string,
    model: string,
    effort: ReasoningEffort,
  ): void => {
    setState(
      produce((draft) => {
        const target = draft.threads.find((entry) => entry.id === threadId);
        if (!target) {
          return;
        }
        const pairChanged =
          Boolean(target.lastProfileId) &&
          (target.lastProfileId !== profileId || (target.lastModel ?? "") !== model);
        if (pairChanged) {
          target.previousProfileId = target.lastProfileId ?? null;
          target.previousModel = target.lastModel ?? null;
          target.previousEffort = target.lastEffort ?? null;
        }
        target.lastProfileId = profileId;
        target.lastModel = model;
        target.lastEffort = effort;
      }),
    );
  };

  const selectSessionModel = (
    profileId: string,
    model: string,
    effort?: ReasoningEffort,
  ): void => {
    const profile = (state.providers?.profiles ?? []).find((entry) => entry.id === profileId);
    const supported = profile ? resolveModelSupportedEfforts(profile, model) : [];
    const nextEffort =
      clampEffortToSupported(effort ?? state.selectedEffort, supported) ??
      profile?.defaultEffort ??
      state.selectedEffort;
    const choice: SessionModelChoice = {
      profileId,
      model,
      effort: nextEffort,
    };
    applySelectionLocally(choice);
    recordRecentSelection(choice);
    if (state.activeThreadId) {
      const threadId = state.activeThreadId;
      updateLocalThreadModelFields(threadId, profileId, model, nextEffort);
      void patchThread(threadId, {
        lastProfileId: profileId,
        lastModel: model,
        lastEffort: nextEffort,
      }).catch(() => {
        // Ignore transient persistence errors; turn start also records selection server-side.
      });
    }
  };

  const selectSessionEffort = (effort: ReasoningEffort): void => {
    const profileId = state.selectedProfileId;
    const model = state.selectedModel;
    setState("selectedEffort", effort);
    if (!profileId) {
      return;
    }
    const choice: SessionModelChoice = { profileId, model, effort };
    recordRecentSelection(choice);
    if (state.activeThreadId) {
      const threadId = state.activeThreadId;
      updateLocalThreadModelFields(threadId, profileId, model, effort);
      void patchThread(threadId, {
        lastProfileId: profileId,
        lastModel: model,
        lastEffort: effort,
      }).catch(() => {
        // Ignore transient persistence errors.
      });
    }
  };

  const safeSessionStorage = (): Storage | null =>
    typeof sessionStorage !== "undefined" ? sessionStorage : null;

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

  const appendTerminalLine = (
    execId: string,
    stream: TerminalLine["stream"],
    text: string,
  ): void => {
    const id = nextTerminalLineId;
    nextTerminalLineId += 1;
    setState(
      produce((draft) => {
        draft.terminalLines.push({ id, execId, stream, text });
        if (draft.terminalLines.length > MAX_TERMINAL_LINES) {
          draft.terminalLines.splice(0, draft.terminalLines.length - MAX_TERMINAL_LINES);
        }
      }),
    );
  };

  const pushHistory = (entry: NavEntry): void => {
    setState(
      produce((draft) => {
        const sliced = draft.navHistory.slice(0, draft.navIndex + 1);
        const last = sliced[sliced.length - 1];
        if (
          last &&
          last.view === entry.view &&
          last.threadId === entry.threadId &&
          last.settingsTab === entry.settingsTab
        ) {
          return;
        }
        sliced.push(entry);
        draft.navHistory = sliced;
        draft.navIndex = sliced.length - 1;
      }),
    );
  };

  const VALID_SETTINGS_TABS = new Set<string>([
    "providers",
    "usage",
    "mcp",
    "permissions",
    "environments",
    "memory",
    "project",
    "general",
    "appearance",
    "notifications",
    "shortcuts",
    "storage",
  ]);

  const syncUrlForState = (
    view: ActiveView,
    threadId: string | null,
    settingsTab: SettingsTab,
  ): void => {
    if (typeof window === "undefined" || typeof window.history?.replaceState !== "function") {
      return;
    }
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has("pair") || url.hash.includes("token=")) {
        return;
      }
      url.searchParams.delete("thread");
      url.searchParams.delete("settings");
      if (view === "thread" && threadId) {
        url.searchParams.set("thread", threadId);
      } else if (view === "settings") {
        url.searchParams.set("settings", settingsTab);
      }
      const nextUrl = `${url.pathname}${url.search}${url.hash}`;
      const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      if (nextUrl !== currentUrl) {
        window.history.replaceState(null, "", nextUrl);
      }
    } catch {
      // Ignore URL update errors in non-standard environments.
    }
  };

  const resolvedDefaultProfileId = (
    catalog: ProviderCatalogResponse | null = state.providers,
    settings: AppSettings = state.settings,
  ): string | null => {
    if (!catalog) {
      return settings.defaultProfileId;
    }
    const ready = catalog.statuses.filter((entry) => entry.ready);
    if (
      settings.defaultProfileId &&
      catalog.profiles.some((profile) => profile.id === settings.defaultProfileId)
    ) {
      return settings.defaultProfileId;
    }
    return ready[0]?.profile.id ?? catalog.profiles[0]?.id ?? null;
  };

  const pickDefaultProvider = (catalog: ProviderCatalogResponse, settings: AppSettings): void => {
    if (state.activeThreadId && pendingThreadModelRestoreId === state.activeThreadId) {
      const pendingThread =
        state.threads.find((entry) => entry.id === state.activeThreadId) ?? null;
      const restored = resolveThreadModelSelection({
        thread: pendingThread,
        nodes: state.nodes,
        profiles: catalog.profiles,
        fallbackEffort: settings.defaultEffort ?? state.selectedEffort,
      });
      if (restored) {
        applySelectionLocally(restored);
        pendingThreadModelRestoreId = null;
        return;
      }
      pendingThreadModelRestoreId = null;
    }
    const chosenId = resolvedDefaultProfileId(catalog, settings);
    const chosen = catalog.profiles.find((profile) => profile.id === chosenId) ?? null;
    if (!chosen) {
      return;
    }
    if (!state.selectedProfileId || !catalog.profiles.some((profile) => profile.id === state.selectedProfileId)) {
      if (
        lastGlobalSelection &&
        catalog.profiles.some((profile) => profile.id === lastGlobalSelection!.profileId)
      ) {
        const profile = catalog.profiles.find(
          (entry) => entry.id === lastGlobalSelection!.profileId,
        )!;
        const model = lastGlobalSelection.model || profile.defaultModel || "";
        const effort =
          clampEffortToSupported(
            lastGlobalSelection.effort,
            resolveModelSupportedEfforts(profile, model),
          ) ??
          profile.defaultEffort ??
          settings.defaultEffort ??
          "medium";
        applySelectionLocally({ profileId: profile.id, model, effort });
      } else {
        setState("selectedProfileId", chosen.id);
        setState("selectedModel", settings.defaultModel ?? chosen.defaultModel ?? "");
        setState("selectedEffort", settings.defaultEffort ?? chosen.defaultEffort ?? "medium");
      }
      setState("selectedMode", settings.defaultMode ?? chosen.defaultMode ?? "auto");
    }
  };

  const refreshDiff = async (threadId: string): Promise<void> => {
    const requestId = ++activeDiffLoadId;
    if (state.activeThreadId === threadId) {
      setState("diffLoading", true);
    }
    try {
      const diff = await fetchLiveDiff(threadId);
      const branchId = state.threads.find((entry) => entry.id === threadId)?.activeBranchId ?? null;
      upsertCachedThread(threadId, branchId, { liveDiff: diff });
      if (state.activeThreadId === threadId && requestId === activeDiffLoadId) {
        setState("liveDiff", diff);
      }
    } catch {
      // Ignore transient diff errors.
    } finally {
      if (requestId === activeDiffLoadId) {
        setState("diffLoading", false);
      }
    }
  };

  const refreshTraces = async (threadId?: string): Promise<void> => {
    const requestId = ++activeTracesLoadId;
    setState("tracesLoading", true);
    try {
      const effectiveThreadId =
        state.traceScope === "all" ? undefined : (threadId ?? state.activeThreadId ?? undefined);
      const [{ traces, summary }, metrics] = await Promise.all([
        fetchTraces(effectiveThreadId, 150),
        fetchMetrics(),
      ]);
      if (requestId === activeTracesLoadId) {
        setState("traces", traces);
        setState("traceSummary", summary ?? null);
        setState("metrics", metrics);
      }
    } catch {
      // Ignore transient debug errors.
    } finally {
      if (requestId === activeTracesLoadId) {
        setState("tracesLoading", false);
      }
    }
  };

  const setTraceScope = (scope: "thread" | "all"): void => {
    setState("traceScope", scope);
    void refreshTraces(state.activeThreadId ?? undefined);
  };

  const openSubagentInspector = (subagentId: string): void => {
    setState("activeSubagentId", subagentId);
    openInspectorTab("subagents");
  };

  const refreshThreadTasks = async (threadId: string): Promise<void> => {
    setState("tasksLoading", true);
    try {
      const response = await fetchThreadTasks(threadId);
    void fetchThreadSwarms(threadId)
      .then((swarmResponse) => {
        setState(
          produce((draft) => {
            draft.swarmsByThread[threadId] = swarmResponse.runs;
          }),
        );
      })
      .catch(() => {});
    if (state.settings.promptSuggestionsEnabled) {
      void fetchThreadPromptSuggestion(threadId)
        .then((suggestionResponse) => {
          setState(
            produce((draft) => {
              draft.promptSuggestionsByThread[threadId] = suggestionResponse.suggestion
                ? {
                    branchId: suggestionResponse.branchId ?? "",
                    turnId: suggestionResponse.turnId ?? null,
                    text: suggestionResponse.suggestion,
                  }
                : null;
            }),
          );
        })
        .catch(() => {});
    }
      const branchId = state.threads.find((entry) => entry.id === threadId)?.activeBranchId ?? null;
      upsertCachedThread(threadId, branchId, { threadTasks: response.tasks });
      if (state.activeThreadId === threadId) {
        setState("threadTasks", response.tasks);
      }
    } catch {
      // Ignore transient task load failures.
    } finally {
      setState("tasksLoading", false);
    }
  };

  const addThreadTask = async (
    threadId: string,
    input: { title: string; verifyCommand?: string | null },
  ): Promise<boolean> => {
    try {
      const { task } = await createThreadTask(threadId, input);
      if (state.activeThreadId === threadId) {
        setState("threadTasks", (previous) =>
          previous.some((entry) => entry.id === task.id) ? previous : [...previous, task],
        );
      }
      return true;
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to create task");
      return false;
    }
  };

  const patchThreadTask = async (
    threadId: string,
    taskId: string,
    patch: {
      title?: string;
      status?: ThreadTaskStatus;
      verifyCommand?: string | null;
      lastEvidence?: string | null;
    },
  ): Promise<boolean> => {
    try {
      const { task } = await updateThreadTask(threadId, taskId, patch);
      if (state.activeThreadId === threadId) {
        setState("threadTasks", (previous) =>
          previous.map((entry) => (entry.id === taskId ? task : entry)),
        );
      }
      return true;
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to update task");
      return false;
    }
  };

  const removeThreadTask = async (threadId: string, taskId: string): Promise<void> => {
    try {
      await deleteThreadTask(threadId, taskId);
      if (state.activeThreadId === threadId) {
        setState("threadTasks", (previous) => previous.filter((entry) => entry.id !== taskId));
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to delete task");
    }
  };

  const refreshBackgroundTasks = async (): Promise<void> => {
    try {
      const { tasks, maxConcurrent } = await fetchBackgroundTasks();
      setState("backgroundTasks", tasks);
      if (typeof maxConcurrent === "number") {
        setState("maxConcurrentBackgroundTasks", maxConcurrent);
      }
    } catch {
      // Ignore transient failures.
    }
  };

  const refreshActivity = async (): Promise<void> => {
    try {
      const snapshot = await fetchActivity();
      setState("schedules", snapshot.schedules);
      setState("backgroundTasks", snapshot.tasks);
      setState("maxConcurrentBackgroundTasks", snapshot.maxConcurrent);
      const nextGoals: Record<string, GoalLedgerState> = {};
      for (const entry of snapshot.activeGoals) {
        if (entry.ledger?.status === "running") {
          nextGoals[entry.threadId] = entry.ledger;
        }
      }
      setState("activeGoalsByThread", nextGoals);
    } catch {
      // Ignore transient failures.
    }
  };

  const cancelSchedule = async (scheduleId: string): Promise<void> => {
    try {
      await cancelScheduleApi(scheduleId);
      await refreshActivity();
      showToast("Schedule cancelled");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to cancel schedule");
    }
  };

  const togglePauseSchedule = async (scheduleId: string, currentlyPaused: boolean): Promise<void> => {
    try {
      if (currentlyPaused) {
        await resumeScheduleApi(scheduleId);
      } else {
        await pauseScheduleApi(scheduleId);
      }
      await refreshActivity();
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to update schedule");
    }
  };

  const loadBackgroundTaskLogs = async (taskId: string, lines = 25): Promise<string[]> => {
    try {
      const result = await fetchBackgroundTaskLogs(taskId, lines);
      return result.lines;
    } catch {
      return [];
    }
  };

  const openSchedulePanel = (): void => {
    void refreshActivity();
    setState("activityBarOpenToken", (previous) => previous + 1);
  };

  const createThreadSchedule = async (input: {
    threadId: string;
    branchId?: string;
    durationSeconds?: number;
    cronExpression?: string;
    prompt: string;
    executionMode?: "in_thread" | "isolated";
    profileId?: string | null;
    model?: string | null;
    expiresInHours?: number | null;
  }): Promise<boolean> => {
    try {
      await createScheduleApi(input);
      await refreshActivity();
      showToast(
        input.executionMode === "isolated"
          ? "Isolated schedule created"
          : "Schedule created",
      );
      return true;
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to create schedule");
      return false;
    }
  };

  const sendBackgroundTaskInput = async (taskId: string, input: string): Promise<boolean> => {
    try {
      const result = await sendBackgroundTaskInputApi(taskId, input);
      if (!result.ok) {
        showToast(result.error ?? "Failed to send input");
        return false;
      }
      return true;
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to send input");
      return false;
    }
  };

  const stopBackgroundTask = async (taskId: string): Promise<void> => {
    try {
      await killBackgroundTask(taskId);
      await refreshBackgroundTasks();
      showToast("Task stopped");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to stop task");
    }
  };

  const getOrderedInspectorIds = (visibleOrder?: string[]): string[] =>
    orderInspectorTabs(
      visibleOrder && visibleOrder.length > 0 ? visibleOrder : state.openInspectorTabIds,
      visibleOrder && visibleOrder.length > 0 ? visibleOrder : state.openInspectorTabIds,
      state.pinnedInspectorTabIds,
    );

  const syncActiveTabState = (tabId: string): void => {
    const kind = tabKindFromId(tabId);
    setState("activeInspectorTabId", tabId);
    setState("inspectorTab", kind);
    if (kind === "file") {
      setState("activeFileView", state.openFileViews[tabId] ?? null);
    }
  };

  const refreshDataForTabKind = (kind: InspectorTab): void => {
    const threadId = state.activeThreadId;
    if (kind === "trace") {
      void refreshTraces(threadId ?? undefined);
    } else if (kind === "tasks" && threadId) {
      void refreshThreadTasks(threadId);
    } else if (kind === "background") {
      void refreshActivity();
    }
  };

  const openInspectorTab = (tabKind: Exclude<InspectorTab, "file" | "new-tab">): void => {
    if (state.dismissedInspectorTabIds.includes(tabKind)) {
      setState(
        "dismissedInspectorTabIds",
        state.dismissedInspectorTabIds.filter((id) => id !== tabKind),
      );
    }
    const next = openOrReplaceNewTab(
      state.openInspectorTabIds,
      state.activeInspectorTabId,
      tabKind,
    );
    setState("openInspectorTabIds", next.openIds);
    setState("inspectorOpen", true);
    syncActiveTabState(next.activeId);
    refreshDataForTabKind(tabKind);
  };

  const openInspectorNewTab = (): void => {
    const next = openNewTabEntry(state.openInspectorTabIds);
    setState("openInspectorTabIds", next.openIds);
    setState("inspectorOpen", true);
    syncActiveTabState(next.activeId);
    void refreshActivity();
  };

  const selectInspectorTab = (tabId: string): void => {
    if (!state.openInspectorTabIds.includes(tabId)) {
      setState("openInspectorTabIds", [...state.openInspectorTabIds, tabId]);
    }
    setState("inspectorOpen", true);
    syncActiveTabState(tabId);
    refreshDataForTabKind(tabKindFromId(tabId));
  };

  const toggleInspector = (forceOpen?: boolean): void => {
    if (!state.activeThreadId || state.view !== "thread") {
      return;
    }
    const next = forceOpen !== undefined ? forceOpen : !state.inspectorOpen;
    if (next && state.openInspectorTabIds.length === 0) {
      setState(
        "dismissedInspectorTabIds",
        state.dismissedInspectorTabIds.filter((id) => id !== "diff"),
      );
      setState("openInspectorTabIds", ["diff"]);
      syncActiveTabState("diff");
    }
    setState("inspectorOpen", next);
    if (next && state.inspectorTab === "trace") {
      void refreshTraces(state.activeThreadId ?? undefined);
    }
  };

  const recordClosedTabIds = (closedIds: string[]): void => {
    if (closedIds.length === 0) {
      return;
    }
    const entries: ClosedInspectorTab[] = [];
    const nextDismissed = new Set(state.dismissedInspectorTabIds);
    const nextFileViews = { ...state.openFileViews };
    for (const id of closedIds) {
      if (id === NEW_TAB_ID) {
        continue;
      }
      if (isFileTabId(id)) {
        const view = nextFileViews[id];
        if (view) {
          entries.push({
            id,
            kind: "file",
            filePath: view.fullPath || view.path,
            line: view.line ?? null,
            lineEnd: view.lineEnd ?? null,
          });
          delete nextFileViews[id];
        }
      } else {
        const kind = tabKindFromId(id);
        entries.push({ id, kind });
        nextDismissed.add(id);
      }
    }
    setState("openFileViews", nextFileViews);
    setState("dismissedInspectorTabIds", Array.from(nextDismissed));
    if (entries.length > 0) {
      setState("closedInspectorTabs", pushClosedTabHistory(state.closedInspectorTabs, entries));
    }
  };

  const closeInspectorTab = (tabId: string, visibleOrder?: string[]): void => {
    const ordered = getOrderedInspectorIds(visibleOrder);
    const result = closeTabFromList(
      ordered,
      state.activeInspectorTabId,
      tabId,
      state.pinnedInspectorTabIds,
    );
    if (result.closedIds.length === 0) {
      return;
    }
    recordClosedTabIds(result.closedIds);
    setState("openInspectorTabIds", result.openIds);
    if (result.shouldClosePanel || !result.activeId) {
      setState("activeFileView", null);
      setState("inspectorOpen", false);
      return;
    }
    syncActiveTabState(result.activeId);
  };

  const closeOtherInspectorTabs = (keepId: string, visibleOrder?: string[]): void => {
    const ordered = getOrderedInspectorIds(visibleOrder);
    const result = closeOtherTabsFromList(ordered, keepId, state.pinnedInspectorTabIds);
    if (result.closedIds.length === 0) {
      return;
    }
    recordClosedTabIds(result.closedIds);
    setState("openInspectorTabIds", result.openIds);
    syncActiveTabState(result.activeId);
  };

  const closeInspectorTabsToRight = (targetId: string, visibleOrder?: string[]): void => {
    const ordered = getOrderedInspectorIds(visibleOrder);
    const result = closeTabsToRightFromList(
      ordered,
      targetId,
      state.activeInspectorTabId,
      state.pinnedInspectorTabIds,
    );
    if (result.closedIds.length === 0) {
      return;
    }
    recordClosedTabIds(result.closedIds);
    setState("openInspectorTabIds", result.openIds);
    if (result.activeId) {
      syncActiveTabState(result.activeId);
    }
  };

  const togglePinInspectorTab = (tabId: string, visibleOrder?: string[]): void => {
    if (tabId === NEW_TAB_ID) {
      return;
    }
    const isPinned = state.pinnedInspectorTabIds.includes(tabId);
    const nextPinned = isPinned
      ? state.pinnedInspectorTabIds.filter((id) => id !== tabId)
      : [...state.pinnedInspectorTabIds, tabId];
    setState("pinnedInspectorTabIds", nextPinned);
    writeStoredPinnedInspectorTabs(nextPinned);
    const baseList = visibleOrder && visibleOrder.length > 0 ? visibleOrder : state.openInspectorTabIds;
    const reordered = orderInspectorTabs(baseList, baseList, nextPinned);
    setState("openInspectorTabIds", reordered);
  };

  const moveInspectorTab = (
    tabId: string,
    delta: -1 | 1,
    visibleOrder?: string[],
  ): void => {
    const ordered = getOrderedInspectorIds(visibleOrder);
    const moved = moveTabInOrder(ordered, tabId, state.pinnedInspectorTabIds, delta);
    if (!moved.moved) {
      return;
    }
    setState("openInspectorTabIds", moved.order);
  };

  const reorderInspectorTab = (
    draggedId: string,
    targetId: string,
    position: "before" | "after",
    visibleOrder?: string[],
  ): void => {
    const ordered = getOrderedInspectorIds(visibleOrder);
    const moved = reorderInspectorTabsByDrag(
      ordered,
      draggedId,
      targetId,
      state.pinnedInspectorTabIds,
      position,
    );
    if (!moved.moved) {
      return;
    }
    setState("openInspectorTabIds", moved.order);
    if (state.pinnedInspectorTabIds.includes(draggedId)) {
      const pinnedSet = new Set(state.pinnedInspectorTabIds);
      const nextPinned = moved.order.filter((id) => pinnedSet.has(id));
      setState("pinnedInspectorTabIds", nextPinned);
      writeStoredPinnedInspectorTabs(nextPinned);
    }
  };

  const reopenClosedInspectorTab = (): void => {
    const history = state.closedInspectorTabs;
    if (history.length === 0) {
      return;
    }
    const [latest, ...rest] = history;
    setState("closedInspectorTabs", rest);
    if (!latest) {
      return;
    }
    if (latest.kind === "file" && latest.filePath) {
      void openFileLink(latest.filePath, {
        line: latest.line ?? null,
        lineEnd: latest.lineEnd ?? null,
      });
      return;
    }
    if (latest.kind !== "file" && latest.kind !== "new-tab") {
      openInspectorTab(latest.kind);
    }
  };

  const resetInspectorTabs = (): void => {
    setState("dismissedInspectorTabIds", []);
    setState("closedInspectorTabs", []);
    const restored = orderInspectorTabs(
      [...DEFAULT_INSPECTOR_TAB_IDS, ...state.pinnedInspectorTabIds.filter((id) => !isFileTabId(id))],
      [...DEFAULT_INSPECTOR_TAB_IDS],
      state.pinnedInspectorTabIds,
    );
    setState("openInspectorTabIds", restored);
    setState("inspectorOpen", true);
    syncActiveTabState("diff");
  };

  const reloadInspectorTab = async (tabId: string): Promise<void> => {
    if (isFileTabId(tabId)) {
      const existing = state.openFileViews[tabId];
      if (!existing) {
        return;
      }
      await openFileLink(existing.fullPath || existing.path, {
        line: existing.line ?? null,
        lineEnd: existing.lineEnd ?? null,
        forceReload: true,
      });
      return;
    }
    const kind = tabKindFromId(tabId);
    const threadId = state.activeThreadId;
    if (kind === "diff" && threadId) {
      await refreshDiff(threadId);
    } else if (kind === "trace") {
      await refreshTraces(threadId ?? undefined);
    } else if (kind === "tasks" && threadId) {
      await refreshThreadTasks(threadId);
    } else if (kind === "background") {
      await refreshBackgroundTasks();
    }
  };

  const openInspectorTabContextMenu = (input: {
    x: number;
    y: number;
    tabId?: string;
    tabKind?: InspectorTab;
    tabLabel?: string;
    tabPinned?: boolean;
    tabFilePath?: string;
    canCloseOthers?: boolean;
    canCloseRight?: boolean;
    canMoveLeft?: boolean;
    canMoveRight?: boolean;
    emptyStrip?: boolean;
  }): void => {
    setState("contextMenu", {
      kind: "inspector-tab",
      x: input.x,
      y: input.y,
      threadId: state.activeThreadId ?? undefined,
      inspectorTabId: input.tabId,
      inspectorTabKind: input.tabKind,
      inspectorTabLabel: input.tabLabel,
      inspectorTabPinned: input.tabPinned,
      inspectorTabFilePath: input.tabFilePath,
      inspectorTabCanCloseOthers: input.canCloseOthers,
      inspectorTabCanCloseRight: input.canCloseRight,
      inspectorTabCanMoveLeft: input.canMoveLeft,
      inspectorTabCanMoveRight: input.canMoveRight,
      inspectorTabEmptyStrip: input.emptyStrip,
    });
  };

  const openFileLink = async (
    filePath: string,
    options?: {
      line?: number | null;
      lineEnd?: number | null;
      threadId?: string | null;
      forceReload?: boolean;
    },
  ): Promise<void> => {
    const cleanedPath = filePath.trim();
    if (!cleanedPath) {
      return;
    }
    if (/[\\/]+$/.test(cleanedPath)) {
      void triggerRevealFile(cleanedPath, "open");
      return;
    }
    const threadId = options?.threadId ?? state.activeThreadId;
    const line = options?.line ?? null;
    const lineEnd = options?.lineEnd ?? null;
    const requestedTabId = buildFileTabId(cleanedPath);
    const matchingOpenTabId = state.openInspectorTabIds.find((tabId) => {
      if (!isFileTabId(tabId)) {
        return false;
      }
      if (tabId === requestedTabId) {
        return true;
      }
      const openView = state.openFileViews[tabId];
      if (!openView) {
        return false;
      }
      return (
        buildFileTabId(openView.path) === requestedTabId ||
        (Boolean(openView.fullPath) && buildFileTabId(openView.fullPath!) === requestedTabId)
      );
    });
    const fileTabId = matchingOpenTabId ?? requestedTabId;

    const existingView = state.openFileViews[fileTabId];
    const nextTabState = openOrReplaceNewTab(
      state.openInspectorTabIds,
      state.activeInspectorTabId,
      fileTabId,
    );
    const capped = enforceMaxFileTabs(
      nextTabState.openIds,
      state.pinnedInspectorTabIds,
      MAX_OPEN_FILE_TABS,
    );
    if (capped.evictedIds.length > 0) {
      const nextViews = { ...state.openFileViews };
      for (const evictedId of capped.evictedIds) {
        delete nextViews[evictedId];
      }
      setState("openFileViews", nextViews);
    }
    setState("openInspectorTabIds", capped.openIds);
    setState("inspectorOpen", true);
    setState("activeInspectorTabId", fileTabId);
    setState("inspectorTab", "file");

    if (existingView && !existingView.error && !options?.forceReload) {
      const updatedExisting =
        line !== null || lineEnd !== null
          ? { ...existingView, line, lineEnd }
          : existingView;
      setState("openFileViews", fileTabId, updatedExisting);
      setState("activeFileView", updatedExisting);
      setState("fileViewLoading", false);
      return;
    }

    setState("fileViewLoading", true);
    setState("activeFileView", existingView ?? null);
    let resolvedTabId = fileTabId;
    try {
      const result = await readLocalFile(cleanedPath, threadId);
      const fileRecord: WorkspaceFileView = {
        ...result,
        line,
        lineEnd,
      };
      const reconciled = reconcileCanonicalFileTab({
        openIds: state.openInspectorTabIds,
        pinnedIds: state.pinnedInspectorTabIds,
        activeId: state.activeInspectorTabId,
        openFileViews: state.openFileViews,
        provisionalTabId: fileTabId,
        canonicalFullPath: result.fullPath || result.path,
        record: fileRecord,
      });
      resolvedTabId = reconciled.resolvedTabId;
      setState("openInspectorTabIds", reconciled.openIds);
      setState("pinnedInspectorTabIds", reconciled.pinnedIds);
      setState("openFileViews", reconciled.openFileViews);
      if (state.activeInspectorTabId === fileTabId || state.activeInspectorTabId === resolvedTabId) {
        setState("activeInspectorTabId", reconciled.activeId ?? resolvedTabId);
        setState("activeFileView", fileRecord);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not read file";
      const isDirectory = message === "not_a_file";
      const errorRecord: WorkspaceFileView = {
        path: cleanedPath,
        fullPath: cleanedPath,
        name: basenameOfPath(cleanedPath),
        content: "",
        truncated: false,
        line,
        lineEnd,
        isDirectory,
        error:
          message === "file_not_found"
            ? "File not found"
            : isDirectory
              ? "This path is a folder, not a file."
              : message,
      };
      setState("openFileViews", fileTabId, errorRecord);
      if (state.activeInspectorTabId === fileTabId) {
        setState("activeFileView", errorRecord);
      }
    } finally {
      if (state.activeInspectorTabId === fileTabId || state.activeInspectorTabId === resolvedTabId) {
        setState("fileViewLoading", false);
      }
    }
  };

  const openFileViewer = async (threadId: string, relativePath: string): Promise<void> => {
    await openFileLink(relativePath, { threadId });
  };

  const closeFileView = (): void => {
    if (isFileTabId(state.activeInspectorTabId)) {
      closeInspectorTab(state.activeInspectorTabId);
      return;
    }
    setState("activeFileView", null);
    if (state.inspectorTab === "file") {
      openInspectorTab("diff");
    }
  };

  const triggerRevealFile = async (
    filePath: string,
    action: "reveal" | "open" = "reveal",
  ): Promise<void> => {
    const cleaned = filePath.trim();
    if (!cleaned) {
      return;
    }
    try {
      await revealOrOpenFile(cleaned, action, state.activeThreadId);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not open file";
      showToast(message === "file_not_found" ? "File not found" : message);
    }
  };

  const openFileContextMenu = (input: {
    x: number;
    y: number;
    filePath: string;
    fileLine?: number | null;
    fileLineEnd?: number | null;
    fileLabel?: string;
  }): void => {
    setState("contextMenu", {
      kind: "file",
      x: input.x,
      y: input.y,
      threadId: state.activeThreadId ?? undefined,
      filePath: input.filePath,
      fileLine: input.fileLine ?? null,
      fileLineEnd: input.fileLineEnd ?? null,
      fileLabel: input.fileLabel,
    });
  };

  const openArtifactViewer = (artifact: ArtifactView): void => {
    setState("activeArtifactView", artifact);
    openInspectorTab("artifact");
  };

  const openProjectSettings = (directory: string): void => {
    setState("settingsProjectDirectory", directory);
    openSettings("project");
  };

  const saveDetectedVerifyConfig = async (threadId: string): Promise<void> => {
    try {
      await initVerifyConfig(threadId);
      showToast("Saved .batten/verify.toml");
      await triggerVerify(threadId);
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not save verify.toml");
    }
  };

  const refreshProviders = async (): Promise<void> => {
    const catalog = await fetchProviders();
    setState("providers", catalog);
    pickDefaultProvider(catalog, state.settings);
  };

  const refreshMcp = async (): Promise<void> => {
    try {
      const drift = await fetchMcpDrift();
      setState("mcpDrift", drift.report);
    } catch {
      setState("mcpDrift", null);
    }
  };

  const refreshWebSearchStatus = async (): Promise<void> => {
    try {
      const report = await fetchWebSearchStatus();
      setState("webSearchStatus", report);
    } catch {
      // Keep previous report on transient errors.
    }
  };

  const refreshUsage = async (
    window: UsageWindow = state.usageWindow,
    refresh = false,
  ): Promise<void> => {
    setState("usageWindow", window);
    setState("usageLoading", true);
    try {
      const report = await fetchUsage(window, 30, refresh);
      setState("usageReport", report);
      if (window === "7d") {
        writeCachedUsageReport(report);
      }
    } catch {
      // Keep previous report on transient errors.
    } finally {
      setState("usageLoading", false);
    }
  };

  const isScratchDirectory = (directory: string | null | undefined): boolean => {
    const scratch = state.health?.defaultScratchDirectory;
    if (!directory || !scratch) {
      return false;
    }
    return normalizePathForCompare(directory) === normalizePathForCompare(scratch);
  };

  const RECENT_PROJECTS_STORAGE_KEY = "batten-recent-projects";

  const readRecentProjectPaths = (): string[] => {
    try {
      const raw = localStorage.getItem(RECENT_PROJECTS_STORAGE_KEY);
      if (!raw) {
        return [];
      }
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) {
        return [];
      }
      return parsed
        .filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
        .slice(0, 12);
    } catch {
      return [];
    }
  };

  const saveRecentProjectPath = (directory: string): void => {
    const trimmed = resolveProjectDisplayDirectory(directory);
    if (!trimmed || isScratchDirectory(trimmed)) {
      return;
    }
    const normalized = normalizePathForCompare(trimmed);
    const next = [
      trimmed,
      ...readRecentProjectPaths()
        .map((entry) => resolveProjectDisplayDirectory(entry))
        .filter((entry) => entry && normalizePathForCompare(entry) !== normalized),
    ].slice(0, 12);
    try {
      localStorage.setItem(RECENT_PROJECTS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors.
    }
  };

  const mergeProjects = (serverProjects: ProjectListEntry[]): ProjectListEntry[] => {
    const merged: ProjectListEntry[] = [];
    const seen = new Set<string>();
    const pushEntry = (rawEntry: ProjectListEntry) => {
      const displayPath = resolveProjectDisplayDirectory(rawEntry.path);
      if (!displayPath || isScratchDirectory(displayPath)) {
        return;
      }
      const entry: ProjectListEntry =
        displayPath === rawEntry.path
          ? rawEntry
          : {
              ...rawEntry,
              path: displayPath,
              name: basenameOfPath(displayPath),
            };
      const key = normalizePathForCompare(entry.path);
      if (seen.has(key)) {
        return;
      }
      seen.add(key);
      merged.push(entry);
    };
    const byKey = new Map<string, ProjectListEntry>();
    for (const entry of serverProjects) {
      const displayPath = resolveProjectDisplayDirectory(entry.path);
      if (displayPath) {
        byKey.set(normalizePathForCompare(displayPath), {
          ...entry,
          path: displayPath,
          name: basenameOfPath(displayPath),
        });
      }
    }
    for (const storedPath of readRecentProjectPaths()) {
      const displayStored = resolveProjectDisplayDirectory(storedPath);
      if (!displayStored) {
        continue;
      }
      const existing = byKey.get(normalizePathForCompare(displayStored));
      if (existing) {
        pushEntry({ ...existing, source: "recent" });
      } else {
        pushEntry({
          path: displayStored,
          name: basenameOfPath(displayStored),
          isGitRepo: false,
          source: "recent",
        });
      }
    }
    for (const entry of serverProjects) {
      pushEntry(entry);
    }
    return merged;
  };

  const refreshSkills = async (directory?: string): Promise<void> => {
    try {
      const response = await fetchSkills(directory ?? (state.newThreadDirectory.trim() || undefined));
      setState("installedSkills", response.skills);
    } catch {
      // Keep existing skills list on transient errors.
    }
  };

  const fileToBase64 = (file: File): Promise<string> =>
    new Promise((resolvePromise, rejectPromise) => {
      const reader = new FileReader();
      reader.onload = () => {
        const resultText = typeof reader.result === "string" ? reader.result : "";
        const commaIndex = resultText.indexOf(",");
        resolvePromise(commaIndex >= 0 ? resultText.slice(commaIndex + 1) : resultText);
      };
      reader.onerror = () => rejectPromise(reader.error ?? new Error("Failed to read file"));
      reader.readAsDataURL(file);
    });

  const addComposerFiles = async (files: FileList | File[]): Promise<void> => {
    const fileArray = Array.from(files);
    for (const file of fileArray) {
      const isImage = file.type.startsWith("image/");
      const attachmentId = `att-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const previewUrl = isImage ? URL.createObjectURL(file) : null;
      const mimeType = file.type || "application/octet-stream";
      setState("composerAttachments", (previous) => [
        ...previous,
        {
          id: attachmentId,
          name: file.name || (isImage ? "pasted-image.png" : "attachment"),
          mimeType,
          sizeBytes: file.size,
          isImage,
          previewUrl,
          stagedPath: null,
          staging: true,
          error: null,
        },
      ]);
      try {
        const dataBase64 = await fileToBase64(file);
        const staged = await stageAttachment({
          name: file.name || (isImage ? "pasted-image.png" : "attachment"),
          mimeType,
          dataBase64,
        });
        setState(
          "composerAttachments",
          (entry) => entry.id === attachmentId,
          produce((draft) => {
            draft.stagedPath = staged.path;
            draft.sizeBytes = staged.sizeBytes;
            draft.staging = false;
            draft.error = null;
          }),
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : "Upload failed";
        setState(
          "composerAttachments",
          (entry) => entry.id === attachmentId,
          produce((draft) => {
            draft.staging = false;
            draft.error = message;
          }),
        );
        showToast(`Attachment failed: ${message}`);
      }
    }
  };

  const removeComposerAttachment = (attachmentId: string): void => {
    const target = state.composerAttachments.find((entry) => entry.id === attachmentId);
    if (target?.previewUrl) {
      URL.revokeObjectURL(target.previewUrl);
    }
    setState("composerAttachments", (previous) =>
      previous.filter((entry) => entry.id !== attachmentId),
    );
    const linkedAnnotations = state.composerAnnotations.filter(
      (entry) => entry.sourceAttachmentId === attachmentId,
    );
    for (const annotation of linkedAnnotations) {
      if (annotation.cropPreviewUrl) {
        URL.revokeObjectURL(annotation.cropPreviewUrl);
      }
    }
    if (linkedAnnotations.length > 0) {
      setState("composerAnnotations", (previous) =>
        previous.filter((entry) => entry.sourceAttachmentId !== attachmentId),
      );
    }
  };

  const clearComposerAttachments = (revokeUrls = true): void => {
    if (revokeUrls) {
      for (const entry of state.composerAttachments) {
        if (entry.previewUrl) {
          URL.revokeObjectURL(entry.previewUrl);
        }
      }
    }
    setState("composerAttachments", []);
  };

  const openImageAnnotator = (target: AnnotatorTarget): void => {
    closeAllPopovers();
    setState("annotatorTarget", target);
  };

  const closeImageAnnotator = (): void => {
    setState("annotatorTarget", null);
  };

  const addImageAnnotation = async (input: {
    target: AnnotatorTarget;
    rect: ImageAnnotationRect;
    comment: string;
    cropDataBase64: string | null;
    cropPreviewUrl: string | null;
  }): Promise<void> => {
    const trimmedComment = input.comment.trim();
    if (!trimmedComment) {
      if (input.cropPreviewUrl) {
        URL.revokeObjectURL(input.cropPreviewUrl);
      }
      return;
    }
    const annotationId = `ann-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setState("composerAnnotations", (previous) => [
      ...previous,
      {
        id: annotationId,
        sourceKey: input.target.sourceKey,
        sourceAttachmentId: input.target.sourceAttachmentId,
        imageSrc: input.target.src,
        imageName: input.target.name,
        rect: input.rect,
        comment: trimmedComment,
        cropPreviewUrl: input.cropPreviewUrl,
        stagedCropPath: null,
        staging: Boolean(input.cropDataBase64),
        error: null,
      },
    ]);
    if (!input.cropDataBase64) {
      return;
    }
    const safeBase = input.target.name.replace(/\.[^.]+$/, "").slice(0, 60) || "image";
    try {
      const staged = await stageAttachment({
        name: `${safeBase}-region.png`,
        mimeType: "image/png",
        dataBase64: input.cropDataBase64,
      });
      setState(
        "composerAnnotations",
        (entry) => entry.id === annotationId,
        produce((draft) => {
          draft.stagedCropPath = staged.path;
          draft.staging = false;
          draft.error = null;
        }),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "Crop upload failed";
      setState(
        "composerAnnotations",
        (entry) => entry.id === annotationId,
        produce((draft) => {
          draft.staging = false;
          draft.error = message;
        }),
      );
      showToast(`Annotation upload failed: ${message}`);
    }
  };

  const updateImageAnnotationComment = (annotationId: string, comment: string): void => {
    const trimmed = comment.trim();
    if (!trimmed) {
      return;
    }
    setState(
      "composerAnnotations",
      (entry) => entry.id === annotationId,
      "comment",
      trimmed,
    );
  };

  const removeImageAnnotation = (annotationId: string): void => {
    const target = state.composerAnnotations.find((entry) => entry.id === annotationId);
    if (target?.cropPreviewUrl) {
      URL.revokeObjectURL(target.cropPreviewUrl);
    }
    setState("composerAnnotations", (previous) =>
      previous.filter((entry) => entry.id !== annotationId),
    );
  };

  const clearImageAnnotations = (revokeUrls = true): void => {
    if (revokeUrls) {
      for (const entry of state.composerAnnotations) {
        if (entry.cropPreviewUrl) {
          URL.revokeObjectURL(entry.cropPreviewUrl);
        }
      }
    }
    setState("composerAnnotations", []);
  };

  const dismissQuestionNode = (nodeId: string): void => {
    setState("dismissedQuestionNodeIds", nodeId, true);
  };

  const syncDerivedWidgetAndQuestionState = (
    threadId: string,
    branchId: string | null | undefined,
    nodes: readonly SessionNode[],
    options?: { markExistingAsSeen?: boolean },
  ): void => {
    const effectiveBranchId = branchId && branchId.trim().length > 0 ? branchId.trim() : "main";
    const scopeKey = buildWidgetScopeKey(threadId, effectiveBranchId);
    const persistedEscalations = loadPersistedWidgetEscalations(scopeKey);
    const derivedEscalated = extractStaticEscalatedWidgets(
      nodes,
      threadId,
      effectiveBranchId,
      persistedEscalations,
    );
    const previousEntries = state.escalatedWidgetsByScope[scopeKey] ?? [];
    const previousById = new Map(previousEntries.map((entry) => [entry.widgetId, entry]));
    const mergedEscalated = derivedEscalated.map((entry) => {
      const existing = previousById.get(entry.widgetId);
      return existing?.surroundingText ? { ...entry, surroundingText: existing.surroundingText } : entry;
    });

    if (options?.markExistingAsSeen) {
      for (const entry of mergedEscalated) {
        markWidgetEscalatedOnce(autoEscalatedWidgetKeys, scopeKey, entry.widgetId);
      }
    }

    const persistedQuestions = loadPersistedSubmittedQuestions(scopeKey);
    const reconstructedQuestions = reconstructSubmittedQuestionsFromNodes(
      nodes,
      threadId,
      effectiveBranchId,
    );
    const previousQuestions = state.submittedQuestionsByScope[scopeKey] ?? {};
    const mergedQuestions: Record<string, SubmittedQuestionRecord> = {
      ...persistedQuestions,
      ...previousQuestions,
    };
    for (const [questionId, nodeRecord] of Object.entries(reconstructedQuestions)) {
      const existingRecord = mergedQuestions[questionId];
      mergedQuestions[questionId] = existingRecord
        ? {
            ...nodeRecord,
            selections:
              Object.keys(nodeRecord.selections).length > 0
                ? nodeRecord.selections
                : existingRecord.selections,
          }
        : nodeRecord;
    }

    setState(
      produce((draft) => {
        draft.escalatedWidgetsByScope[scopeKey] = mergedEscalated;
        const currentActiveId = draft.activeWidgetIdByScope[scopeKey];
        const activeStillExists =
          typeof currentActiveId === "string" &&
          mergedEscalated.some((entry) => entry.widgetId === currentActiveId);
        if (!activeStillExists) {
          draft.activeWidgetIdByScope[scopeKey] =
            mergedEscalated[mergedEscalated.length - 1]?.widgetId ?? null;
        }
        draft.submittedQuestionsByScope[scopeKey] = mergedQuestions;
      }),
    );
  };

  const escalateWidget = (
    threadId: string,
    branchId: string,
    widget: ChatWidgetPayload,
    reason: WidgetEscalationReason,
    options?: {
      openInspector?: boolean;
      measuredHeight?: number;
      measuredWidth?: number;
      surroundingText?: string;
    },
  ): void => {
    const effectiveBranchId = branchId && branchId.trim().length > 0 ? branchId.trim() : "main";
    const scopeKey = buildWidgetScopeKey(threadId, effectiveBranchId);
    const existingList = state.escalatedWidgetsByScope[scopeKey] ?? [];
    const existingEntry = existingList.find((item) => item.widgetId === widget.widgetId);
    const existingPersisted = loadPersistedWidgetEscalations(scopeKey)[widget.widgetId];
    const effectiveHeight =
      options?.measuredHeight ?? existingEntry?.measuredHeight ?? existingPersisted?.measuredHeight;
    const effectiveWidth =
      options?.measuredWidth ?? existingEntry?.measuredWidth ?? existingPersisted?.measuredWidth;
    let sanitizedHasTabsOrFilters = false;
    if (widget.tier === 3 && widget.html) {
      sanitizedHasTabsOrFilters = sanitizeWidgetHtmlAndCss(widget.html).hasTabsOrFilters;
    }
    const decision = evaluateWidgetEscalation({
      widget,
      measuredHeight: effectiveHeight ?? null,
      sanitizedHasTabsOrFilters,
      manuallyEscalated: true,
    });
    const preservedReason =
      reason === "manual" && existingEntry && existingEntry.reason !== "manual"
        ? existingEntry.reason
        : reason === "manual" && existingPersisted && existingPersisted.reason !== "manual"
          ? existingPersisted.reason
          : (decision.primaryReason ?? existingEntry?.reason ?? reason);
    const preservedReasonLabel =
      reason === "manual" && existingEntry && existingEntry.reason !== "manual"
        ? existingEntry.reasonLabel
        : (decision.reasonLabel ?? existingEntry?.reasonLabel ?? "Opened in Inspector");
    const persistedMap = persistWidgetEscalation(scopeKey, {
      widgetId: widget.widgetId,
      reason: preservedReason,
      measuredHeight: effectiveHeight,
      measuredWidth: effectiveWidth,
      escalatedAt: existingPersisted?.escalatedAt ?? existingEntry?.escalatedAt,
    });
    const persistedEntry = persistedMap[widget.widgetId];
    const mergedReasons = Array.from(
      new Set<WidgetEscalationReason>([
        preservedReason,
        ...(existingEntry?.reasons ?? []),
        ...decision.reasons,
      ]),
    );
    const nextEntry: EscalatedWidgetEntry = {
      widgetId: widget.widgetId,
      threadId,
      branchId: effectiveBranchId,
      widget,
      reason: preservedReason,
      reasons: mergedReasons,
      reasonLabel: preservedReasonLabel,
      surroundingText: options?.surroundingText ?? existingEntry?.surroundingText,
      measuredHeight: effectiveHeight,
      measuredWidth: effectiveWidth,
      escalatedAt: persistedEntry?.escalatedAt ?? existingEntry?.escalatedAt ?? new Date().toISOString(),
    };

    const activeBranch = state.activeBranchId || "main";
    const isFirstAutoOpen =
      options?.openInspector !== false &&
      threadId === state.activeThreadId &&
      effectiveBranchId === activeBranch &&
      markWidgetEscalatedOnce(autoEscalatedWidgetKeys, scopeKey, widget.widgetId);

    setState(
      produce((draft) => {
        const list = draft.escalatedWidgetsByScope[scopeKey] ?? [];
        const existingIndex = list.findIndex((item) => item.widgetId === widget.widgetId);
        if (existingIndex >= 0) {
          const previousEntry = list[existingIndex]!;
          list[existingIndex] = {
            ...previousEntry,
            ...nextEntry,
            surroundingText: nextEntry.surroundingText ?? previousEntry.surroundingText,
          };
          if (isFirstAutoOpen) {
            draft.activeWidgetIdByScope[scopeKey] = widget.widgetId;
          }
        } else {
          list.push(nextEntry);
          if (isFirstAutoOpen || !draft.activeWidgetIdByScope[scopeKey]) {
            draft.activeWidgetIdByScope[scopeKey] = widget.widgetId;
          }
        }
        draft.escalatedWidgetsByScope[scopeKey] = list;
      }),
    );

    if (isFirstAutoOpen) {
      openInspectorTab("widget");
    }
  };

  const openWidgetInspector = (
    widget: ChatWidgetPayload,
    options?: { surroundingText?: string },
  ): void => {
    const threadId = state.activeThreadId;
    if (!threadId) {
      return;
    }
    const branchId = state.activeBranchId || "main";
    const scopeKey = buildWidgetScopeKey(threadId, branchId);
    const existing = (state.escalatedWidgetsByScope[scopeKey] ?? []).find(
      (entry) => entry.widgetId === widget.widgetId,
    );
    if (!existing) {
      escalateWidget(threadId, branchId, widget, "manual", {
        openInspector: false,
        surroundingText: options?.surroundingText,
      });
    } else if (options?.surroundingText && !existing.surroundingText) {
      setState(
        produce((draft) => {
          const list = draft.escalatedWidgetsByScope[scopeKey] ?? [];
          const target = list.find((entry) => entry.widgetId === widget.widgetId);
          if (target) {
            target.surroundingText = options.surroundingText;
          }
        }),
      );
    }
    setState("activeWidgetIdByScope", scopeKey, widget.widgetId);
    openInspectorTab("widget");
  };

  const setActiveWidgetId = (widgetId: string | null): void => {
    const threadId = state.activeThreadId;
    if (!threadId) {
      return;
    }
    const scopeKey = buildWidgetScopeKey(threadId, state.activeBranchId);
    setState("activeWidgetIdByScope", scopeKey, widgetId);
  };

  const recordSubmittedQuestion = (
    record: SubmittedQuestionRecord,
    options?: { persist?: boolean },
  ): void => {
    const threadId = record.threadId || state.activeThreadId;
    if (!threadId) {
      return;
    }
    const branchId = record.branchId || state.activeBranchId || "main";
    const scopeKey = buildWidgetScopeKey(threadId, branchId);
    const normalizedRecord: SubmittedQuestionRecord = {
      ...record,
      threadId,
      branchId,
    };
    if (options?.persist !== false) {
      persistSubmittedQuestion(scopeKey, normalizedRecord);
    }
    setState(
      produce((draft) => {
        const currentMap = draft.submittedQuestionsByScope[scopeKey] ?? {};
        currentMap[normalizedRecord.id] = normalizedRecord;
        draft.submittedQuestionsByScope[scopeKey] = currentMap;
      }),
    );
  };

  const getThreadTurnBookmarks = (threadId: string | null): string[] => {
    if (!threadId) {
      return [];
    }
    return state.bookmarkedTurnNodeIdsByThread[threadId] ?? [];
  };

  const toggleTurnBookmark = (threadId: string | null, nodeId: string): void => {
    if (!threadId) {
      return;
    }
    const existing = state.bookmarkedTurnNodeIdsByThread[threadId] ?? [];
    const isBookmarked = existing.includes(nodeId);
    const nextList = isBookmarked
      ? existing.filter((entry) => entry !== nodeId)
      : [...existing, nodeId];
    setState("bookmarkedTurnNodeIdsByThread", threadId, nextList);
    try {
      const snapshot: Record<string, string[]> = {};
      for (const [key, list] of Object.entries(state.bookmarkedTurnNodeIdsByThread)) {
        if (list.length > 0) {
          snapshot[key] = list;
        }
      }
      localStorage.setItem("batten-turn-bookmarks", JSON.stringify(snapshot));
    } catch {
      // Ignore storage quota errors.
    }
    showToast(isBookmarked ? "Bookmark removed" : "Turn bookmarked");
  };

  const togglePinProject = (projectKey: string): void => {
    const isPinned = state.pinnedProjectKeys.includes(projectKey);
    const next = isPinned
      ? state.pinnedProjectKeys.filter((entry) => entry !== projectKey)
      : [projectKey, ...state.pinnedProjectKeys];
    setState("pinnedProjectKeys", next);
    try {
      localStorage.setItem("batten-pinned-projects", JSON.stringify(next));
    } catch {
      // Ignore storage quota errors.
    }
    showToast(isPinned ? "Unpinned project" : "Pinned project");
  };

  const toggleThreadUnread = (threadId: string): void => {
    const isMarked = state.threadStatusById[threadId] === "done";
    setState(
      produce((draft) => {
        if (isMarked) {
          delete draft.threadStatusById[threadId];
        } else {
          draft.threadStatusById[threadId] = "done";
        }
      }),
    );
    showToast(isMarked ? "Marked read" : "Marked unread");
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

  const archiveProjectThreads = async (
    projectKey: string,
    projectLabel: string,
  ): Promise<void> => {
    const targets = state.threads.filter((thread) => {
      if (thread.archived) {
        return false;
      }
      if (projectKey === "__general__") {
        return isScratchDirectory(thread.workingDirectory);
      }
      return (
        !isScratchDirectory(thread.workingDirectory) &&
        normalizePathForCompare(resolveProjectDisplayDirectory(thread.workingDirectory)) ===
          normalizePathForCompare(projectKey)
      );
    });
    if (targets.length === 0) {
      return;
    }
    try {
      await Promise.all(
        targets.map((thread) => patchThread(thread.id, { archived: true })),
      );
      if (state.activeThreadId && targets.some((entry) => entry.id === state.activeThreadId)) {
        openNewThread();
      }
      await refreshThreads();
      showToast(
        `Archived ${targets.length} thread${targets.length === 1 ? "" : "s"} from ${projectLabel}`,
      );
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to archive project threads");
    }
  };

  const refreshProjects = async (): Promise<void> => {
    try {
      const response = await fetchProjects();
      setState("knownProjects", mergeProjects(response.projects));
    } catch {
      // Keep existing project list on transient errors.
    }
  };

  const selectNewThreadProject = async (directory: string): Promise<void> => {
    const trimmed = directory.trim();
    setState("newThreadDirectory", trimmed);
    setState("newThreadWorkspaceMode", "default");
    if (!trimmed) {
      setState("newThreadProjectInfo", null);
      void refreshSkills(undefined);
      return;
    }
    void refreshSkills(trimmed);
    saveRecentProjectPath(trimmed);
    setState("knownProjects", (previous) =>
      mergeProjects([
        {
          path: trimmed,
          name: basenameOfPath(trimmed),
          isGitRepo: false,
          source: "recent",
        },
        ...previous,
      ]),
    );
    try {
      const info = await inspectProject(trimmed);
      if (normalizePathForCompare(state.newThreadDirectory) !== normalizePathForCompare(trimmed)) {
        return;
      }
      setState("newThreadProjectInfo", info);
      if (info.exists) {
        setState("knownProjects", (previous) =>
          previous.map((entry) =>
            normalizePathForCompare(entry.path) === normalizePathForCompare(trimmed)
              ? { ...entry, name: info.name, isGitRepo: info.isGitRepo }
              : entry,
          ),
        );
      }
    } catch {
      if (normalizePathForCompare(state.newThreadDirectory) === normalizePathForCompare(trimmed)) {
        setState("newThreadProjectInfo", null);
      }
    }
  };

  const refreshThreads = async (): Promise<void> => {
    const data = await fetchThreads();
    setState("threads", data.threads);
    setState("branchesByThread", data.branchesByThread);
  };

  const extractLatestReports = (nodes: SessionNode[], preserveExisting = false): void => {
    const lastVerifyNode = [...nodes]
      .reverse()
      .find(
        (node) =>
          node.kind === "system_note" && node.payload["subtype"] === "verify_report",
      );
    if (lastVerifyNode) {
      setState("latestVerify", lastVerifyNode.payload["report"] as VerifyGateReport);
    } else if (!preserveExisting) {
      setState("latestVerify", null);
    }
    const lastGoalNode = [...nodes]
      .reverse()
      .find((node) => node.kind === "goal_ledger");
    if (lastGoalNode) {
      const ledger = lastGoalNode.payload as unknown as GoalLedgerState;
      setState("goalLedger", ledger);
      setState("goalRunning", ledger.status === "running");
    } else if (!preserveExisting) {
      setState("goalLedger", null);
      setState("goalRunning", false);
    }
  };

  const openThread = async (
    threadId: string,
    options: { skipHistory?: boolean; branchId?: string } = {},
  ): Promise<void> => {
    const previousThreadId = state.activeThreadId;
    const targetThread = state.threads.find((entry) => entry.id === threadId);
    const branchId = options.branchId ?? targetThread?.activeBranchId;
    setState("view", "thread");
    setState("activeThreadId", threadId);
    setState("activeBranchId", branchId ?? null);
    const effectiveTargetBranch = branchId || "main";
    if (
      state.pendingNativeQuestion &&
      (state.pendingNativeQuestion.threadId !== threadId ||
        (state.pendingNativeQuestion.branchId || "main") !== effectiveTargetBranch)
    ) {
      setState("pendingNativeQuestion", null);
    }
    const requestId = ++activeThreadLoadId;
    const loadedProfiles = state.providers?.profiles ?? [];
    if (previousThreadId !== threadId) {
      if (loadedProfiles.length > 0) {
        const restored = resolveThreadModelSelection({
          thread: targetThread ?? null,
          nodes: [],
          profiles: loadedProfiles,
          fallbackEffort: state.selectedEffort,
        });
        if (restored) {
          applySelectionLocally(restored);
          pendingThreadModelRestoreId = null;
        } else {
          pendingThreadModelRestoreId = null;
        }
      } else {
        pendingThreadModelRestoreId = threadId;
      }
    }
    const cachedEntry =
      previousThreadId !== threadId ? readCachedThread(threadId, branchId ?? targetThread?.activeBranchId ?? null) : null;
    const hasWarmCache = Boolean(cachedEntry && cachedEntry.nodes.length > 0);
    if (previousThreadId !== threadId) {
      if (hasWarmCache && cachedEntry) {
        setState("nodes", cachedEntry.nodes);
        setState("liveDiff", cachedEntry.liveDiff);
        setState("threadTasks", cachedEntry.threadTasks ?? []);
        setState("threadLoading", false);
        setState("diffLoading", cachedEntry.liveDiff === null);
        const warmBranchId = branchId ?? targetThread?.activeBranchId ?? "main";
        syncDerivedWidgetAndQuestionState(threadId, warmBranchId, cachedEntry.nodes, {
          markExistingAsSeen: true,
        });
        extractLatestReports(cachedEntry.nodes, false);
      } else {
        setState("nodes", []);
        setState("liveDiff", null);
        setState("threadTasks", []);
        setState("threadLoading", true);
        setState("diffLoading", true);
      }
      setState("gitShipStatus", null);
      setState("diffComments", []);
      if (!hasWarmCache) {
        setState("latestVerify", null);
        setState("latestCritic", null);
      }
      setState("goalLedger", null);
      setState("goalRunning", false);
      setState("pendingNativeQuestion", null);
      setState("activeSubagentId", null);
      setState("activeFileView", null);
      setState("activeArtifactView", null);
      setState("openFileViews", {});
      setState("dismissedInspectorTabIds", []);
      setState("closedInspectorTabs", []);
      const corePinned = state.pinnedInspectorTabIds.filter((id) => !isFileTabId(id) && id !== NEW_TAB_ID);
      const resetTabIds = orderInspectorTabs(
        [...DEFAULT_INSPECTOR_TAB_IDS, ...corePinned],
        [...DEFAULT_INSPECTOR_TAB_IDS],
        corePinned,
      );
      setState("openInspectorTabIds", resetTabIds);
      if (!resetTabIds.includes(state.activeInspectorTabId)) {
        syncActiveTabState(resetTabIds[0] ?? "diff");
      }
      setState("quotedReply", null);
      if (state.traceScope === "thread") {
        setState("traces", []);
      }
      if (state.inspectorOpen && state.inspectorTab === "trace") {
        setState("tracesLoading", true);
      }
      if (state.streamingTurn && state.streamingTurn.threadId !== threadId) {
        setState("streamingTurn", null);
      }
    }
    if (typeof window !== "undefined" && window.innerWidth < 768) {
      setState("sidebarOpen", false);
      setState("inspectorOpen", false);
    } else {
      setState("inspectorOpen", true);
    }
    setState("modelPopoverOpen", false);
    setState(
      produce((draft) => {
        if (draft.threadStatusById[threadId] === "done") {
          delete draft.threadStatusById[threadId];
        }
      }),
    );
    setState("quickAddOpen", false);
    setState("moreMenuOpen", false);
    setState("appMenuOpen", false);
    setState("contextMenu", null);
    if (!options.skipHistory) {
      pushHistory({ view: "thread", threadId, settingsTab: state.settingsTab });
    }
    syncUrlForState("thread", threadId, state.settingsTab);

    // Fetch approvals non-blockingly so critical-path chat prose never waits on it.
    void refreshActivity();
    void fetchApprovals()
      .then((approvalsRes) => {
        if (requestId === activeThreadLoadId) {
          setState("pendingApprovals", approvalsRes.approvals);
        }
      })
      .catch(() => {
        // Ignore transient approvals fetch errors.
      });

    // Restore any pending interactive question for this thread/branch after reload or switch.
    void fetchPendingQuestions(threadId, effectiveTargetBranch)
      .then((pendingResponse) => {
        if (
          requestId !== activeThreadLoadId ||
          state.activeThreadId !== threadId ||
          (state.activeBranchId || "main") !== effectiveTargetBranch ||
          state.pendingNativeQuestion
        ) {
          return;
        }
        const latest = pendingResponse.questions[pendingResponse.questions.length - 1];
        if (latest) {
          setState("pendingNativeQuestion", latest as unknown as PendingNativeQuestion);
        }
      })
      .catch(() => {
        // Ignore transient pending-question fetch errors.
      });

    try {
      const inflightKey = threadCacheKey(threadId, branchId ?? targetThread?.activeBranchId ?? null);
      const inflight = inflightThreadPrefetches.get(inflightKey);
      const loadedNodes = inflight
        ? ((await inflight) ?? (await fetchThreadNodes(threadId, branchId)).nodes)
        : (await fetchThreadNodes(threadId, branchId)).nodes;
      if (requestId !== activeThreadLoadId) {
        return;
      }
      const loadedBranchId = branchId ?? targetThread?.activeBranchId ?? "main";
      upsertCachedThread(threadId, loadedBranchId, {
        nodes: loadedNodes,
        fetchedAt: Date.now(),
      });
      const currentLastId = state.nodes[state.nodes.length - 1]?.id;
      const nextLastId = loadedNodes[loadedNodes.length - 1]?.id;
      const nodesChanged =
        !hasWarmCache ||
        state.nodes.length !== loadedNodes.length ||
        currentLastId !== nextLastId;
      if (nodesChanged) {
        setState("nodes", loadedNodes);
        syncDerivedWidgetAndQuestionState(threadId, loadedBranchId, loadedNodes, {
          markExistingAsSeen: true,
        });
        extractLatestReports(loadedNodes, previousThreadId === threadId);
      }
      if (
        state.inspectorTab === "widget" &&
        (state.escalatedWidgetsByScope[buildWidgetScopeKey(threadId, loadedBranchId)]?.length ?? 0) === 0
      ) {
        syncActiveTabState(state.openInspectorTabIds.includes("diff") ? "diff" : (state.openInspectorTabIds[0] ?? "diff"));
      }
      const currentThreadRecord =
        state.threads.find((entry) => entry.id === threadId) ?? targetThread ?? null;
      const profilesAfterLoad = state.providers?.profiles ?? [];
      if (
        previousThreadId !== threadId &&
        !currentThreadRecord?.lastProfileId &&
        profilesAfterLoad.length > 0
      ) {
        const fallbackChoice = resolveThreadModelSelection({
          thread: currentThreadRecord,
          nodes: loadedNodes,
          profiles: profilesAfterLoad,
          fallbackEffort: state.selectedEffort,
        });
        if (fallbackChoice) {
          applySelectionLocally(fallbackChoice);
          updateLocalThreadModelFields(
            threadId,
            fallbackChoice.profileId,
            fallbackChoice.model,
            fallbackChoice.effort,
          );
        }
      }
    } catch (error) {
      if (requestId === activeThreadLoadId) {
        showToast(error instanceof Error ? error.message : "Failed to load thread");
      }
    } finally {
      if (requestId === activeThreadLoadId) {
        setState("threadLoading", false);
      }
    }
    if (requestId === activeThreadLoadId) {
      void refreshDiff(threadId);
      void refreshThreadTasks(threadId);
      if (state.inspectorOpen && state.inspectorTab === "trace") {
        void refreshTraces(threadId);
      }
    }
  };

  const openNewThread = (directory?: string): void => {
    setState("view", "new-thread");
    setState("activeThreadId", null);
    setState("activeBranchId", null);
    setState("nodes", []);
    setState("liveDiff", null);
    setState("diffLoading", false);
    setState("tracesLoading", false);
    setState("latestVerify", null);
    setState("latestCritic", null);
    setState("activeSubagentId", null);
    setState("pendingNativeQuestion", null);
    setState("quotedReply", null);
    setState("inspectorOpen", false);
    setState("contextMenu", null);
    setState("modelPopoverOpen", false);
    setState("quickAddOpen", false);
    setState("moreMenuOpen", false);
    setState("appMenuOpen", false);
    if (typeof window !== "undefined" && window.innerWidth < 768) {
      setState("sidebarOpen", false);
    }
    if (directory) {
      const targetDirectory = isScratchDirectory(directory)
        ? ""
        : resolveProjectDisplayDirectory(directory);
      void selectNewThreadProject(targetDirectory);
    } else {
      setState("newThreadDirectory", state.settings.defaultWorkingDirectory ?? "");
      const profiles = state.providers?.profiles ?? [];
      if (
        lastGlobalSelection &&
        profiles.some((entry) => entry.id === lastGlobalSelection!.profileId)
      ) {
        applySelectionLocally(lastGlobalSelection);
      }
    }
    pushHistory({ view: "new-thread", threadId: null, settingsTab: state.settingsTab });
    syncUrlForState("new-thread", null, state.settingsTab);
  };

  const openSettings = (tab: SettingsTab = state.settingsTab): void => {
    const wasInSettings = state.view === "settings";
    setState("view", "settings");
    setState("settingsTab", tab);
    setState("inspectorOpen", false);
    setState("contextMenu", null);
    setState("modelPopoverOpen", false);
    setState("quickAddOpen", false);
    setState("moreMenuOpen", false);
    setState("appMenuOpen", false);
    if (typeof window !== "undefined" && window.innerWidth < 768) {
      setState("sidebarOpen", false);
    }
    if (wasInSettings) {
      setState(
        produce((draft) => {
          const currentEntry = draft.navHistory[draft.navIndex];
          if (currentEntry && currentEntry.view === "settings") {
            currentEntry.settingsTab = tab;
          }
        }),
      );
    } else {
      pushHistory({ view: "settings", threadId: state.activeThreadId, settingsTab: tab });
    }
    syncUrlForState("settings", state.activeThreadId, tab);
    void refreshProviders();
    void refreshMcp();
    void refreshWebSearchStatus();
    void refreshTraces(state.activeThreadId ?? undefined);
    if (tab === "usage" || !state.usageReport) {
      void refreshUsage();
    }
  };

  const closeSettings = (): void => {
    if (state.view !== "settings") {
      return;
    }
    if (
      state.activeThreadId &&
      state.threads.some((entry) => entry.id === state.activeThreadId)
    ) {
      void openThread(state.activeThreadId);
      return;
    }
    openNewThread();
  };

  const handlePopState = (): void => {
    if (typeof window === "undefined" || state.authRequired || state.booting) {
      return;
    }
    const params = new URLSearchParams(window.location.search);
    const threadParam = params.get("thread");
    const settingsParam = params.get("settings");
    if (threadParam && state.threads.some((entry) => entry.id === threadParam)) {
      if (state.view !== "thread" || state.activeThreadId !== threadParam) {
        void openThread(threadParam, { skipHistory: true });
      }
      return;
    }
    if (settingsParam && VALID_SETTINGS_TABS.has(settingsParam)) {
      openSettings(settingsParam as SettingsTab);
      return;
    }
    if (state.view !== "new-thread") {
      openNewThread();
    }
  };

  const navigateHistory = (delta: number): void => {
    const nextIndex = state.navIndex + delta;
    const entry = state.navHistory[nextIndex];
    if (!entry) {
      return;
    }
    setState("navIndex", nextIndex);
    if (entry.view === "settings") {
      setState("view", "settings");
      setState("settingsTab", entry.settingsTab);
      setState("inspectorOpen", false);
      syncUrlForState("settings", state.activeThreadId, entry.settingsTab);
      return;
    }
    if (entry.view === "thread" && entry.threadId) {
      void openThread(entry.threadId, { skipHistory: true });
      return;
    }
    setState("view", "new-thread");
    setState("inspectorOpen", false);
    syncUrlForState("new-thread", null, state.settingsTab);
  };

  const handleWsEvent = (event: Record<string, unknown>): void => {
    const eventType = String(event["type"] ?? "");
    const eventThreadId = typeof event["threadId"] === "string" ? event["threadId"] : null;

    if (eventType === "settings_updated" && event["settings"]) {
      const updated = event["settings"] as AppSettings;
      setState("settings", updated);
      applyThemePreference(updated.theme);
      applyFontSizePreference(updated.fontSize);
      applyChatWidthPreference(updated.chatWidth);
      applyUiZoomPreference(updated.uiZoom);
      return;
    }

    if (eventType === "mcp_updated") {
      void refreshMcp();
    void refreshWebSearchStatus();
      return;
    }

    if (eventType === "thread_updated" && event["thread"]) {
      const updated = event["thread"] as ThreadRecord;
      setState(
        produce((draft) => {
          const index = draft.threads.findIndex((entry) => entry.id === updated.id);
          if (index >= 0) {
            draft.threads[index] = updated;
          }
          draft.threads.sort((left, right) => {
            if (left.pinned !== right.pinned) {
              return left.pinned ? -1 : 1;
            }
            return right.updatedAt.localeCompare(left.updatedAt);
          });
        }),
      );
      return;
    }

    if (eventType === "handoff_created" && eventThreadId === state.activeThreadId && event["node"]) {
      setState("nodes", (previous) => [...previous, event["node"] as SessionNode]);
      return;
    }

    if (
      eventType === "branch_truncated" &&
      eventThreadId !== null &&
      eventThreadId === state.activeThreadId &&
      Array.isArray(event["nodes"])
    ) {
      const truncatedNodes = event["nodes"] as SessionNode[];
      setState("nodes", truncatedNodes);
      syncDerivedWidgetAndQuestionState(eventThreadId, state.activeBranchId, truncatedNodes, {
        markExistingAsSeen: true,
      });
      return;
    }

    if (
      eventType === "node_appended" &&
      eventThreadId !== null &&
      eventThreadId === state.activeThreadId &&
      event["node"]
    ) {
      const appendedNode = event["node"] as SessionNode;
      const currentBranchId = state.activeBranchId || "main";
      const appendedBranchId = appendedNode.branchId || "main";
      if (appendedBranchId === currentBranchId) {
        setState(
          produce((draft) => {
            if (!draft.nodes.some((entry) => entry.id === appendedNode.id)) {
              draft.nodes.push(appendedNode);
            }
          }),
        );
        upsertCachedThread(eventThreadId, currentBranchId, {
          nodes: [...state.nodes],
          fetchedAt: Date.now(),
        });
        syncDerivedWidgetAndQuestionState(eventThreadId, currentBranchId, state.nodes);
        if (
          appendedNode.kind === "system_note" &&
          appendedNode.payload["subtype"] === "chat_widget"
        ) {
          const parsedWidget = ChatWidgetPayloadSchema.safeParse(appendedNode.payload["widget"]);
          if (parsedWidget.success) {
            let sanitizedHasTabsOrFilters = false;
            if (parsedWidget.data.tier === 3 && parsedWidget.data.html) {
              sanitizedHasTabsOrFilters = sanitizeWidgetHtmlAndCss(
                parsedWidget.data.html,
              ).hasTabsOrFilters;
            }
            const decision = evaluateWidgetEscalation({
              widget: parsedWidget.data,
              sanitizedHasTabsOrFilters,
            });
            if (decision.escalated && decision.primaryReason) {
              escalateWidget(
                eventThreadId,
                currentBranchId,
                parsedWidget.data,
                decision.primaryReason,
                { openInspector: true },
              );
            }
          }
        }
        if (
          appendedNode.kind === "system_note" &&
          appendedNode.payload["subtype"] === "asking_submission"
        ) {
          const questionId =
            typeof appendedNode.payload["questionId"] === "string"
              ? appendedNode.payload["questionId"]
              : "";
          if (questionId && state.pendingNativeQuestion?.questionId === questionId) {
            setState("pendingNativeQuestion", null);
          }
        }
      }
      return;
    }

    if (eventType === "schedules_updated" && Array.isArray(event["schedules"])) {
      const activeOnly = (event["schedules"] as ScheduleRecord[]).filter(
        (entry) => entry.status === "active" || entry.status === "paused",
      );
      setState("schedules", activeOnly);
      return;
    }

    if (eventType === "background_tasks_updated" && Array.isArray(event["tasks"])) {
      setState("backgroundTasks", event["tasks"] as BackgroundTaskRecord[]);
      if (typeof event["maxConcurrent"] === "number") {
        setState("maxConcurrentBackgroundTasks", event["maxConcurrent"]);
      }
      return;
    }

    if (eventType === "prompt_suggestion_updated" && eventThreadId) {
      const suggestionText =
        typeof event["suggestion"] === "string" ? event["suggestion"].trim() : "";
      const eventBranchId = String(event["branchId"] ?? "");
      const eventTurnId = typeof event["turnId"] === "string" ? event["turnId"] : null;
      setState(
        produce((draft) => {
          draft.promptSuggestionsByThread[eventThreadId] = suggestionText
            ? { branchId: eventBranchId, turnId: eventTurnId, text: suggestionText }
            : null;
        }),
      );
      return;
    }

    if (eventType === "swarm_update" && eventThreadId && event["swarm"]) {
      const swarm = event["swarm"] as SwarmRunRecord;
      setState(
        produce((draft) => {
          const existing = draft.swarmsByThread[eventThreadId] ?? [];
          draft.swarmsByThread[eventThreadId] = [
            swarm,
            ...existing.filter((entry) => entry.id !== swarm.id),
          ].slice(0, 10);
        }),
      );
      return;
    }

    if (eventType === "goal_round_updated" && eventThreadId && event["ledger"]) {
      const ledger = event["ledger"] as GoalLedgerState;
      setState(
        produce((draft) => {
          if (ledger.status === "running" || ledger.status === "paused") {
            draft.activeGoalsByThread[eventThreadId] = ledger;
          } else {
            delete draft.activeGoalsByThread[eventThreadId];
          }
        }),
      );
      if (eventThreadId === state.activeThreadId) {
        setState("goalLedger", ledger);
        setState("goalRunning", ledger.status === "running");
        if (event["nodeId"]) {
          void fetchThreadNodes(eventThreadId, state.activeBranchId ?? undefined)
            .then((response) => {
              if (state.activeThreadId === eventThreadId) {
                setState("nodes", response.nodes);
              }
            })
            .catch(() => {});
        }
      }
      return;
    }

    if (eventType === "goal_completed" && eventThreadId) {
      const status = String(event["status"] ?? "failed");
      const spentUsd = typeof event["spentUsd"] === "number" ? event["spentUsd"] : 0;
      const roundsRun = typeof event["roundsRun"] === "number" ? event["roundsRun"] : 0;
      void refreshActivity();
      if (
        status !== "paused" &&
        typeof document !== "undefined" &&
        document.hidden
      ) {
        const goalLabel = String(event["goal"] ?? "Goal").slice(0, 90);
        const costNote = spentUsd > 0 ? ` ($${spentUsd.toFixed(3)})` : "";
        void dispatchSystemNotification({
          id: `goal-${eventThreadId}-${Date.now()}`,
          title: status === "verified" ? "Goal verified" : `Goal ${status.replace(/_/g, " ")}`,
          body: `${goalLabel} (${roundsRun} rounds)${costNote}`,
          kind: "turn_completed",
          threadId: eventThreadId,
        });
      }
      return;
    }

    if (eventType === "schedule_fired" && eventThreadId) {
      void refreshActivity();
      if (typeof document !== "undefined" && document.hidden) {
        const label = String(event["label"] ?? "Scheduled check").slice(0, 90);
        const preview = String(event["preview"] ?? "").slice(0, 140);
        void dispatchSystemNotification({
          id: `sched-${String(event["scheduleId"] ?? Date.now())}-${Date.now()}`,
          title: label,
          body: preview || "Scheduled check completed.",
          kind: "turn_completed",
          threadId: eventThreadId,
        });
      }
      return;
    }

    if (eventType === "turn_receipt" && eventThreadId === state.activeThreadId && event["nodeId"] && event["receipt"]) {
      const targetNodeId = String(event["nodeId"]);
      const receipt = event["receipt"] as TurnReceiptView;
      setState("nodes", (previous) =>
        previous.map((node) =>
          node.id === targetNodeId
            ? { ...node, payload: { ...node.payload, receipt } }
            : node,
        ),
      );
      return;
    }

    if (eventType === "user_question_requested" && event["request"]) {
      const request = event["request"] as PendingNativeQuestion;
      if (
        eventThreadId === state.activeThreadId &&
        (request.branchId || "main") === (state.activeBranchId || "main")
      ) {
        setState("pendingNativeQuestion", request);
      }
      if (typeof document !== "undefined" && document.hidden) {
        const primaryQuestion = normalizePendingNativeQuestion(request)[0];
        const optionActions = (primaryQuestion?.options ?? [])
          .slice(0, 3)
          .map((option, index) => ({ id: `option:${index}`, text: option.label }));
        void dispatchSystemNotification({
          id: `question-${request.questionId}`,
          title: "Input needed",
          body: (primaryQuestion?.question || "Agent asked a question").slice(0, 140),
          kind: "question",
          threadId: request.threadId,
          questionId: request.questionId,
          actions: optionActions,
          hasReply: true,
          replyPlaceholder: "Type a custom answer...",
        });
      }
      return;
    }

    if (eventType === "user_question_resolved" && eventThreadId === state.activeThreadId) {
      const questionId = String(event["questionId"] ?? "");
      if (state.pendingNativeQuestion?.questionId === questionId) {
        setState("pendingNativeQuestion", null);
      }
      return;
    }

    if (eventType === "verify_completed" && eventThreadId && eventThreadId === state.activeThreadId && event["report"]) {
      const report = event["report"] as VerifyGateReport;
      setState("latestVerify", report);
      setState("verifyRunning", false);
      if (report.results.length > 0) {
        void fetchThreadNodes(eventThreadId, state.activeBranchId ?? undefined)
          .then((response) => {
            if (state.activeThreadId === eventThreadId) {
              setState("nodes", response.nodes);
            }
          })
          .catch(() => {
            // Keep existing nodes if background refresh fails.
          });
      }
      void refreshTraces(eventThreadId);
      return;
    }

    if (eventType === "critic_completed" && eventThreadId && eventThreadId === state.activeThreadId && event["review"]) {
      setState("latestCritic", event["review"] as CriticReviewResult);
      setState("criticRunning", false);
      void refreshTraces(eventThreadId);
      return;
    }

    if (eventType === "workspace_updated" && eventThreadId && eventThreadId === state.activeThreadId) {
      void refreshDiff(eventThreadId);
      void refreshThreads();
      return;
    }

    if (eventType === "tasks_updated" && eventThreadId && eventThreadId === state.activeThreadId) {
      if (Array.isArray(event["tasks"])) {
        const nextTasks = event["tasks"] as ThreadTask[];
        setState("threadTasks", nextTasks);
        upsertCachedThread(eventThreadId, state.activeBranchId || "main", {
          threadTasks: nextTasks,
        });
      } else {
        void refreshThreadTasks(eventThreadId);
      }
      return;
    }

    if (eventType === "terminal_output" && eventThreadId === state.activeThreadId) {
      const stream = event["stream"] === "stderr" ? "stderr" : "stdout";
      appendTerminalLine(
        String(event["execId"] ?? "term"),
        stream,
        String(event["chunk"] ?? ""),
      );
      return;
    }

    if (eventType === "terminal_exit" && eventThreadId === state.activeThreadId) {
      const exitCode = event["exitCode"];
      appendTerminalLine(
        String(event["execId"] ?? "term"),
        "system",
        `Exited with code ${String(exitCode ?? "unknown")}`,
      );
      setState("activeTerminalExecId", null);
      return;
    }

    if (eventType === "approval_requested" && event["request"]) {
      const request = event["request"] as ApprovalRequest;
      setState(
        produce((draft) => {
          if (!draft.pendingApprovals.some((entry) => entry.approvalId === request.approvalId)) {
            draft.pendingApprovals.push(request);
          }
        }),
      );
      if (typeof document !== "undefined" && document.hidden) {
        const summary = (request.command || request.toolName).replace(/\s+/g, " ").trim().slice(0, 140);
        void dispatchSystemNotification({
          id: `approval-${request.approvalId}`,
          title: "Approval needed",
          body: summary,
          kind: "approval",
          threadId: request.threadId,
          approvalId: request.approvalId,
          actions: [
            { id: "allow_once", text: "Allow once" },
            { id: "always_allow", text: "Always allow" },
            { id: "deny_and_continue", text: "Deny" },
          ],
          hasReply: true,
          replyPlaceholder: "Deny & reply with instructions...",
        });
      }
      return;
    }

    if (eventType === "approval_resolved" && event["decision"]) {
      const decision = event["decision"] as { approvalId: string };
      setState("pendingApprovals", (previous) =>
        previous.filter((entry) => entry.approvalId !== decision.approvalId),
      );
      return;
    }

    if (eventThreadId) {
      if (eventType === "turn_started") {
        setState(
          produce((draft) => {
            draft.runningThreadIds[eventThreadId] = true;
            delete draft.threadStatusById[eventThreadId];
          }),
        );
      } else if (eventType === "turn_completed") {
        const eventTurnId = typeof event["turnId"] === "string" ? event["turnId"] : "";
        const activeStream = state.streamingTurn;
        const isStaleCompletion =
          activeStream !== null &&
          activeStream.threadId === eventThreadId &&
          ((activeStream.turnId === "pending" && localSubmittingThreadIds.has(eventThreadId)) ||
            (eventTurnId.length > 0 &&
              activeStream.turnId.length > 0 &&
              activeStream.turnId !== "pending" &&
              activeStream.turnId !== eventTurnId));
        if (isStaleCompletion) {
          return;
        }
        const completionStatus = String(event["status"] ?? "completed");
        if (state.streamingTurn?.threadId === eventThreadId) {
          setState("streamingTurn", null);
        }
        setState(
          produce((draft) => {
            delete draft.runningThreadIds[eventThreadId];
            if (completionStatus === "failed") {
              draft.threadStatusById[eventThreadId] = "error";
            } else if (
              completionStatus === "completed" &&
              (eventThreadId !== state.activeThreadId ||
                (typeof document !== "undefined" && document.hidden))
            ) {
              draft.threadStatusById[eventThreadId] = "done";
            }
          }),
        );
        if (eventThreadId !== state.activeThreadId) {
          void refreshThreads();
        }
      } else if (eventType === "daemon_error") {
        if (state.streamingTurn?.threadId === eventThreadId) {
          setState("streamingTurn", null);
        }
        setState(
          produce((draft) => {
            delete draft.runningThreadIds[eventThreadId];
            draft.threadStatusById[eventThreadId] = "error";
          }),
        );
      }
    }

    if (eventThreadId !== state.activeThreadId) {
      return;
    }

    if (eventType === "turn_started") {
      setState(
        produce((draft) => {
          if (eventThreadId) {
            draft.promptSuggestionsByThread[eventThreadId] = null;
          }
        }),
      );
      setState("streamingTurn", {
        threadId: eventThreadId as string,
        branchId: String(event["branchId"] ?? ""),
        turnId: String(event["turnId"] ?? ""),
        profileId: String(event["profileId"] ?? ""),
        model: String(event["model"] ?? ""),
        startedAtMs: Date.now(),
        text: "",
        reasoning: "",
        tools: [],
        subagents: [],
        compactedCount: 0,
      });
      return;
    }

    if (eventType === "context_compacted" && state.streamingTurn) {
      setState("streamingTurn", "compactedCount", (previous) => previous + 1);
      return;
    }

    if (eventType === "subagent_event" && state.streamingTurn) {
      const subagentId = String(event["subagentId"] ?? "");
      const status = String(event["status"] ?? "started") as "started" | "delta" | "completed" | "failed";
      setState(
        produce((draft) => {
          if (!draft.streamingTurn || !subagentId) {
            return;
          }
          const existing = draft.streamingTurn.subagents.find(
            (entry) => entry.subagentId === subagentId,
          );
          if (status === "started") {
            if (!existing) {
              draft.streamingTurn.subagents.push({
                subagentId,
                role: String(event["role"] ?? "Subagent"),
                model: typeof event["model"] === "string" ? event["model"] : null,
                effort: typeof event["effort"] === "string" ? event["effort"] : null,
                status: "started",
                text: "",
                durationMs: null,
                createdAt: new Date().toISOString(),
              });
            }
          } else if (status === "delta") {
            if (existing && typeof event["textDelta"] === "string") {
              existing.text = (existing.text + event["textDelta"]).slice(-16_384);
            }
          } else {
            const finalText = typeof event["finalText"] === "string" ? event["finalText"] : existing?.text ?? "";
            const durationMs = typeof event["durationMs"] === "number" ? event["durationMs"] : null;
            if (existing) {
              existing.status = status === "failed" ? "failed" : "completed";
              existing.text = finalText;
              existing.durationMs = durationMs;
            } else {
              draft.streamingTurn.subagents.push({
                subagentId,
                role: String(event["role"] ?? "Subagent"),
                model: typeof event["model"] === "string" ? event["model"] : null,
                effort: typeof event["effort"] === "string" ? event["effort"] : null,
                status: status === "failed" ? "failed" : "completed",
                text: finalText,
                durationMs,
                createdAt: new Date().toISOString(),
              });
            }
          }
        }),
      );
      return;
    }

    if (eventType === "text_delta" && state.streamingTurn) {
      const delta = String(event["delta"] ?? "");
      setState("streamingTurn", "text", (previous) => previous + delta);
      return;
    }

    if (eventType === "reasoning_delta" && state.streamingTurn) {
      const delta = String(event["delta"] ?? "");
      setState("streamingTurn", "reasoning", (previous) => previous + delta);
      return;
    }

    if (eventType === "tool_started" && state.streamingTurn) {
      const callId = String(event["callId"] ?? "");
      setState(
        produce((draft) => {
          if (!draft.streamingTurn) {
            return;
          }
          draft.streamingTurn.tools.push({
            callId,
            toolName: String(event["toolName"] ?? "tool"),
            arguments: (event["arguments"] as Record<string, unknown>) ?? {},
            status: "running",
            summary: "",
            outputTail: "",
            exitCode: null,
          });
        }),
      );
      return;
    }

    if (eventType === "tool_output" && state.streamingTurn) {
      const callId = String(event["callId"] ?? "");
      const chunk = String(event["chunk"] ?? "");
      setState(
        produce((draft) => {
          const tool = draft.streamingTurn?.tools.find((entry) => entry.callId === callId);
          if (tool) {
            tool.outputTail = (tool.outputTail + chunk).slice(-1200);
          }
        }),
      );
      return;
    }

    if (eventType === "tool_finished" && state.streamingTurn) {
      const callId = String(event["callId"] ?? "");
      setState(
        produce((draft) => {
          const tool = draft.streamingTurn?.tools.find((entry) => entry.callId === callId);
          if (tool) {
            tool.status = (event["status"] as "ok" | "error" | "blocked") ?? "ok";
            tool.summary = String(event["summary"] ?? "");
            tool.exitCode = typeof event["exitCode"] === "number" ? event["exitCode"] : null;
            const rawOutput = event["output"];
            if (typeof rawOutput === "string" && rawOutput.length > 0 && tool.outputTail.length === 0) {
              tool.outputTail = rawOutput.slice(-1200);
            }
          }
        }),
      );
      return;
    }

    if (eventType === "file_diff" && eventThreadId) {
      void refreshDiff(eventThreadId);
      return;
    }

    if (eventType === "turn_completed" && eventThreadId) {
      setState("streamingTurn", null);
      if (state.settings.agentSound) {
        playAgentDoneSound(state.settings.agentSoundPreset, state.settings.agentSoundCustomDataUrl);
      }
      if (typeof document !== "undefined" && document.hidden) {
        const threadTitle =
          state.threads.find((entry) => entry.id === eventThreadId)?.title ?? "Thread";
        void dispatchSystemNotification({
          id: `done-${eventThreadId}-${Date.now()}`,
          title: "Finished",
          body: threadTitle,
          kind: "turn_completed",
          threadId: eventThreadId,
          hasReply: true,
          replyPlaceholder: "Send a follow-up...",
        });
      }
      void (async () => {
        const nodeResponse = await fetchThreadNodes(eventThreadId, state.activeBranchId ?? undefined);
        if (state.activeThreadId === eventThreadId) {
          setState("nodes", nodeResponse.nodes);
          syncDerivedWidgetAndQuestionState(
            eventThreadId,
            state.activeBranchId,
            nodeResponse.nodes,
          );
          extractLatestReports(nodeResponse.nodes, true);
        }
        await Promise.all([refreshDiff(eventThreadId), refreshTraces(eventThreadId), refreshThreads()]);
        if (state.view === "settings" && state.settingsTab === "usage") {
          void refreshUsage();
        }
        if (
          !state.interruptingThreadIds[eventThreadId] &&
          !localSubmittingThreadIds.has(eventThreadId)
        ) {
          await drainQueuedPromptsForThread(eventThreadId);
        }
      })();
      return;
    }

    if (eventType === "daemon_error") {
      setState("streamingTurn", null);
      showToast(String(event["message"] ?? "Daemon error"));
    }
  };

  const startSocket = (): void => {
    socketHandle?.close();
    socketHandle = connectDaemonSocket({
      onOpen: () => {
        setState("connectionState", "connected");
        setState("reconnectSeconds", 0);
        if (reconnectTickTimer) {
          clearInterval(reconnectTickTimer);
          reconnectTickTimer = null;
        }
        if (state.initialBuildId) {
          void fetchHealth()
            .then((nextHealth) => {
              if (
                nextHealth.buildId &&
                state.initialBuildId &&
                nextHealth.buildId !== state.initialBuildId
              ) {
                setState("updateAvailable", true);
              }
            })
            .catch(() => {});
        }
        void reconcileQueuedPrompts();
      },
      onEvent: handleWsEvent,
      onClose: () => {
        setState("connectionState", "reconnecting");
        setState("reconnectSeconds", 2);
        if (!reconnectTickTimer) {
          reconnectTickTimer = setInterval(() => {
            setState("reconnectSeconds", (previous) => (previous > 1 ? previous - 1 : 2));
          }, 1000);
        }
      },
    });
  };

  const bootstrap = async (): Promise<void> => {
    setState("booting", true);
    const hadHashToken =
      typeof window !== "undefined" && window.location.hash.includes("token=");
    const tokenExchanged = await extractAndExchangeHashToken();
    try {
      const health = await fetchHealth();
      setState("health", health);
      if (health.authRequired === true) {
        setState("authRequired", true);
        if (hadHashToken && !tokenExchanged) {
          setState("authError", formatApiErrorMessage("invalid_token"));
        }
        return;
      }

      const [settingsRes, providersRes, threadsRes, approvalsRes] = await Promise.all([
        fetchSettings(),
        fetchProviders(),
        fetchThreads(),
        fetchApprovals(),
      ]);
      setState("authRequired", false);
      setState("authError", null);
      if (health.buildId && !state.initialBuildId) {
        setState("initialBuildId", health.buildId);
      }
      setState("settings", settingsRes.settings);
      applyThemePreference(settingsRes.settings.theme);
      applyFontSizePreference(settingsRes.settings.fontSize);
      applyChatWidthPreference(settingsRes.settings.chatWidth);
      applyUiZoomPreference(settingsRes.settings.uiZoom);
      setState("providers", providersRes);
      pickDefaultProvider(providersRes, settingsRes.settings);
      void refreshActivity();
      setState("threads", threadsRes.threads);
      setState("branchesByThread", threadsRes.branchesByThread);
      setState("pendingApprovals", approvalsRes.approvals);
      if (!state.newThreadDirectory) {
        const preferred = settingsRes.settings.defaultWorkingDirectory ?? "";
        if (preferred) {
          setState("newThreadDirectory", preferred);
        }
      }
      if (state.newThreadDirectory.trim()) {
        void inspectProject(state.newThreadDirectory.trim())
          .then((info) => {
            if (state.newThreadDirectory.trim()) {
              setState("newThreadProjectInfo", info);
            }
          })
          .catch(() => {});
      }
      void refreshProjects();
      void refreshSkills(state.newThreadDirectory.trim() || undefined);
      void refreshMcp();
      void refreshWebSearchStatus();
      void refreshMetrics();
      void refreshUsage();
      startSocket();

      if (typeof window !== "undefined") {
        const params = new URLSearchParams(window.location.search);
        const requestedThreadId = params.get("thread");
        const requestedSettingsTab = params.get("settings");
        if (
          requestedThreadId &&
          threadsRes.threads.some((entry) => entry.id === requestedThreadId)
        ) {
          await openThread(requestedThreadId, { skipHistory: true });
        } else if (
          requestedSettingsTab &&
          VALID_SETTINGS_TABS.has(requestedSettingsTab)
        ) {
          openSettings(requestedSettingsTab as SettingsTab);
        } else if (requestedThreadId || requestedSettingsTab) {
          syncUrlForState(state.view, state.activeThreadId, state.settingsTab);
        }
      }
      if (!settingsRes.settings.onboardingCompleted && threadsRes.threads.length === 0) {
        setState("quickStartModalOpen", true);
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setState("authRequired", true);
        if (hadHashToken && !tokenExchanged) {
          setState("authError", formatApiErrorMessage("invalid_token"));
        }
      } else {
        setState("authError", error instanceof Error ? error.message : "Failed to connect to daemon");
      }
    } finally {
      setState("booting", false);
    }
  };

  const refreshMetrics = async (): Promise<void> => {
    try {
      const metrics = await fetchMetrics();
      setState("metrics", metrics);
    } catch {
      // Ignore transient error.
    }
  };

  const refreshConnectionStatus = async (): Promise<void> => {
    try {
      const [health, metrics] = await Promise.all([fetchHealth(), fetchMetrics()]);
      setState("health", health);
      setState("metrics", metrics);
      setState("connectionState", "connected");
      showToast("Connection refreshed");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to refresh connection");
    }
  };

  const unlockWithToken = async (token: string): Promise<void> => {
    setState("authError", null);
    try {
      await createAuthSession(token.trim());
      await bootstrap();
    } catch (error) {
      setState(
        "authError",
        error instanceof Error ? error.message : formatApiErrorMessage("invalid_token"),
      );
    }
  };

  const addDiffComment = (item: Omit<DiffCommentItem, "id">): void => {
    const id = `dc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setState("diffComments", (previous) => [...previous, { ...item, id }]);
    showToast(`Added comment on ${item.filePath}:${item.lineNumber}`);
  };

  const removeDiffComment = (commentId: string): void => {
    setState("diffComments", (previous) => previous.filter((entry) => entry.id !== commentId));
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

  const appendComposerDraft = (snippet: string): void => {
    const trimmed = snippet.trim();
    if (!trimmed) {
      return;
    }
    setState("composerDraft", (previous) =>
      previous.trim().length > 0 ? `${previous.trim()}\n${trimmed}` : trimmed,
    );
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
      showToast(options?.replayFork ? "Started replay-fork /goal (2 branches)" : "Started verified /goal loop");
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
      await answerNativeQuestion(question.threadId, question.questionId, answer);
    } catch (answerError) {
      showToast(answerError instanceof Error ? answerError.message : "Failed to submit answer");
    }
  };

  const submitPrompt = async (
    explicitText?: string,
    options?: {
      retryFromUserNodeId?: string;
      midTurnBehavior?: FollowUpBehavior;
      hiddenUserPrompt?: boolean;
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
    if (rawDraftText === "/new") {
      setState("composerDraft", "");
      openNewThread();
      return;
    }
    if (rawDraftText === "/settings") {
      setState("composerDraft", "");
      openSettings("general");
      return;
    }
    if (rawDraftText === "/tasks") {
      setState("composerDraft", "");
      if (state.activeThreadId) {
        openInspectorTab("tasks");
      }
      return;
    }
    if (rawDraftText === "/undo") {
      setState("composerDraft", "");
      if (state.activeThreadId) {
        await handleTimeTravelUndo(state.activeThreadId);
      }
      return;
    }
    if (rawDraftText === "/redo") {
      setState("composerDraft", "");
      if (state.activeThreadId) {
        await handleTimeTravelRedo(state.activeThreadId);
      }
      return;
    }
    if (rawDraftText === "/compact") {
      setState("composerDraft", "");
      if (state.activeThreadId) {
        await handleCompactThread(state.activeThreadId);
      }
      return;
    }
    if (rawDraftText === "/schedule") {
      setState("composerDraft", "");
      openSchedulePanel();
      return;
    }
    if (rawDraftText.startsWith("/loop ") || rawDraftText === "/loop") {
      const parsedLoop = parseLoopSlashCommand(rawDraftText);
      if (!parsedLoop.ok) {
        showToast(parsedLoop.error);
        return;
      }
      if (!state.activeThreadId) {
        showToast("Open or create a thread first to run /loop");
        return;
      }
      setState("composerDraft", "");
      await createThreadSchedule({
        threadId: state.activeThreadId,
        branchId: state.activeBranchId ?? "main",
        cronExpression: parsedLoop.cronExpression,
        prompt: parsedLoop.prompt,
        executionMode: parsedLoop.executionMode,
        expiresInHours: parsedLoop.expiresInHours,
      });
      openSchedulePanel();
      return;
    }
    if (rawDraftText.startsWith("/swarm ") || rawDraftText === "/swarm") {
      const parsedSwarm = parseSwarmSlashCommand(rawDraftText);
      if (!parsedSwarm.ok) {
        showToast(parsedSwarm.error);
        return;
      }
      setState("composerDraft", "");
      if (state.activeThreadId) {
        await startSwarm(state.activeThreadId, parsedSwarm.goal, {
          preset: parsedSwarm.preset,
          maxParallelWorkers: parsedSwarm.maxParallelWorkers,
          plannerProviderId: parsedSwarm.plannerProviderId,
          plannerModel: parsedSwarm.plannerModel,
          workerProviderId: parsedSwarm.workerProviderId,
          workerModel: parsedSwarm.workerModel,
          verifierProviderId: parsedSwarm.verifierProviderId,
          verifierModel: parsedSwarm.verifierModel,
        });
      } else {
        showToast("Open or create a thread first to run /swarm");
      }
      return;
    }
    if (rawDraftText.startsWith("/goal ") || rawDraftText === "/goal") {
      const parsedGoal = parseGoalSlashCommand(rawDraftText);
      if (!parsedGoal.ok) {
        showToast(parsedGoal.error);
        return;
      }
      setState("composerDraft", "");
      if (state.activeThreadId) {
        openInspectorTab("tasks");
        await startGoal(state.activeThreadId, parsedGoal.goal, {
          replayFork: parsedGoal.replayFork,
          maxRounds: parsedGoal.maxRounds,
          maxBudgetUsd: parsedGoal.maxBudgetUsd,
          maxDurationMinutes: parsedGoal.maxDurationMinutes,
        });
      } else {
        showToast("Open or create a thread first to run /goal");
      }
      return;
    }
    if (rawDraftText === "/checks") {
      setState("composerDraft", "");
      if (state.activeThreadId) {
        openInspectorTab("diff");
        await triggerVerify(state.activeThreadId);
      }
      return;
    }
    if (rawDraftText === "/review") {
      setState("composerDraft", "");
      if (state.activeThreadId) {
        openInspectorTab("diff");
        await triggerCritic(state.activeThreadId);
      }
      return;
    }
    if (rawDraftText === "/fork") {
      setState("composerDraft", "");
      if (state.activeThreadId) {
        void handleQuickFork({
          threadId: state.activeThreadId,
          workspaceMode: "current",
        });
      }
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
    const promptText = [quotePrefix + rawDraftText, diffCommentBlock, ...attachmentRefs, annotationBlock]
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
          setState("nodes", (previous) =>
            previous.filter((entry) => entry.id !== optimisticId),
          );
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
      await startTurn(threadId, {
        profileId: state.selectedProfileId,
        prompt: promptText,
        model: state.selectedModel || undefined,
        reasoningEffort: state.selectedEffort,
        mode: state.selectedMode,
        branchId: state.activeBranchId ?? undefined,
        ...(retryFromUserNodeId ? { retryFromUserNodeId } : {}),
        ...(isHiddenUserPrompt ? { hiddenUserPrompt: true } : {}),
      });
      removeFirstMatchingQueuedPrompt(threadId, promptText);
      const nodeResponse = await fetchThreadNodes(threadId, state.activeBranchId ?? undefined);
      setState("nodes", nodeResponse.nodes);
    } catch (error) {
      if (previousNodesSnapshot) {
        setState("nodes", previousNodesSnapshot);
      } else if (optimisticId) {
        setState("nodes", (previous) =>
          previous.filter((entry) => entry.id !== optimisticId),
        );
      }
      if (error instanceof ApiError && error.status === 409) {
        if (state.streamingTurn?.threadId === threadId && state.streamingTurn.turnId === "pending") {
          setState("streamingTurn", null);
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
    const lastUserNode = [...state.nodes]
      .reverse()
      .find((node) => node.kind === "user_message");
    const fallbackPrompt =
      typeof lastUserNode?.payload["text"] === "string"
        ? lastUserNode.payload["text"]
        : "";
    const promptToRestart = (activeStream.promptText ?? fallbackPrompt).trim();
    setState("modelPopoverOpen", false);
    try {
      await cancelTurn(threadId);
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
    await new Promise((resolve) => setTimeout(resolve, 150));
    if (promptToRestart.length > 0 && state.activeThreadId === threadId) {
      await submitPrompt(promptToRestart);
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
        const verdict: string = criticResponse.review.verdict ?? criticResponse.review.status ?? "error";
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

  const updateSettings = async (patch: Partial<AppSettings>): Promise<void> => {
    try {
      const settingsResponse = await patchSettings(patch);
      setState("settings", settingsResponse.settings);
      if (patch.theme) {
        applyThemePreference(settingsResponse.settings.theme);
      }
      if (patch.fontSize) {
        applyFontSizePreference(settingsResponse.settings.fontSize);
      }
      if (patch.chatWidth) {
        applyChatWidthPreference(settingsResponse.settings.chatWidth);
      }
      if (patch.uiZoom !== undefined) {
        applyUiZoomPreference(settingsResponse.settings.uiZoom);
      }
      if (patch.defaultMode) {
        setState("selectedMode", settingsResponse.settings.defaultMode);
      }
      if (patch.defaultEffort) {
        setState("selectedEffort", settingsResponse.settings.defaultEffort);
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to save settings");
    }
  };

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

  interface PendingThreadMove {
    threadId: string;
    previousDirectory: string;
    targetDirectory: string;
    previousOrderByGroup: Record<string, string[]>;
    targetLabel: string;
    timer: ReturnType<typeof setTimeout>;
  }

  const pendingThreadMoves = new Map<string, PendingThreadMove>();
  const THREAD_MOVE_UNDO_WINDOW_MS = 5000;

  const normalizeDirectoryKey = (directory: string): string =>
    resolveProjectDisplayDirectory(directory)
      .trim()
      .replaceAll("\\", "/")
      .replace(/\/+$/, "")
      .toLowerCase();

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

  const adjustUiZoom = async (delta: 1 | -1 | 0): Promise<void> => {
    const nextZoom =
      delta === 0 ? 1 : stepUiZoom(state.settings.uiZoom ?? 1, delta);
    applyUiZoomPreference(nextZoom);
    await updateSettings({ uiZoom: nextZoom });
    showToast(`Zoom ${formatUiZoomPercent(clampUiZoom(nextZoom))}`);
  };

  const dispatchSystemNotification = async (payload: {
    id: string;
    title: string;
    body: string;
    kind: "turn_completed" | "approval" | "question" | "test";
    threadId?: string;
    approvalId?: string;
    questionId?: string;
    actions?: Array<{ id: string; text: string }>;
    hasReply?: boolean;
    replyPlaceholder?: string;
  }): Promise<boolean> => {
    if (!state.settings.notifications && payload.kind !== "test") {
      return false;
    }
    if (typeof window !== "undefined" && typeof window.battenDesktop?.showNotification === "function") {
      return window.battenDesktop.showNotification(payload);
    }
    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
      const notification = new Notification(payload.title || "batten", { body: payload.body });
      notification.onclick = () => {
        window.focus();
        if (payload.threadId) {
          void openThread(payload.threadId);
        }
        notification.close();
      };
      return true;
    }
    return false;
  };

  const sendTestDesktopNotification = async (): Promise<boolean> => {
    return dispatchSystemNotification({
      id: `test-${Date.now()}`,
      title: "batten",
      body: "Notifications are working. Click to focus app.",
      kind: "test",
      threadId: state.activeThreadId ?? undefined,
      hasReply: false,
    });
  };

  const handleDesktopNotificationResponse = async (response: {
    id: string;
    type: "click" | "action" | "reply";
    kind: "turn_completed" | "approval" | "question" | "test";
    threadId?: string;
    approvalId?: string;
    questionId?: string;
    actionId?: string;
    actionText?: string;
    text?: string;
  }): Promise<void> => {
    if (response.type === "click") {
      if (response.threadId) {
        await openThread(response.threadId);
      }
      return;
    }
    if (response.type === "action") {
      if (
        response.kind === "approval" &&
        response.approvalId &&
        (response.actionId === "allow_once" ||
          response.actionId === "always_allow" ||
          response.actionId === "deny_and_continue")
      ) {
        await decideApproval(response.approvalId, response.actionId);
        return;
      }
      if (
        response.kind === "question" &&
        response.questionId &&
        response.threadId &&
        response.actionText
      ) {
        if (state.pendingNativeQuestion?.questionId === response.questionId) {
          setState("pendingNativeQuestion", null);
        }
        await answerNativeQuestion(response.threadId, response.questionId, response.actionText);
      }
      return;
    }
    if (response.type === "reply") {
      const replyText = response.text?.trim() ?? "";
      if (!replyText) {
        return;
      }
      if (response.kind === "question" && response.questionId && response.threadId) {
        if (state.pendingNativeQuestion?.questionId === response.questionId) {
          setState("pendingNativeQuestion", null);
        }
        await answerNativeQuestion(response.threadId, response.questionId, replyText);
        return;
      }
      if (response.kind === "approval" && response.approvalId) {
        await decideApproval(response.approvalId, "deny_and_continue");
        if (response.threadId) {
          await openThread(response.threadId);
          await submitPrompt(replyText);
        }
        return;
      }
      if (response.kind === "turn_completed" && response.threadId) {
        await openThread(response.threadId);
        await submitPrompt(replyText);
      }
    }
  };

  const toggleNotifications = async (): Promise<void> => {
    const next = !state.settings.notifications;
    const isDesktop = typeof window !== "undefined" && Boolean(window.battenDesktop?.isDesktop);
    if (
      next &&
      !isDesktop &&
      typeof Notification !== "undefined" &&
      Notification.permission === "default"
    ) {
      try {
        await Notification.requestPermission();
      } catch {
        // Ignore browser permission prompt errors.
      }
    }
    await updateSettings({ notifications: next });
  };

  const toggleMcpServer = async (serverName: string): Promise<void> => {
    const current = state.settings.disabledMcpServers;
    const next = current.includes(serverName)
      ? current.filter((entry) => entry !== serverName)
      : [...current, serverName];
    await updateSettings({ disabledMcpServers: next });
  };

  const updateKeybinding = async (
    actionId: ShortcutActionId,
    combo: string | null,
  ): Promise<void> => {
    const nextBindings: Record<string, string> = { ...state.settings.keybindings };
    if (combo === null) {
      delete nextBindings[actionId];
    } else {
      nextBindings[actionId] = combo;
    }
    await updateSettings({ keybindings: nextBindings });
  };

  const resetAllKeybindings = async (): Promise<void> => {
    await updateSettings({ keybindings: {} });
    showToast("Shortcuts reset to defaults");
  };

  let nextTerminalCommandId = 1;

  const runCommandInTerminal = (
    rawCommand: string,
    options?: { stageOnly?: boolean },
  ): void => {
    const command = rawCommand.replace(/\r?\n+$/g, "");
    if (!command.trim()) {
      return;
    }
    const id = nextTerminalCommandId++;
    setState("terminalOpen", true);
    setState("pendingTerminalCommand", {
      id,
      command,
      stageOnly: Boolean(options?.stageOnly),
      threadId: state.activeThreadId,
    });
  };

  const consumePendingTerminalCommand = (id: number): void => {
    if (state.pendingTerminalCommand?.id === id) {
      setState("pendingTerminalCommand", null);
    }
  };

  const runTerminal = async (command: string): Promise<void> => {
    const threadId = state.activeThreadId;
    if (!threadId || !command.trim()) {
      return;
    }
    appendTerminalLine("local", "cmd", `$ ${command}`);
    try {
      const execResponse = await execTerminalCommand(threadId, command);
      setState("activeTerminalExecId", execResponse.execId);
    } catch (error) {
      appendTerminalLine(
        "local",
        "stderr",
        error instanceof Error ? error.message : "Command failed",
      );
    }
  };

  const killTerminal = async (): Promise<void> => {
    if (!state.activeThreadId || !state.activeTerminalExecId) {
      return;
    }
    await killTerminalCommand(state.activeThreadId, state.activeTerminalExecId);
    setState("activeTerminalExecId", null);
  };

  const addAlwaysAllowRule = async (
    key: string,
  ): Promise<PermissionRulesReport["alwaysAllowRules"] | null> => {
    try {
      const response = await addAlwaysAllowRuleApi(key);
      showToast("Added always-allow rule");
      return response.alwaysAllowRules;
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to add always-allow rule");
      return null;
    }
  };

  const updateAlwaysAllowRule = async (
    oldKey: string,
    newKey: string,
  ): Promise<PermissionRulesReport["alwaysAllowRules"] | null> => {
    try {
      const response = await updateAlwaysAllowRuleApi(oldKey, newKey);
      showToast("Updated always-allow rule");
      return response.alwaysAllowRules;
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to update always-allow rule");
      return null;
    }
  };

  const compactStorage = async (): Promise<{
    ok: boolean;
    databaseBytesBefore: number;
    databaseBytesAfter: number;
  } | null> => {
    try {
      const result = await compactStorageApi();
      showToast("Storage compacted");
      return result;
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to compact storage");
      return null;
    }
  };

  const exportAllData = async (): Promise<boolean> => {
    try {
      const response = await fetch("/api/storage/export", {
        credentials: "include",
      });
      if (!response.ok) {
        throw new ApiError(response.status, `export_failed_${response.status}`);
      }
      const payloadText = await response.text();
      const blob = new Blob([payloadText], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "batten-export.json";
      link.click();
      URL.revokeObjectURL(url);
      showToast("Exported all threads (JSON)");
      return true;
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to export data");
      return false;
    }
  };

  const openManualFolderModal = (
    mode: "new-thread" | "move-thread",
    threadId?: string,
  ): void => {
    const currentDirectory =
      mode === "move-thread" && threadId
        ? (state.threads.find((entry) => entry.id === threadId)?.workingDirectory ?? "")
        : state.newThreadDirectory.trim();
    setState("moveFolderModal", {
      mode,
      threadId,
      currentDirectory,
    });
  };

  const pickWorkspaceFolder = async (): Promise<"picked" | "cancelled" | "remote_fallback"> => {
    try {
      const initialDirectory = state.newThreadDirectory.trim() || undefined;
      const result = await pickFolder(initialDirectory);
      if (!result.cancelled && result.path) {
        if (state.view !== "new-thread") {
          openNewThread(result.path);
        } else {
          await selectNewThreadProject(result.path);
        }
        void refreshProjects();
        return "picked";
      }
      return "cancelled";
    } catch {
      return "remote_fallback";
    }
  };

  const pickDefaultWorkspaceFolder = async (): Promise<"picked" | "cancelled" | "remote_fallback"> => {
    try {
      const initialDirectory =
        state.settings.defaultWorkingDirectory ??
        (state.newThreadDirectory.trim() || undefined);
      const result = await pickFolder(initialDirectory);
      if (!result.cancelled && result.path) {
        await updateSettings({ defaultWorkingDirectory: result.path });
        setState("newThreadDirectory", result.path);
        showToast("Default folder updated");
        return "picked";
      }
      return "cancelled";
    } catch {
      return "remote_fallback";
    }
  };

  const setDefaultWorkspaceFolder = async (directory: string | null): Promise<void> => {
    await updateSettings({ defaultWorkingDirectory: directory });
    if (directory) {
      setState("newThreadDirectory", directory);
      showToast("Default folder updated");
    } else {
      showToast("Default folder cleared");
    }
  };

  const pickFolderPaths = async (options?: {
    initialDirectory?: string;
    multiple?: boolean;
  }): Promise<{ paths: string[]; cancelled: boolean; remoteFallback: boolean }> => {
    if (
      typeof window !== "undefined" &&
      typeof window.battenDesktop?.pickFolders === "function"
    ) {
      try {
        const result = await window.battenDesktop.pickFolders({
          defaultPath: options?.initialDirectory || undefined,
          multiple: Boolean(options?.multiple),
        });
        if (result.cancelled || result.paths.length === 0) {
          return { paths: [], cancelled: true, remoteFallback: false };
        }
        return {
          paths: result.paths.map((entry) => entry.trim()).filter((entry) => entry.length > 0),
          cancelled: false,
          remoteFallback: false,
        };
      } catch {
        // Fall through to daemon picker if desktop IPC fails.
      }
    }
    try {
      const result = await pickFolder(options?.initialDirectory || undefined);
      if (result.cancelled || !result.path?.trim()) {
        return { paths: [], cancelled: true, remoteFallback: false };
      }
      return { paths: [result.path.trim()], cancelled: false, remoteFallback: false };
    } catch {
      return { paths: [], cancelled: false, remoteFallback: true };
    }
  };

  const pickFolderPath = async (
    initialDirectory?: string,
  ): Promise<{ path?: string; cancelled: boolean; remoteFallback: boolean }> => {
    const result = await pickFolderPaths({ initialDirectory, multiple: false });
    return {
      path: result.paths[0],
      cancelled: result.cancelled,
      remoteFallback: result.remoteFallback,
    };
  };

  const createProject = async (input: {
    displayName?: string;
    folders: string[];
  }): Promise<{ ok: boolean; error?: string }> => {
    const dedupedFolders: string[] = [];
    const seenFolders = new Set<string>();
    for (const rawFolder of input.folders) {
      const trimmed = rawFolder.trim();
      if (!trimmed) {
        continue;
      }
      const key = normalizeDirectoryKey(trimmed);
      if (!seenFolders.has(key)) {
        seenFolders.add(key);
        dedupedFolders.push(trimmed);
      }
    }
    const primaryFolder = dedupedFolders[0];
    if (!primaryFolder) {
      return { ok: false, error: "Add at least one folder." };
    }
    const additionalDirectories = dedupedFolders.slice(1);
    const trimmedName = input.displayName?.trim() || "";
    try {
      await updateProjectConfig({
        directory: primaryFolder,
        displayName: trimmedName || null,
        additionalDirectories,
      });
      await refreshProjects();
      openNewThread(primaryFolder);
      showToast(`Created project ${trimmedName || basenameOfPath(primaryFolder)}`);
      return { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to create project";
      return { ok: false, error: message };
    }
  };

  const moveThreadToPickedFolder = async (threadId: string): Promise<void> => {
    const currentDirectory =
      state.threads.find((entry) => entry.id === threadId)?.workingDirectory ?? "";
    try {
      const result = await pickFolder(currentDirectory || undefined);
      if (!result.cancelled && result.path) {
        await requestMoveThread({ threadId, targetDirectory: result.path });
      }
    } catch {
      openManualFolderModal("move-thread", threadId);
    }
  };

  const triggerOpenFolderPath = async (directory: string): Promise<void> => {
    const trimmed = directory.trim();
    if (!trimmed) {
      showToast("Choose a folder first");
      return;
    }
    try {
      await openFolder(trimmed);
      showToast("Opened folder");
    } catch (error) {
      if (error instanceof ApiError && error.status === 403) {
        await navigator.clipboard?.writeText(trimmed).catch(() => {});
        showToast("Remote session: copied folder path");
        return;
      }
      showToast(error instanceof Error ? error.message : "Failed to open folder");
    }
  };

  const triggerOpenExternal = async (
    target: "folder" | "terminal",
    explicitThreadId?: string,
  ): Promise<void> => {
    const threadId = explicitThreadId ?? state.activeThreadId;
    if (!threadId) {
      if (target === "terminal") {
        setState("terminalOpen", true);
        return;
      }
      const fallbackDirectory = state.newThreadDirectory.trim();
      if (fallbackDirectory) {
        await triggerOpenFolderPath(fallbackDirectory);
        return;
      }
      const outcome = await pickWorkspaceFolder();
      if (outcome === "remote_fallback") {
        openManualFolderModal("new-thread");
      }
      return;
    }
    try {
      await openExternal(threadId, target);
      showToast(target === "folder" ? "Opened folder" : "Opened external terminal");
    } catch (error) {
      if (error instanceof ApiError && error.status === 403) {
        const dir = state.threads.find((entry) => entry.id === threadId)?.workingDirectory ?? "";
        if (dir) {
          await navigator.clipboard?.writeText(dir).catch(() => {});
        }
        showToast("Remote session: copied folder path");
        return;
      }
      showToast(error instanceof Error ? error.message : "Failed to open");
    }
  };

  const handleToggleSidebar = (): void => {
    const next = !state.sidebarOpen;
    setState("sidebarOpen", next);
    setState("sidebarAutoCollapsed", false);
    setState("sidebarWillCollapse", false);
    try {
      localStorage.setItem("batten-sidebar", next ? "open" : "closed");
    } catch {
      // Ignore storage error.
    }
  };

  let preferredSidebarWidth = readStoredPanelWidth("left");
  let preferredInspectorWidth = readStoredPanelWidth("right");

  const setSidebarWidth = (width: number, persist = false): void => {
    const clamped = clampStoredPanelWidth("left", width);
    preferredSidebarWidth = clamped;
    setState("sidebarWidth", clamped);
    if (persist) {
      persistPanelWidth("left", clamped);
    }
  };

  const setInspectorWidth = (width: number, persist = false): void => {
    const clamped = clampStoredPanelWidth("right", width);
    preferredInspectorWidth = clamped;
    setState("inspectorWidth", clamped);
    if (persist) {
      persistPanelWidth("right", clamped);
    }
  };

  const reconcilePanelWidthsForViewport = (viewportWidth?: number): void => {
    const width =
      viewportWidth ?? (typeof window !== "undefined" ? window.innerWidth : 1440);
    const inspectorVisible =
      state.inspectorOpen && state.view === "thread" && Boolean(state.activeThreadId);
    const next = reconcileBothPanelWidths({
      viewportWidth: width,
      sidebarOpen: state.sidebarOpen,
      inspectorOpen: inspectorVisible,
      sidebarWidth: preferredSidebarWidth,
      inspectorWidth: preferredInspectorWidth,
    });
    if (next.sidebarWidth !== state.sidebarWidth) {
      setState("sidebarWidth", next.sidebarWidth);
    }
    if (next.inspectorWidth !== state.inspectorWidth) {
      setState("inspectorWidth", next.inspectorWidth);
    }
  };

  const resetSidebarWidth = (): void => {
    setState("sidebarWillCollapse", false);
    setSidebarWidth(LEFT_PANEL.defaultWidth, true);
  };

  const resetInspectorWidth = (): void => {
    setState("inspectorWillCollapse", false);
    setInspectorWidth(RIGHT_PANEL.defaultWidth, true);
  };

  const handleQuickFork = async (input: {
    threadId: string;
    fromNodeId?: string;
    workspaceMode?: "current" | "auto-worktree";
    label?: string;
  }): Promise<void> => {
    const workspaceMode = input.workspaceMode ?? "current";
    try {
      let fromNodeId = input.fromNodeId;
      if (!fromNodeId) {
        if (state.activeThreadId === input.threadId && state.nodes.length > 0) {
          fromNodeId = state.nodes[state.nodes.length - 1]?.id;
        } else {
          const nodeResponse = await fetchThreadNodes(input.threadId);
          fromNodeId = nodeResponse.nodes[nodeResponse.nodes.length - 1]?.id;
        }
      }
      if (!fromNodeId) {
        showToast("Send a message before forking");
        return;
      }
      const forkResponse = await forkThread(input.threadId, {
        fromNodeId,
        label: input.label ?? `fork-${Date.now().toString(36).slice(-4)}`,
        workspaceMode,
        switchToNewBranch: true,
      });
      await refreshThreads();
      if (forkResponse.thread) {
        await openThread(forkResponse.thread.id);
        showToast("Forked in new Git worktree");
      } else {
        await openThread(input.threadId, { branchId: forkResponse.branch.id });
        showToast("Forked in current folder");
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Fork failed");
    }
  };

  const handleSwitchBranch = async (threadId: string, branchId: string): Promise<void> => {
    try {
      await switchBranch(threadId, branchId);
      await refreshThreads();
      await openThread(threadId, { branchId });
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Branch switch failed");
    }
  };

  const handleThreadPatch = async (
    threadId: string,
    patch: { title?: string; pinned?: boolean; archived?: boolean; workingDirectory?: string },
  ): Promise<void> => {
    try {
      await patchThread(threadId, patch);
      await refreshThreads();
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Update failed");
    }
  };

  const handleThreadDelete = async (threadId: string): Promise<void> => {
    try {
      await deleteThread(threadId);
      setState(
        produce((draft) => {
          delete draft.runningThreadIds[threadId];
          delete draft.threadStatusById[threadId];
        }),
      );
      await refreshThreads();
      if (state.activeThreadId === threadId) {
        openNewThread();
      }
      showToast("Thread deleted");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Delete failed");
    }
  };

  const handleSaveProviderSecret = async (
    envKey: string,
    value: string,
  ): Promise<boolean> => {
    try {
      await saveProviderSecret(envKey, value);
      await refreshProviders();
      void refreshUsage(state.usageWindow, true);
      return true;
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to save API key");
      return false;
    }
  };

  const handleSaveProvider = async (
    profile: Partial<RuntimeProfile> & {
      id: string;
      label: string;
      driver: RuntimeProfile["driver"];
    },
  ): Promise<boolean> => {
    try {
      await saveProvider(profile);
      await refreshProviders();
      showToast(`Saved ${profile.label}`);
      return true;
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to save provider");
      return false;
    }
  };

  const closeAllPopovers = (
    except?: "appMenu" | "more" | "model" | "quickAdd" | "context",
  ): void => {
    if (except !== "appMenu") setState("appMenuOpen", false);
    if (except !== "more") setState("moreMenuOpen", false);
    if (except !== "model") setState("modelPopoverOpen", false);
    if (except !== "quickAdd") setState("quickAddOpen", false);
    if (except !== "context") setState("contextMenu", null);
  };

  const handleDeleteProvider = async (providerId: string): Promise<void> => {
    try {
      await deleteProvider(providerId);
      await refreshProviders();
      showToast("Provider removed");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to delete provider");
    }
  };

  const requestConfirmation = (modal: ConfirmModalState): void => {
    setState("confirmModal", modal);
  };

  const confirmDeleteThread = (threadId: string): void => {
    const thread = state.threads.find((entry) => entry.id === threadId);
    const label = thread?.title ?? "this conversation";
    requestConfirmation({
      title: "Delete conversation?",
      description: `Permanently delete "${label}" and its entire message history. This cannot be undone.`,
      confirmLabel: "Delete conversation",
      tone: "danger",
      onConfirm: () => handleThreadDelete(threadId),
    });
  };

  const confirmDeleteProvider = (providerId: string, label?: string): void => {
    const displayLabel = label ?? providerId;
    requestConfirmation({
      title: "Delete provider?",
      description: `Remove "${displayLabel}" from your saved provider profiles. Existing threads will keep their history.`,
      confirmLabel: "Delete provider",
      tone: "danger",
      onConfirm: () => handleDeleteProvider(providerId),
    });
  };

  const confirmDiscardWorktree = (threadId: string): void => {
    requestConfirmation({
      title: "Discard worktree?",
      description:
        "Permanently delete this isolated git worktree and all uncommitted changes inside it. This cannot be undone.",
      confirmLabel: "Discard worktree",
      tone: "danger",
      onConfirm: () => handleDiscardWorktree(threadId),
    });
  };

  const confirmMergeWorktree = (threadId: string): void => {
    requestConfirmation({
      title: "Merge worktree into main repo?",
      description:
        "Apply changes from this isolated worktree onto the primary repository working tree.",
      confirmLabel: "Merge changes",
      tone: "default",
      onConfirm: () => handleMergeWorktree(threadId),
    });
  };

  const confirmUndoChanges = (threadId: string, filePath?: string): void => {
    if (filePath) {
      requestConfirmation({
        title: "Revert file changes?",
        description: `Restore "${filePath}" to its pre-edit snapshot, overwriting current edits on disk.`,
        confirmLabel: "Revert file",
        tone: "danger",
        onConfirm: () => undoThreadOrFile(threadId, filePath),
      });
      return;
    }
    requestConfirmation({
      title: "Revert thread edits?",
      description:
        "Restore all tracked files in this thread to their pre-edit snapshots, overwriting current changes on disk.",
      confirmLabel: "Revert files",
      tone: "danger",
      onConfirm: () => undoThreadOrFile(threadId),
    });
  };

  const confirmArchiveProject = (projectKey: string, projectLabel: string): void => {
    const count = state.threads.filter((thread) => {
      if (thread.archived) {
        return false;
      }
      if (projectKey === "__general__") {
        return isScratchDirectory(thread.workingDirectory);
      }
      return (
        !isScratchDirectory(thread.workingDirectory) &&
        normalizePathForCompare(resolveProjectDisplayDirectory(thread.workingDirectory)) ===
          normalizePathForCompare(projectKey)
      );
    }).length;
    if (count === 0) {
      return;
    }
    requestConfirmation({
      title: "Archive all conversations?",
      description: `Archive ${count} conversation${count === 1 ? "" : "s"} in "${projectLabel}". You can restore them later from Settings.`,
      confirmLabel: "Archive all",
      tone: "danger",
      onConfirm: () => archiveProjectThreads(projectKey, projectLabel),
    });
  };

  const confirmResetAllKeybindings = (): void => {
    requestConfirmation({
      title: "Reset all shortcuts?",
      description:
        "Restore every keyboard shortcut to its default binding. Custom shortcuts will be lost.",
      confirmLabel: "Reset all",
      tone: "danger",
      onConfirm: () => resetAllKeybindings(),
    });
  };

  const releaseTransientMemory = (): void => {
    releaseMarkdownWorkerCache();
    if (document.hidden) {
      setState("traces", []);
      setState("liveDiff", null);
    }
  };

  return {
    state,
    setState,
    showToast,
    dismissToast,
    releaseTransientMemory,
    bootstrap,
    unlockWithToken,
    refreshProviders,
    refreshMcp,
    refreshUsage,
    refreshThreads,
    refreshProjects,
    refreshSkills,
    selectNewThreadProject,
    addComposerFiles,
    removeComposerAttachment,
    clearComposerAttachments,
    openImageAnnotator,
    closeImageAnnotator,
    addImageAnnotation,
    updateImageAnnotationComment,
    removeImageAnnotation,
    clearImageAnnotations,
    isScratchDirectory,
    resolveThreadTitle: (threadId: string): string => {
      const matched = state.threads.find((entry) => entry.id === threadId);
      if (matched?.title?.trim()) {
        return matched.title.trim();
      }
      return threadId.length > 16 ? `${threadId.slice(0, 13)}...` : threadId;
    },
    applyExperienceProfile: async (
      profile: ExperienceProfile,
      options?: { applyDefaults?: boolean; markOnboardingCompleted?: boolean; silent?: boolean },
    ): Promise<void> => {
      const meta = getExperienceProfileMeta(profile);
      const shouldApplyDefaults = options?.applyDefaults !== false;
      const patch: Partial<AppSettings> = {
        experienceProfile: profile,
        ...(options?.markOnboardingCompleted ? { onboardingCompleted: true } : {}),
        ...(shouldApplyDefaults ? meta.recommendedSettings : {}),
      };
      await updateSettings(patch);
      setState("showAllSettingsTabs", false);
      if (!options?.silent) {
        showToast(
          shouldApplyDefaults
            ? `Switched to ${meta.label} with recommended defaults`
            : `Switched to ${meta.label} mode`,
        );
      }
    },
    refreshDiff,
    prefetchThread,
    refreshTraces,
    setTraceScope,
    openSubagentInspector,
    refreshThreadTasks,
    addThreadTask,
    patchThreadTask,
    removeThreadTask,
    refreshBackgroundTasks,
    refreshActivity,
    cancelSchedule,
    togglePauseSchedule,
    openSchedulePanel,
    createThreadSchedule,
    sendBackgroundTaskInput,
    loadBackgroundTaskLogs,
    stopBackgroundTask,
    appendComposerDraft,
    addDiffComment,
    removeDiffComment,
    refreshGitShipStatus,
    handleRevertDiffHunk,
    confirmRevertDiffHunk,
    handleGitCommit,
    handleGitPushPr,
    handleTimeTravelUndo,
    handleTimeTravelRedo,
    handleCompactThread,
    startGoal,
    stopGoal,
    startSwarm,
    stopSwarm,
    pauseThreadGoal,
    resumeThreadGoal,
    submitNativeQuestionAnswer,
    openFileViewer,
    openFileLink,
    closeFileView,
    triggerRevealFile,
    openFileContextMenu,
    openInspectorTab,
    openInspectorNewTab,
    selectInspectorTab,
    toggleInspector,
    closeInspectorTab,
    closeOtherInspectorTabs,
    closeInspectorTabsToRight,
    togglePinInspectorTab,
    moveInspectorTab,
    reorderInspectorTab,
    reopenClosedInspectorTab,
    resetInspectorTabs,
    reloadInspectorTab,
    openInspectorTabContextMenu,
    openArtifactViewer,
    openProjectSettings,
    saveDetectedVerifyConfig,
    refreshConnectionStatus,
    refreshWebSearchStatus,
    resolvedDefaultProfileId,
    openThread,
    openNewThread,
    selectSessionModel,
    selectSessionEffort,
    openSettings,
    closeSettings,
    handlePopState,
    navigateHistory,
    submitPrompt,
    getQueuedPrompts,
    removeQueuedPrompt,
    isInterruptingThread,
    interruptAndSendPrompt,
    stopActiveTurn,
    restartActiveTurnWithSelection,
    decideApproval,
    triggerVerify,
    triggerCritic,
    undoThreadOrFile,
    handleMergeWorktree,
    handleDiscardWorktree,
    updateSettings,
    adjustUiZoom,
    reorderProjects,
    reorderThreadsInGroup,
    moveThreadToGroup,
    requestMoveThread,
    toggleNotifications,
    sendTestDesktopNotification,
    handleDesktopNotificationResponse,
    toggleMcpServer,
    updateKeybinding,
    resetAllKeybindings,
    addAlwaysAllowRule,
    updateAlwaysAllowRule,
    compactStorage,
    exportAllData,
    openManualFolderModal,
    runTerminal,
    killTerminal,
    runCommandInTerminal,
    consumePendingTerminalCommand,
    pickWorkspaceFolder,
    pickFolderPath,
    pickFolderPaths,
    createProject,
    pickDefaultWorkspaceFolder,
    setDefaultWorkspaceFolder,
    moveThreadToPickedFolder,
    triggerOpenFolderPath,
    triggerOpenExternal,
    handleToggleSidebar,
    setSidebarWidth,
    setInspectorWidth,
    reconcilePanelWidthsForViewport,
    resetSidebarWidth,
    resetInspectorWidth,
    handleQuickFork,
    handleSwitchBranch,
    handleThreadPatch,
    handleThreadDelete,
    togglePinProject,
    getThreadTurnBookmarks,
    toggleTurnBookmark,
    dismissQuestionNode,
    escalateWidget,
    openWidgetInspector,
    setActiveWidgetId,
    recordSubmittedQuestion,
    toggleThreadUnread,
    stopThreadTurn,
    archiveProjectThreads,
    handleSaveProvider,
    handleSaveProviderSecret,
    handleDeleteProvider,
    requestConfirmation,
    confirmDeleteThread,
    confirmDeleteProvider,
    confirmDiscardWorktree,
    confirmMergeWorktree,
    confirmUndoChanges,
    confirmArchiveProject,
    confirmResetAllKeybindings,
    closeAllPopovers,
    getActivePromptSuggestion(threadId: string | null): string | null {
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
    },
    dismissPromptSuggestion(threadId: string | null): void {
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
    },
  };
}

export const battenStore = createRoot(() => createBattenStore());
