import type { SetStoreFunction } from "solid-js/store";
import type { DraggedSessionPayload } from "../lib/session-dnd";
import type { QueuedPromptsByThread } from "../lib/prompt-queue";
import type { RecentModelEntry } from "../lib/session-model";
import type {
  AnnotatorTarget,
  ComposerImageAnnotation,
} from "../lib/image-annotations";
import type { WebSearchStatusResponse } from "../lib/api";
import type { ClosedInspectorTab } from "../lib/inspector-tabs";
import type {
  ActiveView,
  AppSettings,
  ApprovalRequest,
  ApprovalTelemetrySummary,
  ArtifactView,
  AuditFindingRecord,
  AuditRunRecord,
  BackgroundTaskRecord,
  BranchRecord,
  ComposerAttachment,
  ConfirmModalState,
  ConnectionState,
  ContextMenuState,
  CriticReviewResult,
  DaemonMetrics,
  DiffCommentItem,
  EscalatedWidgetEntry,
  ExecutionMode,
  GitShipStatusResponse,
  GoalLedgerState,
  HealthResponse,
  InspectorTab,
  LiveDiffResponse,
  McpDriftResponse,
  PendingNativeQuestion,
  ProjectInspection,
  ProjectListEntry,
  ProviderCatalogResponse,
  QuotedReplyState,
  ReasoningEffort,
  ScheduleRecord,
  SessionNode,
  SettingsTab,
  SkillEntry,
  StreamingTurnState,
  SubmittedQuestionRecord,
  SwarmRunRecord,
  ThreadRecord,
  ThreadTask,
  ToastAction,
  TraceEvent,
  UsageReport,
  UsageWindow,
  VerifyGateReport,
  WorkspaceFileView,
} from "../lib/types";

export interface NavEntry {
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
  auditRunsByKey: Record<string, AuditRunRecord[]>;
  activeAuditRunIdByKey: Record<string, string>;
  auditFindingsByRunId: Record<string, AuditFindingRecord[]>;
  auditLoading: boolean;
  auditActionPending: boolean;
  activeProjectInspection: ProjectInspection | null;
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
  pendingTerminalCommand: {
    id: number;
    command: string;
    stageOnly: boolean;
    threadId: string | null;
  } | null;
  composerDraft: string;
  draggingThread: DraggedSessionPayload | null;
  quotedReply: QuotedReplyState | null;
  quotedSnippets: QuotedReplyState[];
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

export interface CachedThreadEntry {
  nodes: SessionNode[];
  liveDiff: LiveDiffResponse | null;
  threadTasks: ThreadTask[] | null;
  fetchedAt: number;
}

export type StoreSetState = SetStoreFunction<BattenState>;

export type ShowToastFn = (
  message: string,
  options?: { action?: ToastAction; durationMs?: number },
) => void;

export type PopoverKind = "appMenu" | "more" | "model" | "quickAdd" | "context";

export interface SystemNotificationPayload {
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
}

export interface DesktopNotificationResponse {
  id: string;
  type: "click" | "action" | "reply";
  kind: "turn_completed" | "approval" | "question" | "test";
  threadId?: string;
  approvalId?: string;
  questionId?: string;
  actionId?: string;
  actionText?: string;
  text?: string;
}

export const VALID_SETTINGS_TABS = new Set<string>([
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
