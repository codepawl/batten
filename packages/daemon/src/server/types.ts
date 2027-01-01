import type { FSWatcher } from "node:fs";
import type {
  AskUserRequest,
  DriverRegistry,
  McpRuntimeManager,
  McpServerLaunchSpec,
} from "@batten/adapters";
import type {
  AutoApprovalEngine,
  BackgroundTaskRegistry,
  CrossSessionLiveStatus,
  ExtensionManager,
  FallbackClassifier,
  FrozenMemorySnapshot,
  FrozenMemoryStore,
  LearningEngine,
  LocalSafetyJudgeManager,
  LspHub,
  McpTargetSpec,
  PromptCacheBoundaryRegistry,
  PromptSuggestionCoordinator,
  ProviderLoadError,
  ProviderQuotaSnapshot,
  ProviderStatus,
  ScheduleRecord,
  SchedulerEngine,
  SkillManager,
  SqliteSessionStore,
  TraceBus,
  WorkspaceManager,
} from "@batten/core";
import type {
  ApprovalRequest,
  AppSettings,
  RuntimeInstance,
  RuntimeProfile,
  SwarmRunRecord,
} from "@batten/protocol";
import type { DaemonAuthManager } from "../auth";
import type { GuardClient } from "../guard-client";
import type { JudgeVerdictCache, resolveActiveApiJudgeTarget } from "../judge-runner";
import type { PtySessionManager } from "../pty-manager";

export interface DaemonOptions {
  port?: number;
  hostname?: string;
  dataDirectory?: string;
  isolated?: boolean;
  providerDirectories?: string[];
  guardBinaryPath?: string;
  allowedOrigins?: string[];
  allowLanOrigins?: boolean;
  token?: string;
  databasePath?: string;
  disabledGuardRules?: string[];
  traceBus?: TraceBus;
  classifier?: FallbackClassifier | null;
  classifierTimeoutMs?: number;
  mcpCanonicalPath?: string;
  mcpTargets?: McpTargetSpec[];
  mcpIdleTimeoutMs?: number;
  wsBatchMs?: number;
  instanceIdleTimeoutMs?: number;
  staticDir?: string;
  pickFolder?: (initialDirectory?: string) => Promise<string | null>;
  quotaCollector?: (statuses: ProviderStatus[]) => Promise<ProviderQuotaSnapshot[]>;
}

export interface RunningDaemon {
  server: Bun.Server<WsConnectionData>;
  port: number;
  url: string;
  token: string;
  store: SqliteSessionStore;
  guardClient: GuardClient;
  traceBus: TraceBus;
  workspaceManager: WorkspaceManager;
  approvalEngine: AutoApprovalEngine;
  driverRegistry: DriverRegistry;
  broadcast: (event: unknown) => void;
  hibernateIdleInstances: (nowMs?: number) => Promise<number>;
  close: () => Promise<void>;
}

export interface WsConnectionData {
  connectedAt: string;
}

export interface PendingApprovalEntry {
  request: ApprovalRequest;
  instance: RuntimeInstance;
}

export interface ActiveTerminalProcess {
  execId: string;
  threadId: string;
  subprocess: Bun.Subprocess<"ignore", "pipe", "pipe">;
}

export interface PendingQuestionEntry {
  request: AskUserRequest;
  resolve: (answer: string) => void;
}

export interface CrossSessionMetaEntry {
  depth: number;
  callChain: string[];
  mentionedThreadIds: Set<string>;
}

export interface ProjectListEntry {
  path: string;
  name: string;
  isGitRepo: boolean;
  source: "recent" | "discovered";
}

export interface ProjectInspection {
  exists: boolean;
  directory: string;
  name: string;
  isGitRepo: boolean;
  repoRoot: string | null;
  branch: string | null;
  canWorktree: boolean;
}

export interface McpToolCatalogEntry {
  serverName: string;
  toolName: string;
  description: string;
  inputSchema?: Record<string, unknown>;
}

