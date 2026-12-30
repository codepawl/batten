import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
  unlinkSync,
  watch,
  writeFileSync,
  type FSWatcher,
} from "node:fs";
import { homedir, networkInterfaces } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { z } from "zod";
import {
  AcpDriver,
  CodexRpcDriver,
  DriverRegistry,
  getSortedCoreTools,
  McpRuntimeManager,
  McpStdioClient,
  NativeLlmDriver,
  StreamCliDriver,
  type AskUserRequest,
  type McpServerLaunchSpec,
} from "@batten/adapters";
import {
  AlwaysAllowRuleNotFoundError,
  AutoApprovalEngine,
  BackgroundTaskRegistry,
  buildContextBridgePacket,
  buildImmutableTier0Prompt,
  buildReferencedSessionsPromptBlock,
  buildToolOverrideEnv,
  buildTurnReminder,
  canSuggestPrompt,
  captureTurnSnapshot,
  checkMcpDrift,
  collectLiveDiff,
  collectLiveDiffAsync,
  collectProviderQuotas,
  commitWorkspaceChanges,
  DEFAULT_CRITIC_OPTIONS,
  collectRuntimeSecrets,
  deleteCanonicalMcpServer,
  deleteUserProviderProfile,
  detectDefaultMcpTargets,
  detectDefaultVerifyChecks,
  detectGitRepoRoot,
  detectTamperedTestFiles,
  discoverOpenAiModels,
  estimateNodesTokens,
  estimateTokenCostUsd,
  ExtensionManager,
  extractSessionMentions,
  filterPromptSuggestion,
  findCuratedJudgeModel,
  forkThreadWithBridge,
  formatAlwaysAllowRuleLabel,
  formatBridgePrompt,
  formatSessionTranscript,
  FrozenMemoryStore,
  getGitShipStatus,
  getWebSearchConfiguredKeys,
  GUARD_RULE_CATALOG,
  importExternalMcpServers,
  inspectProjectHooks,
  inspectProviderStatus,
  invalidateLiveDiffCache,
  LearningEngine,
  listAvailableShells,
  listBattenPlaybooks,
  loadMcpConfigFile,
  loadProviderCatalog,
  loadProviderProfiles,
  loadSecretEnvFile,
  LocalSafetyJudgeManager,
  LspHub,
  measureContextBudget,
  parseSkepticJson,
  parseSwarmVerifierJson,
  planContextCompaction,
  PROMPT_SUGGESTION_INSTRUCTION,
  PromptCacheBoundaryRegistry,
  PromptSuggestionCoordinator,
  pushAndCreatePullRequest,
  readOptInRepoInstructions,
  resolveActiveWebSearchProvider,
  resolveConfiguredShellArgs,
  resolveConfiguredShellPrefix,
  resolveExecutablePath,
  resolveToolPath,
  restoreTurnSnapshot,
  revertDiffHunk,
  runCrossVendorCritic,
  runCrossVendorSwarm,
  runLifecycleHooks,
  runReplayFork,
  runVerifiedGoal,
  runVerifyGate,
  saveSecretEnvKey,
  saveUserProviderProfile,
  SchedulerEngine,
  setCanonicalMcpServerEnabled,
  setProjectHooksTrust,
  shouldTriggerBackgroundCompaction,
  SkillManager,
  SqliteSessionStore,
  suggestCommitMessage,
  suggestMatchingPlaybooks,
  summarizeApprovalAndJudgeTelemetry,
  syncMcpTargets,
  TraceBus,
  TurnReceiptCollector,
  upsertCanonicalMcpServer,
  validateCrossSessionHop,
  WorkspaceManager,
  writeDefaultVerifyConfig,
  type BranchRecord,
  type CriticExecutionAdapter,
  type CrossSessionLiveStatus,
  type FallbackClassifier,
  type McpTargetSpec,
  type ProviderQuotaSnapshot,
  type ProviderStatus,
  type ScheduleRecord,
  type TraceKind,
  type VerifiedGoalRoundRecord,
} from "@batten/core";
import {
  AgentSoundPresetSchema,
  ApprovalDecisionActionSchema,
  AppSettingsSchema,
  AutoApprovalStrictnessSchema,
  AutoJudgeBackendSchema,
  ContextBridgePacketSchema,
  DefaultShellSchema,
  ExecutionModeSchema,
  ExecutionStrategySchema,
  ExperienceProfileSchema,
  FontSizeSchema,
  formatModelDisplayName,
  formatProviderDisplayName,
  isFrontierWidgetCapable,
  NodeKindSchema,
  ReasoningEffortSchema,
  resolveEffectiveSandboxMode,
  RuntimeProfileSchema,
  SandboxModeSchema,
  SendShortcutSchema,
  SwarmPresetSchema,
  FollowUpBehaviorSchema,
  ThemePreferenceSchema,
  ThreadTaskStatusSchema,
  WebSearchProviderSchema,
  WorkspaceModeSchema,
  type ApprovalDecision,
  type ApprovalRequest,
  type AppSettings,
  type ContextBridgePacket,
  type ExperienceProfile,
  type DriverKind,
  type ModelWidgetProfileInput,
  type ReasoningEffort,
  type RuntimeInstance,
  type RuntimeProfile,
  type SwarmRunRecord,
  type ThreadEvent,
  type TokenUsage,
  type TurnHistoryMessage,
} from "@batten/protocol";
import {
  DaemonAuthManager,
  isAllowedOrigin,
  loadOrCreateDaemonToken,
} from "./auth";
import { runCompactionCheckpoint } from "./compaction-runner";
import {
  buildJudgeCacheKey,
  classifyWithApiJudge,
  JudgeVerdictCache,
  resolveActiveApiJudgeTarget,
} from "./judge-runner";
import { PtySessionManager } from "./pty-manager";
import { GuardClient } from "./guard-client";

const CreateThreadBodySchema = z
  .object({
    title: z.string().min(1),
    workingDirectory: z.string().trim().min(1).optional(),
    workspaceMode: WorkspaceModeSchema.optional(),
    lastProfileId: z.string().min(1).optional(),
    lastModel: z.string().optional(),
    lastEffort: ReasoningEffortSchema.optional(),
  })
  .strict();

const PatchThreadBodySchema = z
  .object({
    title: z.string().min(1).max(200).optional(),
    pinned: z.boolean().optional(),
    archived: z.boolean().optional(),
    workingDirectory: z.string().min(1).optional(),
    lastProfileId: z.string().min(1).nullable().optional(),
    lastModel: z.string().nullable().optional(),
    lastEffort: ReasoningEffortSchema.nullable().optional(),
  })
  .strict();

const AddAlwaysAllowBodySchema = z
  .object({
    key: z.string().trim().min(1).max(300),
  })
  .strict();

const UpdateAlwaysAllowBodySchema = z
  .object({
    oldKey: z.string().trim().min(1).max(300),
    newKey: z.string().trim().min(1).max(300),
  })
  .strict();

const PatchSettingsBodySchema = z.object({
  experienceProfile: ExperienceProfileSchema.optional(),
  onboardingCompleted: z.boolean().optional(),
  sandboxMode: SandboxModeSchema.optional(),
  autoVerifyAfterEdit: z.boolean().optional(),
  defaultMode: ExecutionModeSchema.optional(),
  defaultProfileId: z.string().min(1).nullable().optional(),
  defaultModel: z.string().min(1).nullable().optional(),
  defaultEffort: ReasoningEffortSchema.optional(),
  defaultWorkingDirectory: z.string().min(1).nullable().optional(),
  theme: ThemePreferenceSchema.optional(),
  notifications: z.boolean().optional(),
  sendShortcut: SendShortcutSchema.optional(),
  followUpBehavior: FollowUpBehaviorSchema.optional(),
  fontSize: FontSizeSchema.optional(),
  uiZoom: z.number().min(0.75).max(1.5).optional(),
  agentSound: z.boolean().optional(),
  agentSoundPreset: AgentSoundPresetSchema.optional(),
  agentSoundCustomDataUrl: z.string().max(400_000).nullable().optional(),
  autoJudgeEnabled: z.boolean().optional(),
  autoJudgeModelId: z.string().min(1).nullable().optional(),
  autoJudgeBackend: AutoJudgeBackendSchema.optional(),
  autoJudgeApiModel: z.string().min(1).nullable().optional(),
  autoApprovalStrictness: AutoApprovalStrictnessSchema.optional(),
  autoJudgeCacheEnabled: z.boolean().optional(),
  defaultShell: DefaultShellSchema.optional(),
  useNativeGuard: z.boolean().optional(),
  guardBinaryPath: z.string().min(1).nullable().optional(),
  toolPathOverrides: z.record(z.string().min(1), z.string().min(1)).optional(),
  customEnvVars: z.record(z.string().min(1), z.string()).optional(),
  disabledMcpServers: z.array(z.string().min(1)).optional(),
  keybindings: z.record(z.string().min(1), z.string().min(1)).optional(),
  disabledGuardRules: z.array(z.string().min(1)).optional(),
  readRepoAgentsMd: z.boolean().optional(),
  contextBudgetTokens: z.number().int().positive().max(200_000).optional(),
  defaultStrategy: ExecutionStrategySchema.optional(),
  escalationProfileId: z.string().min(1).nullable().optional(),
  escalationModel: z.string().min(1).nullable().optional(),
  webSearchProvider: WebSearchProviderSchema.optional(),
  searxngUrl: z.string().min(1).nullable().optional(),
  autoCompactEnabled: z.boolean().optional(),
  compactThresholdRatio: z.number().min(0.4).max(0.95).optional(),
  compactionModel: z.string().min(1).nullable().optional(),
  preventSleepWhileRunning: z.boolean().optional(),
  remoteAccessEnabled: z.boolean().optional(),
  backgroundCronWhenClosed: z.boolean().optional(),
  maxConcurrentBackgroundTasks: z.number().int().min(1).max(32).optional(),
  backgroundModelProfileId: z.string().nullable().optional(),
  backgroundModel: z.string().nullable().optional(),
  promptSuggestionsEnabled: z.boolean().optional(),
});

const RemoteAccessBodySchema = z.object({
  enabled: z.boolean(),
});

const PairCodeBodySchema = z.object({
  code: z.string().min(4).max(16),
});

const ProjectHooksTrustBodySchema = z.object({
  cwd: z.string().min(1),
  trusted: z.boolean(),
});

const UndoBodySchema = z.object({
  filePath: z.string().min(1).optional(),
});

const TerminalExecBodySchema = z.object({
  command: z.string().min(1).max(4000),
  cwd: z.string().min(1).optional(),
});

const TerminalKillBodySchema = z.object({
  execId: z.string().min(1),
});

const OpenExternalBodySchema = z.object({
  target: z.enum(["folder", "terminal"]),
});

const PickFolderBodySchema = z.object({
  initialDirectory: z.string().min(1).optional(),
});

const OpenFolderBodySchema = z.object({
  directory: z.string().min(1),
});

const RevealFileBodySchema = z.object({
  path: z.string().min(1),
  threadId: z.string().min(1).optional(),
  action: z.enum(["reveal", "open"]).optional(),
});

const VALID_TRACE_KINDS = new Set<TraceKind>([
  "guard_check",
  "approval_decision",
  "classifier_call",
  "driver_turn",
  "workspace_op",
  "verify_gate",
  "critic_review",
  "mcp_sync",
  "daemon_error",
]);

const AppendNodeBodySchema = z.object({
  branchId: z.string().min(1),
  parentId: z.string().min(1).nullable().optional(),
  kind: NodeKindSchema,
  profileId: z.string().min(1).nullable().optional(),
  model: z.string().nullable().optional(),
  searchText: z.string().optional(),
  payload: z.record(z.unknown()),
});

const ForkThreadBodySchema = z.object({
  fromNodeId: z.string().min(1),
  label: z.string().min(1),
  targetProfileId: z.string().min(1).optional(),
  sourceProfileId: z.string().min(1).optional(),
  goal: z.string().min(1).optional(),
  includeGitDiff: z.boolean().optional(),
  switchToNewBranch: z.boolean().optional(),
  workspaceMode: z.enum(["current", "auto-worktree"]).optional(),
});

const CriticBodySchema = z.object({
  profileId: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  effort: ReasoningEffortSchema.optional(),
  goal: z.string().min(1).optional(),
  diffOverride: z.string().optional(),
  timeoutMs: z.number().int().positive().max(300_000).optional(),
});

const McpSyncBodySchema = z.object({
  dryRun: z.boolean().optional(),
  pruneExtra: z.boolean().optional(),
});

const SwitchBranchBodySchema = z.object({
  branchId: z.string().min(1),
});

const GuardCheckBodySchema = z.object({
  tool: z.string().min(1),
  command: z.string().optional(),
  paths: z.array(z.string()).optional(),
  disabledRules: z.array(z.string()).optional(),
});

const OptionalNonEmptyModelSchema = z
  .string()
  .optional()
  .transform((value) => {
    const trimmed = value?.trim();
    return trimmed && trimmed.length > 0 ? trimmed : undefined;
  });

const StartTurnBodySchema = z.object({
  profileId: z.string().min(1),
  prompt: z.string().min(1),
  model: OptionalNonEmptyModelSchema,
  reasoningEffort: ReasoningEffortSchema.optional(),
  mode: ExecutionModeSchema.optional(),
  systemPromptAppend: z.string().optional(),
  additionalDirectories: z.array(z.string().min(1)).optional(),
  timeoutMs: z.number().int().positive().max(3_600_000).optional(),
  vendorOptions: z.record(z.unknown()).optional(),
  branchId: z.string().min(1).optional(),
  retryFromUserNodeId: z.string().min(1).optional(),
  hiddenUserPrompt: z.boolean().optional(),
  mentionedThreadIds: z.array(z.string().min(1)).max(5).optional(),
});

const CrossMessageBodySchema = z.object({
  fromThreadId: z.string().min(1).optional(),
  fromBranchId: z.string().min(1).optional(),
  message: z.string().min(1).max(32_000),
  mode: z.enum(["send", "interrupt", "note"]).default("send"),
  waitForReply: z.boolean().default(false),
  notifyOnComplete: z.boolean().default(false),
  timeoutSeconds: z.number().int().min(5).max(300).default(120),
});

const CrossOperateBodySchema = z.object({
  fromThreadId: z.string().min(1).optional(),
  fromBranchId: z.string().min(1).optional(),
  action: z.enum(["status", "cancel", "fork", "sync_context", "copy_tasks"]),
  label: z.string().max(120).optional(),
  direction: z.enum(["pull", "push"]).default("pull"),
});

const RunGoalBodySchema = z.object({
  profileId: z.string().min(1).optional(),
  goal: z.string().min(1),
  maxRounds: z.number().int().min(1).max(20).optional(),
  maxDurationMinutes: z.number().positive().max(1440).optional(),
  maxBudgetUsd: z.number().positive().max(1000).optional(),
  replayFork: z.boolean().optional(),
  allowTestEdits: z.boolean().optional(),
  model: OptionalNonEmptyModelSchema,
  reasoningEffort: ReasoningEffortSchema.optional(),
});

const AnswerQuestionBodySchema = z.object({
  answer: z.string(),
});

const RevertDiffHunkBodySchema = z.object({
  filePath: z.string().min(1),
  hunkPatch: z.string().min(1),
});

const GitCommitBodySchema = z.object({
  message: z.string().min(1),
  files: z.array(z.string().min(1)).optional(),
});

const GitPrBodySchema = z.object({
  title: z.string().optional(),
  body: z.string().optional(),
  draft: z.boolean().optional(),
  baseBranch: z.string().optional(),
  createPr: z.boolean().optional(),
});

const TimeTravelUndoBodySchema = z.object({
  targetUserNodeId: z.string().min(1).optional(),
});

const CompactThreadBodySchema = z.object({
  keepRecentTokens: z.number().int().min(1_000).max(100_000).optional(),
  profileId: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
});

const PatchProjectConfigBodySchema = z.object({
  directory: z.string().min(1),
  displayName: z.string().trim().max(120).nullable().optional(),
  additionalDirectories: z.array(z.string().min(1)).max(32).optional(),
  instructions: z.string().max(16_000).optional(),
  readRepoAgentsMd: z.boolean().optional(),
  defaultModel: z.string().min(1).nullable().optional(),
  defaultEffort: ReasoningEffortSchema.nullable().optional(),
  defaultMode: ExecutionModeSchema.nullable().optional(),
});

const CreateTaskBodySchema = z.object({
  title: z.string().min(1).max(300),
  verifyCommand: z.string().max(1000).nullable().optional(),
});

const PatchTaskBodySchema = z.object({
  title: z.string().min(1).max(300).optional(),
  status: ThreadTaskStatusSchema.optional(),
  verifyCommand: z.string().max(1000).nullable().optional(),
  lastEvidence: z.string().max(4000).nullable().optional(),
});

const ResolveApprovalBodySchema = z.object({
  action: ApprovalDecisionActionSchema,
  note: z.string().optional(),
});

const StageAttachmentBodySchema = z.object({
  name: z.string().min(1).max(200),
  mimeType: z.string().min(1).max(120),
  dataBase64: z.string().min(1),
});

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAX_INSTALLED_SKILLS = 80;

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

interface WsConnectionData {
  connectedAt: string;
}

interface PendingApprovalEntry {
  request: ApprovalRequest;
  instance: RuntimeInstance;
}

interface ActiveTerminalProcess {
  execId: string;
  threadId: string;
  subprocess: Bun.Subprocess<"ignore", "pipe", "pipe">;
}

const MIME_BY_EXTENSION: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
};

const SKIPPED_FILE_DIRS = new Set([
  ".git",
  "node_modules",
  "target",
  "dist",
  ".worktrees",
  ".next",
]);

function isLoopbackAddress(hostname: string): boolean {
  return (
    hostname === "127.0.0.1" ||
    hostname === "localhost" ||
    hostname === "::1" ||
    hostname === "[::1]"
  );
}

function loadAppSettings(settingsPath: string): AppSettings {
  if (!existsSync(settingsPath)) {
    return AppSettingsSchema.parse({});
  }
  try {
    const raw = JSON.parse(readFileSync(settingsPath, "utf8")) as unknown;
    return AppSettingsSchema.parse(raw);
  } catch {
    return AppSettingsSchema.parse({});
  }
}

function saveAppSettings(settingsPath: string, settings: AppSettings): void {
  mkdirSync(resolve(settingsPath, ".."), { recursive: true });
  writeFileSync(settingsPath, JSON.stringify(settings, null, 2), "utf8");
}

const MAX_KNOWN_PROJECTS = 24;

interface ProjectListEntry {
  path: string;
  name: string;
  isGitRepo: boolean;
  source: "recent" | "discovered";
}

interface ProjectInspection {
  exists: boolean;
  directory: string;
  name: string;
  isGitRepo: boolean;
  repoRoot: string | null;
  branch: string | null;
  canWorktree: boolean;
}

function resolveCanonicalPath(targetPath: string): string {
  const absolute = resolve(targetPath);
  const trailingParts: string[] = [];
  let current = absolute;
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) {
      return absolute;
    }
    trailingParts.unshift(basename(current));
    current = parent;
  }
  try {
    return join(realpathSync(current), ...trailingParts);
  } catch {
    return absolute;
  }
}

function normalizeProjectPathKey(targetPath: string): string {
  const resolvedPath = resolveCanonicalPath(targetPath);
  return process.platform === "win32" ? resolvedPath.toLowerCase() : resolvedPath;
}

function stripWorktreeSuffix(directory: string): string {
  const trimmed = directory.trim();
  if (!trimmed) {
    return trimmed;
  }
  const match = /^(.*?)[\\/]\.worktrees[\\/]batten-[^\\/]+(?:[\\/].*)?$/i.exec(trimmed);
  if (match && match[1]) {
    return match[1];
  }
  return trimmed;
}

function inspectProjectDirectory(directory: string): ProjectInspection {
  const resolvedDirectory = resolve(directory);
  const displayDirectory = stripWorktreeSuffix(resolvedDirectory);
  const projectName = basename(displayDirectory) || displayDirectory;
  try {
    if (!existsSync(resolvedDirectory) || !statSync(resolvedDirectory).isDirectory()) {
      return {
        exists: false,
        directory: resolvedDirectory,
        name: projectName,
        isGitRepo: false,
        repoRoot: null,
        branch: null,
        canWorktree: false,
      };
    }
  } catch {
    return {
      exists: false,
      directory: resolvedDirectory,
      name: projectName,
      isGitRepo: false,
      repoRoot: null,
      branch: null,
      canWorktree: false,
    };
  }

  const repoRoot = detectGitRepoRoot(resolvedDirectory);
  if (!repoRoot) {
    return {
      exists: true,
      directory: resolvedDirectory,
      name: projectName,
      isGitRepo: false,
      repoRoot: null,
      branch: null,
      canWorktree: false,
    };
  }

  const headCheck = Bun.spawnSync(["git", "-C", repoRoot, "rev-parse", "--verify", "HEAD"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const canWorktree = headCheck.exitCode === 0;
  let branch: string | null = null;
  if (canWorktree) {
    const branchResult = Bun.spawnSync(
      ["git", "-C", repoRoot, "rev-parse", "--abbrev-ref", "HEAD"],
      { stdout: "pipe", stderr: "pipe" },
    );
    const branchText = new TextDecoder().decode(branchResult.stdout).trim();
    if (branchResult.exitCode === 0 && branchText === "HEAD") {
      const shortResult = Bun.spawnSync(
        ["git", "-C", repoRoot, "rev-parse", "--short", "HEAD"],
        { stdout: "pipe", stderr: "pipe" },
      );
      const shortText = new TextDecoder().decode(shortResult.stdout).trim();
      branch = shortResult.exitCode === 0 && shortText ? shortText : "HEAD";
    } else if (branchResult.exitCode === 0 && branchText) {
      branch = branchText;
    } else {
      branch = "HEAD";
    }
  } else {
    branch = "unborn";
  }

  return {
    exists: true,
    directory: resolvedDirectory,
    name: projectName,
    isGitRepo: true,
    repoRoot,
    branch,
    canWorktree,
  };
}

function listWorkspaceEntries(
  rootDirectory: string,
  query: string,
  maxResults = 40,
): Array<{ path: string; name: string; kind: "file" | "folder" }> {
  const canonicalRoot = resolve(rootDirectory);
  if (!existsSync(canonicalRoot)) {
    return [];
  }
  const normalizedQuery = query.trim().toLowerCase();
  const collected: Array<{ path: string; name: string; kind: "file" | "folder"; score: number }> = [];
  const stack: string[] = [canonicalRoot];
  let visited = 0;

  while (stack.length > 0 && visited < 4000) {
    const currentDirectory = stack.pop() as string;
    let directoryEntries;
    try {
      directoryEntries = readdirSync(currentDirectory, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of directoryEntries) {
      visited += 1;
      if (visited >= 4000) {
        break;
      }
      if (entry.isDirectory()) {
        if (SKIPPED_FILE_DIRS.has(entry.name)) {
          continue;
        }
        const fullDirectoryPath = join(currentDirectory, entry.name);
        stack.push(fullDirectoryPath);
        const relativePath = relative(canonicalRoot, fullDirectoryPath).replaceAll("\\", "/");
        const loweredName = entry.name.toLowerCase();
        const loweredPath = relativePath.toLowerCase();
        if (!normalizedQuery || loweredPath.includes(normalizedQuery)) {
          const score = !normalizedQuery
            ? 2
            : loweredName === normalizedQuery
              ? 0
              : loweredName.startsWith(normalizedQuery)
                ? 1
                : loweredPath.includes(normalizedQuery)
                  ? 3
                  : 4;
          collected.push({ path: relativePath, name: entry.name, kind: "folder", score });
        }
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      const relativePath = relative(canonicalRoot, join(currentDirectory, entry.name)).replaceAll(
        "\\",
        "/",
      );
      const loweredName = entry.name.toLowerCase();
      const loweredPath = relativePath.toLowerCase();
      if (!normalizedQuery || loweredPath.includes(normalizedQuery)) {
        const score = !normalizedQuery
          ? 3
          : loweredName === normalizedQuery
            ? 0
            : loweredName.startsWith(normalizedQuery)
              ? 1
              : loweredPath.includes(normalizedQuery)
                ? 3
                : 4;
        collected.push({ path: relativePath, name: entry.name, kind: "file", score });
      }
    }
  }

  return collected
    .sort((left, right) => {
      if (left.score !== right.score) {
        return left.score - right.score;
      }
      if (left.kind !== right.kind) {
        return left.kind === "folder" ? -1 : 1;
      }
      return left.path.localeCompare(right.path);
    })
    .slice(0, maxResults)
    .map(({ path: entryPath, name, kind }) => ({ path: entryPath, name, kind }));
}

function parseSkillFrontmatter(rawText: string, fallbackName: string): {
  name: string;
  description: string;
} {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(rawText);
  if (!match) {
    return { name: fallbackName, description: "" };
  }
  const block = match[1] ?? "";
  let parsedName = fallbackName;
  let parsedDescription = "";
  const lines = block.split(/\r?\n/);

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const nameMatch = /^name:\s*(.+)$/.exec(line);
    if (nameMatch) {
      const value = (nameMatch[1] ?? "").trim().replace(/^["']|["']$/g, "");
      if (value) {
        parsedName = value;
      }
      continue;
    }
    const descriptionMatch = /^description:\s*(.*)$/.exec(line);
    if (descriptionMatch) {
      const rawValue = (descriptionMatch[1] ?? "").trim();
      if (rawValue === ">-" || rawValue === ">" || rawValue === "|-" || rawValue === "|") {
        const foldedLines: string[] = [];
        for (let nextIndex = index + 1; nextIndex < lines.length; nextIndex += 1) {
          const nextLine = lines[nextIndex] ?? "";
          if (/^\s+/.test(nextLine)) {
            foldedLines.push(nextLine.trim());
          } else {
            break;
          }
        }
        parsedDescription = foldedLines.join(" ").trim();
      } else {
        parsedDescription = rawValue.replace(/^["']|["']$/g, "");
      }
    }
  }

  return {
    name: parsedName,
    description: parsedDescription.slice(0, 200),
  };
}

const MAX_SKILL_DIRECTIVES_PER_TURN = 3;
const MAX_SKILL_CONTENT_CHARS = 12_000;
const SKILL_TOKEN_PATTERN = /(?:^|\s)\/([a-z0-9][a-z0-9_-]{1,63})(?=$|[\s.,;:!?()[\]{}])/g;
const INLINE_SKILL_DRIVERS = new Set(["native-llm", "stream-cli"]);

export function resolvePromptSkillDirectives(
  prompt: string,
  workingDirectory: string,
  options: { driver?: string; globalSkillsDir?: string } = {},
): {
  matchedSkills: Array<{ name: string; path: string; source: "Workspace" | "Global" }>;
  injectedBlock: string;
} {
  const candidates: string[] = [];
  const seen = new Set<string>();
  SKILL_TOKEN_PATTERN.lastIndex = 0;
  let match = SKILL_TOKEN_PATTERN.exec(prompt);
  while (match !== null && candidates.length < MAX_SKILL_DIRECTIVES_PER_TURN) {
    const skillName = (match[1] ?? "").toLowerCase();
    if (skillName && !seen.has(skillName)) {
      seen.add(skillName);
      candidates.push(skillName);
    }
    match = SKILL_TOKEN_PATTERN.exec(prompt);
  }
  if (candidates.length === 0) {
    return { matchedSkills: [], injectedBlock: "" };
  }

  const playbooks = listBattenPlaybooks({
    globalDir: options.globalSkillsDir,
    projectDir: workingDirectory.trim() || undefined,
  });
  const byName = new Map(playbooks.map((entry) => [entry.name.toLowerCase(), entry]));
  const shouldInline = INLINE_SKILL_DRIVERS.has(options.driver ?? "");
  const matchedSkills: Array<{ name: string; path: string; source: "Workspace" | "Global" }> = [];
  const blocks: string[] = [];

  for (const name of candidates) {
    const playbook = byName.get(name);
    if (!playbook) {
      continue;
    }
    const source: "Workspace" | "Global" = playbook.source === "project" ? "Workspace" : "Global";
    matchedSkills.push({ name: playbook.name, path: playbook.path, source });
    if (shouldInline) {
      const trimmedContent =
        playbook.content.length > MAX_SKILL_CONTENT_CHARS
          ? `${playbook.content.slice(0, MAX_SKILL_CONTENT_CHARS)}\n[...truncated]`
          : playbook.content.trim();
      blocks.push(`[Batten Playbook: ${playbook.name} (${playbook.path})]\n${trimmedContent}`);
    } else {
      blocks.push(`[Batten Playbook: ${playbook.name}] Follow the playbook instructions at ${playbook.path}.`);
    }
  }

  return {
    matchedSkills,
    injectedBlock: blocks.join("\n\n"),
  };
}

const INITIAL_HISTORY_MAX_MESSAGES = 24;
const INITIAL_HISTORY_MAX_CHARS = 24_000;

function mergeHistoryMessage(
  messages: TurnHistoryMessage[],
  role: TurnHistoryMessage["role"],
  rawContent: string,
): void {
  const content = rawContent.trim();
  if (content.length === 0) {
    return;
  }
  const previous = messages[messages.length - 1];
  if (previous && previous.role === role) {
    previous.content = `${previous.content}\n\n${content}`;
    return;
  }
  messages.push({ role, content });
}

export function buildInitialHistoryFromBranchNodes(
  nodes: readonly { kind: string; payload: Record<string, unknown> }[],
): TurnHistoryMessage[] {
  let startIndex = 0;
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    if (nodes[index]?.kind === "compaction_checkpoint") {
      startIndex = index + 1;
      break;
    }
  }

  const messages: TurnHistoryMessage[] = [];
  const toolNameByCallId = new Map<string, string>();
  let pendingTools: string[] = [];
  let lastPendingToolWasInterruptedAskUser = false;

  const flushPendingTools = (assistantText?: string): void => {
    const parts: string[] = [];
    if (pendingTools.length > 0) {
      parts.push(`[Prior tools: ${pendingTools.slice(-12).join(", ")}]`);
      pendingTools = [];
    }
    if (assistantText && assistantText.trim().length > 0) {
      parts.push(assistantText.trim());
    }
    if (parts.length > 0) {
      mergeHistoryMessage(messages, "assistant", parts.join("\n\n"));
    }
    lastPendingToolWasInterruptedAskUser = false;
  };

  for (let index = startIndex; index < nodes.length; index += 1) {
    const node = nodes[index];
    if (!node) {
      continue;
    }
    if (node.kind === "user_message") {
      if (Boolean(node.payload["hidden"])) {
        continue;
      }
      flushPendingTools();
      const text = typeof node.payload["text"] === "string" ? node.payload["text"] : "";
      mergeHistoryMessage(messages, "user", text);
      continue;
    }
    if (node.kind === "tool_call") {
      const callId = String(node.payload["callId"] ?? "");
      const toolName = String(node.payload["toolName"] ?? "tool");
      if (callId) {
        toolNameByCallId.set(callId, toolName);
      }
      pendingTools.push(toolName);
      continue;
    }
    if (node.kind === "tool_result") {
      const callId = String(node.payload["callId"] ?? "");
      const toolName = toolNameByCallId.get(callId) ?? "tool";
      const summary = String(node.payload["summary"] ?? node.payload["status"] ?? "done")
        .trim()
        .slice(0, 60);
      const isInterruptedResult =
        /interrupted|stopped/i.test(summary) ||
        Boolean(node.payload["isError"]) ||
        Boolean(node.payload["synthetic"]);
      lastPendingToolWasInterruptedAskUser = toolName === "ask_user" && isInterruptedResult;
      const label = summary.length > 0 ? `${toolName} (${summary})` : toolName;
      const lastPending = pendingTools[pendingTools.length - 1];
      if (lastPending === toolName) {
        pendingTools[pendingTools.length - 1] = label;
      } else {
        pendingTools.push(label);
      }
      continue;
    }
    if (node.kind === "assistant_message") {
      const text = typeof node.payload["text"] === "string" ? node.payload["text"] : "";
      flushPendingTools(text);
      continue;
    }
    if (node.kind === "system_note") {
      const subtype = String(node.payload["subtype"] ?? "");
      if (subtype === "assistant_step") {
        const text = typeof node.payload["text"] === "string" ? node.payload["text"] : "";
        flushPendingTools(text);
      } else if (subtype === "asking_submission") {
        flushPendingTools();
        const answer =
          typeof node.payload["formattedAnswer"] === "string"
            ? node.payload["formattedAnswer"]
            : typeof node.payload["answer"] === "string"
              ? node.payload["answer"]
              : "";
        if (answer.trim().length > 0) {
          mergeHistoryMessage(messages, "user", `[Answered clarifying question]\n${answer.trim()}`);
        }
      } else if (subtype === "turn_interrupted") {
        if (lastPendingToolWasInterruptedAskUser) {
          flushPendingTools(
            "[Previous turn was interrupted by an app restart while waiting for the user to answer your ask_user question. The user never saw or skipped your question. Do NOT guess or build ahead on your own; ask your clarifying question again with ask_user.]",
          );
        } else {
          flushPendingTools(
            "[Previous turn was interrupted before completion. Continue from the exact unfinished step without assuming the user skipped any question or confirmation.]",
          );
        }
      }
    }
  }
  flushPendingTools();

  let bounded = messages.slice(-INITIAL_HISTORY_MAX_MESSAGES);
  let totalChars = bounded.reduce((sum, entry) => sum + entry.content.length, 0);
  while (bounded.length > 1 && totalChars > INITIAL_HISTORY_MAX_CHARS) {
    const removed = bounded.shift();
    totalChars -= removed?.content.length ?? 0;
  }
  return bounded;
}

export function buildTurnSystemPromptAppend(input: {
  profileId: string;
  driver: string;
  prompt: string;
  workingDirectory: string;
  model?: string;
  profile?: ModelWidgetProfileInput & { defaultModel?: string };
  userSystemPromptAppend?: string;
  learnedContext?: string;
  globalSkillsDir?: string;
  mode?: "auto" | "plan" | "ask" | "accept-edits";
  readRepoAgentsMd?: boolean;
  experienceProfile?: ExperienceProfile;
}): string {
  const dynamicNotes: string[] = [
    `Runtime context: running inside batten via driver "${input.driver}" (profile "${input.profileId}").`,
  ];
  if (input.experienceProfile === "guided") {
    dynamicNotes.push(
      "User profile: Guided. Explain outcomes in plain everyday language without unexplained technical jargon, verify your work before finishing, and phrase any ask_user choices clearly for non-specialists.",
    );
  } else if (input.experienceProfile === "pro") {
    dynamicNotes.push(
      "User profile: Pro. Keep responses terse and technical with exact file paths, commands, diffs, and exit codes.",
    );
  }
  const resolvedSkills = resolvePromptSkillDirectives(input.prompt, input.workingDirectory, {
    driver: input.driver,
    globalSkillsDir: input.globalSkillsDir,
  });
  if (resolvedSkills.injectedBlock) {
    dynamicNotes.push(resolvedSkills.injectedBlock);
  } else {
    const availablePlaybooks = listBattenPlaybooks({
      globalDir: input.globalSkillsDir,
      projectDir: input.workingDirectory,
    });
    const suggested = suggestMatchingPlaybooks(input.prompt, availablePlaybooks, 2);
    if (suggested.length > 0) {
      dynamicNotes.push(
        `Suggested playbooks: ${suggested.map((entry) => `/${entry.name} (${entry.description})`).join(", ")}`,
      );
    }
  }
  if (input.userSystemPromptAppend && input.userSystemPromptAppend.trim().length > 0) {
    dynamicNotes.push(input.userSystemPromptAppend.trim());
  }
  if (input.learnedContext && input.learnedContext.trim().length > 0) {
    const recalledBody = input.learnedContext
      .replace(/^<learned-context>\s*/i, "")
      .replace(/\s*<\/learned-context>$/i, "")
      .trim();
    if (recalledBody.length > 0) {
      dynamicNotes.push(`Verified learned context:\n${recalledBody}`);
    }
  }
  if (input.driver !== "native-llm") {
    const widgetProfile: ModelWidgetProfileInput = input.profile ?? {
      id: input.profileId,
      label: input.profileId,
      driver: (input.driver as DriverKind) ?? "acp",
      baseUrl: undefined,
    };
    const resolvedModel =
      (typeof input.model === "string" && input.model.trim().length > 0
        ? input.model.trim()
        : input.profile?.defaultModel?.trim()) || undefined;
    if (!isFrontierWidgetCapable(widgetProfile, resolvedModel)) {
      dynamicNotes.push(
        "Widget constraint: This model tier supports Tier 1 native structured outputs only. Do NOT generate freeform HTML/CSS/SVG widgets.",
      );
    }
  }
  const repoInstructions = readOptInRepoInstructions(
    input.workingDirectory,
    Boolean(input.readRepoAgentsMd),
  );
  if (input.driver === "native-llm") {
    return buildTurnReminder({
      workingDirectory: input.workingDirectory,
      mode: input.mode,
      strategy: "direct",
      repoInstructions,
      dynamicNotes,
    });
  }
  if (repoInstructions) {
    dynamicNotes.push(repoInstructions.content);
  }
  return dynamicNotes.join("\n\n");
}

function listInstalledSkills(
  projectDirectory?: string,
): Array<{
  name: string;
  description: string;
  icon?: string;
  source: "Workspace" | "Global" | "Builtin";
  estimatedTokens: number;
}> {
  return listBattenPlaybooks({
    projectDir: projectDirectory && projectDirectory.trim() ? projectDirectory.trim() : undefined,
  })
    .map((entry) => ({
      name: entry.name,
      description: entry.description,
      ...(entry.icon ? { icon: entry.icon } : {}),
      source: (entry.source === "project"
        ? "Workspace"
        : entry.source === "global"
          ? "Global"
          : "Builtin") as "Workspace" | "Global" | "Builtin",
      estimatedTokens: entry.estimatedTokens,
    }))
    .slice(0, MAX_INSTALLED_SKILLS);
}

function listWorkspaceFiles(
  rootDirectory: string,
  query: string,
  maxResults = 80,
): string[] {
  const canonicalRoot = resolve(rootDirectory);
  if (!existsSync(canonicalRoot)) {
    return [];
  }
  const normalizedQuery = query.trim().toLowerCase();
  const matches: string[] = [];
  const stack: string[] = [canonicalRoot];
  let visited = 0;

  while (stack.length > 0 && matches.length < maxResults && visited < 4000) {
    const currentDir = stack.pop() as string;
    let entries;
    try {
      entries = readdirSync(currentDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      visited += 1;
      if (visited >= 4000 || matches.length >= maxResults) {
        break;
      }
      if (entry.isDirectory()) {
        if (!SKIPPED_FILE_DIRS.has(entry.name)) {
          stack.push(join(currentDir, entry.name));
        }
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      const relativePath = relative(canonicalRoot, join(currentDir, entry.name)).replaceAll(
        "\\",
        "/",
      );
      if (!normalizedQuery || relativePath.toLowerCase().includes(normalizedQuery)) {
        matches.push(relativePath);
      }
    }
  }
  return matches.sort();
}

function isFileMutationTool(toolName: string): boolean {
  const lowered = toolName.toLowerCase();
  return (
    lowered === "edit" ||
    lowered === "write" ||
    lowered === "patch" ||
    lowered === "apply_patch" ||
    lowered === "edit_file" ||
    lowered === "write_file" ||
    lowered.includes("file_change")
  );
}

function buildShellArgs(
  command: string,
  defaultShell: AppSettings["defaultShell"] = "auto",
): string[] {
  return resolveConfiguredShellArgs(command, defaultShell);
}

function spawnDetachedExternal(
  target: "folder" | "terminal",
  directory: string,
  defaultShell: AppSettings["defaultShell"] = "auto",
): void {
  if (process.platform === "win32") {
    if (target === "folder") {
      Bun.spawn(["explorer.exe", directory], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      }).unref();
    } else {
      const terminalArgs =
        defaultShell === "cmd"
          ? ["cmd.exe", "/c", "start", "", "cmd.exe", "/K", `cd /d "${directory}"`]
          : defaultShell === "pwsh"
            ? ["cmd.exe", "/c", "start", "", "pwsh.exe", "-NoExit", "-WorkingDirectory", directory]
            : ["cmd.exe", "/c", "start", "", "powershell.exe", "-NoExit", "-WorkingDirectory", directory];
      Bun.spawn(terminalArgs, {
        cwd: directory,
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      }).unref();
    }
    return;
  }
  if (process.platform === "darwin") {
    const args = target === "folder" ? ["open", directory] : ["open", "-a", "Terminal", directory];
    Bun.spawn(args, { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).unref();
    return;
  }
  const args = target === "folder" ? ["xdg-open", directory] : ["x-terminal-emulator"];
  Bun.spawn(args, {
    cwd: directory,
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  }).unref();
}

const MAX_READ_FILE_BYTES = 262_144;
const IMAGE_MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};
const BINARY_FILE_EXTS = new Set([
  ".pdf",
  ".zip",
  ".gz",
  ".tgz",
  ".7z",
  ".rar",
  ".exe",
  ".dmg",
  ".wasm",
  ".mp4",
  ".webm",
  ".mov",
  ".avi",
  ".mkv",
  ".mp3",
  ".wav",
  ".ogg",
  ".flac",
  ".m4a",
  ".sqlite",
  ".sqlite3",
  ".db",
]);
const MARKDOWN_FILE_EXTS = new Set([".md", ".mdx", ".markdown"]);
const BASENAME_SEARCH_SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".worktrees",
  "dist",
  "target",
  ".next",
]);

function cleanRawFileReference(rawPath: string): string {
  let cleaned = rawPath.trim();
  if (!cleaned) {
    return "";
  }
  if (/^file:\/\//i.test(cleaned)) {
    cleaned = cleaned.replace(/^file:\/\/localhost\//i, "/").replace(/^file:\/\//i, "");
    const hashIndex = cleaned.indexOf("#");
    if (hashIndex >= 0) {
      cleaned = cleaned.slice(0, hashIndex);
    }
    const queryIndex = cleaned.indexOf("?");
    if (queryIndex >= 0) {
      cleaned = cleaned.slice(0, queryIndex);
    }
    try {
      cleaned = decodeURIComponent(cleaned);
    } catch {
      // Keep raw string when URI decoding fails.
    }
    if (/^\/[a-zA-Z]:[\\/]/.test(cleaned)) {
      cleaned = cleaned.slice(1);
    }
  } else {
    cleaned = cleaned.replace(/#L?\d+(?:-L?\d+)?$/i, "");
  }
  // Strip trailing :line or :line-end without corrupting Windows drive letters.
  const lineSuffixMatch = /:(\d+)(?:-\d+)?(?::\d+)?$/.exec(cleaned);
  if (lineSuffixMatch && lineSuffixMatch.index > 2) {
    cleaned = cleaned.slice(0, lineSuffixMatch.index);
  }
  if (cleaned === "~") {
    cleaned = homedir();
  } else if (cleaned.startsWith("~/") || cleaned.startsWith("~\\")) {
    cleaned = join(homedir(), cleaned.slice(2));
  }
  return cleaned.trim();
}

function findFileByBasename(rootDir: string, targetName: string): string | null {
  const caseInsensitive = process.platform === "win32" || process.platform === "darwin";
  const needle = caseInsensitive ? targetName.toLowerCase() : targetName;
  const queue: Array<{ dir: string; depth: number }> = [{ dir: rootDir, depth: 0 }];
  let visitedEntries = 0;
  const MAX_DEPTH = 5;
  const MAX_ENTRIES = 500;

  while (queue.length > 0 && visitedEntries < MAX_ENTRIES) {
    const current = queue.shift()!;
    let entries;
    try {
      entries = readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      visitedEntries += 1;
      if (visitedEntries > MAX_ENTRIES) {
        break;
      }
      if (entry.isFile()) {
        const candidateName = caseInsensitive ? entry.name.toLowerCase() : entry.name;
        if (candidateName === needle) {
          return join(current.dir, entry.name);
        }
      } else if (
        entry.isDirectory() &&
        current.depth < MAX_DEPTH &&
        !BASENAME_SEARCH_SKIP_DIRS.has(entry.name)
      ) {
        queue.push({ dir: join(current.dir, entry.name), depth: current.depth + 1 });
      }
    }
  }
  return null;
}

function resolveLocalFileTarget(
  rawPath: string,
  workingDirectory?: string | null,
): { resolvedPath: string; displayPath: string } | null {
  const cleaned = cleanRawFileReference(rawPath);
  if (!cleaned) {
    return null;
  }
  const hasRoot = Boolean(workingDirectory && existsSync(workingDirectory));
  const workspaceRoot = hasRoot ? realpathSync(resolve(workingDirectory!)) : null;

  let candidate: string | null = null;
  if (isAbsolute(cleaned) || /^[a-zA-Z]:[\\/]/.test(cleaned)) {
    const resolvedCandidate = resolve(cleaned);
    if (existsSync(resolvedCandidate)) {
      candidate = resolvedCandidate;
    }
  } else if (workspaceRoot) {
    const directCandidate = resolve(workspaceRoot, cleaned);
    if (existsSync(directCandidate)) {
      candidate = directCandidate;
    } else if (!cleaned.includes("/") && !cleaned.includes("\\")) {
      candidate = findFileByBasename(workspaceRoot, cleaned);
    }
  }
  if (!candidate) {
    return null;
  }
  let resolvedPath = candidate;
  try {
    resolvedPath = realpathSync(candidate);
  } catch {
    resolvedPath = resolve(candidate);
  }
  let displayPath = resolvedPath;
  if (workspaceRoot) {
    const rel = relative(workspaceRoot, resolvedPath);
    if (rel && !rel.startsWith("..") && !isAbsolute(rel)) {
      displayPath = rel.replaceAll("\\", "/");
    }
  }
  return { resolvedPath, displayPath };
}

function readBoundedPrefix(filePath: string, sizeBytes: number, maxBytes: number): Buffer {
  const bytesToRead = Math.max(0, Math.min(sizeBytes, maxBytes));
  if (bytesToRead === 0) {
    return Buffer.alloc(0);
  }
  const fd = openSync(filePath, "r");
  try {
    const buffer = Buffer.allocUnsafe(bytesToRead);
    const bytesRead = readSync(fd, buffer, 0, bytesToRead, 0);
    return bytesRead === bytesToRead ? buffer : buffer.subarray(0, bytesRead);
  } finally {
    closeSync(fd);
  }
}

function buildFileReadPayload(resolvedPath: string, displayPath: string) {
  const stats = statSync(resolvedPath);
  const sizeBytes = stats.size;
  const ext = extname(resolvedPath).toLowerCase();
  const name = basename(resolvedPath);
  const imageMime = IMAGE_MIME_BY_EXT[ext] ?? null;

  if (imageMime) {
    return {
      path: displayPath,
      fullPath: resolvedPath,
      name,
      content: "",
      truncated: false,
      sizeBytes,
      isBinary: true,
      isImage: true,
      isMarkdown: false,
      mimeType: imageMime,
    };
  }
  if (BINARY_FILE_EXTS.has(ext)) {
    return {
      path: displayPath,
      fullPath: resolvedPath,
      name,
      content: "",
      truncated: false,
      sizeBytes,
      isBinary: true,
      isImage: false,
      isMarkdown: false,
      mimeType: "application/octet-stream",
    };
  }

  const rawBytes = readBoundedPrefix(resolvedPath, sizeBytes, MAX_READ_FILE_BYTES);
  const isBinary = rawBytes.subarray(0, 8192).includes(0);
  if (isBinary) {
    return {
      path: displayPath,
      fullPath: resolvedPath,
      name,
      content: "",
      truncated: false,
      sizeBytes,
      isBinary: true,
      isImage: false,
      isMarkdown: false,
      mimeType: "application/octet-stream",
    };
  }

  const isMarkdown = MARKDOWN_FILE_EXTS.has(ext);
  return {
    path: displayPath,
    fullPath: resolvedPath,
    name,
    content: rawBytes.toString("utf8"),
    truncated: sizeBytes > MAX_READ_FILE_BYTES,
    sizeBytes,
    isBinary: false,
    isImage: false,
    isMarkdown,
    mimeType: isMarkdown ? "text/markdown; charset=utf-8" : "text/plain; charset=utf-8",
  };
}

function spawnRevealOrOpenFile(targetPath: string, action: "reveal" | "open"): void {
  const isDirectory = existsSync(targetPath) && statSync(targetPath).isDirectory();
  if (process.platform === "win32") {
    const args =
      action === "reveal" && !isDirectory
        ? ["explorer.exe", `/select,${targetPath}`]
        : ["explorer.exe", targetPath];
    Bun.spawn(args, { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).unref();
    return;
  }
  if (process.platform === "darwin") {
    const args = action === "reveal" ? ["open", "-R", targetPath] : ["open", targetPath];
    Bun.spawn(args, { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).unref();
    return;
  }
  const openTarget = action === "reveal" && !isDirectory ? dirname(targetPath) : targetPath;
  Bun.spawn(["xdg-open", openTarget], {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  }).unref();
}

async function pickFolderNative(initialDirectory?: string): Promise<string | null> {
  const validInitial =
    initialDirectory && existsSync(initialDirectory) ? resolve(initialDirectory) : undefined;

  if (process.platform === "win32") {
    const shellExecutable = Bun.which("pwsh") ?? "powershell.exe";
    const script = [
      "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
      "Add-Type -AssemblyName System.Windows.Forms",
      "Add-Type -AssemblyName System.Drawing",
      "$dialog = New-Object System.Windows.Forms.FolderBrowserDialog",
      "$dialog.Description = 'Choose project folder'",
      "$dialog.ShowNewFolderButton = $true",
      "if ($dialog.PSObject.Properties['UseDescriptionForTitle']) { $dialog.UseDescriptionForTitle = $true }",
      "if ($dialog.PSObject.Properties['AutoUpgradeEnabled']) { $dialog.AutoUpgradeEnabled = $true }",
      "if ($env:BATTEN_PICK_DIR -and (Test-Path -LiteralPath $env:BATTEN_PICK_DIR)) { if ($dialog.PSObject.Properties['InitialDirectory']) { $dialog.InitialDirectory = $env:BATTEN_PICK_DIR } else { $dialog.SelectedPath = $env:BATTEN_PICK_DIR } }",
      "$owner = New-Object System.Windows.Forms.Form",
      "$owner.TopMost = $true",
      "$owner.Opacity = 0",
      "$owner.ShowInTaskbar = $false",
      "$owner.StartPosition = 'Manual'",
      "$owner.Location = New-Object System.Drawing.Point(-32000, -32000)",
      "$owner.Size = New-Object System.Drawing.Size(1, 1)",
      "$owner.Show()",
      "$owner.Activate()",
      "try { if ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Write($dialog.SelectedPath) } } finally { $owner.Dispose(); $dialog.Dispose() }",
    ].join("; ");
    const env = validInitial
      ? { ...process.env, BATTEN_PICK_DIR: validInitial }
      : { ...process.env };
    const subprocess = Bun.spawn(
      [shellExecutable, "-NoProfile", "-STA", "-Command", script],
      { stdin: "ignore", stdout: "pipe", stderr: "pipe", env },
    );
    const [stdoutText, stderrText, exitCode] = await Promise.all([
      new Response(subprocess.stdout).text(),
      new Response(subprocess.stderr).text(),
      subprocess.exited,
    ]);
    if (exitCode !== 0) {
      throw new Error(stderrText.trim() || `Folder picker exited with code ${exitCode}`);
    }
    const selected = stdoutText.trim();
    return selected.length > 0 ? selected : null;
  }

  if (process.platform === "darwin") {
    const script = [
      "on run argv",
      "  try",
      "    if (count of argv) > 0 then",
      "      set startDir to POSIX file (item 1 of argv)",
      '      return POSIX path of (choose folder with prompt "Choose project folder" default location startDir)',
      "    else",
      '      return POSIX path of (choose folder with prompt "Choose project folder")',
      "    end if",
      "  on error number -128",
      '    return ""',
      "  end try",
      "end run",
    ].join("\n");
    const commandArgs = validInitial
      ? ["osascript", "-e", script, validInitial]
      : ["osascript", "-e", script];
    const subprocess = Bun.spawn(commandArgs, {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdoutText, stderrText, exitCode] = await Promise.all([
      new Response(subprocess.stdout).text(),
      new Response(subprocess.stderr).text(),
      subprocess.exited,
    ]);
    if (exitCode !== 0) {
      throw new Error(stderrText.trim() || `Folder picker exited with code ${exitCode}`);
    }
    const selected = stdoutText.trim().replace(/\/+$/, "");
    return selected.length > 0 ? selected : null;
  }

  const zenityArgs = [
    "zenity",
    "--file-selection",
    "--directory",
    "--title=Choose project folder",
    ...(validInitial ? [`--filename=${validInitial}/`] : []),
  ];
  try {
    const subprocess = Bun.spawn(zenityArgs, {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdoutText, stderrText, exitCode] = await Promise.all([
      new Response(subprocess.stdout).text(),
      new Response(subprocess.stderr).text(),
      subprocess.exited,
    ]);
    if (exitCode === 1) {
      return null;
    }
    if (exitCode !== 0) {
      throw new Error(stderrText.trim() || `zenity exited with code ${exitCode}`);
    }
    const selected = stdoutText.trim();
    return selected.length > 0 ? selected : null;
  } catch (zenityError) {
    const message = zenityError instanceof Error ? zenityError.message : String(zenityError);
    if (!message.includes("ENOENT") && !message.includes("not found")) {
      throw zenityError;
    }
  }

  const kdialogArgs = ["kdialog", "--getexistingdirectory", validInitial ?? homedir()];
  const fallbackProcess = Bun.spawn(kdialogArgs, {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [fallbackOut, fallbackErr, fallbackCode] = await Promise.all([
    new Response(fallbackProcess.stdout).text(),
    new Response(fallbackProcess.stderr).text(),
    fallbackProcess.exited,
  ]);
  if (fallbackCode === 1) {
    return null;
  }
  if (fallbackCode !== 0) {
    throw new Error(fallbackErr.trim() || `kdialog exited with code ${fallbackCode}`);
  }
  const selected = fallbackOut.trim();
  return selected.length > 0 ? selected : null;
}

function serveStaticAsset(staticDir: string, pathname: string): Response | null {
  if (!existsSync(staticDir)) {
    return null;
  }
  const resolvedRoot = resolve(staticDir);
  const safeRelative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const candidate = resolve(resolvedRoot, safeRelative);
  const rel = relative(resolvedRoot, candidate);
  if (rel.startsWith("..") || rel.includes(":")) {
    return null;
  }
  let targetFile = candidate;
  if (!existsSync(targetFile) || statSync(targetFile).isDirectory()) {
    const indexFallback = join(resolvedRoot, "index.html");
    if (!existsSync(indexFallback) || pathname.startsWith("/api/")) {
      return null;
    }
    targetFile = indexFallback;
  }
  const contentType =
    MIME_BY_EXTENSION[extname(targetFile).toLowerCase()] ?? "application/octet-stream";
  const isHashedAsset = pathname.startsWith("/assets/");
  const cacheControl = isHashedAsset
    ? "public, max-age=31536000, immutable"
    : "no-store, no-cache, must-revalidate";
  return new Response(Bun.file(targetFile), {
    status: 200,
    headers: {
      "content-type": contentType,
      "cache-control": cacheControl,
    },
  });
}

function defaultGuardBinaryPath(): string {
  const executableName =
    process.platform === "win32" ? "batten-exec.exe" : "batten-exec";
  return join(
    import.meta.dir,
    "../../../native/batten-exec/target/release",
    executableName,
  );
}

function applyCorsHeaders(
  headers: Headers,
  originHeader: string | null,
): void {
  if (!originHeader) {
    return;
  }
  headers.set("access-control-allow-origin", originHeader);
  headers.set("access-control-allow-credentials", "true");
  headers.set("access-control-allow-headers", "content-type, authorization");
  headers.set("access-control-allow-methods", "GET, POST, PATCH, DELETE, OPTIONS");
  headers.set("vary", "Origin");
}

function jsonResponse(
  body: unknown,
  status = 200,
  headers?: Record<string, string>,
  originHeader: string | null = null,
): Response {
  const responseHeaders = new Headers(headers);
  responseHeaders.set("content-type", "application/json; charset=utf-8");
  applyCorsHeaders(responseHeaders, originHeader);
  return new Response(JSON.stringify(body), {
    status,
    headers: responseHeaders,
  });
}

function normalizeJsonError(error: unknown): string {
  if (error instanceof SyntaxError) {
    return "invalid_json: Invalid JSON request body";
  }
  if (error instanceof z.ZodError) {
    const unrecognizedCwd = error.issues.some(
      (issue) => issue.code === "unrecognized_keys" && issue.keys.includes("cwd"),
    );
    if (unrecognizedCwd) {
      return "Unknown field 'cwd'; use 'workingDirectory'.";
    }
    return error.issues
      .map((issue) =>
        issue.path.length > 0 ? `${issue.path.join(".")}: ${issue.message}` : issue.message,
      )
      .join("; ");
  }
  return error instanceof Error ? error.message : String(error);
}

async function parseJsonBody<T>(
  request: Request,
  schema: z.ZodType<T>,
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    const rawBody = await request.json();
    return { ok: true, data: schema.parse(rawBody) };
  } catch (error) {
    return {
      ok: false,
      error: normalizeJsonError(error),
    };
  }
}

async function parseOptionalJsonBody<T>(
  request: Request,
  schema: z.ZodType<T>,
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    const rawText = await request.text();
    const rawBody = rawText.trim().length > 0 ? JSON.parse(rawText) : {};
    return { ok: true, data: schema.parse(rawBody) };
  } catch (error) {
    return {
      ok: false,
      error: normalizeJsonError(error),
    };
  }
}

export function startBattenDaemon(options: DaemonOptions = {}): RunningDaemon {
  const dataDirectory = options.dataDirectory ?? join(homedir(), ".batten");
  const isDefaultDataDir =
    resolve(dataDirectory).toLowerCase() === resolve(join(homedir(), ".batten")).toLowerCase();
  const isolateProviders =
    options.isolated ?? (!isDefaultDataDir && !options.providerDirectories);
  const hostname = options.hostname ?? "127.0.0.1";
  const requestedPort = options.port ?? 4710;
  const token =
    options.token ?? loadOrCreateDaemonToken(join(dataDirectory, "daemon.token"));
  const databasePath =
    options.databasePath ?? join(dataDirectory, "sessions.sqlite");
  const templateDirectory =
    process.env["BATTEN_TEMPLATES_DIR"]?.trim() ||
    join(import.meta.dir, "../../../templates/providers");
  const userProvidersDirectory = join(dataDirectory, "providers");
  const providerDirectories = options.providerDirectories ?? [
    templateDirectory,
    userProvidersDirectory,
  ];
  const guardBinaryPath =
    options.guardBinaryPath ??
    (process.env["BATTEN_GUARD_BIN"]?.trim() || defaultGuardBinaryPath());
  const explicitAllowedOrigins = options.allowedOrigins ?? [];
  const defaultStaticDir = join(import.meta.dir, "../../../apps/web/dist");
  const staticDir =
    options.staticDir ?? (existsSync(join(defaultStaticDir, "index.html")) ? defaultStaticDir : "");
  const settingsPath = join(dataDirectory, "settings.json");
  const secretsEnvPath = join(dataDirectory, "secrets.env");
  const loadedSecretEnv: Record<string, string> = loadSecretEnvFile(secretsEnvPath);
  const discoveredModelsByProfileId = new Map<string, { models: string[]; fetchedAt: number }>();
  const DISCOVERED_MODELS_TTL_MS = 5 * 60_000;
  const defaultScratchDirectory = resolve(join(dataDirectory, "workspaces", "default"));
  const scratchKey = normalizeProjectPathKey(defaultScratchDirectory);
  let currentSettings: AppSettings = loadAppSettings(settingsPath);
  const pickFolder = options.pickFolder ?? pickFolderNative;
  const listKnownProjects = (): ProjectListEntry[] => {
    const projects: ProjectListEntry[] = [];
    const seen = new Set<string>([scratchKey]);
    const projectNameByKey = new Map<string, string>();
    for (const config of store.listProjectConfigs()) {
      if (config.projectKey === "general") {
        continue;
      }
      const key = normalizeProjectPathKey(resolve(config.projectKey));
      if (config.displayName) {
        projectNameByKey.set(key, config.displayName);
      }
    }
    const pushCandidate = (candidatePath: string | null | undefined, source: "recent" | "discovered") => {
      if (!candidatePath || !candidatePath.trim() || projects.length >= MAX_KNOWN_PROJECTS) {
        return;
      }
      const resolvedPath = resolve(candidatePath.trim());
      const key = normalizeProjectPathKey(resolvedPath);
      if (seen.has(key)) {
        return;
      }
      try {
        if (!existsSync(resolvedPath) || !statSync(resolvedPath).isDirectory()) {
          return;
        }
      } catch {
        return;
      }
      seen.add(key);
      projects.push({
        path: resolvedPath,
        name: projectNameByKey.get(key) ?? (basename(resolvedPath) || resolvedPath),
        isGitRepo: detectGitRepoRoot(resolvedPath) !== null,
        source,
      });
    };

    for (const config of store.listProjectConfigs()) {
      if (config.projectKey !== "general") {
        pushCandidate(stripWorktreeSuffix(config.projectKey), "recent");
      }
    }
    const sortedThreads = [...store.listThreads()].sort((left, right) =>
      right.updatedAt.localeCompare(left.updatedAt),
    );
    for (const thread of sortedThreads) {
      pushCandidate(stripWorktreeSuffix(thread.workingDirectory), "recent");
    }
    pushCandidate(
      currentSettings.defaultWorkingDirectory
        ? stripWorktreeSuffix(currentSettings.defaultWorkingDirectory)
        : null,
      "recent",
    );

    return projects;
  };
  const quotaCollector = options.quotaCollector ?? collectProviderQuotas;
  const QUOTA_CACHE_TTL_MS = 30_000;
  let cachedQuotas: { fetchedAtMs: number; quotas: ProviderQuotaSnapshot[] } | null = null;
  let inflightQuotas: Promise<ProviderQuotaSnapshot[]> | null = null;

  const getProviderQuotas = async (
    statuses: ProviderStatus[],
    forceRefresh: boolean,
  ): Promise<ProviderQuotaSnapshot[]> => {
    if (!forceRefresh && cachedQuotas && Date.now() - cachedQuotas.fetchedAtMs < QUOTA_CACHE_TTL_MS) {
      return cachedQuotas.quotas;
    }
    if (!forceRefresh && inflightQuotas) {
      return inflightQuotas;
    }
    const pending = quotaCollector(statuses)
      .then((quotas) => {
        cachedQuotas = { fetchedAtMs: Date.now(), quotas };
        return quotas;
      })
      .finally(() => {
        if (inflightQuotas === pending) {
          inflightQuotas = null;
        }
      });
    inflightQuotas = pending;
    return pending;
  };

  const startedAtMs = Date.now();
  const buildId = (() => {
    if (staticDir) {
      const indexPath = join(staticDir, "index.html");
      if (existsSync(indexPath)) {
        try {
          return createHash("sha256")
            .update(readFileSync(indexPath))
            .digest("hex")
            .slice(0, 12);
        } catch {
          // Fall through to timestamp-based ID.
        }
      }
    }
    return startedAtMs.toString(36);
  })();
  const auth = new DaemonAuthManager(token);
  const store = new SqliteSessionStore(databasePath);
  const reconciledOnBoot = store.reconcileInterruptedTurns("daemon_restarted");
  if (reconciledOnBoot > 0) {
    process.stdout.write(`[batten] Reconciled ${reconciledOnBoot} interrupted turn(s) on boot.\n`);
  }
  const reconciledBgTasks = store.reconcileInterruptedBackgroundTasks();
  if (reconciledBgTasks > 0) {
    process.stdout.write(`[batten] Marked ${reconciledBgTasks} interrupted background task(s) killed on boot.\n`);
  }
  const reconciledGoals = store.reconcileInterruptedGoalRuns();
  if (reconciledGoals > 0) {
    process.stdout.write(`[batten] Paused ${reconciledGoals} interrupted goal run(s) on boot.\n`);
  }
  const traceBus =
    options.traceBus ??
    new TraceBus({
      filePath: join(dataDirectory, "logs", "trace.jsonl"),
    });
  const workspaceManager = new WorkspaceManager({ dataDirectory, traceBus });
  const guardClient = new GuardClient(guardBinaryPath, { traceBus });
  const lspHub = new LspHub({ traceBus });
  const memoryStore = new FrozenMemoryStore({ dataDirectory });
  const cacheBoundaries = new PromptCacheBoundaryRegistry();
  const learningEngine = new LearningEngine(store);
  const skillManager = new SkillManager({ dataDirectory });
  let completedTurnsSinceDream = 0;
  const promptSuggestionCoordinator = new PromptSuggestionCoordinator();
  const extensionManager = new ExtensionManager({ dataDirectory });
  const hasAnyExtensionFiles = (workingDirectory?: string): boolean => {
    const folders: string[] = [join(dataDirectory, "extensions")];
    if (workingDirectory) {
      const resolvedCwd = resolve(workingDirectory);
      if (inspectProjectHooks(resolvedCwd, { dataDirectory }).projectTrusted) {
        folders.push(join(resolvedCwd, ".batten", "extensions"));
      }
    }
    for (const folderPath of folders) {
      if (!existsSync(folderPath)) {
        continue;
      }
      try {
        const entries = readdirSync(folderPath, { withFileTypes: true });
        if (
          entries.some(
            (entry) =>
              entry.isFile() &&
              /\.(ts|mts|js|mjs)$/i.test(entry.name) &&
              !entry.name.endsWith(".d.ts"),
          )
        ) {
          return true;
        }
      } catch {
        // Ignore unreadable extension directory.
      }
    }
    return false;
  };
  const alwaysAllowPath = join(dataDirectory, "always-allow.json");
  const loadAlwaysAllowedKeys = (): string[] => {
    try {
      if (!existsSync(alwaysAllowPath)) {
        return [];
      }
      const parsed = JSON.parse(readFileSync(alwaysAllowPath, "utf8")) as unknown;
      if (!Array.isArray(parsed)) {
        return [];
      }
      return parsed.filter((entry): entry is string => typeof entry === "string" && entry.length > 0);
    } catch {
      return [];
    }
  };
  const persistAlwaysAllowedKeys = (keys: string[]): void => {
    try {
      mkdirSync(dataDirectory, { recursive: true });
      writeFileSync(alwaysAllowPath, JSON.stringify(keys, null, 2), "utf8");
    } catch {
      // Non-fatal persistence failure.
    }
  };
  const resolveEffectiveGuardBinaryPath = (): string | undefined => {
    if (!currentSettings.useNativeGuard) {
      return undefined;
    }
    const override = currentSettings.guardBinaryPath?.trim();
    if (override && override.length > 0) {
      return override;
    }
    return guardBinaryPath;
  };
  const resolveEffectiveEnv = (): Record<string, string> =>
    buildToolOverrideEnv(
      process.env,
      currentSettings.toolPathOverrides,
      currentSettings.customEnvVars,
    );
  const judgeVerdictCache = new JudgeVerdictCache();
  const judgeManager = new LocalSafetyJudgeManager({
    dataDirectory,
    getSettings: () => ({
      enabled: currentSettings.autoJudgeEnabled,
      activeModelId: currentSettings.autoJudgeModelId,
      strictness: currentSettings.autoApprovalStrictness,
    }),
  });
  const resolveEffectiveJudgeBackend = () => {
    const readyProfiles = loadProviderSnapshot()
      .statuses.filter((status) => status.ready)
      .map((status) => status.profile);
    const effectiveEnv = resolveEffectiveEnv();
    const apiTarget = resolveActiveApiJudgeTarget({
      backend: currentSettings.autoJudgeBackend,
      apiModel: currentSettings.autoJudgeApiModel,
      readyProfiles,
      env: effectiveEnv,
      fallbackProfileId: currentSettings.defaultProfileId,
    });
    const localModelSpec = currentSettings.autoJudgeModelId
      ? findCuratedJudgeModel(currentSettings.autoJudgeModelId)
      : null;
    const localReady = Boolean(
      localModelSpec && judgeManager.isModelDownloaded(localModelSpec.id),
    );
    if (currentSettings.autoJudgeBackend === "api") {
      if (apiTarget) {
        return {
          resolvedBackend: "api" as const,
          resolvedSource: apiTarget.source,
          resolvedModelId: `${apiTarget.profile.id}:${apiTarget.model}`,
          resolvedModelLabel: `${formatModelDisplayName(apiTarget.model)} (${formatProviderDisplayName(apiTarget.profile)})`,
          localFallbackReady: false,
          apiTarget,
          effectiveEnv,
        };
      }
      return {
        resolvedBackend: "none" as const,
        resolvedSource: "none" as const,
        resolvedModelId: null,
        resolvedModelLabel: null,
        localFallbackReady: false,
        apiTarget: null,
        effectiveEnv,
      };
    }
    if (currentSettings.autoJudgeBackend === "local") {
      if (localReady && localModelSpec) {
        return {
          resolvedBackend: "local" as const,
          resolvedSource: "local" as const,
          resolvedModelId: localModelSpec.id,
          resolvedModelLabel: `${localModelSpec.name} (local GGUF)`,
          localFallbackReady: true,
          apiTarget: null,
          effectiveEnv,
        };
      }
      return {
        resolvedBackend: "none" as const,
        resolvedSource: "none" as const,
        resolvedModelId: null,
        resolvedModelLabel: null,
        localFallbackReady: false,
        apiTarget: null,
        effectiveEnv,
      };
    }
    if (apiTarget) {
      return {
        resolvedBackend: "api" as const,
        resolvedSource: apiTarget.source,
        resolvedModelId: `${apiTarget.profile.id}:${apiTarget.model}`,
        resolvedModelLabel: `${formatModelDisplayName(apiTarget.model)} (${formatProviderDisplayName(apiTarget.profile)})`,
        localFallbackReady: localReady,
        apiTarget,
        effectiveEnv,
      };
    }
    if (localReady && localModelSpec) {
      return {
        resolvedBackend: "local" as const,
        resolvedSource: "local" as const,
        resolvedModelId: localModelSpec.id,
        resolvedModelLabel: `${localModelSpec.name} (local GGUF)`,
        localFallbackReady: true,
        apiTarget: null,
        effectiveEnv,
      };
    }
    return {
      resolvedBackend: "none" as const,
      resolvedSource: "none" as const,
      resolvedModelId: null,
      resolvedModelLabel: null,
      localFallbackReady: false,
      apiTarget: null,
      effectiveEnv,
    };
  };
  const buildJudgeStatusReport = () => {
    const base = judgeManager.getStatus();
    const resolved = resolveEffectiveJudgeBackend();
    return {
      ...base,
      backend: currentSettings.autoJudgeBackend,
      strictness: currentSettings.autoApprovalStrictness,
      cacheEnabled: currentSettings.autoJudgeCacheEnabled,
      cacheSize: judgeVerdictCache.size(),
      apiModel: currentSettings.autoJudgeApiModel,
      localFallbackReady: resolved.localFallbackReady,
      resolvedBackend: resolved.resolvedBackend,
      resolvedSource: resolved.resolvedSource,
      resolvedModelId: resolved.resolvedModelId,
      resolvedModelLabel: resolved.resolvedModelLabel,
      telemetry: summarizeApprovalAndJudgeTelemetry(traceBus.query({ limit: 2000 })),
    };
  };
  const liveClassifier: FallbackClassifier = async (input) => {
    if (options.classifier) {
      return await options.classifier(input);
    }
    const commandPreview = (input.command ?? "").slice(0, 120);
    const cacheKey = buildJudgeCacheKey(input, currentSettings.autoApprovalStrictness);
    if (currentSettings.autoJudgeCacheEnabled) {
      const cached = judgeVerdictCache.get(cacheKey);
      if (cached) {
        traceBus.emit({
          kind: "classifier_call",
          threadId: input.threadId,
          branchId: input.branchId,
          durationMs: 0,
          outcome: "allow",
          detail: "cache | hit",
          meta: {
            backend: "cache",
            cacheHit: true,
            modelId: null,
            modelLabel: "Verdict cache",
            profileId: null,
            inputTokens: 0,
            outputTokens: 0,
            cachedTokens: 0,
            estimatedCostUsd: 0,
            toolName: input.toolName,
            commandPreview,
            reason: cached.reason,
          },
        });
        return {
          outcome: "allow",
          reason: `${cached.reason} (cached)`,
        };
      }
    }
    const resolved = resolveEffectiveJudgeBackend();
    if (resolved.resolvedBackend === "api" && resolved.apiTarget) {
      const startedAt = performance.now();
      try {
        const result = await classifyWithApiJudge({
          target: resolved.apiTarget,
          input,
          strictness: currentSettings.autoApprovalStrictness,
          env: resolved.effectiveEnv,
          timeoutMs: resolved.localFallbackReady ? 4_000 : undefined,
        });
        const inputTokens = result.inputTokens ?? 0;
        const outputTokens = result.outputTokens ?? 0;
        const cachedTokens = result.cachedTokens ?? 0;
        const cost = estimateTokenCostUsd({
          model: resolved.apiTarget.model,
          driver: resolved.apiTarget.profile.driver,
          profileId: resolved.apiTarget.profile.id,
          inputTokens,
          outputTokens,
          cachedTokens,
        });
        traceBus.emit({
          kind: "classifier_call",
          threadId: input.threadId,
          branchId: input.branchId,
          durationMs: result.latencyMs,
          outcome: result.outcome === "allow" ? "allow" : "ask_user",
          detail: `${resolved.resolvedModelLabel ?? result.modelId} | api`,
          meta: {
            backend: "api",
            cacheHit: false,
            modelId: resolved.resolvedModelId,
            modelLabel: resolved.resolvedModelLabel,
            profileId: resolved.apiTarget.profile.id,
            inputTokens,
            outputTokens,
            cachedTokens,
            estimatedCostUsd: cost.costUsd,
            toolName: input.toolName,
            commandPreview,
            reason: result.reason,
          },
        });
        if (result.outcome === "allow" && currentSettings.autoJudgeCacheEnabled) {
          judgeVerdictCache.setAllow(cacheKey, result.reason);
        }
        return { outcome: result.outcome, reason: result.reason };
      } catch (apiError) {
        if (currentSettings.autoJudgeBackend === "auto" && resolved.localFallbackReady) {
          try {
            const localStartedAt = performance.now();
            const fallbackResult = await judgeManager.classify(input);
            const fallbackModelId = judgeManager.getStatus().activeModelId ?? "local";
            traceBus.emit({
              kind: "classifier_call",
              threadId: input.threadId,
              branchId: input.branchId,
              durationMs: Math.round(performance.now() - localStartedAt),
              outcome: fallbackResult.outcome === "allow" ? "allow" : "ask_user",
              detail: `${fallbackModelId} | local`,
              meta: {
                backend: "local",
                cacheHit: false,
                modelId: fallbackModelId,
                modelLabel: fallbackModelId,
                profileId: null,
                inputTokens: 0,
                outputTokens: 0,
                cachedTokens: 0,
                estimatedCostUsd: 0,
                toolName: input.toolName,
                commandPreview,
                reason: fallbackResult.reason,
              },
            });
            if (fallbackResult.outcome === "allow" && currentSettings.autoJudgeCacheEnabled) {
              judgeVerdictCache.setAllow(cacheKey, fallbackResult.reason);
            }
            return fallbackResult;
          } catch (localError) {
            const localMessage =
              localError instanceof Error ? localError.message : String(localError);
            traceBus.emit({
              kind: "classifier_call",
              threadId: input.threadId,
              branchId: input.branchId,
              durationMs: Math.round(performance.now() - startedAt),
              outcome: "error",
              error: localMessage,
              detail: "local | error",
              meta: {
                backend: "local",
                cacheHit: false,
                modelId: null,
                modelLabel: null,
                toolName: input.toolName,
                commandPreview,
              },
            });
            throw localError;
          }
        }
        const errorMessage = apiError instanceof Error ? apiError.message : String(apiError);
        traceBus.emit({
          kind: "classifier_call",
          threadId: input.threadId,
          branchId: input.branchId,
          durationMs: Math.round(performance.now() - startedAt),
          outcome: "error",
          error: errorMessage,
          detail: `${resolved.resolvedModelLabel ?? "api"} | error`,
          meta: {
            backend: "api",
            cacheHit: false,
            modelId: resolved.resolvedModelId,
            modelLabel: resolved.resolvedModelLabel,
            profileId: resolved.apiTarget.profile.id,
            toolName: input.toolName,
            commandPreview,
          },
        });
        throw apiError;
      }
    }
    if (resolved.resolvedBackend === "local") {
      const startedAt = performance.now();
      try {
        const result = await judgeManager.classify(input);
        const localModelId = resolved.resolvedModelId ?? judgeManager.getStatus().activeModelId ?? "local";
        const localModelLabel = resolved.resolvedModelLabel ?? localModelId;
        traceBus.emit({
          kind: "classifier_call",
          threadId: input.threadId,
          branchId: input.branchId,
          durationMs: Math.round(performance.now() - startedAt),
          outcome: result.outcome === "allow" ? "allow" : "ask_user",
          detail: `${localModelLabel} | local`,
          meta: {
            backend: "local",
            cacheHit: false,
            modelId: localModelId,
            modelLabel: localModelLabel,
            profileId: null,
            inputTokens: 0,
            outputTokens: 0,
            cachedTokens: 0,
            estimatedCostUsd: 0,
            toolName: input.toolName,
            commandPreview,
            reason: result.reason,
          },
        });
        if (result.outcome === "allow" && currentSettings.autoJudgeCacheEnabled) {
          judgeVerdictCache.setAllow(cacheKey, result.reason);
        }
        return result;
      } catch (localError) {
        const localMessage = localError instanceof Error ? localError.message : String(localError);
        traceBus.emit({
          kind: "classifier_call",
          threadId: input.threadId,
          branchId: input.branchId,
          durationMs: Math.round(performance.now() - startedAt),
          outcome: "error",
          error: localMessage,
          detail: `${resolved.resolvedModelLabel ?? "local"} | error`,
          meta: {
            backend: "local",
            cacheHit: false,
            modelId: resolved.resolvedModelId,
            modelLabel: resolved.resolvedModelLabel,
            toolName: input.toolName,
            commandPreview,
          },
        });
        throw localError;
      }
    }
    return null;
  };
  const approvalEngine = new AutoApprovalEngine({
    guardEvaluator: guardClient,
    disabledGuardRules: options.disabledGuardRules ?? currentSettings.disabledGuardRules,
    strictness: currentSettings.autoApprovalStrictness,
    classifier: options.classifier ?? ((input) => {
      if (!currentSettings.autoJudgeEnabled) {
        return Promise.resolve(null);
      }
      return liveClassifier(input);
    }),
    classifierTimeoutMs: options.classifierTimeoutMs,
    initialAlwaysAllowedKeys: loadAlwaysAllowedKeys(),
    onAlwaysAllowAdded: () => {
      persistAlwaysAllowedKeys(approvalEngine.getAlwaysAllowedKeys());
    },
    onDecision: ({ input, outcome, durationMs }) => {
      traceBus.emit({
        kind: "approval_decision",
        threadId: input.threadId,
        branchId: input.branchId,
        durationMs,
        outcome: outcome.outcome,
        rule: outcome.rule,
        detail: `${input.toolName} (L${outcome.layer}/${outcome.decidedBy})`,
        meta: {
          layer: outcome.layer,
          decidedBy: outcome.decidedBy,
          toolName: input.toolName,
          risk: outcome.risk,
          reason: outcome.reason.slice(0, 160),
        },
      });
    },
  });
  const mcpCanonicalPath = options.mcpCanonicalPath ?? join(dataDirectory, "mcp.json");
  const mcpTargets =
    options.mcpTargets ??
    (isDefaultDataDir || options.isolated === false
      ? detectDefaultMcpTargets(mcpCanonicalPath)
      : []);
  let guardWarmupPromise: Promise<void> | null =
    currentSettings.useNativeGuard && guardClient.isAvailable()
      ? guardClient
          .check({ tool: "read_file", command: "", paths: [] })
          .then(() => undefined)
          .catch(() => undefined)
      : null;
  const mcpRuntime = new McpRuntimeManager({ idleTimeoutMs: options.mcpIdleTimeoutMs });
  let mcpToolCatalogCache: Array<{
    serverName: string;
    toolName: string;
    description: string;
    inputSchema?: Record<string, unknown>;
  }> | null = null;
  let mcpConfigWatcher: FSWatcher | null = null;
  let mcpWatchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  const broadcastMcpUpdated = (reason: string, serverName?: string): void => {
    mcpToolCatalogCache = null;
    broadcast({
      type: "mcp_updated",
      reason,
      serverName: serverName ?? null,
    });
  };
  const listEnabledCanonicalMcpSpecs = (): McpServerLaunchSpec[] => {
    const disabledSet = new Set(currentSettings.disabledMcpServers);
    let loadedServers: Record<string, { command?: string; args?: string[]; env?: Record<string, string>; enabled?: boolean }> = {};
    try {
      loadedServers = loadMcpConfigFile(mcpCanonicalPath).servers;
    } catch {
      return [];
    }
    const specs: McpServerLaunchSpec[] = [];
    for (const [serverName, entry] of Object.entries(loadedServers)) {
      if (entry.enabled === false || disabledSet.has(serverName) || !entry.command) {
        continue;
      }
      specs.push({
        name: serverName,
        command: [entry.command, ...(entry.args ?? [])],
        env: entry.env,
        source: "mcp_json",
      });
    }
    return specs;
  };
  const loadMcpToolCatalog = async (): Promise<
    Array<{
      serverName: string;
      toolName: string;
      description: string;
      inputSchema?: Record<string, unknown>;
    }>
  > => {
    if (mcpToolCatalogCache) {
      return mcpToolCatalogCache;
    }
    const specs = listEnabledCanonicalMcpSpecs();
    if (specs.length === 0) {
      mcpToolCatalogCache = [];
      return [];
    }
    const catalog: Array<{
      serverName: string;
      toolName: string;
      description: string;
      inputSchema?: Record<string, unknown>;
    }> = [];
    await Promise.all(
      specs.map(async (spec) => {
        try {
          const tools = await Promise.race([
            mcpRuntime.listTools(spec),
            new Promise<never>((_resolve, reject) =>
              setTimeout(() => reject(new Error("MCP tool listing timed out")), 5_000),
            ),
          ]);
          for (const tool of tools) {
            catalog.push({
              serverName: spec.name,
              toolName: tool.name,
              description: tool.description ?? "",
              inputSchema: tool.inputSchema,
            });
          }
        } catch {
          // Skip unavailable MCP servers without blocking turns.
        }
      }),
    );
    mcpToolCatalogCache = catalog;
    return catalog;
  };
  const mcpDir = dirname(mcpCanonicalPath);
  const mcpFileName = basename(mcpCanonicalPath).toLowerCase();
  try {
    mkdirSync(mcpDir, { recursive: true });
    mcpConfigWatcher = watch(mcpDir, (_eventType, changedName) => {
      if (changedName && changedName.toString().toLowerCase() !== mcpFileName) {
        return;
      }
      if (mcpWatchDebounceTimer) {
        clearTimeout(mcpWatchDebounceTimer);
      }
      mcpWatchDebounceTimer = setTimeout(() => {
        mcpWatchDebounceTimer = null;
        void mcpRuntime.resetAll().finally(() => {
          broadcastMcpUpdated("file_watch");
        });
      }, 300);
    });
    (mcpConfigWatcher as unknown as { on?: (event: string, listener: () => void) => void }).on?.(
      "error",
      () => {
        // Ignore transient watcher errors on Windows/macOS filesystems.
      },
    );
  } catch {
    mcpConfigWatcher = null;
  }

  const driverRegistry = new DriverRegistry();
  driverRegistry.register(new AcpDriver({ approvalEngine }));
  driverRegistry.register(new CodexRpcDriver({ approvalEngine }));
  driverRegistry.register(new StreamCliDriver({ guardBinaryPath }));
  let desktopBridge: { url: string; secret: string } | null = null;
  const resolveWebFetchImpl = (): ((input: string | URL | Request, init?: RequestInit) => Promise<Response>) => {
    const activeBridge = desktopBridge;
    if (!activeBridge) {
      return fetch;
    }
    return async (input, init) => {
      const targetUrl =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headerRecord: Record<string, string> = {};
      if (init?.headers) {
        const normalizedHeaders = new Headers(init.headers);
        normalizedHeaders.forEach((value, key) => {
          headerRecord[key] = value;
        });
      }
      try {
        const bridgeResponse = await fetch(`${activeBridge.url}/fetch`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${activeBridge.secret}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            url: targetUrl,
            method: init?.method ?? "GET",
            headers: headerRecord,
            body: typeof init?.body === "string" ? init.body : undefined,
          }),
          signal: init?.signal ?? undefined,
        });
        if (!bridgeResponse.ok) {
          return fetch(input, init);
        }
        const payload = (await bridgeResponse.json()) as {
          status: number;
          statusText?: string;
          headers?: Record<string, string>;
          bodyBase64?: string;
        };
        const bytes = payload.bodyBase64 ? Buffer.from(payload.bodyBase64, "base64") : new Uint8Array(0);
        return new Response(bytes, {
          status: payload.status,
          statusText: payload.statusText ?? "",
          headers: payload.headers ?? {},
        });
      } catch {
        return fetch(input, init);
      }
    };
  };
  const renderSpaHtmlViaBridge = async (url: string): Promise<string | null> => {
    const activeBridge = desktopBridge;
    if (!activeBridge) {
      return null;
    }
    try {
      const bridgeResponse = await fetch(`${activeBridge.url}/render-spa`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${activeBridge.secret}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ url, timeoutMs: 10_000 }),
      });
      if (!bridgeResponse.ok) {
        return null;
      }
      const payload = (await bridgeResponse.json()) as { html?: string | null };
      return typeof payload.html === "string" ? payload.html : null;
    } catch {
      return null;
    }
  };

  const WAKEUP_CIRCUIT_WINDOW_MS = 120_000;
  const WAKEUP_CIRCUIT_MAX_RUNS = 6;
  const MAX_TOOL_OUTPUT_CHARS = 16_384;
  const wakeupTimestampsByScope = new Map<string, number[]>();

  const listUnifiedBackgroundTasks = () => {
    const managed = backgroundRegistry.list({ includeFinished: false }).map((entry) => ({
      id: entry.id,
      kind: entry.kind,
      label: entry.label,
      command: entry.command,
      threadId: entry.threadId,
      branchId: entry.branchId,
      status: entry.status,
      isDaemon: entry.isDaemon,
      createdAt: entry.createdAt,
      startedAt: entry.startedAt,
      exitCode: entry.exitCode,
      logPath: entry.logPath,
      logTail: entry.logTail.slice(-20),
    }));
    const legacy: Array<{
      id: string;
      kind: "turn" | "terminal";
      label: string;
      threadId: string;
      status: "running";
    }> = [];
    for (const turnKey of activeTurns) {
      const [turnThreadId = ""] = turnKey.split(":");
      const turnThread = store.getThread(turnThreadId);
      legacy.push({
        id: `turn:${turnKey}`,
        kind: "turn",
        label: turnThread?.title ?? turnThreadId,
        threadId: turnThreadId,
        status: "running",
      });
    }
    for (const [execId, proc] of activeTerminals) {
      legacy.push({
        id: `terminal:${execId}`,
        kind: "terminal",
        label: `Terminal ${execId.slice(0, 8)}`,
        threadId: proc.threadId,
        status: "running",
      });
    }
    return [...managed, ...legacy];
  };

  const runHiddenWakeupTurn = async (
    threadId: string,
    branchId: string,
    combinedPrompt: string,
    sourceLabels: string[] = [],
  ): Promise<void> => {
    const scopeKey = `${threadId}:${branchId}`;
    if (activeTurns.has(scopeKey)) {
      return;
    }
    const thread = store.getThread(threadId);
    if (!thread) {
      return;
    }
    const nowMs = Date.now();
    const recentTimestamps = (wakeupTimestampsByScope.get(scopeKey) ?? []).filter(
      (timestamp) => nowMs - timestamp < WAKEUP_CIRCUIT_WINDOW_MS,
    );
    if (recentTimestamps.length >= WAKEUP_CIRCUIT_MAX_RUNS) {
      wakeupTimestampsByScope.set(scopeKey, recentTimestamps);
      traceBus.emit({
        kind: "driver_turn",
        threadId,
        branchId,
        durationMs: 0,
        outcome: "blocked",
        detail: "wakeup_circuit_breaker",
        error: "Paused automatic background wakeups after 6 consecutive triggers without user input.",
      });
      const pausedNote = store.appendNode({
        threadId,
        branchId,
        kind: "system_note",
        profileId: null,
        model: null,
        searchText: "Paused automatic background wakeups",
        payload: {
          subtype: "wakeup_paused",
          message:
            "Paused automatic background wakeups after 6 consecutive triggers without user input.",
        },
      });
      broadcast({
        type: "node_appended",
        threadId,
        branchId,
        node: pausedNote,
      });
      return;
    }
    recentTimestamps.push(nowMs);
    wakeupTimestampsByScope.set(scopeKey, recentTimestamps);

    const { profiles } = loadProviderSnapshot();
    const chosenProfile =
      (thread.lastProfileId
        ? profiles.find((entry) => entry.id === thread.lastProfileId && entry.enabled)
        : undefined) ??
      (currentSettings.defaultProfileId
        ? profiles.find((entry) => entry.id === currentSettings.defaultProfileId && entry.enabled)
        : undefined) ??
      profiles.find((entry) => entry.enabled);
    if (!chosenProfile) {
      return;
    }
    const chosenModel = thread.lastModel ?? chosenProfile.defaultModel;
    const wakeupStartedAt = performance.now();
    activeTurns.add(scopeKey);
    broadcast({
      type: "wakeup_triggered",
      threadId,
      branchId,
      promptPreview: combinedPrompt.slice(0, 140),
    });
    const noteNode = store.appendNode({
      threadId,
      branchId,
      kind: "user_message",
      profileId: chosenProfile.id,
      model: chosenModel ?? null,
      searchText: combinedPrompt,
      payload: { text: combinedPrompt, hidden: true, source: "background_wakeup" },
    });
    broadcast({
      type: "node_appended",
      threadId,
      branchId,
      node: noteNode,
    });
    let assistantText = "";
    let reasoningText = "";
    let toolCallCount = 0;
    let mutatedFilesInTurn = false;
    let finalStatus: "completed" | "cancelled" | "failed" = "completed";
    let finalUsage: TokenUsage | undefined;
    let finalErrorMessage: string | undefined;
    const toolOutputs = new Map<string, { text: string; truncated: boolean }>();
    const receiptCollector = new TurnReceiptCollector();
    try {
      const instance = await getOrCreateInstance(
        threadId,
        branchId,
        chosenProfile.id,
        thread.workingDirectory,
      );
      const historyNodes = store.getBranchNodes(threadId, branchId).slice(0, -1);
      const initialHistory = buildInitialHistoryFromBranchNodes(historyNodes);
      await instance.startTurn(
        {
          threadId,
          branchId,
          prompt: combinedPrompt,
          workingDirectory: thread.workingDirectory,
          model: chosenModel,
          reasoningEffort: thread.lastEffort ?? currentSettings.defaultEffort,
          mode: currentSettings.defaultMode,
          initialHistory,
        },
        (event) => {
          if (event.type === "text_delta") {
            assistantText += event.delta;
          } else if (event.type === "reasoning_delta") {
            reasoningText += event.delta;
          } else if (event.type === "tool_started") {
            toolCallCount += 1;
            receiptCollector.recordToolStarted(event.callId, event.toolName, event.arguments);
            store.appendNode({
              threadId,
              branchId,
              kind: "tool_call",
              profileId: chosenProfile.id,
              model: chosenModel ?? null,
              searchText: event.toolName,
              payload: {
                turnId: event.turnId,
                callId: event.callId,
                toolName: event.toolName,
                arguments: event.arguments,
              },
            });
          } else if (event.type === "tool_output") {
            const previous = toolOutputs.get(event.callId) ?? { text: "", truncated: false };
            const combined = previous.text + event.chunk;
            if (combined.length > MAX_TOOL_OUTPUT_CHARS) {
              toolOutputs.set(event.callId, {
                text: combined.slice(-MAX_TOOL_OUTPUT_CHARS),
                truncated: true,
              });
            } else {
              toolOutputs.set(event.callId, {
                text: combined,
                truncated: previous.truncated,
              });
            }
          } else if (event.type === "tool_finished") {
            const buffered = toolOutputs.get(event.callId);
            toolOutputs.delete(event.callId);
            const resolvedOutput = event.output ?? buffered?.text;
            const resolvedTruncated = event.outputTruncated ?? buffered?.truncated ?? false;
            receiptCollector.recordToolFinished(
              event.callId,
              event.status === "ok" ? "ok" : "error",
              event.exitCode,
            );
            const resultPayload: Record<string, unknown> = {
              turnId: event.turnId,
              callId: event.callId,
              status: event.status,
              exitCode: event.exitCode,
              summary: event.summary,
            };
            if (resolvedOutput && resolvedOutput.length > 0) {
              resultPayload["output"] = resolvedOutput;
            }
            if (resolvedTruncated) {
              resultPayload["outputTruncated"] = true;
            }
            store.appendNode({
              threadId,
              branchId,
              kind: "tool_result",
              profileId: chosenProfile.id,
              model: chosenModel ?? null,
              searchText: event.summary,
              payload: resultPayload,
            });
          } else if (event.type === "file_diff") {
            mutatedFilesInTurn = true;
            receiptCollector.recordFileDiff(event.filePath, event.additions, event.deletions);
            store.appendNode({
              threadId,
              branchId,
              kind: "file_diff",
              profileId: chosenProfile.id,
              model: chosenModel ?? null,
              searchText: event.filePath,
              payload: {
                turnId: event.turnId,
                filePath: event.filePath,
                patch: event.patch,
                additions: event.additions,
                deletions: event.deletions,
              },
            });
          } else if (event.type === "turn_completed") {
            finalStatus = event.status;
            finalUsage = event.usage;
            finalErrorMessage = event.errorMessage;
          }
          broadcast(event);
        },
      );
      const trimmedReply = assistantText.trim();
      const isSilentNoOp =
        (trimmedReply === "NO_REPLY" || trimmedReply === "HEARTBEAT_OK") &&
        !mutatedFilesInTurn &&
        toolCallCount === 0 &&
        !finalErrorMessage;
      traceBus.emit({
        kind: "driver_turn",
        threadId,
        branchId,
        durationMs: Number((performance.now() - wakeupStartedAt).toFixed(3)),
        outcome: isSilentNoOp ? "completed" : finalStatus,
        detail: isSilentNoOp ? "background_wakeup:silent" : "background_wakeup",
        error: finalErrorMessage,
      });
      if (!isSilentNoOp && (trimmedReply.length > 0 || reasoningText.length > 0 || finalErrorMessage)) {
        const finalizedReceipt = receiptCollector.finalize();
        const payload: Record<string, unknown> = {
          text: trimmedReply,
          status: finalStatus,
          durationMs: Math.max(0, Math.round(performance.now() - wakeupStartedAt)),
          source: "background_wakeup",
        };
        if (reasoningText.length > 0) {
          payload["reasoning"] = reasoningText;
        }
        if (finalUsage) {
          payload["usage"] = finalUsage;
        }
        if (finalErrorMessage) {
          payload["errorMessage"] = finalErrorMessage;
        }
        if (finalizedReceipt.totalActions > 0) {
          payload["receipt"] = finalizedReceipt;
        }
        const assistantNode = store.appendNode({
          threadId,
          branchId,
          kind: "assistant_message",
          profileId: chosenProfile.id,
          model: chosenModel ?? null,
          searchText: assistantText,
          payload,
        });
        broadcast({
          type: "node_appended",
          threadId,
          branchId,
          node: assistantNode,
        });
        if (finalizedReceipt.totalActions > 0) {
          broadcast({
            type: "turn_receipt",
            threadId,
            branchId,
            nodeId: assistantNode.id,
            receipt: finalizedReceipt,
          });
        }
      }
      for (const sourceId of sourceLabels) {
        if (scheduler.getSchedule(sourceId)) {
          scheduler.recordRunOutcome(
            sourceId,
            finalErrorMessage || (finalStatus as string) === "failed"
              ? "error"
              : isSilentNoOp
                ? "silent"
                : "ok",
            finalErrorMessage ?? null,
          );
        }
      }
    } catch (wakeupError) {
      const message = wakeupError instanceof Error ? wakeupError.message : String(wakeupError);
      for (const sourceId of sourceLabels) {
        if (scheduler.getSchedule(sourceId)) {
          scheduler.recordRunOutcome(sourceId, "error", message);
        }
      }
      traceBus.emit({
        kind: "driver_turn",
        threadId,
        branchId,
        durationMs: Number((performance.now() - wakeupStartedAt).toFixed(3)),
        outcome: "error",
        detail: "background_wakeup",
        error: message,
      });
      const failedNode = store.appendNode({
        threadId,
        branchId,
        kind: "assistant_message",
        profileId: chosenProfile.id,
        model: chosenModel ?? null,
        searchText: message,
        payload: {
          text: "",
          status: "failed",
          errorMessage: message,
          source: "background_wakeup",
        },
      });
      broadcast({
        type: "node_appended",
        threadId,
        branchId,
        node: failedNode,
      });
      broadcast({
        type: "daemon_error",
        threadId,
        message,
      });
    } finally {
      activeTurns.delete(scopeKey);
      drainPendingWakeups(threadId, branchId);
    }
  };

  const drainPendingWakeups = (threadId: string, branchId: string): void => {
    const scopeKey = `${threadId}:${branchId}`;
    if (activeTurns.has(scopeKey)) {
      return;
    }
    const queued = store.takePendingWakeups(threadId, branchId);
    if (queued.length === 0) {
      return;
    }
    const combinedPrompt = queued
      .map((item) => `[Background notification: ${item.sourceLabel}]\n${item.message}`)
      .join("\n\n");
    const sourceLabels = queued.map((item) => item.sourceLabel);
    void runHiddenWakeupTurn(threadId, branchId, combinedPrompt, sourceLabels);
  };

  const enqueueThreadWakeup = (
    threadId: string,
    branchId: string,
    message: string,
    sourceLabel: string,
  ): void => {
    scheduler.notifyMessageArrived(threadId, sourceLabel);
    const scopeKey = `${threadId}:${branchId}`;
    store.enqueuePendingWakeup({
      id: `wk-${randomUUID().slice(0, 8)}`,
      threadId,
      branchId,
      sourceLabel,
      message,
      createdAt: new Date().toISOString(),
    });
    if (!activeTurns.has(scopeKey)) {
      drainPendingWakeups(threadId, branchId);
    }
  };

  const backgroundRegistry = new BackgroundTaskRegistry({
    maxConcurrent: currentSettings.maxConcurrentBackgroundTasks,
    logDirectory: join(dataDirectory, "task-logs"),
    guardBinaryPath,
    store: {
      upsertBackgroundTask: (snapshot) => store.upsertBackgroundTask(snapshot),
    },
    onEvent: (event) => {
      broadcast({
        type: "background_tasks_updated",
        tasks: listUnifiedBackgroundTasks(),
        maxConcurrent: backgroundRegistry.getMaxConcurrent(),
      });
      if (event.type === "timeout_notice") {
        enqueueThreadWakeup(
          event.task.threadId,
          event.task.branchId,
          event.message ?? `Task '${event.task.label}' is still running.`,
          event.task.id,
        );
      } else if (event.type === "pattern_match") {
        enqueueThreadWakeup(
          event.task.threadId,
          event.task.branchId,
          `Matched pattern '${event.task.watchPattern ?? ""}' in task ${event.task.id}:\n${event.matchedLine ?? ""}`,
          `Monitor: ${event.task.label}`,
        );
      } else if (event.type === "finished" && event.task.kind === "shell_bg") {
        const tailText = event.task.logTail.slice(-15).join("\n");
        const statusSummary = `Task '${event.task.label}' (${event.task.id}) ${event.task.status} (exit ${event.task.exitCode ?? "unknown"}).${tailText ? `\nLast output:\n${tailText}` : ""}`;
        enqueueThreadWakeup(
          event.task.threadId,
          event.task.branchId,
          statusSummary,
          event.task.id,
        );
      }
    },
  });

  const runIsolatedScheduledTurn = async (record: ScheduleRecord): Promise<void> => {
    const thread = store.getThread(record.threadId);
    if (!thread) {
      scheduler.recordRunOutcome(record.id, "error", "Thread not found.");
      return;
    }
    const { profiles } = loadProviderSnapshot();
    const chosenProfile =
      (record.profileId
        ? profiles.find((entry) => entry.id === record.profileId && entry.enabled)
        : undefined) ??
      (currentSettings.backgroundModelProfileId
        ? profiles.find(
            (entry) => entry.id === currentSettings.backgroundModelProfileId && entry.enabled,
          )
        : undefined) ??
      (thread.lastProfileId
        ? profiles.find((entry) => entry.id === thread.lastProfileId && entry.enabled)
        : undefined) ??
      (currentSettings.defaultProfileId
        ? profiles.find((entry) => entry.id === currentSettings.defaultProfileId && entry.enabled)
        : undefined) ??
      profiles.find((entry) => entry.enabled);
    if (!chosenProfile) {
      scheduler.recordRunOutcome(record.id, "error", "No enabled provider available.");
      return;
    }
    const chosenModel =
      record.model ??
      (currentSettings.backgroundModelProfileId === chosenProfile.id &&
      currentSettings.backgroundModel
        ? currentSettings.backgroundModel
        : undefined) ??
      (thread.lastProfileId === chosenProfile.id && thread.lastModel
        ? thread.lastModel
        : undefined) ??
      chosenProfile.defaultModel;
    const startedAt = performance.now();
    const instance = await driverRegistry.createInstance(chosenProfile, {
      workingDirectory: thread.workingDirectory,
    });
    let assistantText = "";
    let finalStatus: "completed" | "cancelled" | "failed" = "completed";
    let finalErrorMessage: string | undefined;
    try {
      const prompt = `[Isolated scheduled check. Reply with exactly NO_REPLY if nothing requires user attention, otherwise return a brief update.]\n\n${record.prompt}`;
      await instance.startTurn(
        {
          threadId: `sched-${record.id}-${Date.now()}`,
          branchId: "isolated",
          prompt,
          workingDirectory: thread.workingDirectory,
          model: chosenModel,
          reasoningEffort: currentSettings.defaultEffort,
          mode: currentSettings.defaultMode,
        },
        (event) => {
          if (event.type === "text_delta") {
            assistantText += event.delta;
          } else if (event.type === "turn_completed") {
            finalStatus = event.status;
            finalErrorMessage = event.errorMessage;
          }
        },
      );
      const trimmedReply = assistantText.trim();
      const isSilentNoOp =
        (trimmedReply === "NO_REPLY" || trimmedReply === "HEARTBEAT_OK") && !finalErrorMessage;
      traceBus.emit({
        kind: "driver_turn",
        threadId: record.threadId,
        branchId: record.branchId,
        durationMs: Number((performance.now() - startedAt).toFixed(3)),
        outcome: isSilentNoOp ? "completed" : finalStatus,
        detail: isSilentNoOp ? "isolated_schedule:silent" : "isolated_schedule",
        error: finalErrorMessage,
      });
      if (isSilentNoOp) {
        scheduler.recordRunOutcome(record.id, "silent", null);
        return;
      }
      if ((finalStatus as string) === "failed" || finalErrorMessage) {
        scheduler.recordRunOutcome(
          record.id,
          "error",
          finalErrorMessage ?? "Scheduled check failed.",
        );
        return;
      }
      scheduler.recordRunOutcome(record.id, "ok", null);
      if (trimmedReply.length > 0) {
        const reportNode = store.appendNode({
          threadId: record.threadId,
          branchId: record.branchId,
          kind: "system_note",
          profileId: chosenProfile.id,
          model: chosenModel ?? null,
          searchText: `${record.prompt} ${trimmedReply}`,
          payload: {
            subtype: "schedule_report",
            scheduleId: record.id,
            label: record.prompt.slice(0, 80),
            text: trimmedReply,
            model: chosenModel ?? null,
          },
        });
        broadcast({
          type: "node_appended",
          threadId: record.threadId,
          branchId: record.branchId,
          node: reportNode,
        });
        broadcast({
          type: "schedule_fired",
          threadId: record.threadId,
          branchId: record.branchId,
          scheduleId: record.id,
          label: record.prompt.slice(0, 80),
          preview: trimmedReply.slice(0, 180),
        });
      }
    } catch (scheduleError) {
      const message =
        scheduleError instanceof Error ? scheduleError.message : String(scheduleError);
      traceBus.emit({
        kind: "driver_turn",
        threadId: record.threadId,
        branchId: record.branchId,
        durationMs: Number((performance.now() - startedAt).toFixed(3)),
        outcome: "error",
        detail: "isolated_schedule",
        error: message,
      });
      scheduler.recordRunOutcome(record.id, "error", message);
    } finally {
      await instance.dispose().catch(() => {});
    }
  };

  const scheduler = new SchedulerEngine({
    store,
    onChanged: () => {
      broadcast({
        type: "schedules_updated",
        schedules: scheduler.list(),
      });
    },
    onFire: (record) => {
      if (record.executionMode === "isolated") {
        void runIsolatedScheduledTurn(record);
      } else {
        enqueueThreadWakeup(record.threadId, record.branchId, record.prompt, record.id);
      }
    },
  });
  scheduler.setAppOpenState(false, currentSettings.backgroundCronWhenClosed);
  scheduler.start();
  for (const pendingScope of store.listPendingWakeupScopes()) {
    drainPendingWakeups(pendingScope.threadId, pendingScope.branchId);
  }

  driverRegistry.register(
    new NativeLlmDriver({
      approvalEngine,
      guardBinaryPath,
      getGuardBinaryPath: resolveEffectiveGuardBinaryPath,
      nativeSearch: {
        glob: (searchInput) => guardClient.glob(searchInput),
        grep: (searchInput) => guardClient.grep(searchInput),
      },
      lspHub,
      memoryStore,
      cacheBoundaries,
      searchSessions: async (searchInput) =>
        store.searchText(searchInput.query, searchInput.limit ?? 8, {
          threadId: searchInput.threadId,
          workingDirectory: searchInput.workingDirectory,
        }),
      manageSkill: async (skillInput) => {
        const projectTrusted = skillInput.projectDirectory
          ? inspectProjectHooks(resolve(skillInput.projectDirectory), { dataDirectory })
              .projectTrusted
          : false;
        return skillManager.apply({
          ...skillInput,
          projectTrusted,
          allowGlobalWrite: false,
        });
      },
      getSandboxMode: () =>
        resolveEffectiveSandboxMode(
          currentSettings.sandboxMode,
          currentSettings.experienceProfile,
        ),
      getShellPrefix: () => resolveConfiguredShellPrefix(currentSettings.defaultShell),
      getEnv: resolveEffectiveEnv,
      acquireSubagentSlot: (slotInput) =>
        backgroundRegistry.acquireExternalSlot({
          id: slotInput.id,
          kind: "subagent",
          label: slotInput.label,
          threadId: slotInput.threadId,
          branchId: slotInput.branchId,
        }),
      startBackgroundCommand: async (bgInput) => {
        const shellPrefix = resolveConfiguredShellPrefix(currentSettings.defaultShell);
        const argv = [...shellPrefix, bgInput.command];
        const snapshot = backgroundRegistry.enqueueShellTask({
          label: bgInput.command.slice(0, 60),
          command: bgInput.command,
          argv,
          cwd: bgInput.workingDirectory,
          env: resolveEffectiveEnv(),
          threadId: bgInput.threadId,
          branchId: bgInput.branchId,
          isDaemon: bgInput.isDaemon,
          notificationTimeoutSeconds: bgInput.notificationTimeoutSeconds,
          watchPattern: bgInput.watchPattern,
          watchCooldownSeconds: bgInput.watchCooldownSeconds,
        });
        if (typeof bgInput.waitMsBeforeAsync === "number" && bgInput.waitMsBeforeAsync > 0) {
          const deadline = Date.now() + bgInput.waitMsBeforeAsync;
          while (Date.now() < deadline) {
            const current = backgroundRegistry.get(snapshot.id);
            if (
              current &&
              (current.status === "completed" ||
                current.status === "failed" ||
                current.status === "killed")
            ) {
              return {
                finished: true,
                output: backgroundRegistry.readLogTail(snapshot.id, 100).join("\n"),
                exitCode: current.exitCode,
                taskId: current.id,
                status: current.status,
                logPath: current.logPath,
              };
            }
            await new Promise((resolveWait) => setTimeout(resolveWait, 50));
          }
        }
        const latest = backgroundRegistry.get(snapshot.id) ?? snapshot;
        return {
          finished: false,
          taskId: latest.id,
          status: latest.status,
          logPath: latest.logPath,
        };
      },
      manageTask: async (taskInput) => {
        if (taskInput.action === "list") {
          const items = backgroundRegistry.list({ threadId: taskInput.threadId, includeFinished: false });
          if (items.length === 0) {
            return "No active or queued background tasks.";
          }
          return items
            .map((item) => `- ${item.id} [${item.status}] ${item.label}`)
            .join("\n");
        }
        const targetId = taskInput.taskId?.trim() ?? "";
        if (!targetId) {
          return "Missing taskId.";
        }
        if (taskInput.action === "status") {
          const item = backgroundRegistry.get(targetId);
          if (!item) {
            return `Task '${targetId}' not found.`;
          }
          const tail = backgroundRegistry.readLogTail(targetId, 30).join("\n");
          return `Task ${item.id}: status=${item.status}, exit=${item.exitCode ?? "running"}${tail ? `\n${tail}` : ""}`;
        }
        if (taskInput.action === "send_input") {
          const sendResult = backgroundRegistry.sendInput(targetId, taskInput.input ?? "");
          return sendResult.ok ? `Sent input to ${targetId}.` : `Failed: ${sendResult.error}`;
        }
        const killed = backgroundRegistry.kill(targetId);
        return killed.ok ? `Killed ${targetId}.` : `Failed: ${killed.error}`;
      },
      scheduleAction: async (schedInput) => {
        const record = scheduler.createSchedule({
          threadId: schedInput.threadId,
          branchId: schedInput.branchId,
          durationSeconds: schedInput.durationSeconds,
          cronExpression: schedInput.cronExpression,
          prompt: schedInput.prompt,
          timerCondition: schedInput.timerCondition,
          exactTiming: schedInput.exactTiming,
          isDaemon: schedInput.isDaemon,
          maxIterations: schedInput.maxIterations,
          executionMode: schedInput.executionMode,
          model: schedInput.model,
          expiresInHours: schedInput.expiresInHours,
        });
        return `Scheduled ${record.kind} ${record.id} (${record.executionMode}, next fire: ${record.nextFireAt ?? "none"}).`;
      },
      getSecretValues: () =>
        collectRuntimeSecrets(resolveEffectiveEnv(), {
          ...loadedSecretEnv,
          DAEMON_TOKEN: token,
        }),
      getWebFetchImpl: resolveWebFetchImpl,
      renderSpaHtml: renderSpaHtmlViaBridge,
      hasMcpServers: (workingDirectory) =>
        listEnabledCanonicalMcpSpecs().length > 0 || hasAnyExtensionFiles(workingDirectory),
      getMcpToolCatalog: async (workingDirectory) => {
        const mcpCatalog = await loadMcpToolCatalog();
        if (!hasAnyExtensionFiles(workingDirectory)) {
          return mcpCatalog;
        }
        const resolvedCwd = workingDirectory ? resolve(workingDirectory) : undefined;
        const projectTrusted = resolvedCwd
          ? inspectProjectHooks(resolvedCwd, { dataDirectory }).projectTrusted
          : false;
        const discovered = await extensionManager.discover({
          workingDirectory: resolvedCwd,
          projectTrusted,
        });
        if (discovered.tools.length === 0) {
          return mcpCatalog;
        }
        return [
          ...mcpCatalog,
          ...discovered.tools.map((tool) => ({
            serverName: `extension:${tool.extensionName}`,
            toolName: tool.toolName,
            description: tool.description,
            inputSchema: tool.inputSchema,
          })),
        ];
      },
      callMcpTool: async (serverName, toolName, argumentsPayload, _signal, workingDirectory) => {
        if (serverName.startsWith("extension:")) {
          const extensionName = serverName.slice("extension:".length);
          const resolvedCwd = workingDirectory ? resolve(workingDirectory) : defaultScratchDirectory;
          const projectTrusted = inspectProjectHooks(resolvedCwd, { dataDirectory }).projectTrusted;
          const result = await extensionManager.callTool({
            workingDirectory: resolvedCwd,
            projectTrusted,
            extensionName,
            toolName,
            args: argumentsPayload,
          });
          return {
            content: result.content,
            isError: result.isError,
          };
        }
        const spec = listEnabledCanonicalMcpSpecs().find((entry) => entry.name === serverName);
        if (!spec) {
          return {
            content: `MCP server '${serverName}' is not enabled or not configured.`,
            isError: true,
          };
        }
        const callResult = await mcpRuntime.callTool<Record<string, unknown>>(
          spec,
          toolName,
          argumentsPayload,
          30_000,
        );
        const rawRecord =
          callResult.raw && typeof callResult.raw === "object" && !Array.isArray(callResult.raw)
            ? (callResult.raw as Record<string, unknown>)
            : undefined;
        const rawContent = rawRecord as { content?: Array<{ type?: string; text?: string }> } | undefined;
        const textBlocks = Array.isArray(rawContent?.content)
          ? rawContent.content
              .filter((block) => block.type === "text" && typeof block.text === "string")
              .map((block) => block.text ?? "")
              .join("\n")
          : "";
        const contentText =
          textBlocks.trim().length > 0
            ? textBlocks
            : JSON.stringify(callResult.data ?? callResult.raw ?? {}, null, 2);
        const metaRecord =
          rawRecord?.["_meta"] && typeof rawRecord["_meta"] === "object"
            ? (rawRecord["_meta"] as Record<string, unknown>)
            : undefined;
        const uiMeta =
          metaRecord?.["ui"] && typeof metaRecord["ui"] === "object"
            ? (metaRecord["ui"] as Record<string, unknown>)
            : undefined;
        const uiResourceUri =
          typeof uiMeta?.["resourceUri"] === "string" ? uiMeta["resourceUri"] : undefined;
        const structuredContent =
          rawRecord?.["structuredContent"] &&
          typeof rawRecord["structuredContent"] === "object" &&
          !Array.isArray(rawRecord["structuredContent"])
            ? (rawRecord["structuredContent"] as Record<string, unknown>)
            : callResult.data;
        return {
          content: contentText,
          isError: Boolean(callResult.isError),
          ...(uiResourceUri ? { uiResourceUri } : {}),
          ...(structuredContent ? { structuredContent } : {}),
        };
      },
      getWebSearchConfig: () => ({
        provider: currentSettings.webSearchProvider,
        searxngUrl: currentSettings.searxngUrl,
      }),
      onBeforeFileMutate: (threadId, filePath) => {
        workspaceManager.captureFileSnapshot(threadId, filePath);
      },
      onBeforeToolHook: async (workingDirectory, toolName, args) => {
        const result = await runLifecycleHooks(
          workingDirectory,
          "pre_tool",
          { toolName, arguments: args },
          { dataDirectory, targetLabel: toolName, env: resolveEffectiveEnv() },
        );
        return {
          allowed: result.allowed,
          denyMessage: result.denyMessage,
          extraContext: result.extraContext,
        };
      },
      onPostEditHook: async (workingDirectory, filePath) => {
        const result = await runLifecycleHooks(
          workingDirectory,
          "post_edit",
          { filePath },
          { dataDirectory, targetLabel: filePath, env: resolveEffectiveEnv() },
        );
        return { extraContext: result.extraContext };
      },
      askUser: async (request: AskUserRequest, signal: AbortSignal) => {
        if (activeGoalControllers.has(request.threadId)) {
          return "Proceed with your best reasonable assumption during unattended /goal execution.";
        }
        return await new Promise<string>((resolveAnswer) => {
          const onAbort = () => {
            pendingQuestions.delete(request.questionId);
            broadcast({
              type: "user_question_resolved",
              threadId: request.threadId,
              branchId: request.branchId,
              questionId: request.questionId,
              answer: "",
            });
            resolveAnswer("Cancelled.");
          };
          signal.addEventListener("abort", onAbort, { once: true });
          pendingQuestions.set(request.questionId, {
            request,
            resolve: (answer: string) => {
              signal.removeEventListener("abort", onAbort);
              pendingQuestions.delete(request.questionId);
              broadcast({
                type: "user_question_resolved",
                threadId: request.threadId,
                branchId: request.branchId,
                questionId: request.questionId,
                answer,
              });
              resolveAnswer(answer);
            },
          });
          broadcast({
            type: "user_question_requested",
            threadId: request.threadId,
            branchId: request.branchId,
            request,
          });
        });
      },
      updateTasks: async (request) => {
        const tasks = store.replaceThreadTasks(
          request.threadId,
          request.tasks.map((item) => ({
            title: item.title,
            status: item.status,
            evidence: item.note ?? null,
          })),
        );
        broadcast({ type: "tasks_updated", threadId: request.threadId, tasks });
        return tasks;
      },
      listSessions: async (listInput) => {
        const normalizedQuery = (listInput.query ?? "").trim().toLowerCase();
        const normalizedProject = (listInput.project ?? "").trim().toLowerCase();
        const limit = Math.max(1, Math.min(40, Math.trunc(listInput.limit ?? 15)));
        const matches = store
          .listThreads()
          .filter((thread) => !thread.archived)
          .filter((thread) => thread.id !== listInput.currentThreadId)
          .filter((thread) => {
            if (normalizedQuery && !thread.title.toLowerCase().includes(normalizedQuery)) {
              return false;
            }
            if (
              normalizedProject &&
              !thread.workingDirectory.toLowerCase().includes(normalizedProject)
            ) {
              return false;
            }
            return true;
          })
          .slice(0, limit);
        if (matches.length === 0) {
          return "No matching sessions found.";
        }
        return matches
          .map((thread) => {
            const liveStatus = getThreadLiveStatus(thread.id);
            return `- ${thread.id} | ${thread.title} | ${liveStatus.state} | ${thread.workingDirectory}`;
          })
          .join("\n");
      },
      readSession: async (readInput) => {
        const targetThread = store.getThread(readInput.threadId);
        const outcome = formatSessionTranscript(store, readInput.threadId, {
          branchId: readInput.branchId,
          include: readInput.include,
          limit: readInput.limit,
          beforeIndex: readInput.beforeIndex,
          search: readInput.search,
          liveStatus: targetThread ? getThreadLiveStatus(targetThread.id) : undefined,
        });
        if (!outcome.ok) {
          return { ok: false, content: outcome.error };
        }
        return { ok: true, content: outcome.text, title: outcome.thread.title };
      },
      messageSession: async (messageInput, signal) => {
        const result = await dispatchCrossSessionMessage({
          sourceThreadId: messageInput.sourceThreadId,
          sourceBranchId: messageInput.sourceBranchId,
          targetThreadId: messageInput.targetThreadId,
          message: messageInput.message,
          mode: messageInput.mode ?? "send",
          waitForReply: Boolean(messageInput.waitForReply),
          notifyOnComplete: Boolean(messageInput.notifyOnComplete),
          timeoutSeconds: messageInput.timeoutSeconds ?? 120,
          signal,
        });
        return {
          ok: result.ok,
          content: result.content,
          targetTitle: result.targetTitle,
        };
      },
      operateSession: async (operateInput) => {
        const result = await executeCrossSessionOperation({
          sourceThreadId: operateInput.sourceThreadId,
          sourceBranchId: operateInput.sourceBranchId,
          targetThreadId: operateInput.targetThreadId,
          action: operateInput.action,
          label: operateInput.label,
          direction: operateInput.direction ?? "pull",
        });
        return {
          ok: result.ok,
          content: result.content,
          targetTitle: result.targetTitle,
        };
      },
      getSessionApprovalContext: (sourceThreadId, targetThreadId) => {
        const sourceThread = store.getThread(sourceThreadId);
        const targetThread = store.getThread(targetThreadId);
        const meta = sourceThread
          ? activeCrossSessionMeta.get(`${sourceThreadId}:${sourceThread.activeBranchId}`)
          : undefined;
        return {
          targetWorkingDirectory: targetThread?.workingDirectory,
          mentionedThreadIds: meta ? Array.from(meta.mentionedThreadIds) : [],
        };
      },
    }),
  );

  const activeInstances = new Map<string, RuntimeInstance>();
  const instanceLastActiveAt = new Map<string, number>();
  const hibernatedSessionIds = new Map<string, string>();
  const inflightInstances = new Map<string, Promise<RuntimeInstance>>();
  const activeTurns = new Set<string>();
  const activeCrossSessionMeta = new Map<
    string,
    { depth: number; callChain: string[]; mentionedThreadIds: Set<string> }
  >();
  const redirectCancelThreads = new Set<string>();
  const activeGoalControllers = new Map<string, AbortController>();
  const pausedGoalThreads = new Set<string>();
  const activeGoalPromises = new Map<string, Promise<void>>();
  const threadSwarms = new Map<string, SwarmRunRecord[]>();
  const activeSwarmControllers = new Map<string, AbortController>();
  const activeCompactions = new Set<string>();
  const pendingQuestions = new Map<
    string,
    { request: AskUserRequest; resolve: (answer: string) => void }
  >();
  const pendingApprovals = new Map<string, PendingApprovalEntry>();
  const activeTerminals = new Map<string, ActiveTerminalProcess>();

  const resolveCliBridgeCommand = (): string => {
    const cliBinary = Bun.which("batten");
    if (cliBinary) {
      return "batten";
    }
    const scriptPath = join(import.meta.dir, "../../../apps/cli/src/main.ts");
    const quotedPath = scriptPath.includes(" ") ? `"${scriptPath}"` : scriptPath;
    return `bun ${quotedPath}`;
  };

  const getThreadLiveStatus = (targetThreadId: string): CrossSessionLiveStatus => {
    const isRunning = Array.from(activeTurns).some((scopeKey) =>
      scopeKey.startsWith(`${targetThreadId}:`),
    );
    let pendingApprovalCount = 0;
    for (const entry of pendingApprovals.values()) {
      if (entry.request.threadId === targetThreadId) {
        pendingApprovalCount += 1;
      }
    }
    const runningTaskCount = backgroundRegistry.list({
      threadId: targetThreadId,
      includeFinished: false,
    }).length;
    const latestGoal = store.getLatestGoalRun(targetThreadId);
    const activeGoalStatus =
      latestGoal && (latestGoal.status === "running" || latestGoal.status === "paused")
        ? latestGoal.status
        : null;
    const state: CrossSessionLiveStatus["state"] =
      pendingApprovalCount > 0 ? "waiting_approval" : isRunning ? "running" : "idle";
    return {
      state,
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
      redirectCancelThreads.add(targetThreadId);
    }
    let cancelledCount = 0;
    for (const [key, instance] of activeInstances) {
      if (key.startsWith(`${targetThreadId}:`)) {
        await instance.cancel();
        cancelledCount += 1;
      }
    }
    clearPendingApprovalsForScope(targetThreadId);
    const isThreadTurnActive = (): boolean =>
      Array.from(activeTurns).some((scopeKey) => scopeKey.startsWith(`${targetThreadId}:`));
    if (isThreadTurnActive()) {
      const waitDeadlineMs = Date.now() + 500;
      while (Date.now() < waitDeadlineMs && isThreadTurnActive()) {
        await new Promise((resolveWait) => setTimeout(resolveWait, 25));
      }
    }
    if (!isThreadTurnActive()) {
      store.reconcileInterruptedTurns(cancelReason, targetThreadId);
      redirectCancelThreads.delete(targetThreadId);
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
    const targetThread = store.getThread(input.targetThreadId);
    if (!targetThread) {
      return { ok: false, status: "failed", replyText: "", errorMessage: "Target session not found." };
    }
    const scopeKey = `${input.targetThreadId}:${input.targetBranchId}`;
    const { profiles } = loadProviderSnapshot();
    const chosenProfile =
      (targetThread.lastProfileId
        ? profiles.find((entry) => entry.id === targetThread.lastProfileId && entry.enabled)
        : undefined) ??
      (currentSettings.defaultProfileId
        ? profiles.find((entry) => entry.id === currentSettings.defaultProfileId && entry.enabled)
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
    const userNode = store.appendNode({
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
    broadcast({
      type: "node_appended",
      threadId: input.targetThreadId,
      branchId: input.targetBranchId,
      node: userNode,
    });

    activeTurns.add(scopeKey);
    activeCrossSessionMeta.set(scopeKey, {
      depth: input.depth,
      callChain: input.callChain,
      mentionedThreadIds: new Set(input.fromThreadId ? [input.fromThreadId] : []),
    });
    const startedAt = performance.now();
    let assistantText = "";
    let reasoningText = "";
    let finalStatus: "completed" | "cancelled" | "failed" = "completed";
    let finalUsage: TokenUsage | undefined;
    let finalErrorMessage: string | undefined;
    let timedOut = false;
    const receiptCollector = new TurnReceiptCollector();
    const toolOutputs = new Map<string, { text: string; truncated: boolean }>();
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
      targetInstance = await getOrCreateInstance(
        input.targetThreadId,
        input.targetBranchId,
        chosenProfile.id,
        targetThread.workingDirectory,
      );
      const historyNodes = store.getBranchNodes(input.targetThreadId, input.targetBranchId).slice(0, -1);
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
          reasoningEffort: targetThread.lastEffort ?? currentSettings.defaultEffort,
          mode: currentSettings.defaultMode,
          initialHistory,
          systemPromptAppend: `Cross-session context: This message was sent from session "${input.fromTitle}"${input.fromThreadId ? ` (${input.fromThreadId})` : ""}. Answer concisely and clearly.`,
        },
        (event) => {
          if (event.type === "text_delta") {
            assistantText += event.delta;
          } else if (event.type === "reasoning_delta") {
            reasoningText += event.delta;
          } else if (event.type === "tool_started") {
            receiptCollector.recordToolStarted(event.callId, event.toolName, event.arguments);
            store.appendNode({
              threadId: input.targetThreadId,
              branchId: input.targetBranchId,
              kind: "tool_call",
              profileId: chosenProfile.id,
              model: chosenModel ?? null,
              searchText: event.toolName,
              payload: {
                turnId: event.turnId,
                callId: event.callId,
                toolName: event.toolName,
                arguments: event.arguments,
              },
            });
          } else if (event.type === "tool_output") {
            const previous = toolOutputs.get(event.callId) ?? { text: "", truncated: false };
            const combined = previous.text + event.chunk;
            toolOutputs.set(event.callId, {
              text: combined.length > MAX_TOOL_OUTPUT_CHARS ? combined.slice(-MAX_TOOL_OUTPUT_CHARS) : combined,
              truncated: previous.truncated || combined.length > MAX_TOOL_OUTPUT_CHARS,
            });
          } else if (event.type === "tool_finished") {
            const buffered = toolOutputs.get(event.callId);
            toolOutputs.delete(event.callId);
            receiptCollector.recordToolFinished(
              event.callId,
              event.status === "ok" ? "ok" : "error",
              event.exitCode,
            );
            const resultPayload: Record<string, unknown> = {
              turnId: event.turnId,
              callId: event.callId,
              status: event.status,
              exitCode: event.exitCode,
              summary: event.summary,
            };
            const resolvedOutput = event.output ?? buffered?.text;
            if (resolvedOutput && resolvedOutput.length > 0) {
              resultPayload["output"] = resolvedOutput;
            }
            if (event.outputTruncated ?? buffered?.truncated) {
              resultPayload["outputTruncated"] = true;
            }
            store.appendNode({
              threadId: input.targetThreadId,
              branchId: input.targetBranchId,
              kind: "tool_result",
              profileId: chosenProfile.id,
              model: chosenModel ?? null,
              searchText: event.summary,
              payload: resultPayload,
            });
          } else if (event.type === "file_diff") {
            receiptCollector.recordFileDiff(event.filePath, event.additions, event.deletions);
            store.appendNode({
              threadId: input.targetThreadId,
              branchId: input.targetBranchId,
              kind: "file_diff",
              profileId: chosenProfile.id,
              model: chosenModel ?? null,
              searchText: event.filePath,
              payload: {
                turnId: event.turnId,
                filePath: event.filePath,
                patch: event.patch,
                additions: event.additions,
                deletions: event.deletions,
              },
            });
          } else if (event.type === "turn_completed") {
            finalStatus = event.status;
            finalUsage = event.usage;
            finalErrorMessage = event.errorMessage;
          }
          broadcast(event);
        },
      );
      if (timedOut) {
        finalStatus = "failed";
        finalErrorMessage = `Timed out waiting for session '${targetThread.title}' after ${Math.round(input.timeoutMs / 1000)}s.`;
      }
      const trimmedReply = assistantText.trim();
      const finalizedReceipt = receiptCollector.finalize();
      const assistantPayload: Record<string, unknown> = {
        text: trimmedReply,
        status: finalStatus,
        durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
        crossSession: crossSessionPayload,
      };
      if (reasoningText.length > 0) assistantPayload["reasoning"] = reasoningText;
      if (finalUsage) assistantPayload["usage"] = finalUsage;
      if (finalErrorMessage) assistantPayload["errorMessage"] = finalErrorMessage;
      if (finalizedReceipt.totalActions > 0) assistantPayload["receipt"] = finalizedReceipt;
      const assistantNode = store.appendNode({
        threadId: input.targetThreadId,
        branchId: input.targetBranchId,
        kind: "assistant_message",
        profileId: chosenProfile.id,
        model: chosenModel ?? null,
        searchText: trimmedReply,
        payload: assistantPayload,
      });
      broadcast({
        type: "node_appended",
        threadId: input.targetThreadId,
        branchId: input.targetBranchId,
        node: assistantNode,
      });
      if (finalizedReceipt.totalActions > 0) {
        broadcast({
          type: "turn_receipt",
          threadId: input.targetThreadId,
          branchId: input.targetBranchId,
          nodeId: assistantNode.id,
          receipt: finalizedReceipt,
        });
      }
      if (input.notifyOnComplete && input.fromThreadId && input.fromBranchId) {
        const summaryText = finalErrorMessage
          ? `Session '${targetThread.title}' failed: ${finalErrorMessage}`
          : trimmedReply.slice(0, 1200) || "(completed with no text reply)";
        enqueueThreadWakeup(
          input.fromThreadId,
          input.fromBranchId,
          summaryText,
          `session:${targetThread.id}`,
        );
      }
      return {
        ok: finalStatus === "completed" && !finalErrorMessage,
        status: finalStatus,
        replyText: trimmedReply,
        errorMessage: finalErrorMessage,
        nodeId: assistantNode.id,
      };
    } catch (turnError) {
      const errorMessage = turnError instanceof Error ? turnError.message : String(turnError);
      if (input.notifyOnComplete && input.fromThreadId && input.fromBranchId) {
        enqueueThreadWakeup(
          input.fromThreadId,
          input.fromBranchId,
          `Session '${targetThread.title}' failed: ${errorMessage}`,
          `session:${targetThread.id}`,
        );
      }
      return { ok: false, status: "failed", replyText: assistantText.trim(), errorMessage };
    } finally {
      clearTimeout(timeoutTimer);
      input.signal?.removeEventListener("abort", abortCancel);
      activeTurns.delete(scopeKey);
      activeCrossSessionMeta.delete(scopeKey);
      clearPendingApprovalsForScope(input.targetThreadId, input.targetBranchId);
      drainPendingWakeups(input.targetThreadId, input.targetBranchId);
    }
  };

  const dispatchCrossSessionMessage = async (input: {
    sourceThreadId?: string;
    sourceBranchId?: string;
    targetThreadId: string;
    message: string;
    mode: "send" | "interrupt" | "note";
    waitForReply: boolean;
    notifyOnComplete: boolean;
    timeoutSeconds: number;
    signal?: AbortSignal;
  }): Promise<{ ok: boolean; content: string; targetTitle?: string; replyText?: string; queued?: boolean; nodeId?: string }> => {
    const targetThread = store.getThread(input.targetThreadId);
    if (!targetThread) {
      return { ok: false, content: `Target session '${input.targetThreadId}' not found.` };
    }
    const sourceThread = input.sourceThreadId ? store.getThread(input.sourceThreadId) : null;
    const sourceBranchId = input.sourceBranchId ?? sourceThread?.activeBranchId;
    const sourceMeta =
      input.sourceThreadId && sourceBranchId
        ? activeCrossSessionMeta.get(`${input.sourceThreadId}:${sourceBranchId}`)
        : undefined;
    const currentDepth = sourceMeta?.depth ?? 0;
    const currentChain = sourceMeta?.callChain ?? (input.sourceThreadId ? [input.sourceThreadId] : []);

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
      const noteNode = store.appendNode({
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
      broadcast({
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
    if (input.mode === "interrupt" && activeTurns.has(targetScopeKey)) {
      await cancelThreadTurnsInternal(targetThread.id, "redirect");
    }

    if (activeTurns.has(targetScopeKey)) {
      if (!input.waitForReply) {
        enqueueThreadWakeup(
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
      while (Date.now() < waitSlotDeadline && activeTurns.has(targetScopeKey)) {
        if (input.signal?.aborted) {
          return { ok: false, targetTitle: targetThread.title, content: "Cancelled while waiting for target session." };
        }
        await new Promise((resolveWait) => setTimeout(resolveWait, 100));
      }
      if (activeTurns.has(targetScopeKey)) {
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

  const executeCrossSessionOperation = async (input: {
    sourceThreadId?: string;
    sourceBranchId?: string;
    targetThreadId: string;
    action: "status" | "cancel" | "fork" | "sync_context" | "copy_tasks";
    label?: string;
    direction: "pull" | "push";
  }): Promise<{ ok: boolean; content: string; targetTitle?: string; data?: Record<string, unknown> }> => {
    const targetThread = store.getThread(input.targetThreadId);
    if (!targetThread) {
      return { ok: false, content: `Target session '${input.targetThreadId}' not found.` };
    }

    if (input.action === "status") {
      const live = getThreadLiveStatus(targetThread.id);
      const pending = Array.from(pendingApprovals.values())
        .filter((entry) => entry.request.threadId === targetThread.id)
        .map((entry) => `${entry.request.approvalId}: ${entry.request.toolName} (${entry.request.reason})`);
      const tasks = store.listThreadTasks(targetThread.id);
      const lines = [
        `Session: ${targetThread.title} (${targetThread.id})`,
        `state: ${live.state}`,
        `workingDirectory: ${targetThread.workingDirectory}`,
        `branchId: ${targetThread.activeBranchId}`,
        `runningTasks: ${live.runningTaskCount}`,
        `pendingApprovals: ${live.pendingApprovalCount}`,
        `trackedTasks: ${tasks.length}`,
        `activeGoal: ${live.activeGoalStatus ?? "none"}`,
        `updatedAt: ${targetThread.updatedAt}`,
      ];
      if (pending.length > 0) {
        lines.push("approvalDetails:", ...pending.map((item) => `- ${item}`));
      }
      return {
        ok: true,
        targetTitle: targetThread.title,
        content: lines.join("\n"),
        data: { live, pendingApprovalCount: pending.length, taskCount: tasks.length },
      };
    }

    if (input.action === "cancel") {
      const cancelledCount = await cancelThreadTurnsInternal(targetThread.id, "user_stopped");
      return {
        ok: true,
        targetTitle: targetThread.title,
        content:
          cancelledCount > 0
            ? `Cancelled active turn in session '${targetThread.title}' (${targetThread.id}).`
            : `Session '${targetThread.title}' had no active turn running.`,
        data: { cancelledCount },
      };
    }

    if (input.action === "fork") {
      const targetNodes = store.getBranchNodes(targetThread.id, targetThread.activeBranchId);
      const lastNode = targetNodes[targetNodes.length - 1];
      if (!lastNode) {
        return {
          ok: false,
          targetTitle: targetThread.title,
          content: `Session '${targetThread.title}' has no turns to fork yet.`,
        };
      }
      const branch = store.forkBranch({
        threadId: targetThread.id,
        fromNodeId: lastNode.id,
        label: input.label?.trim() || `Fork from ${input.sourceThreadId ?? "session"}`,
      });
      broadcast({ type: "thread_updated", thread: store.getThread(targetThread.id) ?? targetThread });
      return {
        ok: true,
        targetTitle: targetThread.title,
        content: `Forked session '${targetThread.title}' into branch '${branch.label}' (${branch.id}).`,
        data: { branch },
      };
    }

    if (input.action === "sync_context") {
      const targetNodes = store.getBranchNodes(targetThread.id, targetThread.activeBranchId);
      const lastNode = targetNodes[targetNodes.length - 1];
      if (!lastNode) {
        return {
          ok: true,
          targetTitle: targetThread.title,
          content: `Session '${targetThread.title}' has no messages yet.`,
        };
      }
      const sourceThread = input.sourceThreadId ? store.getThread(input.sourceThreadId) : null;
      const packet = buildContextBridgePacket({
        store,
        threadId: targetThread.id,
        sourceBranchId: targetThread.activeBranchId,
        sourceNodeId: lastNode.id,
        sourceProfileId: lastNode.profileId ?? targetThread.lastProfileId ?? "unknown",
        targetProfileId: sourceThread?.lastProfileId ?? targetThread.lastProfileId ?? "unknown",
        workingDirectory: targetThread.workingDirectory,
        includeGitDiff: false,
      });
      return {
        ok: true,
        targetTitle: targetThread.title,
        content: formatBridgePrompt(packet),
        data: { packet },
      };
    }

    // copy_tasks
    if (!input.sourceThreadId) {
      return {
        ok: false,
        targetTitle: targetThread.title,
        content: "Missing sourceThreadId for copy_tasks.",
      };
    }
    const sourceThread = store.getThread(input.sourceThreadId);
    if (!sourceThread) {
      return {
        ok: false,
        targetTitle: targetThread.title,
        content: `Source session '${input.sourceThreadId}' not found.`,
      };
    }
    const fromThread = input.direction === "push" ? sourceThread : targetThread;
    const toThread = input.direction === "push" ? targetThread : sourceThread;
    const fromTasks = store.listThreadTasks(fromThread.id);
    const existingTitles = new Set(
      store.listThreadTasks(toThread.id).map((task) => task.title.trim().toLowerCase()),
    );
    let copiedCount = 0;
    for (const task of fromTasks) {
      const key = task.title.trim().toLowerCase();
      if (existingTitles.has(key)) {
        continue;
      }
      store.createThreadTask({
        threadId: toThread.id,
        title: task.title,
        verifyCommand: task.verifyCommand,
      });
      existingTitles.add(key);
      copiedCount += 1;
    }
    const updatedTasks = store.listThreadTasks(toThread.id);
    broadcast({ type: "tasks_updated", threadId: toThread.id, tasks: updatedTasks });
    return {
      ok: true,
      targetTitle: targetThread.title,
      content: `Copied ${copiedCount} task(s) from '${fromThread.title}' to '${toThread.title}'.`,
      data: { copiedCount, totalTasks: updatedTasks.length },
    };
  };
  const ptyManager = new PtySessionManager();
  const connectedSockets = new Set<Bun.ServerWebSocket<WsConnectionData>>();
  const lanForcedByCli = Boolean(options.allowLanOrigins) || hostname === "0.0.0.0";
  let lanRuntimeEnabled = lanForcedByCli;
  const lanServers = new Map<string, Bun.Server<WsConnectionData>>();

  const detectTailscaleIpv4 = (): string | null => {
    const interfaces = networkInterfaces();
    for (const entries of Object.values(interfaces)) {
      if (!entries) {
        continue;
      }
      for (const info of entries) {
        if (info.family !== "IPv4" || info.internal) {
          continue;
        }
        const octets = info.address.split(".").map((part) => Number(part));
        if (
          octets.length === 4 &&
          octets[0] === 100 &&
          typeof octets[1] === "number" &&
          octets[1] >= 64 &&
          octets[1] <= 127
        ) {
          return info.address;
        }
      }
    }
    return null;
  };

  const detectLanAddresses = (): string[] => {
    const addresses = new Set<string>();
    const interfaces = networkInterfaces();
    for (const entries of Object.values(interfaces)) {
      if (!entries) {
        continue;
      }
      for (const info of entries) {
        if (info.family === "IPv4" && !info.internal) {
          addresses.add(info.address);
        }
      }
    }
    return Array.from(addresses).sort((left, right) => {
      const leftOctets = left.split(".").map((part) => Number(part));
      const rightOctets = right.split(".").map((part) => Number(part));
      const leftTailscale =
        leftOctets[0] === 100 &&
        typeof leftOctets[1] === "number" &&
        leftOctets[1] >= 64 &&
        leftOctets[1] <= 127
          ? 0
          : 1;
      const rightTailscale =
        rightOctets[0] === 100 &&
        typeof rightOctets[1] === "number" &&
        rightOctets[1] >= 64 &&
        rightOctets[1] <= 127
          ? 0
          : 1;
      return leftTailscale - rightTailscale;
    });
  };

  const detectLanUrls = (port: number): string[] => {
    return detectLanAddresses().map((address) => `http://${address}:${port}`);
  };

  const buildNetworkStatusPayload = () => {
    const activeLanUrls =
      lanRuntimeEnabled && !lanForcedByCli
        ? Array.from(lanServers.keys()).map((address) => `http://${address}:${activePort}`)
        : detectLanUrls(activePort);
    const tailscaleIp = detectTailscaleIpv4();
    return {
      bindHost: lanRuntimeEnabled && !lanForcedByCli ? "127.0.0.1 + LAN" : hostname,
      port: activePort,
      lanEnabled: lanRuntimeEnabled,
      lanLockedByCli: lanForcedByCli,
      tailscaleUrl: tailscaleIp ? `http://${tailscaleIp}:${activePort}` : null,
      urls: activeLanUrls,
    };
  };

  const wsBatchMs = Math.max(0, options.wsBatchMs ?? 16);
  const instanceIdleTimeoutMs = Math.max(
    0,
    options.instanceIdleTimeoutMs ?? 10 * 60 * 1000,
  );
  const BATCHABLE_EVENT_TYPES = new Set([
    "text_delta",
    "reasoning_delta",
    "tool_output",
  ]);
  let pendingDeltaEvents: unknown[] = [];
  let batchTimer: ReturnType<typeof setTimeout> | null = null;
  let activePort = requestedPort;

  const sendRaw = (payload: unknown): void => {
    const serialized = JSON.stringify(payload);
    for (const socket of connectedSockets) {
      socket.send(serialized);
    }
  };

  const flushDeltaBatch = (): void => {
    if (batchTimer) {
      clearTimeout(batchTimer);
      batchTimer = null;
    }
    if (pendingDeltaEvents.length === 0) {
      return;
    }
    const batch = pendingDeltaEvents;
    pendingDeltaEvents = [];
    if (batch.length === 1) {
      sendRaw(batch[0]);
    } else {
      sendRaw({ type: "event_batch", events: batch });
    }
  };

  const broadcast = (event: unknown): void => {
    const eventType =
      event && typeof event === "object"
        ? String((event as { type?: unknown }).type ?? "")
        : "";
    if (wsBatchMs > 0 && BATCHABLE_EVENT_TYPES.has(eventType)) {
      pendingDeltaEvents.push(event);
      if (!batchTimer) {
        batchTimer = setTimeout(flushDeltaBatch, wsBatchMs);
      }
      return;
    }
    flushDeltaBatch();
    sendRaw(event);
  };

  const hibernateIdleInstances = async (nowMs = Date.now()): Promise<number> => {
    if (instanceIdleTimeoutMs <= 0) {
      return 0;
    }
    const toHibernate: Array<{ key: string; instance: RuntimeInstance }> = [];
    for (const [key, instance] of activeInstances) {
      const separatorIndex = key.lastIndexOf(":");
      const turnScopeKey = separatorIndex > 0 ? key.slice(0, separatorIndex) : key;
      if (activeTurns.has(turnScopeKey)) {
        continue;
      }
      const lastActive = instanceLastActiveAt.get(key) ?? nowMs;
      if (nowMs - lastActive >= instanceIdleTimeoutMs) {
        toHibernate.push({ key, instance });
      }
    }
    for (const entry of toHibernate) {
      activeInstances.delete(entry.key);
      instanceLastActiveAt.delete(entry.key);
      if (entry.instance.vendorSessionId) {
        hibernatedSessionIds.set(entry.key, entry.instance.vendorSessionId);
      }
      await entry.instance.dispose().catch(() => {});
      const parts = entry.key.split(":");
      traceBus.emit({
        kind: "driver_turn",
        threadId: parts[0],
        branchId: parts[1],
        outcome: "hibernated",
        detail: parts.slice(2).join(":"),
      });
    }
    return toHibernate.length;
  };

  const hibernationInterval =
    instanceIdleTimeoutMs > 0
      ? setInterval(() => {
          void hibernateIdleInstances();
        }, Math.min(60_000, Math.max(50, Math.floor(instanceIdleTimeoutMs / 2))))
      : null;

  const clearPendingApprovalsForScope = (threadId: string, branchId?: string): void => {
    const decidedAt = new Date().toISOString();
    for (const [approvalId, entry] of pendingApprovals) {
      const sameThread = entry.request.threadId === threadId;
      const sameBranch = branchId === undefined || entry.request.branchId === branchId;
      if (sameThread && sameBranch) {
        pendingApprovals.delete(approvalId);
        broadcast({
          type: "approval_resolved",
          threadId: entry.request.threadId,
          branchId: entry.request.branchId,
          decision: {
            approvalId,
            action: "deny_stop",
            decidedBy: "guard",
            decidedAt,
            note: "Turn cancelled",
          },
          timestamp: decidedAt,
        });
      }
    }
  };

  const mergeDiscoveredModels = (
    profiles: RuntimeProfile[],
    statuses: ProviderStatus[],
  ): { profiles: RuntimeProfile[]; statuses: ProviderStatus[] } => {
    const nowMs = Date.now();
    const mergedById = new Map<string, RuntimeProfile>();
    const nextProfiles = profiles.map((profile) => {
      const cached = discoveredModelsByProfileId.get(profile.id);
      if (!cached || nowMs - cached.fetchedAt >= DISCOVERED_MODELS_TTL_MS || cached.models.length === 0) {
        mergedById.set(profile.id, profile);
        return profile;
      }
      const combined = Array.from(
        new Set([
          ...cached.models,
          ...(profile.defaultModel ? [profile.defaultModel] : []),
          ...profile.models,
        ]),
      );
      const updated = { ...profile, models: combined };
      mergedById.set(profile.id, updated);
      return updated;
    });
    const nextStatuses = statuses.map((status) => ({
      ...status,
      profile: mergedById.get(status.profile.id) ?? status.profile,
    }));
    return { profiles: nextProfiles, statuses: nextStatuses };
  };

  const loadProviderSnapshot = () => {
    const baseSnapshot =
      providerDirectories.length === 2
        ? loadProviderCatalog(
            providerDirectories[0] as string,
            providerDirectories[1] as string,
            { isolated: isolateProviders },
          )
        : (() => {
            const loaded = loadProviderProfiles(providerDirectories);
            return {
              templates: [],
              profiles: loaded.profiles,
              statuses: loaded.profiles.map((profile) =>
                inspectProviderStatus(profile, "user"),
              ),
              errors: loaded.errors,
            };
          })();
    const merged = mergeDiscoveredModels(baseSnapshot.profiles, baseSnapshot.statuses);
    return {
      ...baseSnapshot,
      profiles: merged.profiles,
      statuses: merged.statuses,
      platformKeyConfigured: Boolean(process.env["OPENMATHOS_PLATFORM_KEY"]?.trim()),
    };
  };

  const loadProviderSnapshotWithDiscovery = async (forceRefresh = false) => {
    const snapshot = loadProviderSnapshot();
    const nowMs = Date.now();
    const candidates = snapshot.statuses.filter((status) => {
      if (status.profile.driver !== "native-llm" || !status.ready) {
        return false;
      }
      if (status.profile.apiFormat === "anthropic" || !status.profile.baseUrl) {
        return false;
      }
      const cached = discoveredModelsByProfileId.get(status.profile.id);
      if (!forceRefresh && cached && nowMs - cached.fetchedAt < DISCOVERED_MODELS_TTL_MS) {
        return false;
      }
      return true;
    });
    if (candidates.length === 0) {
      return snapshot;
    }
    await Promise.all(
      candidates.map(async (status) => {
        const apiKey = status.profile.apiKeyEnv
          ? process.env[status.profile.apiKeyEnv]
          : undefined;
        const result = await discoverOpenAiModels(status.profile.baseUrl as string, apiKey, {
          timeoutMs: 2_500,
        });
        if (result.ok && result.models.length > 0) {
          discoveredModelsByProfileId.set(status.profile.id, {
            models: result.models,
            fetchedAt: Date.now(),
          });
        }
      }),
    );
    return loadProviderSnapshot();
  };

  const getOrCreateInstance = async (
    threadId: string,
    branchId: string,
    profileId: string,
    workingDirectory: string,
  ): Promise<RuntimeInstance> => {
    const instanceKey = `${threadId}:${branchId}:${profileId}`;
    const existing = activeInstances.get(instanceKey);
    if (existing) {
      instanceLastActiveAt.set(instanceKey, Date.now());
      return existing;
    }
    const inflight = inflightInstances.get(instanceKey);
    if (inflight) {
      return inflight;
    }
    const loadedProfiles = loadProviderSnapshot().profiles;
    const profile = loadedProfiles.find(
      (candidate) => candidate.id === profileId,
    );
    if (!profile) {
      throw new Error(`Provider profile '${profileId}' not found`);
    }
    const savedVendorSessionId = hibernatedSessionIds.get(instanceKey);
    const creationPromise = driverRegistry
      .createInstance(profile, {
        workingDirectory,
        vendorSessionId: savedVendorSessionId,
      })
      .then((instance) => {
        hibernatedSessionIds.delete(instanceKey);
        activeInstances.set(instanceKey, instance);
        instanceLastActiveAt.set(instanceKey, Date.now());
        return instance;
      })
      .finally(() => {
        inflightInstances.delete(instanceKey);
      });
    inflightInstances.set(instanceKey, creationPromise);
    return creationPromise;
  };

  const socketPtyIds = new Map<Bun.ServerWebSocket<WsConnectionData>, Set<string>>();

  const releaseSocketPty = (socket: Bun.ServerWebSocket<WsConnectionData>, ptyId: string): void => {
    const owned = socketPtyIds.get(socket);
    if (!owned) {
      return;
    }
    owned.delete(ptyId);
    if (owned.size === 0) {
      socketPtyIds.delete(socket);
    }
  };

  const websocketHandlers: Bun.WebSocketHandler<WsConnectionData> = {
    open(socket) {
      connectedSockets.add(socket);
      socket.send(
        JSON.stringify({
          type: "daemon_hello",
          connectedAt: socket.data.connectedAt,
        }),
      );
      scheduler.setAppOpenState(true, currentSettings.backgroundCronWhenClosed);
    },
    message(socket, rawMessage) {
      const text =
        typeof rawMessage === "string"
          ? rawMessage
          : new TextDecoder().decode(rawMessage);
      if (text === "ping") {
        socket.send(JSON.stringify({ type: "pong" }));
        return;
      }
      if (text.startsWith("{")) {
        try {
          const frame = JSON.parse(text) as Record<string, unknown>;
          const frameType = String(frame["type"] ?? "");
          if (frameType === "terminal_pty_open") {
            const threadId = String(frame["threadId"] ?? "general");
            const thread = store.getThread(threadId);
            const cwd = thread?.workingDirectory ?? defaultScratchDirectory;
            try {
              let openedPtyId = "";
              const record = ptyManager.open(threadId, {
                cwd,
                cols: typeof frame["cols"] === "number" ? frame["cols"] : 100,
                rows: typeof frame["rows"] === "number" ? frame["rows"] : 28,
                env: resolveEffectiveEnv(),
                onData: (chunk) => {
                  if (!openedPtyId) {
                    return;
                  }
                  try {
                    socket.send(
                      JSON.stringify({
                        type: "terminal_pty_data",
                        threadId,
                        ptyId: openedPtyId,
                        chunk,
                      }),
                    );
                  } catch {
                    // Socket closed while chunk was in flight.
                  }
                },
                onExit: (exitCode) => {
                  if (openedPtyId) {
                    releaseSocketPty(socket, openedPtyId);
                  }
                  try {
                    socket.send(
                      JSON.stringify({
                        type: "terminal_pty_exit",
                        threadId,
                        ptyId: openedPtyId,
                        exitCode,
                      }),
                    );
                  } catch {
                    // Socket already closed.
                  }
                },
              });
              openedPtyId = record.ptyId;
              let owned = socketPtyIds.get(socket);
              if (!owned) {
                owned = new Set<string>();
                socketPtyIds.set(socket, owned);
              }
              owned.add(record.ptyId);
              socket.send(JSON.stringify({ type: "terminal_pty_opened", ...record }));
            } catch (error) {
              const message = error instanceof Error ? error.message : "Failed to open terminal";
              socket.send(JSON.stringify({ type: "terminal_pty_error", threadId, error: message }));
            }
          } else if (frameType === "terminal_pty_input") {
            const ptyId = String(frame["ptyId"] ?? "");
            if (socketPtyIds.get(socket)?.has(ptyId)) {
              ptyManager.write(ptyId, String(frame["data"] ?? ""));
            }
          } else if (frameType === "terminal_pty_interrupt") {
            const ptyId = String(frame["ptyId"] ?? "");
            if (socketPtyIds.get(socket)?.has(ptyId)) {
              ptyManager.sendInterrupt(ptyId);
            }
          } else if (frameType === "terminal_pty_resize") {
            const ptyId = String(frame["ptyId"] ?? "");
            if (socketPtyIds.get(socket)?.has(ptyId)) {
              ptyManager.resize(
                ptyId,
                Number(frame["cols"] ?? 100),
                Number(frame["rows"] ?? 28),
              );
            }
          } else if (frameType === "terminal_pty_close") {
            const ptyId = String(frame["ptyId"] ?? "");
            if (socketPtyIds.get(socket)?.has(ptyId)) {
              releaseSocketPty(socket, ptyId);
              ptyManager.close(ptyId);
            }
          }
        } catch {
          // Ignore malformed client WS frame.
        }
      }
    },
    close(socket) {
      const owned = socketPtyIds.get(socket);
      if (owned) {
        socketPtyIds.delete(socket);
        for (const ptyId of owned) {
          ptyManager.close(ptyId);
        }
      }
      connectedSockets.delete(socket);
      scheduler.setAppOpenState(connectedSockets.size > 0, currentSettings.backgroundCronWhenClosed);
    },
  };

  let syncLanListeners = (_enable: boolean): { enabled: boolean; urls: string[]; failedAddresses: string[] } => ({
    enabled: lanRuntimeEnabled,
    urls: [],
    failedAddresses: [],
  });

  const handleHttpRequest = async (
    request: Request,
    bunServer: Bun.Server<WsConnectionData>,
  ): Promise<Response | undefined> => {
      const requestUrl = new URL(request.url);
      const pathname = requestUrl.pathname;
      const originHeader = request.headers.get("origin");
      const requestOrigin = requestUrl.origin;

      if (!isAllowedOrigin(originHeader, explicitAllowedOrigins, activePort, requestOrigin, lanRuntimeEnabled)) {
        return jsonResponse({ error: "origin_not_allowed" }, 403);
      }

      if (request.method === "OPTIONS") {
        const preflightHeaders = new Headers();
        applyCorsHeaders(preflightHeaders, originHeader);
        return new Response(null, { status: 204, headers: preflightHeaders });
      }

      const reply = (
        body: unknown,
        status = 200,
        headers?: Record<string, string>,
      ): Response => jsonResponse(body, status, headers, originHeader);

      if (
        staticDir &&
        request.method === "GET" &&
        !pathname.startsWith("/api/") &&
        pathname !== "/ws"
      ) {
        const staticResponse = serveStaticAsset(staticDir, pathname);
        if (staticResponse) {
          return staticResponse;
        }
      }

      if (pathname === "/api/health" && request.method === "GET") {
        if (!auth.hasValidSession(request)) {
          return reply({
            ok: true,
            version: "0.1.0",
            authRequired: true,
          });
        }
        const providerSnapshot = loadProviderSnapshot();
        const activeTurnThreadIds = Array.from(
          new Set(
            Array.from(activeTurns).map((scopeKey) => scopeKey.split(":")[0] ?? "").filter(Boolean),
          ),
        );
        return reply({
          ok: true,
          version: "0.1.0",
          authRequired: false,
          buildId,
          guardAvailable: guardClient.isAvailable(),
          providersCount: providerSnapshot.statuses.length,
          drivers: driverRegistry.listKinds(),
          defaultScratchDirectory,
          activeTurnThreadIds,
        });
      }

      if (pathname === "/api/auth/session" && request.method === "POST") {
        const authorization = request.headers.get("authorization");
        let candidateToken: string | null = null;
        if (authorization && authorization.toLowerCase().startsWith("bearer ")) {
          candidateToken = authorization.slice(7).trim();
        } else {
          let rawText = "";
          try {
            rawText = await request.text();
          } catch {
            return reply({ error: "invalid_json" }, 400);
          }
          if (rawText.trim().length > 0) {
            try {
              const parsedBody = JSON.parse(rawText) as unknown;
              candidateToken =
                parsedBody &&
                typeof parsedBody === "object" &&
                !Array.isArray(parsedBody) &&
                typeof (parsedBody as { token?: unknown }).token === "string"
                  ? ((parsedBody as { token: string }).token)
                  : null;
            } catch {
              return reply({ error: "invalid_json" }, 400);
            }
          }
        }
        if (!auth.verifyMasterToken(candidateToken)) {
          return reply({ error: "invalid_token" }, 401);
        }
        const session = auth.createSession();
        return reply(
          { ok: true },
          200,
          { "set-cookie": session.cookieHeader },
        );
      }

      if (pathname === "/api/auth/pair" && request.method === "POST") {
        const bodyResult = await parseJsonBody(request, PairCodeBodySchema);
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        if (!auth.consumePairingCode(bodyResult.data.code)) {
          return reply({ error: "invalid_or_expired_pairing_code" }, 401);
        }
        const session = auth.createSession();
        return reply(
          { ok: true },
          200,
          { "set-cookie": session.cookieHeader },
        );
      }

      if (pathname === "/ws" && request.method === "GET") {
        const ticket = requestUrl.searchParams.get("ticket");
        if (!auth.consumeWsTicket(ticket)) {
          return reply({ error: "invalid_ws_ticket" }, 401);
        }
        const upgraded = bunServer.upgrade(request, {
          data: { connectedAt: new Date().toISOString() },
        });
        if (upgraded) {
          return undefined;
        }
        return reply({ error: "websocket_upgrade_failed" }, 400);
      }

      if (!auth.hasValidSession(request)) {
        return reply({ error: "unauthorized" }, 401);
      }

      if (pathname === "/api/auth/ws-ticket" && request.method === "POST") {
        return reply(auth.issueWsTicket());
      }

      if (pathname === "/api/network/status" && request.method === "GET") {
        return reply(buildNetworkStatusPayload());
      }

      if (pathname === "/api/network/remote-access" && request.method === "POST") {
        if (!isLoopbackAddress(requestUrl.hostname)) {
          return reply(
            {
              error: "local_host_only",
              message: "Remote access can only be toggled from this machine.",
            },
            403,
          );
        }
        const bodyResult = await parseJsonBody(request, RemoteAccessBodySchema);
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        if (lanForcedByCli && !bodyResult.data.enabled) {
          return reply(
            {
              error: "managed_by_cli",
              message: "Remote access was enabled by the --lan startup flag.",
            },
            409,
          );
        }
        const result = syncLanListeners(bodyResult.data.enabled);
        if (bodyResult.data.enabled && !result.enabled) {
          return reply(
            {
              error: "no_lan_interface",
              message: "No local Wi-Fi or Tailscale network interface is available right now.",
            },
            400,
          );
        }
        currentSettings = AppSettingsSchema.parse({
          ...currentSettings,
          remoteAccessEnabled: result.enabled,
        });
        saveAppSettings(settingsPath, currentSettings);
        broadcast({ type: "settings_updated", settings: currentSettings });
        return reply({
          ...buildNetworkStatusPayload(),
          settings: currentSettings,
        });
      }

      if (pathname === "/api/auth/pairing-code" && request.method === "POST") {
        if (!lanRuntimeEnabled) {
          return reply(
            {
              error: "lan_disabled",
              message: "Enable Remote access in Settings or start with --lan to enable remote pairing codes.",
            },
            400,
          );
        }
        const createdCode = auth.createPairingCode();
        const statusPayload = buildNetworkStatusPayload();
        const urls = statusPayload.urls.map(
          (base) => `${base}/?pair=${encodeURIComponent(createdCode.code)}`,
        );
        return reply({
          code: createdCode.code,
          expiresAt: createdCode.expiresAt,
          urls,
        });
      }

      if (pathname === "/api/projects/hooks" && request.method === "GET") {
        const cwdParam = requestUrl.searchParams.get("cwd")?.trim() ?? "";
        if (!cwdParam) {
          return reply({ error: "missing_cwd" }, 400);
        }
        const status = inspectProjectHooks(resolve(cwdParam), { dataDirectory });
        return reply(status);
      }

      if (pathname === "/api/projects/hooks/trust" && request.method === "POST") {
        const bodyResult = await parseJsonBody(request, ProjectHooksTrustBodySchema);
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        const status = setProjectHooksTrust(
          resolve(bodyResult.data.cwd),
          bodyResult.data.trusted,
          { dataDirectory },
        );
        return reply(status);
      }

      if (pathname === "/api/debug/metrics" && request.method === "GET") {
        return reply({
          ok: true,
          uptimeMs: Math.max(0, Date.now() - startedAtMs),
          guard: guardClient.getMetrics(),
          traces: traceBus.getStats(),
          activeInstances: activeInstances.size,
          hibernatedSessions: hibernatedSessionIds.size,
          activeTurns: activeTurns.size,
          pendingApprovals: pendingApprovals.size,
        });
      }

      if (pathname === "/api/debug/traces" && request.method === "GET") {
        const rawKind = requestUrl.searchParams.get("kind");
        const kind =
          rawKind && VALID_TRACE_KINDS.has(rawKind as TraceKind)
            ? (rawKind as TraceKind)
            : undefined;
        const threadId = requestUrl.searchParams.get("threadId") ?? undefined;
        const branchId = requestUrl.searchParams.get("branchId") ?? undefined;
        const rawLimit = requestUrl.searchParams.get("limit");
        const parsedLimit = rawLimit ? Number(rawLimit) : undefined;
        const limit =
          parsedLimit !== undefined && Number.isFinite(parsedLimit) && parsedLimit > 0
            ? Math.trunc(parsedLimit)
            : undefined;
        const traces = traceBus.query({ kind, threadId, branchId, limit });
        const summary = summarizeApprovalAndJudgeTelemetry(
          traceBus.query({ threadId, branchId, limit: 2000 }),
        );
        return reply({
          traces,
          summary,
        });
      }

      if (pathname === "/api/settings" && request.method === "GET") {
        return reply({ settings: currentSettings });
      }

      if (pathname === "/api/desktop/bridge" && request.method === "POST") {
        const bodyResult = await parseJsonBody(
          request,
          z.object({
            url: z.string().min(1),
            secret: z.string().min(16),
          }),
        );
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        if (!bodyResult.data.url.startsWith("http://127.0.0.1:")) {
          return reply({ error: "Bridge URL must be loopback http://127.0.0.1:<port>" }, 400);
        }
        desktopBridge = {
          url: bodyResult.data.url.replace(/\/+$/, ""),
          secret: bodyResult.data.secret,
        };
        return reply({ ok: true, connected: true });
      }

      if (pathname === "/api/desktop/bridge" && request.method === "DELETE") {
        desktopBridge = null;
        return reply({ ok: true, connected: false });
      }

      if (pathname === "/api/web-search/status" && request.method === "GET") {
        const effectiveEnv = resolveEffectiveEnv();
        const configuredKeys = getWebSearchConfiguredKeys(effectiveEnv);
        const resolvedProvider = resolveActiveWebSearchProvider({
          provider: currentSettings.webSearchProvider,
          searxngUrl: currentSettings.searxngUrl,
          env: effectiveEnv,
        });
        return reply({
          provider: currentSettings.webSearchProvider,
          searxngUrl: currentSettings.searxngUrl,
          resolvedProvider,
          configuredKeys,
          desktopBridgeConnected: Boolean(desktopBridge),
        });
      }

      if (pathname === "/api/settings" && request.method === "PATCH") {
        const bodyResult = await parseJsonBody(request, PatchSettingsBodySchema);
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        if (
          bodyResult.data.autoJudgeModelId !== undefined &&
          bodyResult.data.autoJudgeModelId !== null &&
          !findCuratedJudgeModel(bodyResult.data.autoJudgeModelId)
        ) {
          return reply({ error: "invalid_judge_model" }, 400);
        }
        const previousRemoteAccess = currentSettings.remoteAccessEnabled;
        const previousJudgeCacheDeps = {
          strictness: currentSettings.autoApprovalStrictness,
          backend: currentSettings.autoJudgeBackend,
          apiModel: currentSettings.autoJudgeApiModel,
          modelId: currentSettings.autoJudgeModelId,
        };
        currentSettings = AppSettingsSchema.parse({
          ...currentSettings,
          ...bodyResult.data,
        });
        if (
          bodyResult.data.remoteAccessEnabled !== undefined &&
          currentSettings.remoteAccessEnabled !== previousRemoteAccess &&
          !lanForcedByCli
        ) {
          const result = syncLanListeners(currentSettings.remoteAccessEnabled);
          currentSettings = AppSettingsSchema.parse({
            ...currentSettings,
            remoteAccessEnabled: result.enabled,
          });
        }
        saveAppSettings(settingsPath, currentSettings);
        approvalEngine.setDisabledGuardRules(currentSettings.disabledGuardRules);
        approvalEngine.setStrictness(currentSettings.autoApprovalStrictness);
        backgroundRegistry.setMaxConcurrent(currentSettings.maxConcurrentBackgroundTasks);
        scheduler.setAppOpenState(connectedSockets.size > 0, currentSettings.backgroundCronWhenClosed);
        if (
          currentSettings.autoApprovalStrictness !== previousJudgeCacheDeps.strictness ||
          currentSettings.autoJudgeBackend !== previousJudgeCacheDeps.backend ||
          currentSettings.autoJudgeApiModel !== previousJudgeCacheDeps.apiModel ||
          currentSettings.autoJudgeModelId !== previousJudgeCacheDeps.modelId
        ) {
          judgeVerdictCache.clear();
        }
        broadcast({ type: "settings_updated", settings: currentSettings });
        return reply({ settings: currentSettings });
      }

      if (pathname === "/api/providers" && request.method === "GET") {
        const forceRefresh = requestUrl.searchParams.get("refresh") === "true";
        return reply(await loadProviderSnapshotWithDiscovery(forceRefresh));
      }

      if (pathname === "/api/providers/secret" && request.method === "POST") {
        const bodyResult = await parseJsonBody(
          request,
          z.object({ envKey: z.string().min(1), value: z.string() }),
        );
        if (!bodyResult.ok) {
          return reply({ ok: false, error: bodyResult.error }, 400);
        }
        try {
          const cleanEnvKey = bodyResult.data.envKey.trim();
          saveSecretEnvKey(secretsEnvPath, cleanEnvKey, bodyResult.data.value);
          const trimmedSecret = bodyResult.data.value.trim();
          if (trimmedSecret.length === 0) {
            delete loadedSecretEnv[cleanEnvKey];
          } else {
            loadedSecretEnv[cleanEnvKey] = trimmedSecret;
          }
          const catalogSnapshot = loadProviderSnapshot();
          for (const profile of catalogSnapshot.profiles) {
            if (
              profile.apiKeyEnv === cleanEnvKey ||
              profile.envKeys.includes(cleanEnvKey)
            ) {
              discoveredModelsByProfileId.delete(profile.id);
            }
          }
          if (cleanEnvKey === "OPENMATHOS_PLATFORM_KEY") {
            cachedQuotas = null;
          }
          return reply({
            ok: true,
            envKey: cleanEnvKey,
            configured: bodyResult.data.value.trim().length > 0,
          });
        } catch (secretError) {
          return reply(
            {
              ok: false,
              error:
                secretError instanceof Error
                  ? secretError.message
                  : String(secretError),
            },
            400,
          );
        }
      }

      if (pathname === "/api/usage" && request.method === "GET") {
        const rawWindow = requestUrl.searchParams.get("window") ?? "7d";
        const usageWindow: "24h" | "7d" | "30d" | "all" =
          rawWindow === "24h" || rawWindow === "7d" || rawWindow === "30d" || rawWindow === "all"
            ? rawWindow
            : "7d";
        const nowMs = Date.now();
        const sinceIso =
          usageWindow === "24h"
            ? new Date(nowMs - 24 * 60 * 60 * 1000).toISOString()
            : usageWindow === "7d"
              ? new Date(nowMs - 7 * 24 * 60 * 60 * 1000).toISOString()
              : usageWindow === "30d"
                ? new Date(nowMs - 30 * 24 * 60 * 60 * 1000).toISOString()
                : undefined;
        const limitParam = Number(requestUrl.searchParams.get("limit") ?? "25");
        const recentLimit =
          Number.isFinite(limitParam) && limitParam > 0
            ? Math.max(1, Math.min(100, Math.trunc(limitParam)))
            : 25;

        const summary = store.summarizeUsage({
          sinceIso,
          recentLimit,
          bucketGranularity: usageWindow === "24h" ? "hour" : "day",
          bucketCount: usageWindow === "24h" ? 24 : usageWindow === "7d" ? 7 : usageWindow === "30d" ? 30 : undefined,
          nowMs,
        });
        const snapshot = loadProviderSnapshot();
        const forceRefresh = requestUrl.searchParams.get("refresh") === "true";
        const quotas = await getProviderQuotas(snapshot.statuses, forceRefresh);
        const statusById = new Map(
          snapshot.statuses.map((entry) => [entry.profile.id, entry]),
        );
        const usageById = new Map(
          summary.byProvider.map((entry) => [entry.profileId, entry]),
        );
        const allProfileIds = new Set<string>([
          ...usageById.keys(),
          ...statusById.keys(),
        ]);

        const providers = Array.from(allProfileIds)
          .map((profileId) => {
            const usage = usageById.get(profileId);
            const status = statusById.get(profileId);
            const totalTokens = usage?.totalTokens ?? 0;
            const turns = usage?.turns ?? 0;
            const sharePercent =
              summary.totals.totalTokens > 0
                ? Math.round((totalTokens / summary.totals.totalTokens) * 100)
                : summary.totals.turns > 0
                  ? Math.round((turns / summary.totals.turns) * 100)
                  : 0;
            return {
              profileId,
              displayName: status ? formatProviderDisplayName(status.profile) : profileId,
              driver: status?.profile.driver ?? "unknown",
              ready: status?.ready ?? false,
              turns,
              inputTokens: usage?.inputTokens ?? 0,
              outputTokens: usage?.outputTokens ?? 0,
              cachedTokens: usage?.cachedTokens ?? 0,
              totalTokens,
              estimatedCostUsd: usage?.estimatedCostUsd ?? 0,
              cacheSavingsUsd: usage?.cacheSavingsUsd ?? 0,
              pricedTurns: usage?.pricedTurns ?? 0,
              unpricedTurns: usage?.unpricedTurns ?? 0,
              sharePercent,
              avgDurationMs: usage?.avgDurationMs ?? null,
              lastUsedAt: usage?.lastUsedAt ?? null,
              models: usage?.models ?? [],
            };
          })
          .sort((first, second) => {
            if (second.totalTokens !== first.totalTokens) {
              return second.totalTokens - first.totalTokens;
            }
            if (second.turns !== first.turns) {
              return second.turns - first.turns;
            }
            if (first.ready !== second.ready) {
              return first.ready ? -1 : 1;
            }
            return first.displayName.localeCompare(second.displayName);
          });

        return reply({
          window: usageWindow,
          sinceIso: sinceIso ?? null,
          totals: summary.totals,
          series: summary.series,
          topThreads: summary.topThreads,
          toolActivity: summary.toolActivity,
          approvalTelemetry: summarizeApprovalAndJudgeTelemetry(
            traceBus.query({ limit: 2000 }),
            { sinceIso },
          ),
          quotas,
          providers,
          recent: summary.recent,
        });
      }

      if (pathname === "/api/providers/test" && request.method === "POST") {
        const bodyResult = await parseJsonBody(request, RuntimeProfileSchema);
        if (!bodyResult.ok) {
          return reply({ ok: false, ready: false, message: bodyResult.error }, 400);
        }
        const profile = RuntimeProfileSchema.parse(bodyResult.data);
        const status = inspectProviderStatus(profile, "user");
        if (profile.driver !== "native-llm") {
          const message = status.binaryFound
            ? `Found executable for ${profile.label}.`
            : `Executable '${profile.command?.[0] ?? ""}' was not found on PATH.`;
          return reply({
            ok: Boolean(status.binaryFound),
            ready: status.ready,
            message,
            missingEnvKey: status.missingEnvKey,
            binaryFound: status.binaryFound,
          });
        }
        if (status.missingEnvKey) {
          return reply({
            ok: false,
            ready: false,
            message: `Missing environment variable ${status.missingEnvKey}.`,
            missingEnvKey: status.missingEnvKey,
            binaryFound: null,
          });
        }
        try {
          const probeUrl = profile.baseUrl as string;
          if (profile.apiFormat !== "anthropic") {
            const apiKey = profile.apiKeyEnv ? process.env[profile.apiKeyEnv] : undefined;
            const discovery = await discoverOpenAiModels(probeUrl, apiKey, {
              timeoutMs: 4_500,
            });
            if (discovery.ok && discovery.models.length > 0) {
              discoveredModelsByProfileId.set(profile.id, {
                models: discovery.models,
                fetchedAt: Date.now(),
              });
            }
            return reply({
              ok: discovery.ok,
              ready: discovery.ok && status.ready,
              message: discovery.message,
              discoveredModels: discovery.models,
              missingEnvKey: null,
              binaryFound: null,
            });
          }
          const abortController = new AbortController();
          const timeoutHandle = setTimeout(() => abortController.abort(), 3000);
          try {
            const probeResponse = await fetch(probeUrl, {
              method: "GET",
              signal: abortController.signal,
            });
            const reachable = probeResponse.status < 500;
            return reply({
              ok: reachable,
              ready: reachable && status.ready,
              message: reachable
                ? `Endpoint responded with HTTP ${probeResponse.status}.`
                : `Endpoint returned HTTP ${probeResponse.status}.`,
              discoveredModels: [],
              missingEnvKey: null,
              binaryFound: null,
            });
          } finally {
            clearTimeout(timeoutHandle);
          }
        } catch (probeError) {
          return reply({
            ok: false,
            ready: false,
            message:
              probeError instanceof Error ? probeError.message : String(probeError),
            missingEnvKey: null,
            binaryFound: null,
          });
        }
      }

      if (pathname === "/api/providers" && request.method === "POST") {
        const bodyResult = await parseJsonBody(request, RuntimeProfileSchema);
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        try {
          const saved = saveUserProviderProfile(userProvidersDirectory, bodyResult.data);
          return reply(saved, 201);
        } catch (providerError) {
          return reply(
            {
              error:
                providerError instanceof Error
                  ? providerError.message
                  : String(providerError),
            },
            400,
          );
        }
      }

      const providerDeleteMatch = /^\/api\/providers\/([^/]+)$/.exec(pathname);
      if (providerDeleteMatch && request.method === "DELETE") {
        const providerId = decodeURIComponent(providerDeleteMatch[1] ?? "");
        try {
          const deleted = deleteUserProviderProfile(userProvidersDirectory, providerId);
          if (!deleted) {
            return reply({ error: "provider_not_found" }, 404);
          }
          return reply({ ok: true });
        } catch (providerError) {
          return reply(
            {
              error:
                providerError instanceof Error
                  ? providerError.message
                  : String(providerError),
            },
            400,
          );
        }
      }

      if (pathname === "/api/mcp/drift" && request.method === "GET") {
        try {
          const report = checkMcpDrift({
            canonicalPath: mcpCanonicalPath,
            targets: mcpTargets,
            traceBus,
          });
          return reply({ report });
        } catch (mcpError) {
          return reply(
            {
              error: mcpError instanceof Error ? mcpError.message : String(mcpError),
            },
            400,
          );
        }
      }

      if (pathname === "/api/mcp/sync" && request.method === "POST") {
        const bodyResult = await parseJsonBody(request, McpSyncBodySchema);
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        try {
          const results = syncMcpTargets({
            canonicalPath: mcpCanonicalPath,
            targets: mcpTargets,
            dryRun: bodyResult.data.dryRun ?? true,
            pruneExtra: bodyResult.data.pruneExtra ?? false,
            traceBus,
          });
          return reply({ results });
        } catch (mcpError) {
          return reply(
            {
              error: mcpError instanceof Error ? mcpError.message : String(mcpError),
            },
            400,
          );
        }
      }

      if (pathname === "/api/mcp/import" && request.method === "POST") {
        try {
          const result = importExternalMcpServers({
            canonicalPath: mcpCanonicalPath,
            sources: mcpTargets,
            overwriteExisting: false,
            traceBus,
          });
          broadcastMcpUpdated("import");
          return reply({ result });
        } catch (mcpError) {
          return reply(
            {
              error: mcpError instanceof Error ? mcpError.message : String(mcpError),
            },
            400,
          );
        }
      }

      if (pathname === "/api/mcp/servers" && request.method === "POST") {
        const bodyResult = await parseJsonBody(request, z.record(z.unknown()));
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        const body = bodyResult.data;
        if (typeof body["name"] !== "string" || body["name"].trim().length === 0) {
          return reply({ error: "Server name is required" }, 400);
        }
        const serverName = body["name"].trim();
        const rawCommand = typeof body["command"] === "string" ? body["command"].trim() : "";
        const rawUrl = typeof body["url"] === "string" ? body["url"].trim() : "";
        const rawArgs = Array.isArray(body["args"])
          ? body["args"].filter((item): item is string => typeof item === "string" && item.length > 0)
          : [];
        const rawEnv =
          body["env"] && typeof body["env"] === "object" && !Array.isArray(body["env"])
            ? Object.fromEntries(
                Object.entries(body["env"] as Record<string, unknown>).filter(
                  (entry): entry is [string, string] => typeof entry[1] === "string",
                ),
              )
            : undefined;
        const enabled = typeof body["enabled"] === "boolean" ? body["enabled"] : true;
        if (!rawCommand && !rawUrl) {
          return reply({ error: "Provide either a command or an HTTP URL" }, 400);
        }
        try {
          const saved = upsertCanonicalMcpServer(mcpCanonicalPath, serverName, {
            ...(rawCommand ? { command: rawCommand } : {}),
            ...(rawArgs.length > 0 ? { args: rawArgs } : {}),
            ...(rawUrl ? { url: rawUrl } : {}),
            ...(rawEnv && Object.keys(rawEnv).length > 0 ? { env: rawEnv } : {}),
            enabled,
          });
          await mcpRuntime.disposeServer(serverName);
          const report = checkMcpDrift({
            canonicalPath: mcpCanonicalPath,
            targets: mcpTargets,
            traceBus,
          });
          broadcastMcpUpdated("upsert", serverName);
          return reply({ server: saved, report });
        } catch (mcpError) {
          return reply(
            {
              error: mcpError instanceof Error ? mcpError.message : String(mcpError),
            },
            400,
          );
        }
      }

      if (pathname.startsWith("/api/mcp/servers/") && request.method === "PATCH") {
        const serverName = decodeURIComponent(pathname.slice("/api/mcp/servers/".length)).trim();
        if (!serverName) {
          return reply({ error: "Server name is required" }, 400);
        }
        const bodyResult = await parseJsonBody(request, z.record(z.unknown()));
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        const body = bodyResult.data;
        try {
          const loaded = loadMcpConfigFile(mcpCanonicalPath);
          const existing = loaded.servers[serverName];
          const hasConfigFields =
            "command" in body || "args" in body || "url" in body || "env" in body;
          if (!hasConfigFields && typeof body["enabled"] === "boolean") {
            if (existing) {
              setCanonicalMcpServerEnabled(mcpCanonicalPath, serverName, body["enabled"]);
            } else {
              const disabledSet = new Set(currentSettings.disabledMcpServers);
              if (body["enabled"]) {
                disabledSet.delete(serverName);
              } else {
                disabledSet.add(serverName);
              }
              const nextSettings = {
                ...currentSettings,
                disabledMcpServers: Array.from(disabledSet),
              };
              saveAppSettings(dataDirectory, nextSettings);
              currentSettings = nextSettings;
            }
          } else {
            const nextCommand =
              typeof body["command"] === "string"
                ? body["command"].trim()
                : (existing?.command ?? "");
            const nextUrl =
              typeof body["url"] === "string" ? body["url"].trim() : (existing?.url ?? "");
            const nextArgs = Array.isArray(body["args"])
              ? body["args"].filter((item): item is string => typeof item === "string")
              : (existing?.args ?? []);
            const nextEnv =
              body["env"] && typeof body["env"] === "object" && !Array.isArray(body["env"])
                ? Object.fromEntries(
                    Object.entries(body["env"] as Record<string, unknown>).filter(
                      (entry): entry is [string, string] => typeof entry[1] === "string",
                    ),
                  )
                : existing?.env;
            const nextEnabled =
              typeof body["enabled"] === "boolean" ? body["enabled"] : (existing?.enabled ?? true);
            upsertCanonicalMcpServer(mcpCanonicalPath, serverName, {
              ...(nextCommand ? { command: nextCommand } : {}),
              ...(nextArgs.length > 0 ? { args: nextArgs } : {}),
              ...(nextUrl ? { url: nextUrl } : {}),
              ...(nextEnv && Object.keys(nextEnv).length > 0 ? { env: nextEnv } : {}),
              enabled: nextEnabled,
            });
          }
          await mcpRuntime.disposeServer(serverName);
          const report = checkMcpDrift({
            canonicalPath: mcpCanonicalPath,
            targets: mcpTargets,
            traceBus,
          });
          broadcastMcpUpdated("update", serverName);
          return reply({ report });
        } catch (mcpError) {
          return reply(
            {
              error: mcpError instanceof Error ? mcpError.message : String(mcpError),
            },
            400,
          );
        }
      }

      if (pathname.startsWith("/api/mcp/servers/") && request.method === "DELETE") {
        const serverName = decodeURIComponent(pathname.slice("/api/mcp/servers/".length)).trim();
        if (!serverName) {
          return reply({ error: "Server name is required" }, 400);
        }
        try {
          const result = deleteCanonicalMcpServer(mcpCanonicalPath, serverName);
          await mcpRuntime.disposeServer(serverName);
          const report = checkMcpDrift({
            canonicalPath: mcpCanonicalPath,
            targets: mcpTargets,
            traceBus,
          });
          broadcastMcpUpdated("delete", serverName);
          return reply({ removed: result.removed, report });
        } catch (mcpError) {
          return reply(
            {
              error: mcpError instanceof Error ? mcpError.message : String(mcpError),
            },
            400,
          );
        }
      }

      if (pathname === "/api/mcp/reload" && request.method === "POST") {
        const bodyResult = await parseOptionalJsonBody(request, z.record(z.unknown()));
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        const body = bodyResult.data;
        const targetServer =
          body && typeof body["serverName"] === "string" && body["serverName"].trim().length > 0
            ? body["serverName"].trim()
            : undefined;
        const shouldProbe = Boolean(body && body["probe"] === true);
        try {
          if (targetServer) {
            await mcpRuntime.disposeServer(targetServer);
          } else {
            await mcpRuntime.resetAll();
          }
          let probe:
            | {
                serverName: string;
                ok: boolean;
                toolCount: number;
                tools: string[];
                error?: string;
              }
            | null = null;
          if (shouldProbe && targetServer) {
            const loaded = loadMcpConfigFile(mcpCanonicalPath);
            const serverConfig = loaded.servers[targetServer];
            if (!serverConfig) {
              probe = {
                serverName: targetServer,
                ok: false,
                toolCount: 0,
                tools: [],
                error: "Server is not in canonical config yet",
              };
            } else if (!serverConfig.command) {
              probe = {
                serverName: targetServer,
                ok: true,
                toolCount: 0,
                tools: [],
                error: serverConfig.url ? "HTTP endpoint reloaded" : "No command configured",
              };
            } else {
              const client = new McpStdioClient(
                {
                  name: targetServer,
                  command: [serverConfig.command, ...(serverConfig.args ?? [])],
                  env: serverConfig.env,
                  source: "mcp_json",
                },
                8_000,
              );
              try {
                await client.connect(8_000);
                const tools = await client.listTools(8_000);
                probe = {
                  serverName: targetServer,
                  ok: true,
                  toolCount: tools.length,
                  tools: tools.map((tool) => tool.name).slice(0, 20),
                };
              } catch (probeError) {
                probe = {
                  serverName: targetServer,
                  ok: false,
                  toolCount: 0,
                  tools: [],
                  error: probeError instanceof Error ? probeError.message : String(probeError),
                };
              } finally {
                await client.dispose().catch(() => {});
              }
            }
          }
          const report = checkMcpDrift({
            canonicalPath: mcpCanonicalPath,
            targets: mcpTargets,
            traceBus,
          });
          broadcastMcpUpdated("reload", targetServer);
          return reply({ ok: true, report, probe });
        } catch (mcpError) {
          return reply(
            {
              error: mcpError instanceof Error ? mcpError.message : String(mcpError),
            },
            400,
          );
        }
      }

      if (pathname === "/api/mcp/ui-resource" && request.method === "GET") {
        const serverName = requestUrl.searchParams.get("server")?.trim() ?? "";
        const resourceUri = requestUrl.searchParams.get("uri")?.trim() ?? "";
        if (!serverName || !resourceUri || !resourceUri.startsWith("ui://")) {
          return reply(
            {
              error: "Expected non-empty 'server' and 'ui://' 'uri' query parameters.",
            },
            400,
          );
        }
        const spec = listEnabledCanonicalMcpSpecs().find((entry) => entry.name === serverName);
        if (!spec) {
          return reply({ error: "mcp_server_not_found" }, 404);
        }
        try {
          const resource = await mcpRuntime.readResource(spec, resourceUri);
          return reply(resource);
        } catch (resourceError) {
          return reply(
            {
              error:
                resourceError instanceof Error
                  ? resourceError.message
                  : String(resourceError),
            },
            400,
          );
        }
      }

      if (pathname === "/api/context/budget" && request.method === "GET") {
        const directory = requestUrl.searchParams.get("directory") ?? undefined;
        const normalizedKey = directory && directory.trim().length > 0 ? resolve(directory.trim()) : "general";
        const projectConfig = store.getProjectConfig(normalizedKey);
        const drift = checkMcpDrift({
          canonicalPath: mcpCanonicalPath,
          targets: [],
          traceBus: null,
        });
        const report = measureContextBudget({
          workingDirectory: directory,
          readRepoAgentsMd: Boolean(projectConfig?.readRepoAgentsMd || currentSettings.readRepoAgentsMd),
          budgetTokens: currentSettings.contextBudgetTokens,
          sortedTools: getSortedCoreTools(),
          mcpServerCount: drift.canonicalCount,
        });
        return reply({ report });
      }

      if (pathname === "/api/permissions/rules" && request.method === "GET") {
        const alwaysAllowRules = approvalEngine.listAlwaysAllowRules().map((ruleKey) => ({
          key: ruleKey,
          label: formatAlwaysAllowRuleLabel(ruleKey),
        }));
        const effectiveGuardPath = resolveEffectiveGuardBinaryPath();
        let sandboxStatus = {
          backend: process.platform === "win32" ? "windows-job-guarded" : "env-only",
          kernelEnforced: false,
          supportsNetworkOff: false,
        };
        if (effectiveGuardPath && existsSync(effectiveGuardPath)) {
          try {
            const probe = Bun.spawnSync([effectiveGuardPath, "sandbox-status"]);
            if (probe.exitCode === 0) {
              const parsedProbe = JSON.parse(new TextDecoder().decode(probe.stdout)) as {
                backend?: string;
                kernelEnforced?: boolean;
                supportsNetworkOff?: boolean;
              };
              if (parsedProbe.backend) {
                sandboxStatus = {
                  backend: parsedProbe.backend,
                  kernelEnforced: Boolean(parsedProbe.kernelEnforced),
                  supportsNetworkOff: Boolean(parsedProbe.supportsNetworkOff),
                };
              }
            }
          } catch {
            // Fall back to default reported backend.
          }
        }
        return reply({
          guardRules: GUARD_RULE_CATALOG,
          alwaysAllowRules,
          disabledGuardRules: currentSettings.disabledGuardRules,
          sandboxStatus,
        });
      }

      if (pathname === "/api/permissions/always-allow" && request.method === "POST") {
        const bodyResult = await parseJsonBody(request, AddAlwaysAllowBodySchema);
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        try {
          const normalizedKey = approvalEngine.addAlwaysAllowRule(bodyResult.data.key);
          const alwaysAllowRules = approvalEngine.listAlwaysAllowRules().map((ruleKey) => ({
            key: ruleKey,
            label: formatAlwaysAllowRuleLabel(ruleKey),
          }));
          return reply({ ok: true, key: normalizedKey, alwaysAllowRules }, 201);
        } catch (ruleError) {
          return reply(
            { error: ruleError instanceof Error ? ruleError.message : String(ruleError) },
            400,
          );
        }
      }

      if (pathname === "/api/permissions/always-allow" && request.method === "PATCH") {
        const bodyResult = await parseJsonBody(request, UpdateAlwaysAllowBodySchema);
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        try {
          const normalizedKey = approvalEngine.updateAlwaysAllowRule(
            bodyResult.data.oldKey,
            bodyResult.data.newKey,
          );
          const alwaysAllowRules = approvalEngine.listAlwaysAllowRules().map((ruleKey) => ({
            key: ruleKey,
            label: formatAlwaysAllowRuleLabel(ruleKey),
          }));
          return reply({ ok: true, key: normalizedKey, alwaysAllowRules });
        } catch (ruleError) {
          if (ruleError instanceof AlwaysAllowRuleNotFoundError) {
            return reply({ error: ruleError.message }, 404);
          }
          return reply(
            { error: ruleError instanceof Error ? ruleError.message : String(ruleError) },
            400,
          );
        }
      }

      if (pathname === "/api/permissions/always-allow" && request.method === "DELETE") {
        let key: string | undefined;
        try {
          const rawBody = await request.text();
          if (rawBody.trim().length > 0) {
            const parsed = JSON.parse(rawBody) as { key?: unknown };
            if (typeof parsed.key === "string" && parsed.key.trim().length > 0) {
              key = parsed.key.trim();
            }
          }
        } catch {
          return reply({ error: "invalid_json" }, 400);
        }
        const serializeRules = () =>
          approvalEngine.listAlwaysAllowRules().map((ruleKey) => ({
            key: ruleKey,
            label: formatAlwaysAllowRuleLabel(ruleKey),
          }));
        if (key) {
          const removed = approvalEngine.revokeAlwaysAllowRule(key);
          return reply({ ok: true, removed, alwaysAllowRules: serializeRules() });
        }
        const clearedCount = approvalEngine.clearAlwaysAllowRules();
        return reply({ ok: true, clearedCount, alwaysAllowRules: serializeRules() });
      }

      if (pathname === "/api/permissions/judge" && request.method === "GET") {
        return reply(buildJudgeStatusReport());
      }

      if (pathname === "/api/permissions/judge/cache" && request.method === "DELETE") {
        const cleared = judgeVerdictCache.clear();
        return reply({ ok: true, cleared, status: buildJudgeStatusReport() });
      }

      if (pathname === "/api/permissions/judge/download" && request.method === "POST") {
        const bodyResult = await parseJsonBody(
          request,
          z.object({ modelId: z.string().min(1) }),
        );
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        if (!findCuratedJudgeModel(bodyResult.data.modelId)) {
          return reply({ error: "invalid_judge_model" }, 400);
        }
        try {
          judgeManager.startDownload(bodyResult.data.modelId);
          return reply(buildJudgeStatusReport());
        } catch (downloadError) {
          return reply(
            {
              error:
                downloadError instanceof Error ? downloadError.message : String(downloadError),
            },
            400,
          );
        }
      }

      if (pathname === "/api/permissions/judge/cancel" && request.method === "POST") {
        const bodyResult = await parseJsonBody(
          request,
          z.object({ modelId: z.string().min(1) }),
        );
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        const cancelled = judgeManager.cancelDownload(bodyResult.data.modelId);
        return reply({ ok: true, cancelled, status: buildJudgeStatusReport() });
      }

      if (pathname === "/api/permissions/judge/test" && request.method === "POST") {
        let commandText: string | undefined;
        try {
          const rawBody = await request.text();
          if (rawBody.trim().length > 0) {
            const parsed = JSON.parse(rawBody) as { command?: unknown };
            if (typeof parsed.command === "string") {
              commandText = parsed.command;
            }
          }
        } catch {
          return reply({ error: "invalid_json" }, 400);
        }
        try {
          const probeCommand =
            commandText && commandText.trim().length > 0
              ? commandText.trim()
              : "bun run scripts/check.ts";
          const resolved = resolveEffectiveJudgeBackend();
          if (resolved.resolvedBackend === "api" && resolved.apiTarget) {
            const apiResult = await classifyWithApiJudge({
              target: resolved.apiTarget,
              input: {
                toolName: "bash",
                command: probeCommand,
                workingDirectory: process.cwd(),
                targetPaths: [],
              },
              strictness: currentSettings.autoApprovalStrictness,
              env: resolved.effectiveEnv,
            });
            return reply({
              ok: true,
              backend: "api",
              modelId: apiResult.modelId,
              modelLabel: resolved.resolvedModelLabel,
              command: probeCommand,
              verdict: apiResult.outcome,
              reason: apiResult.reason,
              latencyMs: apiResult.latencyMs,
              inputTokens: apiResult.inputTokens ?? 0,
              outputTokens: apiResult.outputTokens ?? 0,
            });
          }
          if (resolved.resolvedBackend === "local") {
            const localResult = await judgeManager.testActiveJudge(probeCommand);
            return reply({
              ...localResult,
              backend: "local",
              modelLabel: resolved.resolvedModelLabel,
            });
          }
          return reply(
            {
              ok: false,
              error:
                currentSettings.autoJudgeBackend === "local"
                  ? "Select a downloaded local safety judge model first."
                  : "No ready API or local safety judge model found.",
            },
            400,
          );
        } catch (testError) {
          return reply(
            {
              ok: false,
              error: testError instanceof Error ? testError.message : String(testError),
            },
            400,
          );
        }
      }

      const deleteJudgeModelMatch = /^\/api\/permissions\/judge\/([^/]+)$/.exec(pathname);
      if (deleteJudgeModelMatch && request.method === "DELETE") {
        const modelId = decodeURIComponent(deleteJudgeModelMatch[1] ?? "");
        if (!findCuratedJudgeModel(modelId)) {
          return reply({ error: "invalid_judge_model" }, 400);
        }
        const deleted = judgeManager.deleteModel(modelId);
        if (currentSettings.autoJudgeModelId === modelId) {
          judgeVerdictCache.clear();
          currentSettings = AppSettingsSchema.parse({
            ...currentSettings,
            autoJudgeModelId: null,
            autoJudgeEnabled:
              currentSettings.autoJudgeBackend === "local"
                ? false
                : currentSettings.autoJudgeEnabled,
          });
          saveAppSettings(settingsPath, currentSettings);
          broadcast({ type: "settings_updated", settings: currentSettings });
        }
        return reply({ ok: true, deleted, status: buildJudgeStatusReport(), settings: currentSettings });
      }

      if (pathname === "/api/memory" && request.method === "GET") {
        return reply(memoryStore.getState());
      }

      if (pathname === "/api/prompt-history" && request.method === "GET") {
        const prefixParam = requestUrl.searchParams.get("prefix") ?? "";
        const threadIdParam = requestUrl.searchParams.get("threadId")?.trim() || undefined;
        const cwdParam = requestUrl.searchParams.get("cwd")?.trim() || undefined;
        const limitRaw = Number.parseInt(requestUrl.searchParams.get("limit") ?? "8", 10);
        const limit = Number.isFinite(limitRaw) ? limitRaw : 8;
        const items = store.listRecentUserPrompts({
          threadId: threadIdParam,
          workingDirectory: cwdParam,
          prefix: prefixParam,
          limit,
        });
        return reply({ items });
      }

      if (pathname === "/api/memory" && request.method === "PUT") {
        const parsedBody = await parseJsonBody(
          request,
          z.object({
            target: z.enum(["memory", "user"]),
            content: z.string(),
          }),
        );
        if (!parsedBody.ok) {
          return reply({ error: parsedBody.error }, 400);
        }
        const saved = memoryStore.replaceAll(parsedBody.data.target, parsedBody.data.content);
        return reply(saved, saved.ok ? 200 : 400);
      }

      if (pathname === "/api/learning" && request.method === "GET") {
        const projectKeyParam = requestUrl.searchParams.get("projectKey")?.trim() || undefined;
        const statusParam = requestUrl.searchParams.get("status")?.trim();
        const statusFilter =
          statusParam === "candidate" || statusParam === "active" || statusParam === "archived"
            ? statusParam
            : undefined;
        const limitRaw = Number.parseInt(requestUrl.searchParams.get("limit") ?? "100", 10);
        const limit = Number.isFinite(limitRaw) ? limitRaw : 100;
        const entries = learningEngine.listEntries({
          projectKey: projectKeyParam,
          status: statusFilter,
          limit,
        });
        const ledger = learningEngine.listLedger(Math.min(limit, 100));
        return reply({ entries, ledger });
      }

      if (pathname === "/api/learning" && request.method === "POST") {
        const parsedBody = await parseJsonBody(
          request,
          z.object({
            projectKey: z.string().optional(),
            kind: z.enum(["episode", "rule", "anti_pattern"]).default("rule"),
            title: z.string().min(1).max(200),
            content: z.string().min(1).max(1200),
            failureSignature: z.string().max(160).optional(),
          }),
        );
        if (!parsedBody.ok) {
          return reply({ error: parsedBody.error }, 400);
        }
        const projectKey = parsedBody.data.projectKey?.trim()
          ? resolve(parsedBody.data.projectKey.trim())
          : "global";
        const result = learningEngine.recordVerifiedLesson({
          projectKey,
          threadId: "manual-ui",
          kind: parsedBody.data.kind ?? "rule",
          title: parsedBody.data.title,
          content: parsedBody.data.content,
          failureSignature: parsedBody.data.failureSignature,
          provenance: "user",
          verifyPassed: true,
          tamperedTests: false,
        });
        if (!result.ok || !result.entry) {
          return reply({ error: result.reason ?? "Could not create learning entry." }, 400);
        }
        return reply({ entry: result.entry });
      }

      const learningItemMatch = pathname.match(/^\/api\/learning\/([^/]+)$/);
      if (
        learningItemMatch &&
        learningItemMatch[1] !== "dream" &&
        request.method === "PUT"
      ) {
        const entryId = decodeURIComponent(learningItemMatch[1]!);
        const parsedBody = await parseJsonBody(
          request,
          z.object({
            title: z.string().min(1).max(200).optional(),
            content: z.string().min(1).max(1200).optional(),
            kind: z.enum(["episode", "rule", "anti_pattern"]).optional(),
            failureSignature: z.string().max(160).optional(),
          }),
        );
        if (!parsedBody.ok) {
          return reply({ error: parsedBody.error }, 400);
        }
        const result = learningEngine.updateEntry(entryId, parsedBody.data);
        if (!result.ok || !result.entry) {
          const status = result.reason === "Learning entry not found." ? 404 : 400;
          return reply({ error: result.reason ?? "Could not update learning entry." }, status);
        }
        return reply({ entry: result.entry });
      }

      if (pathname === "/api/learning/dream" && request.method === "POST") {
        const parsedBody = await parseJsonBody(
          request,
          z
            .object({
              projectKey: z.string().optional(),
              staleDays: z.number().int().positive().max(365).optional(),
              maxActivePerProject: z.number().int().positive().max(500).optional(),
            })
            .optional(),
        );
        const body = parsedBody.ok ? parsedBody.data : undefined;
        const report = learningEngine.runAutoDreamConsolidation({
          projectKey: body?.projectKey?.trim() || undefined,
          staleDays: body?.staleDays,
          maxActivePerProject: body?.maxActivePerProject,
        });
        return reply(report);
      }

      const learningPromoteMatch = pathname.match(/^\/api\/learning\/([^/]+)\/promote$/);
      if (learningPromoteMatch && request.method === "POST") {
        const entryId = decodeURIComponent(learningPromoteMatch[1]!);
        const entry = learningEngine.promoteEntry(entryId);
        if (!entry) {
          return reply({ error: "Learning entry not found or cannot be promoted." }, 404);
        }
        return reply({ entry });
      }

      const learningArchiveMatch = pathname.match(/^\/api\/learning\/([^/]+)\/archive$/);
      if (learningArchiveMatch && request.method === "POST") {
        const entryId = decodeURIComponent(learningArchiveMatch[1]!);
        const entry = learningEngine.archiveEntry(entryId);
        if (!entry) {
          return reply({ error: "Learning entry not found." }, 404);
        }
        return reply({ entry });
      }

      const learningRollbackMatch = pathname.match(/^\/api\/learning\/rollback\/([^/]+)$/);
      if (learningRollbackMatch && request.method === "POST") {
        const ledgerId = decodeURIComponent(learningRollbackMatch[1]!);
        const entry = learningEngine.rollbackLedger(ledgerId);
        if (!entry) {
          return reply({ error: "Learning ledger entry not found or has no previous snapshot." }, 404);
        }
        return reply({ entry });
      }

      if (pathname === "/api/skills/ledger" && request.method === "GET") {
        const limitRaw = Number.parseInt(requestUrl.searchParams.get("limit") ?? "50", 10);
        const limit = Number.isFinite(limitRaw) ? limitRaw : 50;
        return reply({ entries: skillManager.listLedger(limit) });
      }

      const skillRollbackMatch = pathname.match(/^\/api\/skills\/([^/]+)\/rollback$/);
      if (skillRollbackMatch && request.method === "POST") {
        const slug = decodeURIComponent(skillRollbackMatch[1]!);
        const result = skillManager.rollback(slug);
        return reply(result, result.ok ? 200 : 404);
      }

      if (pathname === "/api/skills/manage" && request.method === "POST") {
        const parsedBody = await parseJsonBody(
          request,
          z.object({
            slug: z.string().min(2).max(64),
            scope: z.enum(["project", "global"]).default("project"),
            action: z.enum(["create", "patch"]),
            projectDirectory: z.string().optional(),
            content: z.string().optional(),
            oldText: z.string().optional(),
            text: z.string().optional(),
            allowGlobalWrite: z.boolean().optional(),
          }),
        );
        if (!parsedBody.ok) {
          return reply({ error: parsedBody.error }, 400);
        }
        const projectTrusted = parsedBody.data.projectDirectory
          ? inspectProjectHooks(resolve(parsedBody.data.projectDirectory), { dataDirectory })
              .projectTrusted
          : false;
        const result = skillManager.apply({
          slug: parsedBody.data.slug,
          scope: parsedBody.data.scope ?? "project",
          action: parsedBody.data.action,
          projectDirectory: parsedBody.data.projectDirectory,
          projectTrusted,
          allowGlobalWrite: Boolean(parsedBody.data.allowGlobalWrite),
          content: parsedBody.data.content,
          oldText: parsedBody.data.oldText,
          text: parsedBody.data.text,
        });
        return reply(result, result.ok ? 200 : 400);
      }

      if (pathname === "/api/extensions" && request.method === "GET") {
        const cwdParam = requestUrl.searchParams.get("cwd")?.trim() ?? "";
        const resolvedCwd = cwdParam ? resolve(cwdParam) : undefined;
        const projectTrusted = resolvedCwd
          ? inspectProjectHooks(resolvedCwd, { dataDirectory }).projectTrusted
          : false;
        const discovered = await extensionManager.discover({
          workingDirectory: resolvedCwd,
          projectTrusted,
        });
        return reply({
          projectTrusted,
          tools: discovered.tools,
          errors: discovered.errors,
        });
      }

      if (pathname === "/api/environments" && request.method === "GET") {
        const tools = ["bun", "node", "git", "rg", "uv", "python"].map((name) => {
          const resolvedTool = resolveToolPath(name, currentSettings.toolPathOverrides);
          return {
            name,
            path: resolvedTool.path,
            detectedPath: resolvedTool.detectedPath,
            overridePath: resolvedTool.overridePath,
            available: resolvedTool.available,
          };
        });
        const activeShellPrefix = resolveConfiguredShellPrefix(currentSettings.defaultShell);
        const effectiveGuardPath = resolveEffectiveGuardBinaryPath();
        const guardPathExists = Boolean(effectiveGuardPath && existsSync(effectiveGuardPath));
        const catalog = loadProviderSnapshot();
        return reply({
          platform: process.platform,
          arch: process.arch,
          shell: activeShellPrefix[0] ?? "sh",
          defaultShell: currentSettings.defaultShell,
          availableShells: listAvailableShells(),
          guardAvailable: currentSettings.useNativeGuard ? (guardPathExists || guardClient.isAvailable()) : false,
          guardEnabled: currentSettings.useNativeGuard,
          guardBinaryPath: currentSettings.guardBinaryPath ?? guardBinaryPath,
          guardBinaryOverride: currentSettings.guardBinaryPath,
          activeProvidersCount: catalog.profiles.filter((entry) => entry.enabled).length,
          tools,
          lspServers: lspHub.detectServers(requestUrl.searchParams.get("cwd") || undefined),
          customEnvVars: currentSettings.customEnvVars,
        });
      }

      if (pathname === "/api/storage/compact" && request.method === "POST") {
        const compacted = store.compactStorage();
        return reply({
          ok: true,
          databaseBytesBefore: compacted.beforeBytes,
          databaseBytesAfter: compacted.afterBytes,
        });
      }

      if (pathname === "/api/storage/export" && request.method === "GET") {
        const exportedThreads = store.listThreads().map((thread) => {
          const branches = store.listBranches(thread.id);
          const nodesByBranch: Record<string, ReturnType<typeof store.getBranchNodes>> = {};
          for (const branch of branches) {
            nodesByBranch[branch.id] = store.getBranchNodes(thread.id, branch.id);
          }
          return {
            ...thread,
            branches,
            nodesByBranch,
          };
        });
        return reply(
          {
            exportedAt: new Date().toISOString(),
            threads: exportedThreads,
          },
          200,
          {
            "content-disposition": 'attachment; filename="batten-export.json"',
          },
        );
      }

      if (pathname === "/api/projects/config" && request.method === "GET") {
        const directory = requestUrl.searchParams.get("directory") ?? "";
        const normalizedKey = directory.trim().length > 0 ? resolve(directory.trim()) : "general";
        const stored = store.getProjectConfig(normalizedKey);
        return reply({
          config: stored ?? {
            projectKey: normalizedKey,
            displayName: null,
            additionalDirectories: [],
            instructions: "",
            readRepoAgentsMd: false,
            defaultModel: null,
            defaultEffort: null,
            defaultMode: null,
            updatedAt: new Date(0).toISOString(),
          },
        });
      }

      if (pathname === "/api/projects/config" && request.method === "PATCH") {
        const bodyResult = await parseJsonBody(request, PatchProjectConfigBodySchema);
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        const normalizedKey =
          bodyResult.data.directory.trim().length > 0 && bodyResult.data.directory !== "general"
            ? resolve(bodyResult.data.directory.trim())
            : "general";
        let resolvedAdditionalDirectories: string[] | undefined;
        if (bodyResult.data.additionalDirectories !== undefined) {
          resolvedAdditionalDirectories = [];
          const seenAdditional = new Set<string>();
          if (normalizedKey !== "general") {
            seenAdditional.add(normalizeProjectPathKey(normalizedKey));
          }
          for (const rawFolder of bodyResult.data.additionalDirectories) {
            const trimmedFolder = rawFolder.trim();
            if (!trimmedFolder) {
              continue;
            }
            const resolvedFolder = resolve(trimmedFolder);
            if (!existsSync(resolvedFolder) || !statSync(resolvedFolder).isDirectory()) {
              return reply({ error: `Folder not found: ${trimmedFolder}` }, 400);
            }
            const folderKey = normalizeProjectPathKey(resolvedFolder);
            if (!seenAdditional.has(folderKey)) {
              seenAdditional.add(folderKey);
              resolvedAdditionalDirectories.push(resolvedFolder);
            }
          }
        }
        const config = store.upsertProjectConfig(normalizedKey, {
          displayName: bodyResult.data.displayName,
          additionalDirectories: resolvedAdditionalDirectories,
          instructions: bodyResult.data.instructions,
          readRepoAgentsMd: bodyResult.data.readRepoAgentsMd,
          defaultModel: bodyResult.data.defaultModel,
          defaultEffort: bodyResult.data.defaultEffort,
          defaultMode: bodyResult.data.defaultMode,
        });
        return reply({ config });
      }

      const threadTasksMatch = /^\/api\/threads\/([^/]+)\/tasks$/.exec(pathname);
      if (threadTasksMatch && request.method === "GET") {
        const threadId = decodeURIComponent(threadTasksMatch[1] ?? "");
        const thread = store.getThread(threadId);
        if (!thread) {
          return reply({ error: "thread_not_found" }, 404);
        }
        return reply({ tasks: store.listThreadTasks(threadId) });
      }
      if (threadTasksMatch && request.method === "POST") {
        const threadId = decodeURIComponent(threadTasksMatch[1] ?? "");
        const thread = store.getThread(threadId);
        if (!thread) {
          return reply({ error: "thread_not_found" }, 404);
        }
        const bodyResult = await parseJsonBody(request, CreateTaskBodySchema);
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        const task = store.createThreadTask({
          threadId,
          title: bodyResult.data.title,
          verifyCommand: bodyResult.data.verifyCommand,
        });
        broadcast({ type: "tasks_updated", threadId, tasks: store.listThreadTasks(threadId) });
        return reply({ task }, 201);
      }

      const threadTaskItemMatch = /^\/api\/threads\/([^/]+)\/tasks\/([^/]+)$/.exec(pathname);
      if (threadTaskItemMatch && request.method === "PATCH") {
        const threadId = decodeURIComponent(threadTaskItemMatch[1] ?? "");
        const taskId = decodeURIComponent(threadTaskItemMatch[2] ?? "");
        const bodyResult = await parseJsonBody(request, PatchTaskBodySchema);
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        try {
          const updated = store.updateThreadTask(threadId, taskId, bodyResult.data);
          if (!updated) {
            return reply({ error: "task_not_found" }, 404);
          }
          broadcast({ type: "tasks_updated", threadId, tasks: store.listThreadTasks(threadId) });
          return reply({ task: updated });
        } catch (error) {
          return reply(
            { error: error instanceof Error ? error.message : String(error) },
            400,
          );
        }
      }
      if (threadTaskItemMatch && request.method === "DELETE") {
        const threadId = decodeURIComponent(threadTaskItemMatch[1] ?? "");
        const taskId = decodeURIComponent(threadTaskItemMatch[2] ?? "");
        const removed = store.deleteThreadTask(threadId, taskId);
        if (removed) {
          broadcast({ type: "tasks_updated", threadId, tasks: store.listThreadTasks(threadId) });
        }
        return reply({ ok: removed });
      }

      if (pathname === "/api/activity" && request.method === "GET") {
        const activeGoals = store.listRunningOrPausedGoalRuns().map((entry) => {
          try {
            return { threadId: entry.threadId, ledger: JSON.parse(entry.ledgerJson) };
          } catch {
            return { threadId: entry.threadId, ledger: { goal: entry.goal, status: entry.status, maxRounds: entry.maxRounds, roundsRun: 0, spentUsd: entry.spentUsd, maxBudgetUsd: entry.maxBudgetUsd } };
          }
        });
        const allSchedules = scheduler.list();
        const activeOrPausedSchedules = allSchedules.filter(
          (entry) => entry.status === "active" || entry.status === "paused",
        );
        const recentFinishedSchedules = allSchedules
          .filter(
            (entry) =>
              (entry.status === "expired" || entry.status === "fired") &&
              Boolean(entry.lastRunAt),
          )
          .sort((left, right) =>
            (right.lastRunAt ?? "").localeCompare(left.lastRunAt ?? ""),
          )
          .slice(0, 10);
        return reply({
          schedules: [...activeOrPausedSchedules, ...recentFinishedSchedules],
          tasks: listUnifiedBackgroundTasks(),
          maxConcurrent: backgroundRegistry.getMaxConcurrent(),
          activeGoals,
        });
      }

      if (pathname === "/api/schedules" && request.method === "GET") {
        const threadFilter = requestUrl.searchParams.get("threadId") ?? undefined;
        return reply({
          schedules: scheduler.list({ threadId: threadFilter }),
        });
      }

      if (pathname === "/api/schedules" && request.method === "POST") {
        const bodyResult = await parseJsonBody(
          request,
          z.object({
            threadId: z.string().min(1),
            branchId: z.string().min(1).default("main"),
            durationSeconds: z.number().positive().optional(),
            cronExpression: z.string().min(1).optional(),
            prompt: z.string().min(1),
            timerCondition: z.string().optional(),
            exactTiming: z.boolean().optional(),
            isDaemon: z.boolean().optional(),
            maxIterations: z.number().int().positive().optional(),
            executionMode: z.enum(["in_thread", "isolated"]).optional(),
            profileId: z.string().min(1).nullable().optional(),
            model: z.string().min(1).nullable().optional(),
            expiresAt: z.string().min(1).nullable().optional(),
            expiresInHours: z.number().positive().nullable().optional(),
          }),
        );
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        try {
          const schedule = scheduler.createSchedule({
            ...bodyResult.data,
            branchId: bodyResult.data.branchId ?? "main",
          });
          return reply({ schedule }, 201);
        } catch (scheduleError) {
          return reply(
            { error: scheduleError instanceof Error ? scheduleError.message : String(scheduleError) },
            400,
          );
        }
      }

      const scheduleActionMatch = /^\/api\/schedules\/([^/]+)\/(pause|resume)$/.exec(pathname);
      if (scheduleActionMatch && request.method === "POST") {
        const scheduleId = decodeURIComponent(scheduleActionMatch[1] ?? "");
        const action = scheduleActionMatch[2];
        const ok =
          action === "pause"
            ? scheduler.pauseSchedule(scheduleId)
            : scheduler.resumeSchedule(scheduleId);
        return reply({ ok }, ok ? 200 : 404);
      }

      const scheduleDeleteMatch = /^\/api\/schedules\/([^/]+)$/.exec(pathname);
      if (scheduleDeleteMatch && request.method === "DELETE") {
        const scheduleId = decodeURIComponent(scheduleDeleteMatch[1] ?? "");
        const ok = scheduler.cancelSchedule(scheduleId);
        return reply({ ok }, ok ? 200 : 404);
      }

      if (pathname === "/api/background-tasks" && request.method === "GET") {
        return reply({
          tasks: listUnifiedBackgroundTasks(),
          maxConcurrent: backgroundRegistry.getMaxConcurrent(),
        });
      }

      const backgroundLogsMatch = /^\/api\/background-tasks\/([^/]+)\/logs$/.exec(pathname);
      if (backgroundLogsMatch && request.method === "GET") {
        const taskId = decodeURIComponent(backgroundLogsMatch[1] ?? "");
        const maxLinesParam = Number(requestUrl.searchParams.get("lines") ?? "50");
        const lines = backgroundRegistry.readLogTail(
          taskId,
          Number.isFinite(maxLinesParam) ? maxLinesParam : 50,
        );
        return reply({ taskId, lines });
      }

      const backgroundInputMatch = /^\/api\/background-tasks\/([^/]+)\/input$/.exec(pathname);
      if (backgroundInputMatch && request.method === "POST") {
        const taskId = decodeURIComponent(backgroundInputMatch[1] ?? "");
        const bodyResult = await parseJsonBody(request, z.object({ input: z.string() }));
        if (!bodyResult.ok) {
          return reply({ ok: false, error: bodyResult.error }, 400);
        }
        const sent = backgroundRegistry.sendInput(taskId, bodyResult.data.input);
        return reply(sent, sent.ok ? 200 : 400);
      }

      const backgroundKillMatch = /^\/api\/background-tasks\/([^/]+)\/kill$/.exec(pathname);
      if (backgroundKillMatch && request.method === "POST") {
        const taskId = decodeURIComponent(backgroundKillMatch[1] ?? "");
        const managedKill = backgroundRegistry.kill(taskId);
        if (managedKill.ok) {
          return reply({ ok: true, status: managedKill.status });
        }
        if (taskId.startsWith("turn:")) {
          const scopeKey = taskId.slice("turn:".length);
          const [threadId = ""] = scopeKey.split(":");
          let killed = false;
          for (const [key, instance] of activeInstances) {
            if (key.startsWith(`${threadId}:`)) {
              await instance.cancel();
              killed = true;
            }
          }
          clearPendingApprovalsForScope(threadId);
          return reply({ ok: killed });
        }
        if (taskId.startsWith("terminal:")) {
          const execId = taskId.slice("terminal:".length);
          const proc = activeTerminals.get(execId);
          if (!proc) {
            return reply({ ok: false, error: "not_found" }, 404);
          }
          try {
            proc.subprocess.kill();
          } catch {
            // Process may already have exited.
          }
          activeTerminals.delete(execId);
          return reply({ ok: true });
        }
        return reply({ ok: false, error: "invalid_task_id" }, 400);
      }

      const threadFileReadMatch = /^\/api\/threads\/([^/]+)\/file$/.exec(pathname);
      if (threadFileReadMatch && request.method === "GET") {
        const threadId = decodeURIComponent(threadFileReadMatch[1] ?? "");
        const thread = store.getThread(threadId);
        if (!thread) {
          return reply({ error: "thread_not_found" }, 404);
        }
        const rawPath = (requestUrl.searchParams.get("path") ?? "").trim();
        if (rawPath.length === 0) {
          return reply({ error: "missing_path" }, 400);
        }
        const workspaceRoot = realpathSync(resolve(thread.workingDirectory));
        const candidatePath = resolve(workspaceRoot, rawPath);
        if (!existsSync(candidatePath)) {
          return reply({ error: "file_not_found" }, 404);
        }
        const resolvedFile = realpathSync(candidatePath);
        const rel = relative(workspaceRoot, resolvedFile);
        if (rel.startsWith("..") || rel.includes("..\\") || rel.includes("../")) {
          return reply({ error: "path_outside_workspace" }, 403);
        }
        const stats = statSync(resolvedFile);
        if (!stats.isFile()) {
          return reply({ error: "not_a_file" }, 400);
        }
        return reply(buildFileReadPayload(resolvedFile, rel.replaceAll("\\", "/")));
      }

      if (pathname === "/api/guard/check" && request.method === "POST") {
        const bodyResult = await parseJsonBody(request, GuardCheckBodySchema);
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        try {
          const checkResult = await guardClient.check(bodyResult.data);
          return reply(checkResult);
        } catch (guardError) {
          return reply(
            {
              error:
                guardError instanceof Error
                  ? guardError.message
                  : String(guardError),
            },
            500,
          );
        }
      }

      if (pathname === "/api/approvals" && request.method === "GET") {
        const approvals = Array.from(pendingApprovals.values()).map(
          (entry) => entry.request,
        );
        return reply({ approvals });
      }

      const resolveApprovalMatch = /^\/api\/approvals\/([^/]+)\/resolve$/.exec(
        pathname,
      );
      if (resolveApprovalMatch && request.method === "POST") {
        const approvalId = decodeURIComponent(resolveApprovalMatch[1] ?? "");
        const entry = pendingApprovals.get(approvalId);
        if (!entry) {
          return reply({ error: "approval_not_found" }, 404);
        }
        const bodyResult = await parseJsonBody(
          request,
          ResolveApprovalBodySchema,
        );
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        pendingApprovals.delete(approvalId);
        const decision: ApprovalDecision = {
          approvalId,
          action: bodyResult.data.action,
          note: bodyResult.data.note,
          decidedBy: "user",
          decidedAt: new Date().toISOString(),
        };
        try {
          await entry.instance.resolveApproval(decision);
        } catch (resolveError) {
          return reply(
            {
              error:
                resolveError instanceof Error
                  ? resolveError.message
                  : String(resolveError),
            },
            409,
          );
        }
        return reply({ ok: true, decision });
      }

      if (pathname === "/api/threads" && request.method === "GET") {
        const threads = store.listThreads();
        const branchesByThread: Record<string, BranchRecord[]> = {};
        for (const thread of threads) {
          branchesByThread[thread.id] = store.listBranches(thread.id);
        }
        return reply({ threads, branchesByThread });
      }

      if (pathname === "/api/threads" && request.method === "POST") {
        const bodyResult = await parseJsonBody(request, CreateThreadBodySchema);
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        const targetDirectory =
          bodyResult.data.workingDirectory?.trim() ||
          currentSettings.defaultWorkingDirectory?.trim() ||
          defaultScratchDirectory;
        if (resolve(targetDirectory) === defaultScratchDirectory) {
          mkdirSync(defaultScratchDirectory, { recursive: true });
        }
        const threadId = `thread-${randomUUID()}`;
        let lease;
        try {
          lease = workspaceManager.acquire({
            threadId,
            workingDirectory: targetDirectory,
            requestedMode: bodyResult.data.workspaceMode,
          });
        } catch (workspaceError) {
          return reply(
            {
              error:
                workspaceError instanceof Error
                  ? workspaceError.message
                  : String(workspaceError),
            },
            400,
          );
        }
        const thread = store.createThread({
          id: threadId,
          title: bodyResult.data.title,
          workingDirectory: lease.effectiveDirectory,
          workspaceMode: lease.mode,
          lastProfileId: bodyResult.data.lastProfileId ?? null,
          lastModel: bodyResult.data.lastModel ?? null,
          lastEffort: bodyResult.data.lastEffort ?? null,
        });
        return reply({ thread, workspace: lease }, 201);
      }

      if (pathname === "/api/search" && request.method === "GET") {
        const queryText = requestUrl.searchParams.get("q") ?? "";
        return reply({ hits: store.searchText(queryText) });
      }

      const threadDetailMatch = /^\/api\/threads\/([^/]+)$/.exec(pathname);
      if (threadDetailMatch) {
        const threadId = decodeURIComponent(threadDetailMatch[1] ?? "");
        if (request.method === "GET") {
          const thread = store.getThread(threadId);
          if (!thread) {
            return reply({ error: "thread_not_found" }, 404);
          }
          return reply({ thread, branches: store.listBranches(threadId) });
        }
        if (request.method === "PATCH") {
          const bodyResult = await parseJsonBody(request, PatchThreadBodySchema);
          if (!bodyResult.ok) {
            return reply({ error: bodyResult.error }, 400);
          }
          const existingThread = store.getThread(threadId);
          if (!existingThread) {
            return reply({ error: "thread_not_found" }, 404);
          }
          const patchPayload = { ...bodyResult.data };
          if (
            bodyResult.data.workingDirectory &&
            resolve(bodyResult.data.workingDirectory) !==
              resolve(existingThread.workingDirectory)
          ) {
            const nextDir = resolve(bodyResult.data.workingDirectory);
            if (!existsSync(nextDir) || !statSync(nextDir).isDirectory()) {
              return reply({ error: "directory_not_found" }, 400);
            }
            workspaceManager.release(threadId);
            let lease;
            try {
              lease = workspaceManager.acquire({
                threadId,
                workingDirectory: nextDir,
                requestedMode: existingThread.workspaceMode,
              });
            } catch (workspaceError) {
              try {
                workspaceManager.acquire({
                  threadId,
                  workingDirectory: existingThread.workingDirectory,
                  requestedMode: existingThread.workspaceMode,
                });
              } catch {
                // Best-effort restore of previous lease.
              }
              return reply(
                {
                  error:
                    workspaceError instanceof Error
                      ? workspaceError.message
                      : String(workspaceError),
                },
                400,
              );
            }
            for (const [key, instance] of activeInstances) {
              if (key.startsWith(`${threadId}:`)) {
                activeInstances.delete(key);
                instanceLastActiveAt.delete(key);
                await instance.dispose().catch(() => {});
              }
            }
            for (const key of Array.from(hibernatedSessionIds.keys())) {
              if (key.startsWith(`${threadId}:`)) {
                hibernatedSessionIds.delete(key);
              }
            }
            const existingBranchNodes = store.getBranchNodes(
              threadId,
              existingThread.activeBranchId,
            );
            if (existingBranchNodes.length > 0) {
              const lastProfileNode = [...existingBranchNodes]
                .reverse()
                .find(
                  (node) =>
                    typeof node.profileId === "string" &&
                    node.profileId.length > 0,
                );
              if (lastProfileNode && lastProfileNode.profileId) {
                const bridgePacket = buildContextBridgePacket({
                  store,
                  threadId,
                  sourceBranchId: existingThread.activeBranchId,
                  sourceNodeId: lastProfileNode.id,
                  sourceProfileId: lastProfileNode.profileId,
                  targetProfileId: lastProfileNode.profileId,
                  workingDirectory: lease.effectiveDirectory,
                  includeGitDiff: true,
                });
                const handoffNode = store.appendNode({
                  threadId,
                  branchId: existingThread.activeBranchId,
                  kind: "handoff_checkpoint",
                  profileId: lastProfileNode.profileId,
                  searchText: bridgePacket.goal,
                  payload: {
                    ...(bridgePacket as unknown as Record<string, unknown>),
                    directoryChanged: true,
                    targetDirectory: lease.effectiveDirectory,
                  },
                });
                broadcast({
                  type: "handoff_created",
                  threadId,
                  branchId: existingThread.activeBranchId,
                  node: handoffNode,
                });
              }
            }
            patchPayload.workingDirectory = lease.effectiveDirectory;
          }
          const updated = store.updateThreadMetadata(threadId, patchPayload);
          if (!updated) {
            return reply({ error: "thread_not_found" }, 404);
          }
          broadcast({ type: "thread_updated", thread: updated });
          return reply({ thread: updated });
        }
        if (request.method === "DELETE") {
          const branches = store.listBranches(threadId);
          for (const branch of branches) {
            approvalEngine.resetBranch(threadId, branch.id);
            activeTurns.delete(`${threadId}:${branch.id}`);
          }
          for (const [key, instance] of activeInstances) {
            if (key.startsWith(`${threadId}:`)) {
              activeInstances.delete(key);
              await instance.dispose().catch(() => {});
            }
          }
          clearPendingApprovalsForScope(threadId);
          workspaceManager.release(threadId);
          const deleted = store.deleteThread(threadId);
          if (!deleted) {
            return reply({ error: "thread_not_found" }, 404);
          }
          return reply({ ok: true });
        }
      }

      const workspaceMatch = /^\/api\/threads\/([^/]+)\/workspace$/.exec(pathname);
      if (workspaceMatch && request.method === "GET") {
        const threadId = decodeURIComponent(workspaceMatch[1] ?? "");
        const thread = store.getThread(threadId);
        if (!thread) {
          return reply({ error: "thread_not_found" }, 404);
        }
        const lease = workspaceManager.getLease(threadId);
        if (lease) {
          return reply({ workspace: lease });
        }
        return reply({
          workspace: {
            threadId: thread.id,
            mode: thread.workspaceMode,
            originalDirectory: thread.workingDirectory,
            effectiveDirectory: thread.workingDirectory,
            repoRoot: null,
            worktreePath: null,
            branchName: null,
            undoDir: null,
            snapshotCount: 0,
            createdAt: thread.createdAt,
          },
        });
      }

      const undoMatch = /^\/api\/threads\/([^/]+)\/undo$/.exec(pathname);
      if (undoMatch && request.method === "POST") {
        const threadId = decodeURIComponent(undoMatch[1] ?? "");
        const thread = store.getThread(threadId);
        if (!thread) {
          return reply({ error: "thread_not_found" }, 404);
        }
        const bodyResult = await parseOptionalJsonBody(request, UndoBodySchema);
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        const filePath = bodyResult.data.filePath;
        try {
          if (filePath) {
            const result = workspaceManager.undoFile(
              threadId,
              filePath,
              thread.workingDirectory,
            );
            return reply({ ok: true, filePath, ...result });
          }
          const result = workspaceManager.undo(threadId);
          return reply({ ok: true, ...result });
        } catch (undoError) {
          return reply(
            {
              error: undoError instanceof Error ? undoError.message : String(undoError),
            },
            400,
          );
        }
      }

      const diffMatch = /^\/api\/threads\/([^/]+)\/diff$/.exec(pathname);
      if (diffMatch && request.method === "GET") {
        const threadId = decodeURIComponent(diffMatch[1] ?? "");
        const thread = store.getThread(threadId);
        if (!thread) {
          return reply({ error: "thread_not_found" }, 404);
        }
        const liveDiff = await collectLiveDiffAsync(thread.workingDirectory);
        let files = liveDiff.files;
        let totalAdditions = liveDiff.totalAdditions;
        let totalDeletions = liveDiff.totalDeletions;
        if (!liveDiff.isGitRepo && files.length === 0) {
          const nodes = store.getBranchNodes(threadId, thread.activeBranchId);
          const byFile = new Map<string, typeof files[number]>();
          const totalDeletionsByFile = new Map<string, number>();
          for (const node of nodes) {
            if (node.kind !== "file_diff") {
              continue;
            }
            const filePath = String(node.payload["filePath"] ?? "unknown");
            const patch = String(node.payload["patch"] ?? "");
            const additions = Number(node.payload["additions"] ?? 0);
            const deletions = Number(node.payload["deletions"] ?? 0);
            const safeAdditions = Number.isFinite(additions) ? additions : 0;
            const safeDeletions = Number.isFinite(deletions) ? deletions : 0;
            totalDeletionsByFile.set(
              filePath,
              (totalDeletionsByFile.get(filePath) ?? 0) + safeDeletions,
            );
            byFile.set(filePath, {
              filePath,
              status: "modified",
              additions: safeAdditions,
              deletions: safeDeletions,
              patch,
              truncated: false,
            });
          }
          files = Array.from(byFile.values()).filter((entry) => {
            const resolvedPath = isAbsolute(entry.filePath)
              ? entry.filePath
              : resolve(thread.workingDirectory, entry.filePath);
            const recordedDeletions = totalDeletionsByFile.get(entry.filePath) ?? 0;
            if (!existsSync(resolvedPath) && recordedDeletions === 0) {
              return false;
            }
            return true;
          });
          totalAdditions = files.reduce((sum, entry) => sum + entry.additions, 0);
          totalDeletions = files.reduce((sum, entry) => sum + entry.deletions, 0);
        }
        return reply({
          isGitRepo: liveDiff.isGitRepo,
          repoRoot: liveDiff.repoRoot,
          files,
          totalAdditions,
          totalDeletions,
          workspace: workspaceManager.getLease(threadId) ?? null,
        });
      }

      const mergeWorkspaceMatch = /^\/api\/threads\/([^/]+)\/workspace\/merge$/.exec(pathname);
      if (mergeWorkspaceMatch && request.method === "POST") {
        const threadId = decodeURIComponent(mergeWorkspaceMatch[1] ?? "");
        const thread = store.getThread(threadId);
        if (!thread) {
          return reply({ error: "thread_not_found" }, 404);
        }
        try {
          const result = workspaceManager.mergeWorktree(threadId);
          invalidateLiveDiffCache(thread.workingDirectory);
          broadcast({ type: "workspace_updated", threadId, action: "merged", result });
          return reply({ ok: true, ...result });
        } catch (mergeError) {
          return reply(
            { error: mergeError instanceof Error ? mergeError.message : String(mergeError) },
            400,
          );
        }
      }

      const discardWorkspaceMatch = /^\/api\/threads\/([^/]+)\/workspace\/discard$/.exec(pathname);
      if (discardWorkspaceMatch && request.method === "POST") {
        const threadId = decodeURIComponent(discardWorkspaceMatch[1] ?? "");
        const thread = store.getThread(threadId);
        if (!thread) {
          return reply({ error: "thread_not_found" }, 404);
        }
        try {
          const result = workspaceManager.discardWorktree(threadId);
          invalidateLiveDiffCache(thread.workingDirectory);
          broadcast({ type: "workspace_updated", threadId, action: "discarded", result });
          return reply({ ok: true, ...result });
        } catch (discardError) {
          return reply(
            { error: discardError instanceof Error ? discardError.message : String(discardError) },
            400,
          );
        }
      }

      const filesMatch = /^\/api\/threads\/([^/]+)\/files$/.exec(pathname);
      if (filesMatch && request.method === "GET") {
        const threadId = decodeURIComponent(filesMatch[1] ?? "");
        const thread = store.getThread(threadId);
        if (!thread) {
          return reply({ error: "thread_not_found" }, 404);
        }
        const query = requestUrl.searchParams.get("q") ?? "";
        return reply({ files: listWorkspaceFiles(thread.workingDirectory, query) });
      }

      const terminalExecMatch = /^\/api\/threads\/([^/]+)\/terminal\/exec$/.exec(pathname);
      if (terminalExecMatch && request.method === "POST") {
        const threadId = decodeURIComponent(terminalExecMatch[1] ?? "");
        const thread = store.getThread(threadId);
        if (!thread) {
          return reply({ error: "thread_not_found" }, 404);
        }
        const bodyResult = await parseJsonBody(request, TerminalExecBodySchema);
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        const execId = `term-${randomUUID().slice(0, 8)}`;
        const cwd = bodyResult.data.cwd ? resolve(thread.workingDirectory, bodyResult.data.cwd) : thread.workingDirectory;
        const shellArgs = buildShellArgs(bodyResult.data.command, currentSettings.defaultShell);
        const effectiveGuardPath = resolveEffectiveGuardBinaryPath();
        const spawnArgs =
          effectiveGuardPath && existsSync(effectiveGuardPath)
            ? [effectiveGuardPath, "run", "--parent-pid", String(process.pid), "--", ...shellArgs]
            : shellArgs;
        const subprocess = Bun.spawn(spawnArgs, {
          cwd,
          env: resolveEffectiveEnv(),
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        });
        activeTerminals.set(execId, { execId, threadId, subprocess });
        const pumpStream = async (
          readable: ReadableStream<Uint8Array>,
          stream: "stdout" | "stderr",
        ) => {
          const reader = readable.getReader();
          const streamDecoder = new TextDecoder();
          try {
            while (true) {
              const { value, done } = await reader.read();
              if (done) {
                break;
              }
              const chunk = streamDecoder.decode(value, { stream: true });
              if (chunk.length > 0) {
                broadcast({ type: "terminal_output", threadId, execId, stream, chunk });
              }
            }
          } finally {
            reader.releaseLock();
          }
        };
        void Promise.all([
          pumpStream(subprocess.stdout, "stdout"),
          pumpStream(subprocess.stderr, "stderr"),
          subprocess.exited,
        ])
          .then(([, , exitCode]) => {
            broadcast({ type: "terminal_exit", threadId, execId, exitCode });
          })
          .finally(() => {
            activeTerminals.delete(execId);
          });
        return reply({ ok: true, execId }, 202);
      }

      const terminalKillMatch = /^\/api\/threads\/([^/]+)\/terminal\/kill$/.exec(pathname);
      if (terminalKillMatch && request.method === "POST") {
        const bodyResult = await parseJsonBody(request, TerminalKillBodySchema);
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        const entry = activeTerminals.get(bodyResult.data.execId);
        if (!entry) {
          return reply({ error: "terminal_not_found" }, 404);
        }
        try {
          entry.subprocess.kill();
        } catch {
          // Process already exited.
        }
        activeTerminals.delete(bodyResult.data.execId);
        return reply({ ok: true });
      }

      if (pathname === "/api/fs/pick-folder" && request.method === "POST") {
        if (!isLoopbackAddress(requestUrl.hostname)) {
          return reply({ error: "local_host_only" }, 403);
        }
        const bodyResult = await parseOptionalJsonBody(request, PickFolderBodySchema);
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        const initialDirectory = bodyResult.data.initialDirectory;
        try {
          const picked = await pickFolder(initialDirectory);
          if (!picked) {
            return reply({ cancelled: true, path: null });
          }
          return reply({ cancelled: false, path: picked });
        } catch (pickError) {
          return reply(
            {
              error:
                pickError instanceof Error ? pickError.message : String(pickError),
            },
            500,
          );
        }
      }

      if (pathname === "/api/fs/entries" && request.method === "GET") {
        const directory = requestUrl.searchParams.get("directory") ?? "";
        if (!directory.trim()) {
          return reply({ error: "missing_directory" }, 400);
        }
        const query = requestUrl.searchParams.get("q") ?? "";
        return reply({ entries: listWorkspaceEntries(directory, query) });
      }

      if (pathname === "/api/skills" && request.method === "GET") {
        const directory = requestUrl.searchParams.get("directory") ?? undefined;
        return reply({ skills: listInstalledSkills(directory) });
      }

      if (pathname === "/api/fs/stage-attachment" && request.method === "POST") {
        const bodyResult = await parseJsonBody(request, StageAttachmentBodySchema);
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        let decodedBuffer: Buffer;
        try {
          decodedBuffer = Buffer.from(bodyResult.data.dataBase64, "base64");
        } catch {
          return reply({ error: "invalid_base64" }, 400);
        }
        if (decodedBuffer.byteLength > MAX_ATTACHMENT_BYTES) {
          return reply({ error: "attachment_too_large" }, 413);
        }
        const sanitizedName = bodyResult.data.name
          .replace(/[^a-zA-Z0-9._-]+/g, "_")
          .replace(/^_+|_+$/g, "")
          .slice(0, 120) || "attachment";
        const attachmentsDirectory = join(dataDirectory, "attachments");
        mkdirSync(attachmentsDirectory, { recursive: true });
        const stagedFileName = `${randomUUID().slice(0, 8)}-${sanitizedName}`;
        const stagedPath = join(attachmentsDirectory, stagedFileName);
        writeFileSync(stagedPath, decodedBuffer);
        return reply(
          {
            path: stagedPath,
            fileName: stagedFileName,
            name: bodyResult.data.name,
            mimeType: bodyResult.data.mimeType,
            sizeBytes: decodedBuffer.byteLength,
          },
          201,
        );
      }

      if (pathname === "/api/fs/attachment" && request.method === "GET") {
        const rawName = requestUrl.searchParams.get("name") ?? "";
        const safeName = basename(rawName);
        if (!rawName || safeName !== rawName || rawName === "." || rawName === "..") {
          return reply({ error: "invalid_attachment_name" }, 400);
        }
        const attachmentsDirectory = resolve(join(dataDirectory, "attachments"));
        const targetPath = resolve(join(attachmentsDirectory, safeName));
        const relativePath = relative(attachmentsDirectory, targetPath);
        if (
          !relativePath ||
          relativePath.startsWith("..") ||
          !existsSync(targetPath) ||
          !statSync(targetPath).isFile()
        ) {
          return reply({ error: "attachment_not_found" }, 404);
        }
        const extension = extname(safeName).toLowerCase();
        const mimeByExtension: Record<string, string> = {
          ".png": "image/png",
          ".jpg": "image/jpeg",
          ".jpeg": "image/jpeg",
          ".webp": "image/webp",
          ".gif": "image/gif",
          ".bmp": "image/bmp",
          ".avif": "image/avif",
        };
        const contentType = mimeByExtension[extension] ?? "application/octet-stream";
        const fileBytes = readFileSync(targetPath);
        return new Response(fileBytes, {
          status: 200,
          headers: {
            "content-type": contentType,
            "cache-control": "private, max-age=3600",
            "x-content-type-options": "nosniff",
          },
        });
      }

      if (pathname === "/api/projects" && request.method === "GET") {
        return reply({ projects: listKnownProjects() });
      }

      if (pathname === "/api/fs/inspect-project" && request.method === "GET") {
        const directory = requestUrl.searchParams.get("directory") ?? "";
        if (!directory.trim()) {
          return reply({ error: "missing_directory" }, 400);
        }
        return reply(inspectProjectDirectory(directory));
      }

      if (pathname === "/api/fs/open-folder" && request.method === "POST") {
        if (!isLoopbackAddress(requestUrl.hostname)) {
          return reply({ error: "local_host_only" }, 403);
        }
        const bodyResult = await parseJsonBody(request, OpenFolderBodySchema);
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        const targetDirectory = resolve(bodyResult.data.directory);
        if (!existsSync(targetDirectory) || !statSync(targetDirectory).isDirectory()) {
          return reply({ error: "directory_not_found" }, 404);
        }
        try {
          spawnDetachedExternal("folder", targetDirectory);
          return reply({ ok: true, directory: targetDirectory });
        } catch (openError) {
          return reply(
            {
              error:
                openError instanceof Error ? openError.message : String(openError),
            },
            500,
          );
        }
      }

      if (pathname === "/api/fs/read-file" && request.method === "GET") {
        if (!isLoopbackAddress(requestUrl.hostname)) {
          return reply({ error: "local_host_only" }, 403);
        }
        const rawPath = (requestUrl.searchParams.get("path") ?? "").trim();
        if (!rawPath) {
          return reply({ error: "missing_path" }, 400);
        }
        const threadId = (requestUrl.searchParams.get("threadId") ?? "").trim();
        const thread = threadId ? store.getThread(threadId) : undefined;
        const resolved = resolveLocalFileTarget(rawPath, thread?.workingDirectory ?? null);
        if (!resolved) {
          return reply({ error: "file_not_found" }, 404);
        }
        let stats;
        try {
          stats = statSync(resolved.resolvedPath);
        } catch {
          return reply({ error: "file_not_found" }, 404);
        }
        if (!stats.isFile()) {
          return reply({ error: "not_a_file", isDirectory: stats.isDirectory() }, 400);
        }
        return reply(buildFileReadPayload(resolved.resolvedPath, resolved.displayPath));
      }

      if (pathname === "/api/fs/raw-file" && request.method === "GET") {
        if (!isLoopbackAddress(requestUrl.hostname)) {
          return reply({ error: "local_host_only" }, 403);
        }
        const rawPath = (requestUrl.searchParams.get("path") ?? "").trim();
        if (!rawPath) {
          return reply({ error: "missing_path" }, 400);
        }
        const threadId = (requestUrl.searchParams.get("threadId") ?? "").trim();
        const thread = threadId ? store.getThread(threadId) : undefined;
        const resolved = resolveLocalFileTarget(rawPath, thread?.workingDirectory ?? null);
        if (!resolved) {
          return reply({ error: "file_not_found" }, 404);
        }
        let stats;
        try {
          stats = statSync(resolved.resolvedPath);
        } catch {
          return reply({ error: "file_not_found" }, 404);
        }
        if (!stats.isFile()) {
          return reply({ error: "not_a_file" }, 400);
        }
        const ext = extname(resolved.resolvedPath).toLowerCase();
        const mimeType = IMAGE_MIME_BY_EXT[ext];
        if (!mimeType) {
          return reply({ error: "unsupported_media_type" }, 415);
        }
        const bytes = readFileSync(resolved.resolvedPath);
        return new Response(bytes, {
          status: 200,
          headers: {
            "content-type": mimeType,
            "x-content-type-options": "nosniff",
            "content-security-policy": "default-src 'none'; sandbox",
            "cache-control": "no-store",
          },
        });
      }

      if (pathname === "/api/fs/reveal-file" && request.method === "POST") {
        if (!isLoopbackAddress(requestUrl.hostname)) {
          return reply({ error: "local_host_only" }, 403);
        }
        const bodyResult = await parseJsonBody(request, RevealFileBodySchema);
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        const thread = bodyResult.data.threadId
          ? store.getThread(bodyResult.data.threadId)
          : undefined;
        const resolved = resolveLocalFileTarget(
          bodyResult.data.path,
          thread?.workingDirectory ?? null,
        );
        if (!resolved) {
          return reply({ error: "file_not_found" }, 404);
        }
        const action = bodyResult.data.action ?? "reveal";
        try {
          spawnRevealOrOpenFile(resolved.resolvedPath, action);
          return reply({ ok: true, path: resolved.resolvedPath, action });
        } catch (revealError) {
          return reply(
            {
              error: revealError instanceof Error ? revealError.message : String(revealError),
            },
            500,
          );
        }
      }

      const openExternalMatch = /^\/api\/threads\/([^/]+)\/open-external$/.exec(pathname);
      if (openExternalMatch && request.method === "POST") {
        const threadId = decodeURIComponent(openExternalMatch[1] ?? "");
        const thread = store.getThread(threadId);
        if (!thread) {
          return reply({ error: "thread_not_found" }, 404);
        }
        const bodyResult = await parseJsonBody(request, OpenExternalBodySchema);
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        if (!isLoopbackAddress(requestUrl.hostname)) {
          return reply(
            { error: "local_host_only", directory: thread.workingDirectory },
            403,
          );
        }
        try {
          spawnDetachedExternal(
            bodyResult.data.target,
            thread.workingDirectory,
            currentSettings.defaultShell,
          );
          return reply({ ok: true, directory: thread.workingDirectory });
        } catch (openError) {
          return reply(
            { error: openError instanceof Error ? openError.message : String(openError) },
            500,
          );
        }
      }

      const verifyInitMatch = /^\/api\/threads\/([^/]+)\/verify\/init$/.exec(pathname);
      if (verifyInitMatch && request.method === "POST") {
        const threadId = decodeURIComponent(verifyInitMatch[1] ?? "");
        const thread = store.getThread(threadId);
        if (!thread) {
          return reply({ error: "thread_not_found" }, 404);
        }
        const detected = detectDefaultVerifyChecks(thread.workingDirectory);
        if (detected.length === 0) {
          return reply({ error: "no_checks_detected" }, 400);
        }
        const configPath = writeDefaultVerifyConfig(thread.workingDirectory, detected);
        return reply({ ok: true, configPath, checks: detected });
      }

      const verifyMatch = /^\/api\/threads\/([^/]+)\/verify$/.exec(pathname);
      if (verifyMatch && request.method === "POST") {
        const threadId = decodeURIComponent(verifyMatch[1] ?? "");
        const thread = store.getThread(threadId);
        if (!thread) {
          return reply({ error: "thread_not_found" }, 404);
        }
        try {
          const report = await runVerifyGate({
            workingDirectory: thread.workingDirectory,
            traceBus,
            threadId,
            branchId: thread.activeBranchId,
            autoDetect: true,
          });
          if (report.results.length > 0) {
            store.appendNode({
              threadId,
              branchId: thread.activeBranchId,
              kind: "system_note",
              profileId: null,
              model: null,
              searchText: report.passed ? "checks passed" : "checks failed",
              payload: {
                subtype: "verify_report",
                report,
              },
            });
          }
          broadcast({
            type: "verify_completed",
            threadId,
            branchId: thread.activeBranchId,
            report,
          });
          return reply({ report });
        } catch (verifyError) {
          return reply(
            {
              error: verifyError instanceof Error ? verifyError.message : String(verifyError),
            },
            400,
          );
        }
      }

      const criticMatch = /^\/api\/threads\/([^/]+)\/critic$/.exec(pathname);
      if (criticMatch && request.method === "POST") {
        const threadId = decodeURIComponent(criticMatch[1] ?? "");
        const thread = store.getThread(threadId);
        if (!thread) {
          return reply({ error: "thread_not_found" }, 404);
        }
        const bodyResult = await parseJsonBody(request, CriticBodySchema);
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        const criticAdapter: CriticExecutionAdapter = {
          async runReview(prompt, criticOptions) {
            const loadedProfiles = loadProviderSnapshot().profiles;
            const profile = loadedProfiles.find(
              (candidate) => candidate.id === criticOptions.profileId,
            );
            if (!profile) {
              throw new Error(`Critic provider profile '${criticOptions.profileId}' not found`);
            }
            const instance = await driverRegistry.createInstance(profile, {
              workingDirectory: criticOptions.workingDirectory,
            });
            let textOutput = "";
            try {
              await instance.startTurn(
                {
                  threadId: `critic-${threadId}`,
                  branchId: "review",
                  prompt,
                  model: criticOptions.model,
                  reasoningEffort: criticOptions.effort,
                  mode: "plan",
                  timeoutMs: criticOptions.timeoutMs,
                  workingDirectory: criticOptions.workingDirectory,
                },
                (event) => {
                  if (event.type === "text_delta") {
                    textOutput += event.delta;
                  } else if (event.type === "approval_requested") {
                    void instance.resolveApproval({
                      approvalId: event.request.approvalId,
                      action: "deny_and_continue",
                      decidedBy: "guard",
                      decidedAt: new Date().toISOString(),
                    });
                  }
                },
              );
              return textOutput;
            } finally {
              await instance.dispose().catch(() => {});
            }
          },
        };
        const review = await runCrossVendorCritic({
          workingDirectory: thread.workingDirectory,
          goal: bodyResult.data.goal ?? thread.title,
          adapter: criticAdapter,
          profileId: bodyResult.data.profileId ?? DEFAULT_CRITIC_OPTIONS.profileId,
          model: bodyResult.data.model ?? DEFAULT_CRITIC_OPTIONS.model,
          effort: bodyResult.data.effort ?? DEFAULT_CRITIC_OPTIONS.effort,
          diffOverride: bodyResult.data.diffOverride,
          timeoutMs: bodyResult.data.timeoutMs ?? DEFAULT_CRITIC_OPTIONS.timeoutMs,
          traceBus,
          threadId,
          branchId: thread.activeBranchId,
        });
        broadcast({
          type: "critic_completed",
          threadId,
          branchId: thread.activeBranchId,
          review,
        });
        return reply({ review });
      }

      const branchesMatch = /^\/api\/threads\/([^/]+)\/branches$/.exec(pathname);
      if (branchesMatch && request.method === "GET") {
        const threadId = decodeURIComponent(branchesMatch[1] ?? "");
        if (!store.getThread(threadId)) {
          return reply({ error: "thread_not_found" }, 404);
        }
        return reply({ branches: store.listBranches(threadId) });
      }

      const switchBranchMatch = /^\/api\/threads\/([^/]+)\/branches\/switch$/.exec(
        pathname,
      );
      if (switchBranchMatch && request.method === "POST") {
        const threadId = decodeURIComponent(switchBranchMatch[1] ?? "");
        const bodyResult = await parseJsonBody(request, SwitchBranchBodySchema);
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        try {
          const thread = store.switchBranch(threadId, bodyResult.data.branchId);
          return reply({ thread });
        } catch (error) {
          return reply(
            { error: error instanceof Error ? error.message : String(error) },
            404,
          );
        }
      }

      const exportMatch = /^\/api\/threads\/([^/]+)\/export$/.exec(pathname);
      if (exportMatch && request.method === "GET") {
        const threadId = decodeURIComponent(exportMatch[1] ?? "");
        if (!store.getThread(threadId)) {
          return reply({ error: "thread_not_found" }, 404);
        }
        const format = (requestUrl.searchParams.get("format") ?? "md").toLowerCase();
        const branchId = requestUrl.searchParams.get("branchId") ?? undefined;
        const responseHeaders = new Headers();
        applyCorsHeaders(responseHeaders, originHeader);
        if (format === "jsonl") {
          responseHeaders.set(
            "content-type",
            "application/x-ndjson; charset=utf-8",
          );
          return new Response(store.exportJsonl(threadId, branchId), {
            status: 200,
            headers: responseHeaders,
          });
        }
        responseHeaders.set("content-type", "text/markdown; charset=utf-8");
        return new Response(store.exportMarkdown(threadId, branchId), {
          status: 200,
          headers: responseHeaders,
        });
      }

      const nodesMatch = /^\/api\/threads\/([^/]+)\/nodes$/.exec(pathname);
      if (nodesMatch) {
        const threadId = decodeURIComponent(nodesMatch[1] ?? "");
        if (!store.getThread(threadId)) {
          return reply({ error: "thread_not_found" }, 404);
        }
        if (request.method === "GET") {
          const branchId = requestUrl.searchParams.get("branchId") ?? undefined;
          const allNodes = store.getBranchNodes(threadId, branchId);
          const rawLimit = requestUrl.searchParams.get("limit");
          const rawOffset = requestUrl.searchParams.get("offset");
          const offset =
            rawOffset !== null && Number.isFinite(Number(rawOffset)) && Number(rawOffset) >= 0
              ? Math.trunc(Number(rawOffset))
              : 0;
          const limit =
            rawLimit !== null && Number.isFinite(Number(rawLimit)) && Number(rawLimit) > 0
              ? Math.trunc(Number(rawLimit))
              : undefined;
          const sliced =
            limit !== undefined
              ? allNodes.slice(offset, offset + limit)
              : offset > 0
                ? allNodes.slice(offset)
                : allNodes;
          return reply({
            nodes: sliced,
            totalCount: allNodes.length,
          });
        }
        if (request.method === "POST") {
          const bodyResult = await parseJsonBody(request, AppendNodeBodySchema);
          if (!bodyResult.ok) {
            return reply({ error: bodyResult.error }, 400);
          }
          try {
            const node = store.appendNode({
              threadId,
              ...bodyResult.data,
            });
            return reply({ node }, 201);
          } catch (appendError) {
            return reply(
              {
                error:
                  appendError instanceof Error
                    ? appendError.message
                    : String(appendError),
              },
              400,
            );
          }
        }
      }

      const forkMatch = /^\/api\/threads\/([^/]+)\/fork$/.exec(pathname);
      if (forkMatch && request.method === "POST") {
        const threadId = decodeURIComponent(forkMatch[1] ?? "");
        const thread = store.getThread(threadId);
        if (!thread) {
          return reply({ error: "thread_not_found" }, 404);
        }
        const bodyResult = await parseJsonBody(request, ForkThreadBodySchema);
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        try {
          if (bodyResult.data.workspaceMode === "auto-worktree") {
            const sourceNodes = store.getBranchNodes(threadId, thread.activeBranchId);
            const forkIndex = sourceNodes.findIndex((node) => node.id === bodyResult.data.fromNodeId);
            if (forkIndex < 0) {
              return reply({ error: "source_node_not_found" }, 400);
            }
            const slicedNodes = sourceNodes.slice(0, forkIndex + 1);
            const forkedThreadId = `thread-${randomUUID()}`;
            const lease = workspaceManager.acquire({
              threadId: forkedThreadId,
              workingDirectory: thread.workingDirectory,
              requestedMode: "auto-worktree",
            });
            try {
              const forkedThread = store.createThread({
                id: forkedThreadId,
                title: `${thread.title} (fork)`,
                workingDirectory: lease.effectiveDirectory,
                workspaceMode: lease.mode,
                lastProfileId: bodyResult.data.targetProfileId ?? thread.lastProfileId,
                lastModel:
                  bodyResult.data.targetProfileId &&
                  bodyResult.data.targetProfileId !== thread.lastProfileId
                    ? null
                    : thread.lastModel,
                lastEffort: thread.lastEffort,
              });
              const nodeIdMap = new Map<string, string>();
              for (const sourceNode of slicedNodes) {
                const remappedParentId =
                  sourceNode.parentId === null
                    ? null
                    : (nodeIdMap.get(sourceNode.parentId) ?? null);
                const clonedNode = store.appendNode({
                  threadId: forkedThread.id,
                  branchId: forkedThread.activeBranchId,
                  parentId: remappedParentId,
                  kind: sourceNode.kind,
                  profileId: sourceNode.profileId,
                  model: sourceNode.model,
                  searchText: sourceNode.searchText,
                  payload: sourceNode.payload,
                });
                nodeIdMap.set(sourceNode.id, clonedNode.id);
              }
              const branches = store.listBranches(forkedThread.id);
              const mainBranch =
                branches.find((entry) => entry.id === forkedThread.activeBranchId) ?? branches[0];
              return reply(
                {
                  branch: mainBranch,
                  thread: store.getThread(forkedThread.id),
                  workspace: lease,
                },
                201,
              );
            } catch (cloneError) {
              workspaceManager.release(forkedThreadId);
              throw cloneError;
            }
          }
          if (bodyResult.data.targetProfileId) {
            const sourceNodes = store.getBranchNodes(threadId, thread.activeBranchId);
            const sourceNode =
              sourceNodes.find((node) => node.id === bodyResult.data.fromNodeId) ??
              sourceNodes[sourceNodes.length - 1];
            const bridged = forkThreadWithBridge({
              store,
              threadId,
              fromNodeId: bodyResult.data.fromNodeId,
              label: bodyResult.data.label,
              sourceBranchId: thread.activeBranchId,
              sourceProfileId:
                bodyResult.data.sourceProfileId ?? sourceNode?.profileId ?? "unknown",
              targetProfileId: bodyResult.data.targetProfileId,
              workingDirectory: thread.workingDirectory,
              goal: bodyResult.data.goal,
              includeGitDiff: bodyResult.data.includeGitDiff,
              switchToNewBranch: bodyResult.data.switchToNewBranch,
            });
            return reply(bridged, 201);
          }
          const branch = store.forkBranch({
            threadId,
            fromNodeId: bodyResult.data.fromNodeId,
            label: bodyResult.data.label,
          });
          return reply({ branch }, 201);
        } catch (forkError) {
          return reply(
            {
              error:
                forkError instanceof Error
                  ? forkError.message
                  : String(forkError),
            },
            400,
          );
        }
      }

      const turnsMatch = /^\/api\/threads\/([^/]+)\/turns$/.exec(pathname);
      if (turnsMatch && request.method === "POST") {
        const threadId = decodeURIComponent(turnsMatch[1] ?? "");
        const thread = store.getThread(threadId);
        if (!thread) {
          return reply({ error: "thread_not_found" }, 404);
        }
        const bodyResult = await parseJsonBody(request, StartTurnBodySchema);
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }

        const branchId = bodyResult.data.branchId ?? thread.activeBranchId;
        const turnScopeKey = `${threadId}:${branchId}`;
        if (activeTurns.has(turnScopeKey)) {
          return reply({ error: "turn_already_running" }, 409);
        }
        wakeupTimestampsByScope.delete(turnScopeKey);
        redirectCancelThreads.delete(threadId);
        activeTurns.add(turnScopeKey);

        let instance: RuntimeInstance;
        try {
          instance = await getOrCreateInstance(
            threadId,
            branchId,
            bodyResult.data.profileId,
            thread.workingDirectory,
          );
        } catch (error) {
          activeTurns.delete(turnScopeKey);
          return reply(
            {
              error: error instanceof Error ? error.message : String(error),
            },
            400,
          );
        }

        let existingBranchNodes = store.getBranchNodes(threadId, branchId);
        let reusedRetryUserNode: (typeof existingBranchNodes)[number] | undefined;
        if (bodyResult.data.retryFromUserNodeId) {
          try {
            const truncated = store.truncateBranchAfterNode(
              threadId,
              branchId,
              bodyResult.data.retryFromUserNodeId,
            );
            existingBranchNodes = truncated.nodes;
            reusedRetryUserNode = truncated.nodes.find(
              (node) => node.id === bodyResult.data.retryFromUserNodeId,
            );
            broadcast({
              type: "branch_truncated",
              threadId,
              branchId,
              nodes: truncated.nodes,
            });
          } catch (truncateError) {
            activeTurns.delete(turnScopeKey);
            return reply(
              {
                error:
                  truncateError instanceof Error
                    ? truncateError.message
                    : String(truncateError),
              },
              400,
            );
          }
        }

        const latestExistingNode = existingBranchNodes[existingBranchNodes.length - 1];
        let pendingBridgePacket: ContextBridgePacket | undefined;
        if (latestExistingNode?.kind === "handoff_checkpoint") {
          const parsedPacket = ContextBridgePacketSchema.safeParse(latestExistingNode.payload);
          if (parsedPacket.success) {
            pendingBridgePacket = parsedPacket.data;
          }
        } else if (existingBranchNodes.length > 0) {
          const lastProductiveNode = [...existingBranchNodes]
            .reverse()
            .find((node) => {
              if (!node.profileId || node.profileId.length === 0) {
                return false;
              }
              if (node.kind === "assistant_message") {
                return node.payload["status"] !== "error";
              }
              if (node.kind === "tool_result") {
                return node.payload["status"] === "ok";
              }
              return false;
            });
          if (
            lastProductiveNode &&
            lastProductiveNode.profileId &&
            lastProductiveNode.profileId !== bodyResult.data.profileId
          ) {
            const bridgePacket = buildContextBridgePacket({
              store,
              threadId,
              sourceBranchId: branchId,
              sourceNodeId: lastProductiveNode.id,
              sourceProfileId: lastProductiveNode.profileId,
              targetProfileId: bodyResult.data.profileId,
              workingDirectory: thread.workingDirectory,
              includeGitDiff: true,
            });
            const handoffNode = store.appendNode({
              threadId,
              branchId,
              kind: "handoff_checkpoint",
              profileId: bodyResult.data.profileId,
              searchText: bridgePacket.goal,
              payload: {
                ...(bridgePacket as unknown as Record<string, unknown>),
                automaticSwitch: true,
              },
            });
            pendingBridgePacket = bridgePacket;
            broadcast({
              type: "handoff_created",
              threadId,
              branchId,
              node: handoffNode,
            });
          }
        }

        let userNode;
        if (reusedRetryUserNode) {
          userNode = reusedRetryUserNode;
        } else {
          try {
            userNode = store.appendNode({
              threadId,
              branchId,
              kind: "user_message",
              profileId: bodyResult.data.profileId,
              model: bodyResult.data.model ?? null,
              ...(bodyResult.data.hiddenUserPrompt ? { searchText: "" } : {}),
              payload: bodyResult.data.hiddenUserPrompt
                ? { text: bodyResult.data.prompt, hidden: true }
                : { text: bodyResult.data.prompt },
            });
          } catch (appendError) {
            activeTurns.delete(turnScopeKey);
            return reply(
              {
                error:
                  appendError instanceof Error
                    ? appendError.message
                    : String(appendError),
              },
              400,
            );
          }
        }

        const updatedThreadModel = store.recordThreadModelSelection(threadId, {
          profileId: bodyResult.data.profileId,
          model: bodyResult.data.model ?? instance.profile.defaultModel ?? null,
          effort: bodyResult.data.reasoningEffort ?? null,
        });
        if (updatedThreadModel) {
          broadcast({ type: "thread_updated", thread: updatedThreadModel });
        }

        const waitForCompletion = requestUrl.searchParams.get("wait") === "true";
        const collectedEvents: ThreadEvent[] = [];
        let assistantText = "";
        let currentTextSegment = "";
        let hasStepsInTurn = false;
        let reasoningText = "";
        let finalStatus: "completed" | "cancelled" | "failed" = "completed";
        let finalUsage:
          | { inputTokens: number; outputTokens: number; cachedTokens: number }
          | undefined;
        let finalErrorMessage: string | undefined;
        let mutatedFilesInTurn = false;
        const touchedPathsInTurn = new Set<string>();
        let encounteredErrorInTurn = false;
        let firstErrorSummary = "";
        let emittedFileDiffInTurn = false;
        let activeTurnId: string | null = null;
        let lastAssistantNodeId: string | null = null;
        let lastAssistantPayload: Record<string, unknown> | null = null;
        const receiptCollector = new TurnReceiptCollector();
        const toolOutputs = new Map<string, { text: string; truncated: boolean }>();
        let receivedNativePromptSuggestion = false;
        const previousHadAttachments = /\[(?:image|attachment)\b|data:image\//i.test(
          bodyResult.data.prompt,
        );
        promptSuggestionCoordinator.cancel(threadId);
        broadcast({
          type: "prompt_suggestion_updated",
          threadId,
          branchId,
          turnId: null,
          suggestion: null,
        });
        const activeSubagents = new Map<
          string,
          { role: string; model?: string; effort?: string; startedAtMs: number; text: string }
        >();

        const flushNarrativeStep = (turnId: string): void => {
          const segment = currentTextSegment.trim();
          if (segment.length === 0) {
            return;
          }
          currentTextSegment = "";
          hasStepsInTurn = true;
          store.appendNode({
            threadId,
            branchId,
            kind: "system_note",
            profileId: bodyResult.data.profileId,
            model: bodyResult.data.model ?? null,
            searchText: segment.slice(0, 240),
            payload: {
              subtype: "assistant_step",
              turnId,
              text: segment,
            },
          });
        };

        const projectConfig = store.getProjectConfig(resolve(thread.workingDirectory));
        const latestCompactionNode = [...existingBranchNodes]
          .reverse()
          .find((node) => node.kind === "compaction_checkpoint");
        const compactionSummary =
          latestCompactionNode && typeof latestCompactionNode.payload["summary"] === "string"
            ? `[Compacted context checkpoint]\n${latestCompactionNode.payload["summary"]}`
            : "";
        const mentionedIds = extractSessionMentions(
          bodyResult.data.prompt,
          bodyResult.data.mentionedThreadIds,
        );
        const referencedSessionsBlock =
          mentionedIds.length > 0
            ? buildReferencedSessionsPromptBlock({
                store,
                currentThreadId: threadId,
                mentionedThreadIds: mentionedIds,
                getLiveStatus: getThreadLiveStatus,
                cliBridgeCommand: resolveCliBridgeCommand(),
                includeCliBridgeHint: instance.profile.driver !== "native-llm",
              })
            : "";
        activeCrossSessionMeta.set(turnScopeKey, {
          depth: 0,
          callChain: [threadId],
          mentionedThreadIds: new Set(mentionedIds),
        });
        const combinedUserSystemPrompt = [
          projectConfig?.instructions?.trim() ?? "",
          compactionSummary,
          referencedSessionsBlock,
          bodyResult.data.systemPromptAppend?.trim() ?? "",
        ]
          .filter((entry) => entry.length > 0)
          .join("\n\n");

        const effectiveMode =
          bodyResult.data.mode ??
          projectConfig?.defaultMode ??
          (currentSettings.defaultMode !== "auto" ? currentSettings.defaultMode : undefined);
        const turnStartedAt = performance.now();
        const preSnapshot = captureTurnSnapshot(thread.workingDirectory, threadId);
        const initialCheckpoint = store.createTurnCheckpoint({
          threadId,
          branchId,
          turnId: `pending-${userNode.id}`,
          userNodeId: userNode.id,
          preSnapshotRef: preSnapshot?.ref ?? null,
          promptText: bodyResult.data.prompt,
        });
        const historySourceNodes = reusedRetryUserNode
          ? existingBranchNodes.filter((entry) => entry.id !== reusedRetryUserNode.id)
          : existingBranchNodes;
        const initialHistory =
          !pendingBridgePacket && instance.profile.driver === "native-llm"
            ? buildInitialHistoryFromBranchNodes(historySourceNodes)
            : undefined;
        const recalledLearning = learningEngine.recallForTurn({
          projectKey: resolve(thread.workingDirectory),
          prompt: bodyResult.data.prompt,
        });
        const recalledEntryIds = recalledLearning.entries.map((entry) => entry.id);
        const builtSystemPromptAppend = buildTurnSystemPromptAppend({
          profileId: bodyResult.data.profileId,
          driver: instance.profile.driver,
          prompt: bodyResult.data.prompt,
          workingDirectory: thread.workingDirectory,
          model: bodyResult.data.model?.trim() || instance.profile.defaultModel,
          profile: instance.profile,
          userSystemPromptAppend: combinedUserSystemPrompt || undefined,
          learnedContext: recalledLearning.promptBlock || undefined,
          mode: bodyResult.data.mode,
          readRepoAgentsMd: Boolean(
            projectConfig?.readRepoAgentsMd || currentSettings.readRepoAgentsMd,
          ),
          experienceProfile: currentSettings.experienceProfile,
        });
        if (instance.profile.driver === "native-llm") {
          const stableHeaderEnd = builtSystemPromptAppend.indexOf("\nnote:");
          const stablePrefix =
            stableHeaderEnd > 0
              ? builtSystemPromptAppend.slice(0, stableHeaderEnd + 1)
              : builtSystemPromptAppend;
          cacheBoundaries.registerStablePrefix(stablePrefix);
        }
        const turnPromise = instance
          .startTurn(
            {
              threadId,
              branchId,
              prompt: bodyResult.data.prompt,
              model: bodyResult.data.model,
              reasoningEffort: bodyResult.data.reasoningEffort,
              mode: effectiveMode,
              initialHistory,
              systemPromptOverride: undefined,
              systemPromptAppend: builtSystemPromptAppend,
              additionalDirectories: (() => {
                const mergedDirectories = Array.from(
                  new Set([
                    ...(projectConfig?.additionalDirectories ?? []),
                    ...(bodyResult.data.additionalDirectories ?? []),
                  ]),
                );
                return mergedDirectories.length > 0 ? mergedDirectories : undefined;
              })(),
              timeoutMs: bodyResult.data.timeoutMs,
              vendorOptions: bodyResult.data.vendorOptions,
              workingDirectory: thread.workingDirectory,
              bridgePacket: pendingBridgePacket,
            },
            (event) => {
              collectedEvents.push(event);
              if (!activeTurnId && "turnId" in event && typeof event.turnId === "string") {
                activeTurnId = event.turnId;
              }
              if (event.type === "text_delta") {
                assistantText += event.delta;
                currentTextSegment += event.delta;
              } else if (event.type === "reasoning_delta") {
                reasoningText += event.delta;
              } else if (event.type === "tool_started") {
                flushNarrativeStep(event.turnId);
                hasStepsInTurn = true;
                receiptCollector.recordToolStarted(event.callId, event.toolName, event.arguments);
                if (isFileMutationTool(event.toolName)) {
                  mutatedFilesInTurn = true;
                  const pathArg =
                    typeof event.arguments?.["path"] === "string"
                      ? event.arguments["path"]
                      : typeof event.arguments?.["filePath"] === "string"
                        ? event.arguments["filePath"]
                        : "";
                  if (pathArg.trim().length > 0) {
                    touchedPathsInTurn.add(pathArg.trim());
                  }
                }
                store.appendNode({
                  threadId,
                  branchId,
                  kind: "tool_call",
                  profileId: bodyResult.data.profileId,
                  model: bodyResult.data.model ?? null,
                  searchText: event.toolName,
                  payload: {
                    turnId: event.turnId,
                    callId: event.callId,
                    toolName: event.toolName,
                    arguments: event.arguments,
                  },
                });
              } else if (event.type === "tool_output") {
                const previous = toolOutputs.get(event.callId) ?? { text: "", truncated: false };
                const combined = previous.text + event.chunk;
                if (combined.length > MAX_TOOL_OUTPUT_CHARS) {
                  toolOutputs.set(event.callId, {
                    text: combined.slice(-MAX_TOOL_OUTPUT_CHARS),
                    truncated: true,
                  });
                } else {
                  toolOutputs.set(event.callId, {
                    text: combined,
                    truncated: previous.truncated,
                  });
                }
              } else if (event.type === "tool_finished") {
                const buffered = toolOutputs.get(event.callId);
                toolOutputs.delete(event.callId);
                const resolvedOutput = event.output ?? buffered?.text;
                const resolvedTruncated = event.outputTruncated ?? buffered?.truncated ?? false;
                receiptCollector.recordToolFinished(
                  event.callId,
                  event.status === "ok" ? "ok" : "error",
                  event.exitCode,
                );
                if (event.status !== "ok") {
                  encounteredErrorInTurn = true;
                  if (!firstErrorSummary && event.summary.trim().length > 0) {
                    firstErrorSummary = event.summary.trim().slice(0, 120);
                  }
                }
                const resultPayload: Record<string, unknown> = {
                  turnId: event.turnId,
                  callId: event.callId,
                  status: event.status,
                  exitCode: event.exitCode,
                  summary: event.summary,
                };
                if (resolvedOutput && resolvedOutput.length > 0) {
                  resultPayload["output"] = resolvedOutput;
                }
                if (resolvedTruncated) {
                  resultPayload["outputTruncated"] = true;
                }
                if (event.sources && event.sources.length > 0) {
                  resultPayload["sources"] = event.sources;
                }
                store.appendNode({
                  threadId,
                  branchId,
                  kind: "tool_result",
                  profileId: bodyResult.data.profileId,
                  model: bodyResult.data.model ?? null,
                  searchText: event.summary,
                  payload: resultPayload,
                });
                if (event.widget) {
                  const widgetNode = store.appendNode({
                    threadId,
                    branchId,
                    kind: "system_note",
                    profileId: bodyResult.data.profileId,
                    model: bodyResult.data.model ?? null,
                    searchText: event.widget.title,
                    payload: {
                      subtype: "chat_widget",
                      turnId: event.turnId,
                      callId: event.callId,
                      widget: event.widget,
                    },
                  });
                  broadcast({
                    type: "node_appended",
                    threadId,
                    branchId,
                    node: widgetNode,
                  });
                }
                if (event.suggestedCapabilities && event.suggestedCapabilities.length > 0) {
                  const existingNodes = store.getBranchNodes(threadId, branchId);
                  const alreadySuggested = new Set<string>();
                  for (const existingNode of existingNodes) {
                    if (
                      existingNode.kind === "system_note" &&
                      existingNode.payload["subtype"] === "capability_suggestion" &&
                      Array.isArray(existingNode.payload["capabilities"])
                    ) {
                      for (const capabilityId of existingNode.payload["capabilities"]) {
                        if (typeof capabilityId === "string") {
                          alreadySuggested.add(capabilityId);
                        }
                      }
                    }
                  }
                  const freshCapabilities = Array.from(
                    new Set(event.suggestedCapabilities.filter((id) => !alreadySuggested.has(id))),
                  );
                  if (freshCapabilities.length > 0) {
                    const suggestionNode = store.appendNode({
                      threadId,
                      branchId,
                      kind: "system_note",
                      profileId: bodyResult.data.profileId,
                      model: bodyResult.data.model ?? null,
                      searchText: `capability suggestion ${freshCapabilities.join(" ")}`,
                      payload: {
                        subtype: "capability_suggestion",
                        turnId: event.turnId,
                        capabilities: freshCapabilities,
                        reason: event.summary,
                      },
                    });
                    broadcast({
                      type: "node_appended",
                      threadId,
                      branchId,
                      node: suggestionNode,
                    });
                  }
                }
              } else if (event.type === "context_compacted") {
                flushNarrativeStep(event.turnId);
                hasStepsInTurn = true;
                store.appendNode({
                  threadId,
                  branchId,
                  kind: "system_note",
                  profileId: bodyResult.data.profileId,
                  model: bodyResult.data.model ?? null,
                  searchText: "Context automatically compacted",
                  payload: {
                    subtype: "context_compacted",
                    turnId: event.turnId,
                    summary: event.summary ?? "Context automatically compacted",
                    tokensBefore: event.tokensBefore,
                    tokensAfter: event.tokensAfter,
                  },
                });
              } else if (event.type === "subagent_event") {
                if (event.status === "started") {
                  flushNarrativeStep(event.turnId);
                  hasStepsInTurn = true;
                  activeSubagents.set(event.subagentId, {
                    role: event.role,
                    model: event.model,
                    effort: event.effort,
                    startedAtMs: Date.now(),
                    text: "",
                  });
                } else if (event.status === "delta") {
                  const existing = activeSubagents.get(event.subagentId);
                  if (existing && event.textDelta) {
                    existing.text = (existing.text + event.textDelta).slice(-MAX_TOOL_OUTPUT_CHARS);
                  }
                } else {
                  const existing = activeSubagents.get(event.subagentId);
                  activeSubagents.delete(event.subagentId);
                  const finalText = event.finalText ?? existing?.text ?? "";
                  const durationMs =
                    event.durationMs ?? (existing ? Math.max(0, Date.now() - existing.startedAtMs) : 0);
                  store.appendNode({
                    threadId,
                    branchId,
                    kind: "system_note",
                    profileId: bodyResult.data.profileId,
                    model: event.model ?? existing?.model ?? bodyResult.data.model ?? null,
                    searchText: `${event.role} ${event.status}`,
                    payload: {
                      subtype: "subagent_run",
                      turnId: event.turnId,
                      subagentId: event.subagentId,
                      role: event.role,
                      model: event.model ?? existing?.model ?? null,
                      effort: event.effort ?? existing?.effort ?? null,
                      status: event.status,
                      text: finalText,
                      durationMs,
                    },
                  });
                }
              } else if (event.type === "file_diff") {
                mutatedFilesInTurn = true;
                emittedFileDiffInTurn = true;
                receiptCollector.recordFileDiff(event.filePath, event.additions, event.deletions);
                store.appendNode({
                  threadId,
                  branchId,
                  kind: "file_diff",
                  profileId: bodyResult.data.profileId,
                  model: bodyResult.data.model ?? null,
                  searchText: event.filePath,
                  payload: {
                    turnId: event.turnId,
                    filePath: event.filePath,
                    patch: event.patch,
                    additions: event.additions,
                    deletions: event.deletions,
                  },
                });
              } else if (event.type === "approval_requested") {
                pendingApprovals.set(event.request.approvalId, {
                  request: event.request,
                  instance,
                });
              } else if (event.type === "approval_resolved") {
                pendingApprovals.delete(event.decision.approvalId);
                store.appendNode({
                  threadId,
                  branchId,
                  kind: "approval",
                  profileId: bodyResult.data.profileId,
                  model: bodyResult.data.model ?? null,
                  searchText: event.decision.action,
                  payload: {
                    approvalId: event.decision.approvalId,
                    action: event.decision.action,
                    decidedBy: event.decision.decidedBy,
                    note: event.decision.note,
                  },
                });
              } else if (event.type === "prompt_suggestion") {
                receivedNativePromptSuggestion = true;
                const filtered = filterPromptSuggestion(event.suggestion, {
                  previousPrompt: bodyResult.data.prompt,
                  previousHadAttachments,
                });
                const record = filtered
                  ? { branchId, turnId: event.turnId, text: filtered }
                  : null;
                promptSuggestionCoordinator.set(threadId, record);
                broadcast({
                  type: "prompt_suggestion_updated",
                  threadId,
                  branchId,
                  turnId: event.turnId,
                  suggestion: filtered,
                });
              } else if (event.type === "turn_completed") {
                finalStatus = event.status;
                finalUsage = event.usage;
                finalErrorMessage = event.errorMessage;
              }
              broadcast(event);
            },
          )
          .then(async () => {
            traceBus.emit({
              kind: "driver_turn",
              threadId,
              branchId,
              durationMs: Number((performance.now() - turnStartedAt).toFixed(3)),
              outcome: finalStatus,
              detail: `${bodyResult.data.profileId}${bodyResult.data.model ? `/${bodyResult.data.model}` : ""}`,
              error: finalErrorMessage,
            });
            if (mutatedFilesInTurn && !emittedFileDiffInTurn) {
              try {
                const synthesized = collectLiveDiff(thread.workingDirectory);
                for (const diffFile of synthesized.files.slice(0, 12)) {
                  store.appendNode({
                    threadId,
                    branchId,
                    kind: "file_diff",
                    profileId: bodyResult.data.profileId,
                    model: bodyResult.data.model ?? null,
                    searchText: diffFile.filePath,
                    payload: {
                      filePath: diffFile.filePath,
                      patch: diffFile.patch,
                      additions: diffFile.additions,
                      deletions: diffFile.deletions,
                      synthesized: true,
                    },
                  });
                }
              } catch {
                // Non-fatal diff synthesis failure.
              }
            }
            if (assistantText.length > 0 || reasoningText.length > 0 || finalErrorMessage) {
              const turnDurationMs = Math.max(0, Math.round(performance.now() - turnStartedAt));
              const finalText = hasStepsInTurn ? currentTextSegment.trim() : assistantText;
              const payload: Record<string, unknown> = {
                text: finalText,
                status: finalStatus,
                durationMs: turnDurationMs,
              };
              if (hasStepsInTurn) {
                payload["fullText"] = assistantText;
              }
              if (reasoningText.length > 0) {
                payload["reasoning"] = reasoningText;
              }
              if (finalUsage) {
                payload["usage"] = finalUsage;
              }
              if (finalErrorMessage) {
                payload["errorMessage"] = finalErrorMessage;
              }
              const finalizedReceipt = receiptCollector.finalize();
              if (finalizedReceipt.totalActions > 0) {
                payload["receipt"] = finalizedReceipt;
              }
              const assistantNode = store.appendNode({
                threadId,
                branchId,
                kind: "assistant_message",
                profileId: bodyResult.data.profileId,
                model: bodyResult.data.model ?? null,
                searchText: assistantText,
                payload,
              });
              lastAssistantNodeId = assistantNode.id;
              lastAssistantPayload = payload;
              if (finalizedReceipt.totalActions > 0) {
                broadcast({
                  type: "turn_receipt",
                  threadId,
                  branchId,
                  nodeId: assistantNode.id,
                  receipt: finalizedReceipt,
                });
              }
            } else if (finalStatus === "cancelled") {
              const cancelReason = redirectCancelThreads.has(threadId)
                ? "redirect"
                : "user_stopped";
              redirectCancelThreads.delete(threadId);
              store.reconcileInterruptedTurns(cancelReason, threadId);
            }
            const postSnapshot = captureTurnSnapshot(thread.workingDirectory, threadId);
            store.completeTurnCheckpoint(initialCheckpoint.id, {
              assistantNodeId: lastAssistantNodeId,
              postSnapshotRef: postSnapshot?.ref ?? null,
            });
          })
          .finally(() => {
            instanceLastActiveAt.set(
              `${threadId}:${branchId}:${bodyResult.data.profileId}`,
              Date.now(),
            );
            activeTurns.delete(turnScopeKey);
            activeCrossSessionMeta.delete(turnScopeKey);
            clearPendingApprovalsForScope(threadId, branchId);
            drainPendingWakeups(threadId, branchId);
            if (
              !receivedNativePromptSuggestion &&
              typeof instance.samplePromptSuggestion === "function" &&
              canSuggestPrompt({
                enabled: currentSettings.promptSuggestionsEnabled,
                finalStatus,
                promptText: bodyResult.data.prompt,
                isHiddenPrompt: Boolean(bodyResult.data.hiddenUserPrompt),
              })
            ) {
              promptSuggestionCoordinator.run(
                threadId,
                branchId,
                activeTurnId ?? null,
                async (signal) => {
                  const raw = await instance.samplePromptSuggestion!({
                    instruction: PROMPT_SUGGESTION_INSTRUCTION,
                    signal,
                  });
                  if (!raw) {
                    return null;
                  }
                  return filterPromptSuggestion(raw, {
                    previousPrompt: bodyResult.data.prompt,
                    previousHadAttachments,
                  });
                },
                (record) => {
                  broadcast({
                    type: "prompt_suggestion_updated",
                    threadId,
                    branchId,
                    turnId: record?.turnId ?? activeTurnId ?? null,
                    suggestion: record?.text ?? null,
                  });
                },
              );
            }
            void runLifecycleHooks(
              thread.workingDirectory,
              "turn_end",
              { threadId, branchId, status: finalStatus, mutatedFilesInTurn },
              { dataDirectory, env: resolveEffectiveEnv() },
            ).catch(() => {});
            if (finalStatus === "completed") {
              completedTurnsSinceDream += 1;
              if (completedTurnsSinceDream >= 10) {
                completedTurnsSinceDream = 0;
                void Promise.resolve()
                  .then(() => learningEngine.runAutoDreamConsolidation())
                  .catch(() => {});
              }
            }
            if (
              finalStatus === "completed" &&
              currentSettings.autoCompactEnabled &&
              instance.profile.driver === "native-llm" &&
              !activeCompactions.has(threadId)
            ) {
              const contextWindow = 128_000;
              const currentNodes = store.getBranchNodes(threadId, branchId);
              const usedTokens = estimateNodesTokens(currentNodes);
              if (
                shouldTriggerBackgroundCompaction(
                  usedTokens,
                  contextWindow,
                  currentSettings.compactThresholdRatio,
                )
              ) {
                activeCompactions.add(threadId);
                void (async () => {
                  try {
                    const plan = planContextCompaction(currentNodes);
                    if (plan.shouldCompact) {
                      const readyProfiles = loadProviderSnapshot()
                        .statuses.filter((status) => status.ready)
                        .map((status) => status.profile);
                      const checkpoint = await runCompactionCheckpoint({
                        olderNodes: plan.olderNodes,
                        tokensBefore: plan.tokensBefore,
                        compactionModel: currentSettings.compactionModel,
                        readyProfiles,
                        env: resolveEffectiveEnv(),
                        fallbackProfileId: bodyResult.data.profileId,
                        activeProfileId: bodyResult.data.profileId,
                        activeModel: bodyResult.data.model ?? instance.profile.defaultModel,
                        systemPrompt: buildImmutableTier0Prompt(),
                      });
                      const compactedNode = store.appendNode({
                        threadId,
                        branchId,
                        kind: "compaction_checkpoint",
                        profileId: bodyResult.data.profileId,
                        model: checkpoint.modelUsed ?? null,
                        searchText: checkpoint.goal,
                        payload: {
                          ...(checkpoint as unknown as Record<string, unknown>),
                          background: true,
                        },
                      });
                      broadcast({
                        type: "context_compacted",
                        threadId,
                        branchId,
                        nodeId: compactedNode.id,
                        summary: checkpoint.summary,
                        tokensBefore: checkpoint.tokensBefore,
                        tokensAfter: checkpoint.tokensAfter,
                      });
                    }
                  } finally {
                    activeCompactions.delete(threadId);
                  }
                })();
              }
            }
            if (
              finalStatus === "completed" &&
              mutatedFilesInTurn &&
              currentSettings.autoVerifyAfterEdit
            ) {
              void (async () => {
                try {
                  const verifyReport = await runVerifyGate({
                    workingDirectory: thread.workingDirectory,
                    traceBus,
                    threadId,
                    branchId,
                    autoDetect: true,
                  });
                  if (verifyReport.results.length > 0) {
                    const passedCount = verifyReport.results.filter((entry) => entry.passed).length;
                    receiptCollector.recordVerifyGate(
                      verifyReport.passed,
                      passedCount,
                      verifyReport.results.length,
                    );
                    if (lastAssistantNodeId && lastAssistantPayload) {
                      const updatedReceipt = receiptCollector.finalize();
                      store.updateNodePayload?.(lastAssistantNodeId, {
                        ...lastAssistantPayload,
                        receipt: updatedReceipt,
                      });
                      broadcast({
                        type: "turn_receipt",
                        threadId,
                        branchId,
                        nodeId: lastAssistantNodeId,
                        receipt: updatedReceipt,
                      });
                    }
                    store.appendNode({
                      threadId,
                      branchId,
                      kind: "system_note",
                      profileId: null,
                      model: null,
                      searchText: verifyReport.passed ? "checks passed" : "checks failed",
                      payload: {
                        subtype: "verify_report",
                        turnId: activeTurnId,
                        report: verifyReport,
                      },
                    });
                    broadcast({
                      type: "verify_completed",
                      threadId,
                      branchId,
                      report: verifyReport,
                    });
                    const tamperedTests = detectTamperedTestFiles(Array.from(touchedPathsInTurn));
                    const cleanPass = verifyReport.passed && tamperedTests.length === 0;
                    if (recalledEntryIds.length > 0) {
                      learningEngine.recordOutcomeFeedback(
                        recalledEntryIds,
                        cleanPass,
                        cleanPass
                          ? "Verified turn checks passed"
                          : tamperedTests.length > 0
                            ? "Test tampering detected"
                            : "Verified turn checks failed",
                      );
                    }
                    if (cleanPass && encounteredErrorInTurn && firstErrorSummary) {
                      learningEngine.recordVerifiedLesson({
                        projectKey: resolve(thread.workingDirectory),
                        threadId,
                        kind: "episode",
                        failureSignature: firstErrorSummary.toLowerCase().slice(0, 80),
                        title: `Resolved: ${firstErrorSummary}`,
                        content: `Turn resolved '${firstErrorSummary}' and passed ${passedCount}/${verifyReport.results.length} automated checks.`,
                        provenance: "verified_run",
                        verifyPassed: true,
                        tamperedTests: false,
                      });
                    }
                  }
                } catch (verifyError) {
                  traceBus.emit({
                    kind: "daemon_error",
                    threadId,
                    branchId,
                    outcome: "error",
                    error: verifyError instanceof Error ? verifyError.message : String(verifyError),
                  });
                }
              })();
            }
          });

        if (waitForCompletion) {
          try {
            await turnPromise;
            return reply({
              ok: true,
              userNodeId: userNode.id,
              assistantText,
              status: finalStatus,
              usage: finalUsage,
              eventsCount: collectedEvents.length,
            });
          } catch (turnError) {
            return reply(
              {
                error:
                  turnError instanceof Error
                    ? turnError.message
                    : String(turnError),
              },
              500,
            );
          }
        }

        void turnPromise.catch((turnError) => {
          const message =
            turnError instanceof Error ? turnError.message : String(turnError);
          traceBus.emit({
            kind: "daemon_error",
            threadId,
            branchId,
            durationMs: Number((performance.now() - turnStartedAt).toFixed(3)),
            outcome: "error",
            error: message,
          });
          broadcast({
            type: "daemon_error",
            threadId,
            message,
          });
        });

        return reply(
          {
            ok: true,
            status: "started",
            userNodeId: userNode.id,
          },
          202,
        );
      }

      const gitStatusMatch = /^\/api\/threads\/([^/]+)\/git\/status$/.exec(pathname);
      if (gitStatusMatch && request.method === "GET") {
        const threadId = decodeURIComponent(gitStatusMatch[1] ?? "");
        const thread = store.getThread(threadId);
        if (!thread) {
          return reply({ error: "thread_not_found" }, 404);
        }
        const status = getGitShipStatus(thread.workingDirectory);
        const suggestedMessage = status.isGitRepo
          ? suggestCommitMessage(thread.workingDirectory)
          : "";
        return reply({ ...status, suggestedMessage });
      }

      const revertHunkMatch = /^\/api\/threads\/([^/]+)\/diff\/revert-hunk$/.exec(pathname);
      if (revertHunkMatch && request.method === "POST") {
        const threadId = decodeURIComponent(revertHunkMatch[1] ?? "");
        const thread = store.getThread(threadId);
        if (!thread) {
          return reply({ error: "thread_not_found" }, 404);
        }
        const bodyResult = await parseJsonBody(request, RevertDiffHunkBodySchema);
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        const outcome = revertDiffHunk(
          thread.workingDirectory,
          bodyResult.data.filePath,
          bodyResult.data.hunkPatch,
        );
        if (!outcome.reverted) {
          return reply({ error: outcome.message }, 400);
        }
        invalidateLiveDiffCache(thread.workingDirectory);
        broadcast({ type: "workspace_updated", threadId, action: "hunk_reverted" });
        return reply({ ok: true, message: outcome.message });
      }

      const gitCommitMatch = /^\/api\/threads\/([^/]+)\/git\/commit$/.exec(pathname);
      if (gitCommitMatch && request.method === "POST") {
        const threadId = decodeURIComponent(gitCommitMatch[1] ?? "");
        const thread = store.getThread(threadId);
        if (!thread) {
          return reply({ error: "thread_not_found" }, 404);
        }
        const bodyResult = await parseJsonBody(request, GitCommitBodySchema);
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        try {
          const result = commitWorkspaceChanges(thread.workingDirectory, bodyResult.data);
          invalidateLiveDiffCache(thread.workingDirectory);
          broadcast({ type: "workspace_updated", threadId, action: "committed" });
          return reply(result);
        } catch (commitError) {
          return reply(
            { error: commitError instanceof Error ? commitError.message : String(commitError) },
            400,
          );
        }
      }

      const gitPrMatch = /^\/api\/threads\/([^/]+)\/git\/pr$/.exec(pathname);
      if (gitPrMatch && request.method === "POST") {
        const threadId = decodeURIComponent(gitPrMatch[1] ?? "");
        const thread = store.getThread(threadId);
        if (!thread) {
          return reply({ error: "thread_not_found" }, 404);
        }
        const bodyResult = await parseJsonBody(request, GitPrBodySchema);
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        const result = pushAndCreatePullRequest(thread.workingDirectory, bodyResult.data);
        if (!result.pushed) {
          return reply({ error: result.error ?? "Push failed", ...result }, 400);
        }
        invalidateLiveDiffCache(thread.workingDirectory);
        broadcast({ type: "workspace_updated", threadId, action: "pushed" });
        return reply(result);
      }

      const timeTravelUndoMatch = /^\/api\/threads\/([^/]+)\/time-travel\/undo$/.exec(pathname);
      if (timeTravelUndoMatch && request.method === "POST") {
        const threadId = decodeURIComponent(timeTravelUndoMatch[1] ?? "");
        const thread = store.getThread(threadId);
        if (!thread) {
          return reply({ error: "thread_not_found" }, 404);
        }
        const bodyResult = await parseJsonBody(request, TimeTravelUndoBodySchema);
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        const undone = store.undoLatestTurnCheckpoint(
          threadId,
          thread.activeBranchId,
          bodyResult.data.targetUserNodeId,
        );
        if (!undone) {
          return reply({ error: "nothing_to_undo" }, 404);
        }
        let filesRestored = false;
        if (undone.checkpoint.preSnapshotRef) {
          const restoreResult = restoreTurnSnapshot(
            thread.workingDirectory,
            undone.checkpoint.preSnapshotRef,
          );
          filesRestored = restoreResult.restored;
        }
        const nodes = store.getBranchNodes(threadId, thread.activeBranchId);
        broadcast({
          type: "branch_truncated",
          threadId,
          branchId: thread.activeBranchId,
          nodes,
        });
        invalidateLiveDiffCache(thread.workingDirectory);
        broadcast({ type: "workspace_updated", threadId, action: "time_travel_undo" });
        return reply({
          ok: true,
          checkpointId: undone.checkpoint.id,
          promptText: undone.checkpoint.promptText,
          undoneCount: undone.undoneCount,
          filesRestored,
          nodes,
        });
      }

      const timeTravelRedoMatch = /^\/api\/threads\/([^/]+)\/time-travel\/redo$/.exec(pathname);
      if (timeTravelRedoMatch && request.method === "POST") {
        const threadId = decodeURIComponent(timeTravelRedoMatch[1] ?? "");
        const thread = store.getThread(threadId);
        if (!thread) {
          return reply({ error: "thread_not_found" }, 404);
        }
        const redone = store.redoLatestTurnCheckpoint(threadId, thread.activeBranchId);
        if (!redone) {
          return reply({ error: "nothing_to_redo" }, 404);
        }
        let filesRestored = false;
        if (redone.checkpoint.postSnapshotRef) {
          const restoreResult = restoreTurnSnapshot(
            thread.workingDirectory,
            redone.checkpoint.postSnapshotRef,
          );
          filesRestored = restoreResult.restored;
        }
        const nodes = store.getBranchNodes(threadId, thread.activeBranchId);
        broadcast({
          type: "branch_truncated",
          threadId,
          branchId: thread.activeBranchId,
          nodes,
        });
        invalidateLiveDiffCache(thread.workingDirectory);
        broadcast({ type: "workspace_updated", threadId, action: "time_travel_redo" });
        return reply({
          ok: true,
          checkpointId: redone.checkpoint.id,
          restoredCount: redone.restoredCount,
          filesRestored,
          nodes,
        });
      }

      const compactMatch = /^\/api\/threads\/([^/]+)\/compact$/.exec(pathname);
      if (compactMatch && request.method === "POST") {
        const threadId = decodeURIComponent(compactMatch[1] ?? "");
        const thread = store.getThread(threadId);
        if (!thread) {
          return reply({ error: "thread_not_found" }, 404);
        }
        const bodyResult = await parseJsonBody(request, CompactThreadBodySchema);
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        const branchId = thread.activeBranchId;
        const currentNodes = store.getBranchNodes(threadId, branchId);
        const providerSnapshot = loadProviderSnapshot();
        const latestNodeWithProfile = [...currentNodes]
          .reverse()
          .find((entry) => Boolean(entry.profileId));
        const activeProfileId =
          bodyResult.data.profileId ??
          latestNodeWithProfile?.profileId ??
          currentSettings.defaultProfileId ??
          null;
        const activeProfile = activeProfileId
          ? providerSnapshot.statuses.find((status) => status.profile.id === activeProfileId)?.profile ?? null
          : null;
        const latestNodeWithModel = [...currentNodes]
          .reverse()
          .find((entry) => Boolean(entry.model));
        const activeModel =
          bodyResult.data.model ??
          latestNodeWithModel?.model ??
          activeProfile?.defaultModel ??
          null;

        if (activeProfile && activeProfile.driver !== "native-llm") {
          let activeInstance = activeInstances.get(`${threadId}:${activeProfile.id}`);
          if (!activeInstance) {
            for (const [instanceKey, candidate] of activeInstances) {
              if (
                instanceKey.startsWith(`${threadId}:`) &&
                candidate.profile.id === activeProfile.id
              ) {
                activeInstance = candidate;
                break;
              }
            }
          }
          if (activeInstance?.compactThread && activeInstance.vendorSessionId) {
            const nativeResult = await activeInstance.compactThread();
            if (nativeResult.compacted) {
              const summary = nativeResult.summary ?? "Context compacted natively";
              const node = store.appendNode({
                threadId,
                branchId,
                kind: "compaction_checkpoint",
                profileId: activeProfile.id,
                model: activeModel ?? activeProfile.defaultModel ?? null,
                searchText: summary,
                payload: {
                  summary,
                  delegated: true,
                  driver: activeProfile.driver,
                  createdAt: new Date().toISOString(),
                },
              });
              broadcast({
                type: "context_compacted",
                threadId,
                branchId,
                nodeId: node.id,
                summary,
                tokensBefore: 0,
                tokensAfter: 0,
              });
              return reply({
                ok: true,
                compacted: true,
                delegated: true,
                node,
              });
            }
          }
          return reply({
            ok: true,
            compacted: false,
            delegated: true,
            reason: `Compaction is managed natively by ${formatProviderDisplayName(activeProfile)}.`,
          });
        }

        const plan = planContextCompaction(currentNodes, {
          keepRecentTokens: bodyResult.data.keepRecentTokens,
          minOlderNodes: 2,
        });
        if (!plan.shouldCompact) {
          return reply({ ok: true, compacted: false, reason: "Nothing to compact yet." });
        }
        const readyProfiles = providerSnapshot.statuses
          .filter((status) => status.ready)
          .map((status) => status.profile);
        const checkpoint = await runCompactionCheckpoint({
          olderNodes: plan.olderNodes,
          tokensBefore: plan.tokensBefore,
          compactionModel: currentSettings.compactionModel,
          readyProfiles,
          env: resolveEffectiveEnv(),
          fallbackProfileId: activeProfile?.id ?? currentSettings.defaultProfileId,
          activeProfileId,
          activeModel,
          systemPrompt: buildImmutableTier0Prompt(),
        });
        const node = store.appendNode({
          threadId,
          branchId,
          kind: "compaction_checkpoint",
          profileId: activeProfile?.id ?? currentSettings.defaultProfileId,
          model: checkpoint.modelUsed ?? null,
          searchText: checkpoint.goal,
          payload: checkpoint as unknown as Record<string, unknown>,
        });
        broadcast({
          type: "context_compacted",
          threadId,
          branchId,
          nodeId: node.id,
          summary: checkpoint.summary,
          tokensBefore: checkpoint.tokensBefore,
          tokensAfter: checkpoint.tokensAfter,
        });
        return reply({
          ok: true,
          compacted: true,
          node,
          checkpoint,
        });
      }

      const listQuestionsMatch = /^\/api\/threads\/([^/]+)\/questions$/.exec(pathname);
      if (listQuestionsMatch && request.method === "GET") {
        const threadId = decodeURIComponent(listQuestionsMatch[1] ?? "");
        const branchId = requestUrl.searchParams.get("branchId")?.trim() || null;
        const questions = Array.from(pendingQuestions.values())
          .map((entry) => entry.request)
          .filter(
            (entry) =>
              entry.threadId === threadId &&
              (!branchId || (entry.branchId || "main") === branchId),
          );
        return reply({ questions });
      }

      const answerQuestionMatch = /^\/api\/threads\/([^/]+)\/questions\/([^/]+)\/answer$/.exec(pathname);
      if (answerQuestionMatch && request.method === "POST") {
        const threadId = decodeURIComponent(answerQuestionMatch[1] ?? "");
        const questionId = decodeURIComponent(answerQuestionMatch[2] ?? "");
        const pending = pendingQuestions.get(questionId);
        if (!pending || pending.request.threadId !== threadId) {
          return reply({ error: "question_not_found" }, 404);
        }
        const bodyResult = await parseJsonBody(request, AnswerQuestionBodySchema);
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        const trimmedAnswer = bodyResult.data.answer.trim();
        const submissionNote = store.appendNode({
          threadId: pending.request.threadId,
          branchId: pending.request.branchId,
          kind: "system_note",
          profileId: null,
          model: null,
          searchText: trimmedAnswer || "Skipped question",
          payload: {
            subtype: "asking_submission",
            questionId: pending.request.questionId,
            questions: pending.request.questions,
            answer: bodyResult.data.answer,
            status: trimmedAnswer.length > 0 ? "submitted" : "skipped",
            submittedAt: new Date().toISOString(),
          },
        });
        broadcast({
          type: "node_appended",
          threadId: pending.request.threadId,
          branchId: pending.request.branchId,
          node: submissionNote,
        });
        pending.resolve(bodyResult.data.answer);
        return reply({ ok: true, questionId });
      }

      const launchGoalRun = (params: {
        threadId: string;
        branchId: string;
        workingDirectory: string;
        chosenProfile: RuntimeProfile;
        goalRunId: string;
        goalCreatedAt: string;
        goalText: string;
        maxRounds: number;
        maxDurationMinutes: number | null;
        maxBudgetUsd: number | null;
        useReplayFork: boolean;
        model?: string;
        reasoningEffort?: ReasoningEffort;
        allowTestEdits?: boolean;
        startRound?: number;
        initialSpentUsd?: number;
        initialRounds?: VerifiedGoalRoundRecord[];
      }) => {
        const {
          threadId,
          branchId,
          workingDirectory,
          chosenProfile,
          goalRunId,
          goalCreatedAt,
          goalText,
          maxRounds,
          maxDurationMinutes,
          maxBudgetUsd,
          useReplayFork,
          model,
          reasoningEffort,
          allowTestEdits,
          startRound = 1,
          initialSpentUsd = 0,
          initialRounds = [],
        } = params;
        const abortController = new AbortController();
        activeGoalControllers.set(threadId, abortController);
        pausedGoalThreads.delete(threadId);

        const persistLedger = (ledgerPayload: Record<string, unknown>) => {
          store.upsertGoalRun({
            id: goalRunId,
            threadId,
            branchId,
            goal: goalText,
            status: String(ledgerPayload["status"] ?? "running"),
            maxRounds,
            maxDurationMinutes,
            maxBudgetUsd,
            spentUsd: typeof ledgerPayload["spentUsd"] === "number" ? ledgerPayload["spentUsd"] : initialSpentUsd,
            ledgerJson: JSON.stringify(ledgerPayload),
            createdAt: goalCreatedAt,
            updatedAt: new Date().toISOString(),
          });
          const node = store.appendNode({
            threadId,
            branchId,
            kind: "goal_ledger",
            profileId: chosenProfile.id,
            model: model ?? chosenProfile.defaultModel ?? null,
            searchText: `${goalText} ${String(ledgerPayload["status"] ?? "")}`,
            payload: ledgerPayload,
          });
          broadcast({
            type: "goal_round_updated",
            threadId,
            branchId,
            nodeId: node.id,
            ledger: ledgerPayload,
          });
        };

        persistLedger({
          goal: goalText,
          status: "running",
          maxRounds,
          maxDurationMinutes,
          maxBudgetUsd,
          spentUsd: initialSpentUsd,
          replayFork: useReplayFork,
          roundsRun: initialRounds.length,
          rollbackCount: initialRounds.filter((entry) => entry.rolledBack).length,
          tamperedTestFiles: [],
          siblingGaps: [],
          rounds: initialRounds,
          reason:
            startRound > 1
              ? `Resuming verified goal loop from round ${startRound}.`
              : useReplayFork
                ? "Running 2 parallel replay-fork branches."
                : "Starting verified goal loop.",
          updatedAt: new Date().toISOString(),
        });

        const executeGoalLoop = async (targetDir: string, pdrHints: string[] = []) => {
          const runWorkerTurn = async (
            promptText: string,
            workerModel?: string,
            options?: { readOnly?: boolean; focus?: boolean },
          ) => {
            const resolvedWorkerModel = workerModel ?? model ?? chosenProfile.defaultModel;
            const instance = await driverRegistry.createInstance(chosenProfile, {
              workingDirectory: targetDir,
            });
            const editedFiles = new Set<string>();
            let summary = "";
            let editSeq = 0;
            let turnUsage: TokenUsage | undefined;
            const onGoalAbort = () => {
              void instance.cancel().catch(() => {});
            };
            abortController.signal.addEventListener("abort", onGoalAbort, { once: true });
            try {
              if (abortController.signal.aborted) {
                return {
                  summary: "Cancelled by user.",
                  editedFiles: [],
                  hadEdits: false,
                  lastEditSeq: 0,
                  abortedContradiction: true,
                  contradictionReason: "Cancelled by user.",
                };
              }
              await instance.startTurn(
                {
                  threadId,
                  branchId,
                  prompt: promptText,
                  workingDirectory: targetDir,
                  model: resolvedWorkerModel,
                  reasoningEffort,
                  readOnly: options?.readOnly,
                  focus: options?.focus,
                  mode: options?.readOnly ? "ask" : "auto",
                },
                (event) => {
                  if (event.type === "text_delta") {
                    summary += event.delta;
                  } else if (event.type === "file_diff") {
                    editedFiles.add(event.filePath);
                    editSeq += 1;
                  } else if (event.type === "turn_completed" && event.usage) {
                    turnUsage = event.usage;
                  }
                  broadcast(event);
                },
              );
            } finally {
              abortController.signal.removeEventListener("abort", onGoalAbort);
              await instance.dispose().catch(() => {});
            }
            let estimatedCostUsd = 0;
            let tokensUsed = 0;
            if (turnUsage) {
              tokensUsed = turnUsage.inputTokens + turnUsage.outputTokens;
              const estimate = estimateTokenCostUsd({
                model: resolvedWorkerModel,
                driver: chosenProfile.driver,
                profileId: chosenProfile.id,
                inputTokens: turnUsage.inputTokens,
                outputTokens: turnUsage.outputTokens,
                cachedTokens: turnUsage.cachedTokens,
              });
              estimatedCostUsd = estimate.costUsd ?? 0;
            }
            return {
              summary: summary.trim().slice(0, 1200) || "Completed worker round.",
              editedFiles: Array.from(editedFiles),
              hadEdits: editedFiles.size > 0,
              lastEditSeq: editSeq,
              tokensUsed,
              estimatedCostUsd,
            };
          };

          const snapshots = new Map<string, string>();
          return await runVerifiedGoal({
            goal: goalText,
            workingDirectory: targetDir,
            maxRounds,
            maxDurationMinutes: maxDurationMinutes ?? undefined,
            maxBudgetUsd: maxBudgetUsd ?? undefined,
            startRound,
            initialSpentUsd,
            initialRounds,
            shouldPause: () => pausedGoalThreads.has(threadId),
            onRoundComplete: (state) => {
              persistLedger({
                goal: goalText,
                status: state.status,
                maxRounds,
                maxDurationMinutes,
                maxBudgetUsd,
                spentUsd: state.spentUsd,
                replayFork: useReplayFork,
                roundsRun: state.rounds.length,
                rollbackCount: state.rounds.filter((entry) => entry.rolledBack).length,
                tamperedTestFiles: [],
                siblingGaps: [],
                rounds: state.rounds,
                reason: `Round ${state.round}/${maxRounds} (${state.status}).`,
                updatedAt: new Date().toISOString(),
              });
            },
            allowTestEdits,
            pdrHints,
            runWorker: async (workerInput) => {
              if (abortController.signal.aborted) {
                return {
                  summary: "Cancelled by user.",
                  editedFiles: [],
                  hadEdits: false,
                  abortedContradiction: true,
                  contradictionReason: "Cancelled by user.",
                };
              }
              const parts = [
                `[Verified Goal Round ${workerInput.round}/${maxRounds}]`,
                `Goal: ${workerInput.goal}`,
              ];
              if (workerInput.lastErrorSummary) {
                parts.push(`Previous failure summary: ${workerInput.lastErrorSummary}`);
              }
              if (workerInput.rawVerifyOutput) {
                parts.push(`Raw verify output:\n${workerInput.rawVerifyOutput.slice(0, 6000)}`);
              }
              if (workerInput.pdrHints && workerInput.pdrHints.length > 0) {
                parts.push(`Prior branch hints:\n${workerInput.pdrHints.join("\n")}`);
              }
              return await runWorkerTurn(parts.join("\n\n"));
            },
            runVerify: async (dir) => {
              if (abortController.signal.aborted) {
                return {
                  passed: false,
                  exitCode: 130,
                  passedCount: 0,
                  failedCount: 0,
                  output: "Cancelled by user.",
                };
              }
              const gateHook = await runLifecycleHooks(
                dir,
                "goal_gate",
                { goal: goalText, threadId },
                { dataDirectory, env: resolveEffectiveEnv() },
              );
              if (!gateHook.allowed) {
                return {
                  passed: false,
                  exitCode: 1,
                  passedCount: 0,
                  failedCount: 1,
                  output: gateHook.denyMessage ?? "Blocked by goal_gate hook.",
                };
              }
              const report = await runVerifyGate({
                workingDirectory: dir,
                traceBus,
                threadId,
                branchId,
                autoDetect: true,
              });
              const passedCount = report.results.filter((entry) => entry.passed).length;
              const failedCount = report.results.length - passedCount;
              const output = report.results
                .map((entry) => `${entry.name}: ${entry.passed ? "PASS" : "FAIL"}\n${entry.outputTail}`)
                .join("\n---\n");
              return {
                passed: report.passed,
                exitCode: report.passed ? 0 : 1,
                passedCount,
                failedCount,
                output,
              };
            },
            getChangedFiles: async (dir) => {
              try {
                return collectLiveDiff(dir).files.map((entry) => entry.filePath);
              } catch {
                return [];
              }
            },
            getGitDiff: async (dir) => {
              try {
                return collectLiveDiff(dir)
                  .files.map((entry) => entry.patch)
                  .join("\n")
                  .slice(0, 24_000);
              } catch {
                return "";
              }
            },
            captureSnapshot: async (dir) => {
              const snap = captureTurnSnapshot(dir, threadId);
              if (snap) {
                snapshots.set(snap.ref, snap.ref);
                return snap.ref;
              }
              return `snap-${randomUUID().slice(0, 8)}`;
            },
            rollbackSnapshot: async (dir, snapshotId) => {
              if (snapshotId.startsWith("git-tree:")) {
                restoreTurnSnapshot(dir, snapshotId);
              }
            },
            runSkeptic: async (skepticInput) => {
              if (abortController.signal.aborted) {
                return parseSkepticJson('{"verdict":"APPROVE","siblingGaps":[],"styleNotes":["Cancelled"]}');
              }
              const skepticText = await runWorkerTurn(
                `Act as a strict code skeptic. Return JSON ONLY: {"verdict":"APPROVE"|"REJECT","brokenInvariant":"...","counterexample":"...","siblingGaps":[],"styleNotes":[]}.\nGoal: ${skepticInput.goal}\nChanged files: ${skepticInput.changedFiles.join(", ")}\nDiff:\n${skepticInput.gitDiff.slice(0, 8000)}\nVerify:\n${skepticInput.verifyOutput.slice(0, 3000)}`,
                undefined,
                { readOnly: true, focus: true },
              );
              return parseSkepticJson(skepticText.summary);
            },
          });
        };

        const goalPromise = (async () => {
          let finalStatus = "failed";
          let finalRoundsRun = initialRounds.length;
          let finalSpentUsd = initialSpentUsd;
          let finalReason = "";
          try {
            let finalResult;
            if (useReplayFork && startRound === 1 && detectGitRepoRoot(workingDirectory)) {
              const forkOutcome = await runReplayFork({
                candidateCount: 2,
                createWorkspace: async (branchIndex) => {
                  const forkLease = workspaceManager.acquire({
                    threadId: `${threadId}-goal-b${branchIndex}`,
                    workingDirectory,
                    requestedMode: "auto-worktree",
                  });
                  return forkLease.effectiveDirectory;
                },
                runBranch: async ({ workingDirectory: branchDir, pdrHints }) => {
                  const goalResult = await executeGoalLoop(branchDir, pdrHints);
                  const diffBytes = collectLiveDiff(branchDir).files.reduce(
                    (sum, entry) => sum + entry.patch.length,
                    0,
                  );
                  return { goalResult, diffBytes };
                },
                cleanupWorkspace: async (branchDir, isWinner) => {
                  const matchEntry = Array.from({ length: 2 }, (_, index) => `${threadId}-goal-b${index + 1}`).find(
                    (id) => workspaceManager.getLease(id)?.effectiveDirectory === branchDir,
                  );
                  if (!matchEntry) {
                    return;
                  }
                  if (isWinner) {
                    try {
                      workspaceManager.mergeWorktree(matchEntry);
                    } catch {
                      // Keep winner worktree available if merge conflicts occur.
                    }
                  } else {
                    workspaceManager.release(matchEntry);
                  }
                },
              });
              if (forkOutcome.winner) {
                const winnerLeaseId = `${threadId}-goal-b${forkOutcome.winner.branchIndex}`;
                workspaceManager.release(winnerLeaseId);
              }
              finalResult = forkOutcome.winner?.goalResult ?? (await executeGoalLoop(workingDirectory));
            } else {
              finalResult = await executeGoalLoop(workingDirectory);
            }
            finalStatus = finalResult.status;
            finalRoundsRun = finalResult.roundsRun;
            finalSpentUsd = finalResult.spentUsd ?? initialSpentUsd;
            finalReason = finalResult.reason;
            persistLedger({
              goal: goalText,
              maxRounds,
              maxDurationMinutes,
              maxBudgetUsd,
              spentUsd: finalSpentUsd,
              replayFork: useReplayFork,
              ...finalResult,
              updatedAt: new Date().toISOString(),
            });
            if (
              finalResult.status === "verified" &&
              (finalResult.tamperedTestFiles?.length ?? 0) === 0 &&
              finalResult.roundsRun >= 2
            ) {
              learningEngine.recordVerifiedLesson({
                projectKey: resolve(workingDirectory),
                threadId,
                kind: "episode",
                failureSignature: `goal:${goalText.toLowerCase().slice(0, 64)}`,
                title: `Goal verified: ${goalText.slice(0, 80)}`,
                content: `Verified goal passed in ${finalResult.roundsRun} rounds: ${finalResult.reason.slice(0, 300)}`,
                provenance: "verified_run",
                verifyPassed: true,
                tamperedTests: false,
              });
            }
          } catch (goalError) {
            finalReason = goalError instanceof Error ? goalError.message : String(goalError);
            persistLedger({
              goal: goalText,
              status: "failed",
              maxRounds,
              maxDurationMinutes,
              maxBudgetUsd,
              spentUsd: finalSpentUsd,
              replayFork: useReplayFork,
              roundsRun: finalRoundsRun,
              rollbackCount: 0,
              tamperedTestFiles: [],
              siblingGaps: [],
              rounds: initialRounds,
              reason: finalReason,
              updatedAt: new Date().toISOString(),
            });
          } finally {
            activeGoalControllers.delete(threadId);
            pausedGoalThreads.delete(threadId);
            activeGoalPromises.delete(threadId);
            broadcast({
              type: "goal_completed",
              threadId,
              branchId,
              goal: goalText,
              status: finalStatus,
              roundsRun: finalRoundsRun,
              spentUsd: finalSpentUsd,
              reason: finalReason,
            });
          }
        })();
        activeGoalPromises.set(threadId, goalPromise);
        void goalPromise;
      };

      const goalRunMatch = /^\/api\/threads\/([^/]+)\/goal\/run$/.exec(pathname);
      if (goalRunMatch && request.method === "POST") {
        const threadId = decodeURIComponent(goalRunMatch[1] ?? "");
        const thread = store.getThread(threadId);
        if (!thread) {
          return reply({ error: "thread_not_found" }, 404);
        }
        if (activeGoalControllers.has(threadId)) {
          return reply({ error: "goal_already_running" }, 409);
        }
        const bodyResult = await parseJsonBody(request, RunGoalBodySchema);
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        const { profiles } = loadProviderSnapshot();
        const chosenProfile =
          (bodyResult.data.profileId
            ? profiles.find((entry) => entry.id === bodyResult.data.profileId)
            : undefined) ??
          profiles.find((entry) => entry.id === currentSettings.defaultProfileId) ??
          profiles.find((entry) => entry.enabled);
        if (!chosenProfile) {
          return reply({ error: "provider_not_found" }, 404);
        }
        const goalText = bodyResult.data.goal;
        const maxRounds = bodyResult.data.maxRounds ?? 3;
        const useReplayFork = Boolean(bodyResult.data.replayFork);
        launchGoalRun({
          threadId,
          branchId: thread.activeBranchId,
          workingDirectory: thread.workingDirectory,
          chosenProfile,
          goalRunId: `goal-${randomUUID().slice(0, 8)}`,
          goalCreatedAt: new Date().toISOString(),
          goalText,
          maxRounds,
          maxDurationMinutes: bodyResult.data.maxDurationMinutes ?? null,
          maxBudgetUsd: bodyResult.data.maxBudgetUsd ?? null,
          useReplayFork,
          model: bodyResult.data.model,
          reasoningEffort: bodyResult.data.reasoningEffort,
          allowTestEdits: bodyResult.data.allowTestEdits,
        });

        return reply({ ok: true, status: "started", goal: goalText, maxRounds, replayFork: useReplayFork }, 202);
      }

      const goalPauseMatch = /^\/api\/threads\/([^/]+)\/goal\/pause$/.exec(pathname);
      if (goalPauseMatch && request.method === "POST") {
        const threadId = decodeURIComponent(goalPauseMatch[1] ?? "");
        if (!activeGoalControllers.has(threadId)) {
          return reply({ error: "goal_not_running" }, 404);
        }
        pausedGoalThreads.add(threadId);
        return reply({ ok: true, status: "pausing" });
      }

      const goalResumeMatch = /^\/api\/threads\/([^/]+)\/goal\/resume$/.exec(pathname);
      if (goalResumeMatch && request.method === "POST") {
        const threadId = decodeURIComponent(goalResumeMatch[1] ?? "");
        if (activeGoalControllers.has(threadId)) {
          return reply({ error: "goal_already_running" }, 409);
        }
        const thread = store.getThread(threadId);
        if (!thread) {
          return reply({ error: "thread_not_found" }, 404);
        }
        const latestGoal = store.getLatestGoalRun(threadId);
        if (!latestGoal || latestGoal.status !== "paused") {
          return reply({ error: "goal_not_paused" }, 404);
        }
        const { profiles } = loadProviderSnapshot();
        const chosenProfile =
          (thread.lastProfileId
            ? profiles.find((entry) => entry.id === thread.lastProfileId && entry.enabled)
            : undefined) ??
          profiles.find((entry) => entry.id === currentSettings.defaultProfileId) ??
          profiles.find((entry) => entry.enabled);
        if (!chosenProfile) {
          return reply({ error: "provider_not_found" }, 404);
        }
        let parsedRounds: VerifiedGoalRoundRecord[] = [];
        try {
          const parsedLedger = JSON.parse(latestGoal.ledgerJson) as {
            rounds?: VerifiedGoalRoundRecord[];
          };
          if (Array.isArray(parsedLedger.rounds)) {
            parsedRounds = parsedLedger.rounds;
          }
        } catch {
          parsedRounds = [];
        }
        const startRound = parsedRounds.length + 1;
        launchGoalRun({
          threadId,
          branchId: latestGoal.branchId || thread.activeBranchId,
          workingDirectory: thread.workingDirectory,
          chosenProfile,
          goalRunId: latestGoal.id,
          goalCreatedAt: latestGoal.createdAt,
          goalText: latestGoal.goal,
          maxRounds: latestGoal.maxRounds,
          maxDurationMinutes: latestGoal.maxDurationMinutes,
          maxBudgetUsd: latestGoal.maxBudgetUsd,
          useReplayFork: false,
          model: thread.lastModel ?? undefined,
          reasoningEffort: thread.lastEffort ?? undefined,
          startRound,
          initialSpentUsd: latestGoal.spentUsd,
          initialRounds: parsedRounds,
        });
        return reply({ ok: true, status: "resumed", startRound }, 202);
      }

      const goalCancelMatch = /^\/api\/threads\/([^/]+)\/goal\/cancel$/.exec(pathname);
      if (goalCancelMatch && request.method === "POST") {
        const threadId = decodeURIComponent(goalCancelMatch[1] ?? "");
        pausedGoalThreads.delete(threadId);
        const controller = activeGoalControllers.get(threadId);
        if (!controller) {
          return reply({ ok: true, cancelled: false });
        }
        controller.abort();
        activeGoalControllers.delete(threadId);
        const pendingGoal = activeGoalPromises.get(threadId);
        if (pendingGoal) {
          await Promise.race([
            pendingGoal.catch(() => {}),
            new Promise((resolveWait) => setTimeout(resolveWait, 2000)),
          ]);
        }
        return reply({ ok: true, cancelled: true });
      }

      const promptSuggestionMatch = /^\/api\/threads\/([^/]+)\/prompt-suggestion$/.exec(pathname);
      if (promptSuggestionMatch && request.method === "GET") {
        const threadId = decodeURIComponent(promptSuggestionMatch[1] ?? "");
        const thread = store.getThread(threadId);
        if (!thread) {
          return reply({ error: "thread_not_found" }, 404);
        }
        const record = promptSuggestionCoordinator.get(threadId);
        return reply({
          suggestion: record?.text ?? null,
          branchId: record?.branchId ?? null,
          turnId: record?.turnId ?? null,
        });
      }

      const swarmListMatch = /^\/api\/threads\/([^/]+)\/swarm$/.exec(pathname);
      if (swarmListMatch && request.method === "GET") {
        const threadId = decodeURIComponent(swarmListMatch[1] ?? "");
        if (!store.getThread(threadId)) {
          return reply({ error: "thread_not_found" }, 404);
        }
        return reply({ runs: threadSwarms.get(threadId) ?? [] });
      }

      const swarmCancelMatch = /^\/api\/threads\/([^/]+)\/swarm\/([^/]+)\/cancel$/.exec(pathname);
      if (swarmCancelMatch && request.method === "POST") {
        const threadId = decodeURIComponent(swarmCancelMatch[1] ?? "");
        const swarmId = decodeURIComponent(swarmCancelMatch[2] ?? "");
        const controller = activeSwarmControllers.get(`${threadId}:${swarmId}`);
        if (!controller) {
          return reply({ ok: true, cancelled: false });
        }
        controller.abort();
        activeSwarmControllers.delete(`${threadId}:${swarmId}`);
        return reply({ ok: true, cancelled: true });
      }

      const swarmRunMatch = /^\/api\/threads\/([^/]+)\/swarm\/run$/.exec(pathname);
      if (swarmRunMatch && request.method === "POST") {
        const threadId = decodeURIComponent(swarmRunMatch[1] ?? "");
        const thread = store.getThread(threadId);
        if (!thread) {
          return reply({ error: "thread_not_found" }, 404);
        }
        const parsedBody = await parseJsonBody(
          request,
          z.object({
            goal: z.string().trim().min(1).max(4000),
            preset: SwarmPresetSchema.optional(),
            maxParallelWorkers: z.number().int().min(1).max(6).optional(),
            plannerProviderId: z.string().min(1).optional(),
            plannerModel: z.string().min(1).optional(),
            workerProviderId: z.string().min(1).optional(),
            workerModel: z.string().min(1).optional(),
            verifierProviderId: z.string().min(1).optional(),
            verifierModel: z.string().min(1).optional(),
          }),
        );
        if (!parsedBody.ok) {
          return reply({ error: parsedBody.error }, 400);
        }
        const workingDirectory = thread.workingDirectory;
        if (!detectGitRepoRoot(workingDirectory)) {
          return reply(
            {
              error: "swarm_requires_git_repo",
              message:
                "Swarm requires a git repository with at least one commit so each worker runs in an isolated worktree.",
            },
            400,
          );
        }
        const catalog = loadProviderSnapshot();
        const enabledProfiles = catalog.profiles.filter((entry) => entry.enabled);
        if (enabledProfiles.length === 0) {
          return reply({ error: "no_enabled_provider" }, 400);
        }
        const activeProfile =
          enabledProfiles.find((entry) => entry.id === thread.lastProfileId) ?? enabledProfiles[0]!;
        const pickProfile = (requestedId: string | undefined, fallback: RuntimeProfile) =>
          (requestedId ? enabledProfiles.find((entry) => entry.id === requestedId) : undefined) ??
          fallback;
        const plannerProfile = pickProfile(parsedBody.data.plannerProviderId, activeProfile);
        const alternateProfile =
          enabledProfiles.find((entry) => entry.id !== plannerProfile.id) ?? plannerProfile;
        const workerProfile = pickProfile(parsedBody.data.workerProviderId, activeProfile);
        const verifierProfile = pickProfile(parsedBody.data.verifierProviderId, alternateProfile);

        const preset =
          parsedBody.data.preset ??
          (currentSettings.experienceProfile === "guided"
            ? "guided_auto"
            : currentSettings.experienceProfile === "pro"
              ? "pro_custom"
              : "builder_balanced");
        const plannerModel =
          parsedBody.data.plannerModel ??
          (plannerProfile.id === thread.lastProfileId && thread.lastModel
            ? thread.lastModel
            : plannerProfile.defaultModel);
        const workerModel =
          parsedBody.data.workerModel ??
          (workerProfile.id === thread.lastProfileId && thread.lastModel
            ? thread.lastModel
            : workerProfile.defaultModel);
        const verifierModel = parsedBody.data.verifierModel ?? verifierProfile.defaultModel;
        const maxParallelWorkers = parsedBody.data.maxParallelWorkers ?? (preset === "guided_auto" ? 2 : 3);
        const swarmId = `swarm-${randomUUID().slice(0, 8)}`;
        const branchId = thread.activeBranchId;
        const abortController = new AbortController();
        activeSwarmControllers.set(`${threadId}:${swarmId}`, abortController);

        const upsertSwarmSnapshot = (snapshot: SwarmRunRecord) => {
          const existingList = threadSwarms.get(threadId) ?? [];
          const nextList = [snapshot, ...existingList.filter((entry) => entry.id !== snapshot.id)].slice(0, 10);
          threadSwarms.set(threadId, nextList);
          broadcast({
            type: "swarm_update",
            threadId,
            branchId,
            swarm: snapshot,
          });
        };

        const runSingleRoleTurn = async (options: {
          profile: RuntimeProfile;
          model: string;
          targetDirectory: string;
          prompt: string;
          readOnly: boolean;
          focus?: boolean;
          signal?: AbortSignal;
        }): Promise<{ text: string; costUsd: number }> => {
          const instance = await driverRegistry.createInstance(options.profile, {
            workingDirectory: options.targetDirectory,
          });
          let outputText = "";
          let usage: TokenUsage = {
            inputTokens: 0,
            outputTokens: 0,
            cachedTokens: 0,
            cacheHitPercent: 0,
          };
          const onAbort = () => {
            void instance.cancel().catch(() => {});
          };
          options.signal?.addEventListener("abort", onAbort, { once: true });
          try {
            await instance.startTurn(
              {
                threadId: `${threadId}-${swarmId}`,
                branchId,
                prompt: options.prompt,
                workingDirectory: options.targetDirectory,
                model: options.model,
                readOnly: options.readOnly,
                focus: options.focus,
                mode: options.readOnly ? "ask" : "auto",
              },
              (event) => {
                if (event.type === "text_delta") {
                  outputText += event.delta;
                } else if (event.type === "turn_completed" && event.usage) {
                  usage = event.usage;
                }
              },
            );
          } finally {
            options.signal?.removeEventListener("abort", onAbort);
            await instance.dispose().catch(() => {});
          }
          const estimated = estimateTokenCostUsd({
            model: options.model,
            driver: options.profile.driver,
            profileId: options.profile.id,
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
            cachedTokens: usage.cachedTokens,
          });
          return { text: outputText.trim(), costUsd: estimated.costUsd ?? 0 };
        };

        const nowIso = new Date().toISOString();
        const initialRecord: SwarmRunRecord = {
          id: swarmId,
          threadId,
          branchId,
          goal: parsedBody.data.goal,
          preset,
          status: "planning",
          plannerProviderId: plannerProfile.id,
          plannerModel,
          workerProviderId: workerProfile.id,
          workerModel,
          verifierProviderId: verifierProfile.id,
          verifierModel,
          maxParallelWorkers,
          workers: [],
          mergedBranches: [],
          blockedBranches: [],
          totalCostUsd: 0,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        upsertSwarmSnapshot(initialRecord);

        void runCrossVendorSwarm({
          id: swarmId,
          threadId,
          branchId,
          goal: parsedBody.data.goal,
          preset,
          plannerProviderId: plannerProfile.id,
          plannerModel,
          workerProviderId: workerProfile.id,
          workerModel,
          verifierProviderId: verifierProfile.id,
          verifierModel,
          maxParallelWorkers,
          signal: abortController.signal,
          onUpdate: upsertSwarmSnapshot,
          runPlanner: async ({ goal, maxWorkers, signal }) => {
            const plannerPrompt = [
              "You are the Swarm Planner. Split the goal into disjoint parallel tasks so workers editing isolated git worktrees do not conflict.",
              `Return ONLY valid JSON: {"tasks":[{"role":"short-slug","title":"Short title","prompt":"Concrete instructions","ownedPaths":["path/file.ts"]}]}`,
              `Maximum tasks: ${maxWorkers}.`,
              `Goal: ${goal}`,
            ].join("\n");
            const outcome = await runSingleRoleTurn({
              profile: plannerProfile,
              model: plannerModel,
              targetDirectory: workingDirectory,
              prompt: plannerPrompt,
              readOnly: true,
              focus: true,
              signal,
            });
            return { rawText: outcome.text, costUsd: outcome.costUsd };
          },
          createWorktree: async (workerId) => {
            const lease = workspaceManager.acquire({
              threadId: `${threadId}-${workerId}`,
              workingDirectory,
              requestedMode: "auto-worktree",
            });
            return {
              worktreeThreadId: lease.threadId,
              worktreePath: lease.effectiveDirectory,
              branchName: lease.branchName,
            };
          },
          runWorker: async ({ task, worktreeDirectory, signal }) => {
            const workerPrompt = [
              `[Swarm Worker: ${task.role}] ${task.title}`,
              task.ownedPaths.length > 0 ? `Focus files: ${task.ownedPaths.join(", ")}` : "",
              task.prompt,
              "Commit your changes in this worktree before finishing if you modified files.",
            ]
              .filter(Boolean)
              .join("\n");
            const outcome = await runSingleRoleTurn({
              profile: workerProfile,
              model: workerModel,
              targetDirectory: worktreeDirectory,
              prompt: workerPrompt,
              readOnly: false,
              signal,
            });
            const statusCheck = Bun.spawnSync(["git", "-C", worktreeDirectory, "status", "--porcelain"], {
              stdout: "pipe",
              stderr: "pipe",
            });
            if (new TextDecoder().decode(statusCheck.stdout).trim().length > 0) {
              Bun.spawnSync(["git", "-C", worktreeDirectory, "add", "-A"], {
                stdout: "pipe",
                stderr: "pipe",
              });
              Bun.spawnSync(
                ["git", "-C", worktreeDirectory, "commit", "-m", `swarm(${task.role}): ${task.title}`],
                { stdout: "pipe", stderr: "pipe" },
              );
            }
            return { summary: outcome.text.slice(0, 600) || "Worker finished.", costUsd: outcome.costUsd };
          },
          inspectDiff: async (worktreeDirectory) => {
            const diffReport = collectLiveDiff(worktreeDirectory);
            return {
              diffFilesCount: diffReport.files.length,
              additions: diffReport.files.reduce((sum, entry) => sum + entry.additions, 0),
              deletions: diffReport.files.reduce((sum, entry) => sum + entry.deletions, 0),
              patchText: diffReport.files.map((entry) => entry.patch).join("\n").slice(0, 8000),
            };
          },
          runVerify: async (worktreeDirectory) => {
            const report = await runVerifyGate({
              workingDirectory: worktreeDirectory,
              autoDetect: true,
              traceBus,
              threadId,
              branchId,
            });
            if (report.results.length === 0) {
              return { passed: true, summary: "No default verify checks detected." };
            }
            return {
              passed: report.passed,
              summary: report.passed
                ? `${report.results.length} verify checks passed.`
                : report.results
                    .filter((entry) => !entry.passed)
                    .map((entry) => `${entry.name}: exit ${entry.exitCode ?? "timeout"}`)
                    .join(", "),
            };
          },
          runVerifier: async ({ goal, workers, combinedDiff, signal }) => {
            const workerLines = workers
              .map(
                (worker) =>
                  `- ${worker.role} (${worker.verifyPassed ? "PASS" : "FAIL"}): ${worker.verifySummary}`,
              )
              .join("\n");
            const verifierPrompt = [
              "You are the independent Cross-Vendor Verifier for a parallel git worktree swarm.",
              `Return ONLY valid JSON: {"verdict":"pass|warn|fail","summary":"1-2 sentence verdict","blockedWorkerIds":[]}`,
              `Goal: ${goal}`,
              `Workers:\n${workerLines}`,
              combinedDiff ? `Combined diff:\n${combinedDiff}` : "No diff produced.",
            ].join("\n\n");
            const outcome = await runSingleRoleTurn({
              profile: verifierProfile,
              model: verifierModel,
              targetDirectory: workingDirectory,
              prompt: verifierPrompt,
              readOnly: true,
              focus: true,
              signal,
            });
            const parsed = parseSwarmVerifierJson(outcome.text);
            return { ...parsed, costUsd: outcome.costUsd };
          },
          mergeWorktree: async (worktreeThreadId) => {
            workspaceManager.mergeWorktree(worktreeThreadId);
          },
          releaseWorktree: async (worktreeThreadId) => {
            workspaceManager.release(worktreeThreadId, { force: true });
          },
        })
          .then((finalRecord) => {
            activeSwarmControllers.delete(`${threadId}:${swarmId}`);
            if (
              finalRecord.status === "completed" &&
              finalRecord.mergedBranches.length > 0 &&
              finalRecord.blockedBranches.length === 0
            ) {
              learningEngine.recordVerifiedLesson({
                projectKey: resolve(workingDirectory),
                threadId,
                kind: "episode",
                failureSignature: `swarm:${finalRecord.goal.toLowerCase().slice(0, 64)}`,
                title: `Swarm verified: ${finalRecord.goal.slice(0, 80)}`,
                content: `Swarm merged ${finalRecord.mergedBranches.length} verified worktree branch(es). ${finalRecord.verifierSummary ?? ""}`.trim().slice(0, 400),
                provenance: "verified_run",
                verifyPassed: true,
                tamperedTests: false,
              });
            }
            store.appendNode({
              threadId,
              branchId,
              kind: "system_note",
              profileId: plannerProfile.id,
              model: plannerModel,
              searchText: `swarm ${finalRecord.status} ${finalRecord.goal}`,
              payload: {
                text: `Swarm ${finalRecord.status}: ${finalRecord.mergedBranches.length} merged, ${finalRecord.blockedBranches.length} blocked. ${finalRecord.verifierSummary ?? ""}`.trim(),
                swarmId: finalRecord.id,
              },
            });
          })
          .catch((swarmError) => {
            activeSwarmControllers.delete(`${threadId}:${swarmId}`);
            upsertSwarmSnapshot({
              ...initialRecord,
              status: "failed",
              error: swarmError instanceof Error ? swarmError.message : String(swarmError),
              updatedAt: new Date().toISOString(),
              completedAt: new Date().toISOString(),
            });
          });

        return reply({ ok: true, swarm: initialRecord }, 202);
      }

      const snapshotMatch = /^\/api\/threads\/([^/]+)\/snapshot$/.exec(pathname);
      if (snapshotMatch && request.method === "GET") {
        const threadId = decodeURIComponent(snapshotMatch[1] ?? "");
        const targetThread = store.getThread(threadId);
        if (!targetThread) {
          return reply({ error: "thread_not_found" }, 404);
        }
        const includeParam = requestUrl.searchParams.get("include") ?? "all";
        const include =
          includeParam === "messages" ||
          includeParam === "diffs" ||
          includeParam === "tasks" ||
          includeParam === "all"
            ? includeParam
            : "all";
        const rawLimit = Number(requestUrl.searchParams.get("limit") ?? "20");
        const limit = Number.isFinite(rawLimit) ? rawLimit : 20;
        const rawBefore = requestUrl.searchParams.get("beforeIndex");
        const beforeIndex =
          rawBefore !== null && Number.isFinite(Number(rawBefore)) ? Number(rawBefore) : undefined;
        const search = requestUrl.searchParams.get("search") ?? undefined;
        const branchId = requestUrl.searchParams.get("branchId") ?? undefined;
        const liveStatus = getThreadLiveStatus(threadId);
        const formatted = formatSessionTranscript(store, threadId, {
          branchId,
          include,
          limit,
          beforeIndex,
          search,
          liveStatus,
        });
        if (!formatted.ok) {
          return reply({ error: formatted.error }, 404);
        }
        return reply({
          ok: true,
          thread: formatted.thread,
          branchId: formatted.branchId,
          liveStatus,
          totalMessages: formatted.totalMessages,
          returnedMessages: formatted.returnedMessages,
          nextBeforeIndex: formatted.nextBeforeIndex,
          text: formatted.text,
        });
      }

      const crossMessageMatch = /^\/api\/threads\/([^/]+)\/cross-message$/.exec(pathname);
      if (crossMessageMatch && request.method === "POST") {
        const targetThreadId = decodeURIComponent(crossMessageMatch[1] ?? "");
        const bodyResult = await parseJsonBody(request, CrossMessageBodySchema);
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        const outcome = await dispatchCrossSessionMessage({
          sourceThreadId: bodyResult.data.fromThreadId,
          sourceBranchId: bodyResult.data.fromBranchId,
          targetThreadId,
          message: bodyResult.data.message,
          mode: bodyResult.data.mode ?? "send",
          waitForReply: bodyResult.data.waitForReply ?? false,
          notifyOnComplete: bodyResult.data.notifyOnComplete ?? false,
          timeoutSeconds: bodyResult.data.timeoutSeconds ?? 120,
        });
        return reply(outcome, outcome.ok ? 200 : 400);
      }

      const crossOperateMatch = /^\/api\/threads\/([^/]+)\/cross-operate$/.exec(pathname);
      if (crossOperateMatch && request.method === "POST") {
        const targetThreadId = decodeURIComponent(crossOperateMatch[1] ?? "");
        const bodyResult = await parseJsonBody(request, CrossOperateBodySchema);
        if (!bodyResult.ok) {
          return reply({ error: bodyResult.error }, 400);
        }
        const outcome = await executeCrossSessionOperation({
          sourceThreadId: bodyResult.data.fromThreadId,
          sourceBranchId: bodyResult.data.fromBranchId,
          targetThreadId,
          action: bodyResult.data.action,
          label: bodyResult.data.label,
          direction: bodyResult.data.direction ?? "pull",
        });
        return reply(outcome, outcome.ok ? 200 : 400);
      }

      const cancelMatch = /^\/api\/threads\/([^/]+)\/cancel$/.exec(pathname);
      if (cancelMatch && request.method === "POST") {
        const threadId = decodeURIComponent(cancelMatch[1] ?? "");
        let cancelReason: "user_stopped" | "redirect" = "user_stopped";
        try {
          const rawBody = await request.text();
          if (rawBody.trim().length > 0) {
            const parsedBody = JSON.parse(rawBody) as { reason?: unknown };
            if (parsedBody?.reason === "redirect") {
              cancelReason = "redirect";
            }
          }
        } catch {
          // Ignore empty or malformed optional cancel body.
        }
        const cancelledCount = await cancelThreadTurnsInternal(threadId, cancelReason);
        return reply({ ok: true, cancelledCount });
      }

      return reply({ error: "not_found" }, 404);
  };

  const server = Bun.serve<WsConnectionData>({
    hostname,
    port: requestedPort,
    fetch: handleHttpRequest,
    websocket: websocketHandlers,
  });

  activePort = server.port ?? requestedPort;
  const daemonInfoPath = join(dataDirectory, "daemon.info.json");
  try {
    mkdirSync(dataDirectory, { recursive: true });
    writeFileSync(
      daemonInfoPath,
      JSON.stringify(
        {
          url: `http://${hostname}:${activePort}`,
          port: activePort,
          pid: process.pid,
          startedAt: new Date().toISOString(),
        },
        null,
        2,
      ),
      "utf8",
    );
  } catch {
    // Non-fatal discovery metadata write failure.
  }

  syncLanListeners = (enable: boolean) => {
    if (lanForcedByCli) {
      lanRuntimeEnabled = true;
      return {
        enabled: true,
        urls: detectLanUrls(activePort),
        failedAddresses: [],
      };
    }
    if (!enable) {
      for (const [, lanServer] of lanServers) {
        try {
          lanServer.stop(true);
        } catch {
          // Ignore already-stopped LAN listener.
        }
      }
      lanServers.clear();
      lanRuntimeEnabled = false;
      return { enabled: false, urls: [], failedAddresses: [] };
    }
    const desiredAddresses = detectLanAddresses();
    const desiredSet = new Set(desiredAddresses);
    for (const [address, lanServer] of lanServers) {
      if (!desiredSet.has(address)) {
        try {
          lanServer.stop(true);
        } catch {
          // Ignore already-stopped LAN listener.
        }
        lanServers.delete(address);
      }
    }
    const failedAddresses: string[] = [];
    for (const address of desiredAddresses) {
      if (lanServers.has(address)) {
        continue;
      }
      try {
        const lanServer = Bun.serve<WsConnectionData>({
          hostname: address,
          port: activePort,
          fetch: handleHttpRequest,
          websocket: websocketHandlers,
        });
        lanServers.set(address, lanServer);
      } catch {
        failedAddresses.push(address);
      }
    }
    lanRuntimeEnabled = lanServers.size > 0;
    return {
      enabled: lanRuntimeEnabled,
      urls: Array.from(lanServers.keys()).map((address) => `http://${address}:${activePort}`),
      failedAddresses,
    };
  };

  if (!lanForcedByCli && currentSettings.remoteAccessEnabled) {
    syncLanListeners(true);
  }

  const close = async (): Promise<void> => {
    if (hibernationInterval) {
      clearInterval(hibernationInterval);
    }
    flushDeltaBatch();
    for (const [, instance] of activeInstances) {
      await instance.dispose().catch(() => {});
    }
    activeInstances.clear();
    instanceLastActiveAt.clear();
    hibernatedSessionIds.clear();
    inflightInstances.clear();
    activeTurns.clear();
    for (const [, controller] of activeGoalControllers) {
      controller.abort();
    }
    activeGoalControllers.clear();
    for (const [, controller] of activeSwarmControllers) {
      controller.abort();
    }
    activeSwarmControllers.clear();
    if (activeGoalPromises.size > 0) {
      await Promise.race([
        Promise.allSettled(Array.from(activeGoalPromises.values())),
        new Promise((resolveWait) => setTimeout(resolveWait, 2000)),
      ]);
      activeGoalPromises.clear();
    }
    for (const [, pending] of pendingQuestions) {
      pending.resolve("Daemon shutting down.");
    }
    pendingQuestions.clear();
    pendingApprovals.clear();
    for (const [, terminalEntry] of activeTerminals) {
      try {
        terminalEntry.subprocess.kill();
      } catch {
        // Ignore exited process.
      }
    }
    activeTerminals.clear();
    scheduler.dispose();
    backgroundRegistry.dispose();
    ptyManager.disposeAll();
    for (const socket of connectedSockets) {
      socket.close();
    }
    connectedSockets.clear();
    if (mcpWatchDebounceTimer) {
      clearTimeout(mcpWatchDebounceTimer);
      mcpWatchDebounceTimer = null;
    }
    if (mcpConfigWatcher) {
      try {
        mcpConfigWatcher.close();
      } catch {
        // Ignore already-closed watcher.
      }
      mcpConfigWatcher = null;
    }
    for (const [, lanServer] of lanServers) {
      try {
        lanServer.stop(true);
      } catch {
        // Ignore already-stopped LAN listener.
      }
    }
    lanServers.clear();
    server.stop(true);
    try {
      if (existsSync(daemonInfoPath)) {
        const parsedInfo = JSON.parse(readFileSync(daemonInfoPath, "utf8")) as { pid?: number };
        if (parsedInfo.pid === process.pid) {
          unlinkSync(daemonInfoPath);
        }
      }
    } catch {
      // Ignore already-removed daemon info metadata.
    }
    await judgeManager.dispose();
    await mcpRuntime.shutdownAll();
    if (guardWarmupPromise) {
      await Promise.race([
        guardWarmupPromise.catch(() => {}),
        new Promise<void>((resolveWait) => setTimeout(resolveWait, 1500)),
      ]);
      guardWarmupPromise = null;
    }
    await guardClient.dispose();
    await lspHub.dispose();
    store.checkpoint();
    store.close();
  };

  return {
    server,
    port: activePort,
    url: `http://${hostname}:${activePort}`,
    token,
    store,
    guardClient,
    traceBus,
    workspaceManager,
    approvalEngine,
    driverRegistry,
    broadcast,
    hibernateIdleInstances,
    close,
  };
}