export interface DesktopBridgeConfig {
  url: string;
  secret: string;
}

export interface LanSyncResult {
  enabled: boolean;
  urls: string[];
  failedAddresses: string[];
}

export interface RouteReply {
  (body: unknown, status?: number, headers?: Record<string, string>): Response;
}

export interface RouteRequestContext {
  request: Request;
  bunServer: Bun.Server<WsConnectionData>;
  requestUrl: URL;
  pathname: string;
  originHeader: string | null;
  requestOrigin: string;
  reply: RouteReply;
}

export type RouteHandler = (
  ctx: DaemonContext,
  req: RouteRequestContext,
) => Promise<Response | undefined> | Response | undefined;

export interface DaemonConfig {
  options: DaemonOptions;
  dataDirectory: string;
  isDefaultDataDir: boolean;
  isolateProviders: boolean;
  hostname: string;
  requestedPort: number;
  databasePath: string;
  templateDirectory: string;
  userProvidersDirectory: string;
  providerDirectories: string[];
  guardBinaryPath: string;
  explicitAllowedOrigins: string[];
  staticDir: string | undefined;
  settingsPath: string;
  secretsEnvPath: string;
  alwaysAllowPath: string;
  defaultScratchDirectory: string;
  scratchKey: string;
  mcpCanonicalPath: string;
  mcpTargets: McpTargetSpec[];
  wsBatchMs: number;
  instanceIdleTimeoutMs: number;
  lanForcedByCli: boolean;
  startedAtMs: number;
  buildId: string;
  discoveredModelsTtlMs: number;
  quotaCacheTtlMs: number;
  wakeupCircuitWindowMs: number;
  wakeupCircuitMaxRuns: number;
  maxToolOutputChars: number;
  daemonSrcDir: string;
}

export interface DaemonMutableState {
  loadedSecretEnv: Record<string, string>;
  discoveredModelsByProfileId: Map<string, { models: string[]; fetchedAt: number }>;
  currentSettings: AppSettings;
  cachedQuotas: { fetchedAtMs: number; quotas: ProviderQuotaSnapshot[] } | null;
  inflightQuotas: Promise<ProviderQuotaSnapshot[]> | null;
  frozenMemorySnapshots: Map<string, FrozenMemorySnapshot>;
  completedTurnsSinceDream: number;
  guardWarmupPromise: Promise<void> | null;
  mcpToolCatalogCache: McpToolCatalogEntry[] | null;
  mcpConfigWatcher: FSWatcher | null;
  mcpWatchDebounceTimer: ReturnType<typeof setTimeout> | null;
  desktopBridge: DesktopBridgeConfig | null;
  wakeupTimestampsByScope: Map<string, number[]>;
  activeInstances: Map<string, RuntimeInstance>;
  instanceLastActiveAt: Map<string, number>;
  hibernatedSessionIds: Map<string, string>;
  inflightInstances: Map<string, Promise<RuntimeInstance>>;
  activeTurns: Set<string>;
  activeCrossSessionMeta: Map<string, CrossSessionMetaEntry>;
  redirectCancelThreads: Set<string>;
  activeGoalControllers: Map<string, AbortController>;
  pausedGoalThreads: Set<string>;
  activeGoalPromises: Map<string, Promise<void>>;
  threadSwarms: Map<string, SwarmRunRecord[]>;
  activeSwarmControllers: Map<string, AbortController>;
  activeAuditControllers: Map<string, AbortController>;
  activeAuditPromises: Map<string, Promise<void>>;
  activeCompactions: Set<string>;
  pendingQuestions: Map<string, PendingQuestionEntry>;
  pendingApprovals: Map<string, PendingApprovalEntry>;
  activeTerminals: Map<string, ActiveTerminalProcess>;
  connectedSockets: Set<Bun.ServerWebSocket<WsConnectionData>>;
  socketPtyIds: Map<Bun.ServerWebSocket<WsConnectionData>, Set<string>>;
  lanRuntimeEnabled: boolean;
  lanServers: Map<string, Bun.Server<WsConnectionData>>;
  pendingDeltaEvents: unknown[];
  batchTimer: ReturnType<typeof setTimeout> | null;
  activePort: number;
  hibernationInterval: ReturnType<typeof setInterval> | null;
}

export interface DaemonServices {
  auth: DaemonAuthManager;
  store: SqliteSessionStore;
  traceBus: TraceBus;
  workspaceManager: WorkspaceManager;
  guardClient: GuardClient;
  lspHub: LspHub;
  memoryStore: FrozenMemoryStore;
  cacheBoundaries: PromptCacheBoundaryRegistry;
  learningEngine: LearningEngine;
  skillManager: SkillManager;
  promptSuggestionCoordinator: PromptSuggestionCoordinator;
  extensionManager: ExtensionManager;
  judgeVerdictCache: JudgeVerdictCache;
  judgeManager: LocalSafetyJudgeManager;
  approvalEngine: AutoApprovalEngine;
  mcpRuntime: McpRuntimeManager;
  driverRegistry: DriverRegistry;
  backgroundRegistry: BackgroundTaskRegistry;
  scheduler: SchedulerEngine;
  ptyManager: PtySessionManager;
}

export interface ProviderSnapshotResult {
  templates: RuntimeProfile[];
  profiles: RuntimeProfile[];
  statuses: ProviderStatus[];
  errors: ProviderLoadError[];
  platformKeyConfigured: boolean;
}

export type ActiveApiJudgeTarget = ReturnType<typeof resolveActiveApiJudgeTarget>;

export interface EffectiveJudgeBackend {
  resolvedBackend: "api" | "local" | "none";
  resolvedSource: string;
  resolvedModelId: string | null;
  resolvedModelLabel: string | null;
  localFallbackReady: boolean;
  apiTarget: ActiveApiJudgeTarget;
  effectiveEnv: Record<string, string>;
}

export interface JudgeStatusReport extends ReturnType<LocalSafetyJudgeManager["getStatus"]> {
  backend: AppSettings["autoJudgeBackend"];
  strictness: AppSettings["autoApprovalStrictness"];
  cacheEnabled: boolean;
  cacheSize: number;
  apiModel: string | null;
  localFallbackReady: boolean;
  resolvedBackend: "api" | "local" | "none";
  resolvedSource: string;
  resolvedModelId: string | null;
  resolvedModelLabel: string | null;
  telemetry: ReturnType<typeof import("@batten/core").summarizeApprovalAndJudgeTelemetry>;
}

export interface NetworkStatusPayload {
  bindHost: string;
  port: number;
  lanEnabled: boolean;
  lanLockedByCli: boolean;
  tailscaleUrl: string | null;
  urls: string[];
}

export interface CrossSessionMessageInput {
  sourceThreadId?: string;
  sourceBranchId?: string;
  targetThreadId: string;
  message: string;
  mode: "send" | "interrupt" | "note";
  waitForReply: boolean;
  notifyOnComplete: boolean;
  timeoutSeconds: number;
  signal?: AbortSignal;
}

export interface CrossSessionOperationInput {
  sourceThreadId?: string;
  sourceBranchId?: string;
  targetThreadId: string;
  action: "status" | "cancel" | "fork" | "sync_context" | "copy_tasks";
  label?: string;
  direction: "pull" | "push";
}

export interface CrossSessionMessageResult {
  ok: boolean;
  content: string;
  targetTitle?: string;
  replyText?: string;
  queued?: boolean;
  nodeId?: string;
}

export interface CrossSessionOperationResult {
  ok: boolean;
  content: string;
  targetTitle?: string;
  data?: Record<string, unknown>;
}

export interface DaemonOps {
  pickFolder: (initialDirectory?: string) => Promise<string | null>;
  quotaCollector: (statuses: ProviderStatus[]) => Promise<ProviderQuotaSnapshot[]>;
  sendRaw: (payload: unknown) => void;
  flushDeltaBatch: () => void;
  broadcast: (event: unknown) => void;
  listKnownProjects: () => ProjectListEntry[];
  getProviderQuotas: (
    statuses: ProviderStatus[],
    forceRefresh: boolean,
  ) => Promise<ProviderQuotaSnapshot[]>;
  hasAnyExtensionFiles: (workingDirectory?: string) => boolean;
  loadAlwaysAllowedKeys: () => string[];
  persistAlwaysAllowedKeys: (keys: string[]) => void;
  resolveEffectiveGuardBinaryPath: () => string | undefined;
  resolveEffectiveEnv: () => Record<string, string>;
  resolveEffectiveJudgeBackend: () => EffectiveJudgeBackend;
  buildJudgeStatusReport: () => JudgeStatusReport;
  liveClassifier: FallbackClassifier;
  broadcastMcpUpdated: (reason: string, serverName?: string) => void;
  listEnabledCanonicalMcpSpecs: () => McpServerLaunchSpec[];
  loadMcpToolCatalog: () => Promise<McpToolCatalogEntry[]>;
  resolveWebFetchImpl: () => (
    input: string | URL | Request,
    init?: RequestInit,
  ) => Promise<Response>;
  renderSpaHtmlViaBridge: (url: string) => Promise<string | null>;
  listUnifiedBackgroundTasks: () => unknown[];
  runHiddenWakeupTurn: (
    threadId: string,
    branchId: string,
    combinedPrompt: string,
    sourceLabels?: string[],
  ) => Promise<void>;
  drainPendingWakeups: (threadId: string, branchId: string) => void;
  enqueueThreadWakeup: (
    threadId: string,
    branchId: string,
    message: string,
    sourceLabel: string,
  ) => void;
  runIsolatedScheduledTurn: (record: ScheduleRecord) => Promise<void>;
  resolveCliBridgeCommand: () => string;
  getThreadLiveStatus: (targetThreadId: string) => CrossSessionLiveStatus;
  cancelThreadTurnsInternal: (
    targetThreadId: string,
    cancelReason: "user_stopped" | "redirect",
  ) => Promise<number>;
  dispatchCrossSessionMessage: (
    input: CrossSessionMessageInput,
  ) => Promise<CrossSessionMessageResult>;
  executeCrossSessionOperation: (
    input: CrossSessionOperationInput,
  ) => Promise<CrossSessionOperationResult>;
  detectTailscaleIpv4: () => string | null;
  detectLanAddresses: () => string[];
  detectLanUrls: (port: number) => string[];
  buildNetworkStatusPayload: () => NetworkStatusPayload;
  syncLanListeners: (enable: boolean) => LanSyncResult;
  hibernateIdleInstances: (nowMs?: number) => Promise<number>;
  invalidateBranchInstances: (
    threadId: string,
    branchId?: string,
    options?: { keepProfileId?: string; clearHibernated?: boolean },
  ) => Promise<number>;
  clearPendingApprovalsForScope: (threadId: string, branchId?: string) => void;
  mergeDiscoveredModels: (
    profiles: RuntimeProfile[],
    statuses: ProviderStatus[],
  ) => { profiles: RuntimeProfile[]; statuses: ProviderStatus[] };
  loadProviderSnapshot: () => ProviderSnapshotResult;
  loadProviderSnapshotWithDiscovery: (forceRefresh?: boolean) => Promise<ProviderSnapshotResult>;
  getOrCreateInstance: (
    threadId: string,
    branchId: string,
    profileId: string,
    workingDirectory: string,
  ) => Promise<RuntimeInstance>;
  releaseSocketPty: (socket: Bun.ServerWebSocket<WsConnectionData>, ptyId: string) => void;
}

export interface DaemonContext {
  token: string;
  config: DaemonConfig;
  state: DaemonMutableState;
  services: DaemonServices;
  ops: DaemonOps;
}
