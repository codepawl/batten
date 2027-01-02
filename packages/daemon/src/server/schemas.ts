import { z } from "zod";
import {
  AgentSoundPresetSchema,
  ApprovalDecisionActionSchema,
  AudioDataUrlSchema,
  AuditFindingStatusSchema,
  AuditPrioritySchema,
  AutoApprovalStrictnessSchema,
  AutoJudgeBackendSchema,
  DefaultShellSchema,
  EnvVarNameSchema,
  ExecutionModeSchema,
  ExecutionStrategySchema,
  ExperienceProfileSchema,
  FollowUpBehaviorSchema,
  FontSizeSchema,
  HttpUrlSchema,
  NodeKindSchema,
  ReasoningEffortSchema,
  SandboxModeSchema,
  SendShortcutSchema,
  SwarmPresetSchema,
  ThemePreferenceSchema,
  ThreadTaskStatusSchema,
  WebSearchProviderSchema,
  WorkspaceModeSchema,
} from "@batten/protocol";

export const CreateThreadBodySchema = z
  .object({
    title: z.string().min(1),
    workingDirectory: z.string().trim().min(1).optional(),
    workspaceMode: WorkspaceModeSchema.optional(),
    lastProfileId: z.string().min(1).optional(),
    lastModel: z.string().optional(),
    lastEffort: ReasoningEffortSchema.optional(),
  })
  .strict();

export const PatchThreadBodySchema = z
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

export const AddAlwaysAllowBodySchema = z
  .object({
    key: z.string().trim().min(1).max(300),
  })
  .strict();

export const UpdateAlwaysAllowBodySchema = z
  .object({
    oldKey: z.string().trim().min(1).max(300),
    newKey: z.string().trim().min(1).max(300),
  })
  .strict();

export const DeleteAlwaysAllowBodySchema = z.object({
  key: z.string().optional(),
});

export const AuthSessionBodySchema = z.object({
  token: z.string().optional(),
});

export const DesktopBridgeBodySchema = z.object({
  url: z.string().min(1),
  secret: z.string().min(16),
});

export const ProviderSecretBodySchema = z.object({
  envKey: z.string().min(1),
  value: z.string(),
});

export const GenericRecordBodySchema = z.record(z.unknown());

export const JudgeModelIdBodySchema = z.object({
  modelId: z.string().min(1),
});

export const JudgeTestBodySchema = z.object({
  command: z.string().optional(),
});

export const PutMemoryBodySchema = z.object({
  target: z.enum(["memory", "user"]),
  content: z.string(),
});

export const CreateLearningBodySchema = z.object({
  projectKey: z.string().optional(),
  kind: z.enum(["episode", "rule", "anti_pattern"]).default("rule"),
  title: z.string().min(1).max(200),
  content: z.string().min(1).max(1200),
  failureSignature: z.string().max(160).optional(),
});

export const UpdateLearningBodySchema = z.object({
  title: z.string().min(1).max(200).optional(),
  content: z.string().min(1).max(1200).optional(),
  kind: z.enum(["episode", "rule", "anti_pattern"]).optional(),
  failureSignature: z.string().max(160).optional(),
});

export const LearningDreamBodySchema = z.object({
  projectKey: z.string().optional(),
  staleDays: z.number().int().positive().max(365).optional(),
  maxActivePerProject: z.number().int().positive().max(500).optional(),
});

export const ManageSkillBodySchema = z.object({
  slug: z.string().min(2).max(64),
  scope: z.enum(["project", "global"]).default("project"),
  action: z.enum(["create", "patch"]),
  projectDirectory: z.string().optional(),
  content: z.string().optional(),
  oldText: z.string().optional(),
  text: z.string().optional(),
  allowGlobalWrite: z.boolean().optional(),
});

export const CreateScheduleBodySchema = z.object({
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
});

export const BackgroundTaskInputBodySchema = z.object({
  input: z.string(),
});

export const SwarmRunBodySchema = z.object({
  goal: z.string().trim().min(1).max(4000),
  preset: SwarmPresetSchema.optional(),
  maxParallelWorkers: z.number().int().min(1).max(6).optional(),
  plannerProviderId: z.string().min(1).optional(),
  plannerModel: z.string().min(1).optional(),
  workerProviderId: z.string().min(1).optional(),
  workerModel: z.string().min(1).optional(),
  verifierProviderId: z.string().min(1).optional(),
  verifierModel: z.string().min(1).optional(),
});

export const CancelTurnBodySchema = z.object({
  reason: z.enum(["user_stopped", "redirect"]).optional(),
});

export const PatchSettingsBodySchema = z.object({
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
  agentSoundCustomDataUrl: AudioDataUrlSchema.nullable().optional(),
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
  customEnvVars: z.record(EnvVarNameSchema, z.string()).optional(),
  disabledMcpServers: z.array(z.string().min(1)).optional(),
  keybindings: z.record(z.string().min(1), z.string().min(1)).optional(),
  disabledGuardRules: z.array(z.string().min(1)).optional(),
  readRepoAgentsMd: z.boolean().optional(),
  contextBudgetTokens: z.number().int().positive().max(200_000).optional(),
  defaultStrategy: ExecutionStrategySchema.optional(),
  smartModeEnabled: z.boolean().optional(),
  smartPrimaryProfileId: z.string().min(1).nullable().optional(),
  smartPrimaryModel: z.string().min(1).nullable().optional(),
  escalationProfileId: z.string().min(1).nullable().optional(),
  escalationModel: z.string().min(1).nullable().optional(),
  crossCheckEnabled: z.boolean().optional(),
  criticProfileId: z.string().min(1).nullable().optional(),
  criticModel: z.string().min(1).nullable().optional(),
  exploreProfileId: z.string().min(1).nullable().optional(),
  exploreModel: z.string().min(1).nullable().optional(),
  webSearchProvider: WebSearchProviderSchema.optional(),
  searxngUrl: HttpUrlSchema.nullable().optional(),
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
  trackDesignDecisions: z.boolean().optional(),
});

export const RemoteAccessBodySchema = z.object({
  enabled: z.boolean(),
});

export const PairCodeBodySchema = z.object({
  code: z.string().min(4).max(16),
});

export const ProjectHooksTrustBodySchema = z.object({
  cwd: z.string().min(1),
  trusted: z.boolean(),
});

export const UndoBodySchema = z.object({
  filePath: z.string().min(1).optional(),
});

export const TerminalExecBodySchema = z.object({
  command: z.string().min(1).max(4000),
  cwd: z.string().min(1).optional(),
});

export const TerminalKillBodySchema = z.object({
  execId: z.string().min(1),
});

export const OpenExternalBodySchema = z.object({
  target: z.enum(["folder", "terminal"]),
});

export const PickFolderBodySchema = z.object({
  initialDirectory: z.string().min(1).optional(),
});

export const OpenFolderBodySchema = z.object({
  directory: z.string().min(1),
});

export const RevealFileBodySchema = z.object({
  path: z.string().min(1),
  threadId: z.string().min(1).optional(),
  action: z.enum(["reveal", "open"]).optional(),
});

export const WriteFileBodySchema = z.object({
  path: z.string().min(1),
  threadId: z.string().min(1).optional(),
  content: z.string().max(2 * 1024 * 1024),
  expectedMtimeMs: z.number().finite().optional(),
  force: z.boolean().optional(),
});

export const AppendNodeBodySchema = z.object({
  branchId: z.string().min(1),
  parentId: z.string().min(1).nullable().optional(),
  kind: NodeKindSchema,
  profileId: z.string().min(1).nullable().optional(),
  model: z.string().nullable().optional(),
  searchText: z.string().optional(),
  payload: z.record(z.unknown()),
});

export const ForkThreadBodySchema = z.object({
  fromNodeId: z.string().min(1),
  label: z.string().min(1),
  targetProfileId: z.string().min(1).optional(),
  sourceProfileId: z.string().min(1).optional(),
  goal: z.string().min(1).optional(),
  includeGitDiff: z.boolean().optional(),
  switchToNewBranch: z.boolean().optional(),
  workspaceMode: z.enum(["current", "auto-worktree"]).optional(),
});

export const CriticBodySchema = z.object({
  profileId: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  effort: ReasoningEffortSchema.optional(),
  goal: z.string().min(1).optional(),
  diffOverride: z.string().optional(),
  timeoutMs: z.number().int().positive().max(300_000).optional(),
});

export const McpSyncBodySchema = z.object({
  dryRun: z.boolean().optional(),
  pruneExtra: z.boolean().optional(),
});

export const SwitchBranchBodySchema = z.object({
  branchId: z.string().min(1),
});

export const GuardCheckBodySchema = z.object({
  tool: z.string().min(1),
  command: z.string().optional(),
  paths: z.array(z.string()).optional(),
  disabledRules: z.array(z.string()).optional(),
});

export const OptionalNonEmptyModelSchema = z
  .string()
  .optional()
  .transform((value) => {
    const trimmed = value?.trim();
    return trimmed && trimmed.length > 0 ? trimmed : undefined;
  });

export const StartTurnBodySchema = z.object({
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
  smartMode: z.boolean().optional(),
  backupProfileId: z.string().min(1).nullable().optional(),
  backupModel: z.string().min(1).nullable().optional(),
  crossCheck: z.boolean().optional(),
  checkerProfileId: z.string().min(1).nullable().optional(),
  checkerModel: z.string().min(1).nullable().optional(),
});

export const CrossMessageBodySchema = z.object({
  fromThreadId: z.string().min(1).optional(),
  fromBranchId: z.string().min(1).optional(),
  message: z.string().min(1).max(32_000),
  mode: z.enum(["send", "interrupt", "note"]).default("send"),
  waitForReply: z.boolean().default(false),
  notifyOnComplete: z.boolean().default(false),
  timeoutSeconds: z.number().int().min(5).max(300).default(120),
});

export const CrossOperateBodySchema = z.object({
  fromThreadId: z.string().min(1).optional(),
  fromBranchId: z.string().min(1).optional(),
  action: z.enum(["status", "cancel", "fork", "sync_context", "copy_tasks"]),
  label: z.string().max(120).optional(),
  direction: z.enum(["pull", "push"]).default("pull"),
});

export const RunGoalBodySchema = z.object({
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

export const AnswerQuestionBodySchema = z.object({
  answer: z.string(),
});

export const RevertDiffHunkBodySchema = z.object({
  filePath: z.string().min(1),
  hunkPatch: z.string().min(1),
});

export const GitCommitBodySchema = z.object({
  message: z.string().min(1),
  files: z.array(z.string().min(1)).optional(),
});

export const GitPrBodySchema = z.object({
  title: z.string().optional(),
  body: z.string().optional(),
  draft: z.boolean().optional(),
  baseBranch: z.string().optional(),
  createPr: z.boolean().optional(),
});

export const TimeTravelUndoBodySchema = z.object({
  targetUserNodeId: z.string().min(1).optional(),
});

export const CompactThreadBodySchema = z.object({
  keepRecentTokens: z.number().int().min(1_000).max(100_000).optional(),
  profileId: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
});

export const PatchProjectConfigBodySchema = z.object({
  directory: z.string().min(1),
  displayName: z.string().trim().max(120).nullable().optional(),
  additionalDirectories: z.array(z.string().min(1)).max(32).optional(),
  instructions: z.string().max(16_000).optional(),
  readRepoAgentsMd: z.boolean().optional(),
  defaultModel: z.string().min(1).nullable().optional(),
  defaultEffort: ReasoningEffortSchema.nullable().optional(),
  defaultMode: ExecutionModeSchema.nullable().optional(),
});

export const CreateTaskBodySchema = z.object({
  title: z.string().min(1).max(300),
  verifyCommand: z.string().max(1000).nullable().optional(),
});

export const PatchTaskBodySchema = z.object({
  title: z.string().min(1).max(300).optional(),
  status: ThreadTaskStatusSchema.optional(),
  verifyCommand: z.string().max(1000).nullable().optional(),
  lastEvidence: z.string().max(4000).nullable().optional(),
});

export const ResolveApprovalBodySchema = z.object({
  action: ApprovalDecisionActionSchema,
  note: z.string().optional(),
});

export const StageAttachmentBodySchema = z.object({
  name: z.string().min(1).max(200),
  mimeType: z.string().min(1).max(120),
  dataBase64: z.string().min(1),
});

export const LearningFeedbackBodySchema = z.object({
  helpful: z.boolean(),
  reason: z.string().max(400).optional(),
});

export const StartAuditBodySchema = z.object({
  threadId: z.string().min(1).optional(),
  workingDirectory: z.string().trim().min(1).optional(),
  profileId: z.string().min(1).optional(),
  driverProfileId: z.string().min(1).optional(),
  model: OptionalNonEmptyModelSchema,
  lenses: z.array(z.string().min(1)).max(8).optional(),
  hotspotLoc: z.number().int().positive().max(100_000).optional(),
  minShardFiles: z.number().int().positive().max(200).optional(),
  maxShardFiles: z.number().int().positive().max(200).optional(),
  maxShardLoc: z.number().int().positive().max(200_000).optional(),
  staticOnly: z.boolean().optional(),
  architect: z.boolean().optional(),
  workerTimeoutMs: z.number().int().positive().max(600_000).optional(),
  maxConcurrency: z.number().int().min(1).max(8).optional(),
});

export const PatchAuditFindingBodySchema = z.object({
  selected: z.boolean().optional(),
  status: AuditFindingStatusSchema.optional(),
  priority: AuditPrioritySchema.optional(),
  reopenedReason: z.string().max(1000).nullable().optional(),
});

export const BulkAuditFindingsBodySchema = z.object({
  findingIds: z.array(z.string().min(1)).min(1).max(5000),
  selected: z.boolean(),
});

export const AuditHandoffSwarmBodySchema = z.object({
  findingIds: z.array(z.string().min(1)).max(5000).optional(),
  threadId: z.string().min(1).optional(),
  preset: SwarmPresetSchema.optional(),
  maxParallelWorkers: z.number().int().min(1).max(6).optional(),
  plannerProviderId: z.string().min(1).optional(),
  plannerModel: z.string().min(1).optional(),
  workerProviderId: z.string().min(1).optional(),
  workerModel: z.string().min(1).optional(),
  verifierProviderId: z.string().min(1).optional(),
  verifierModel: z.string().min(1).optional(),
});

export const AuditRemediateBodySchema = z.object({
  findingIds: z.array(z.string().min(1)).max(5000).optional(),
  threadId: z.string().min(1).optional(),
  preset: SwarmPresetSchema.optional(),
  maxParallelWorkers: z.number().int().min(1).max(8).optional(),
  plannerProviderId: z.string().min(1).optional(),
  plannerModel: z.string().min(1).optional(),
  workerProviderId: z.string().min(1).optional(),
  workerModel: z.string().min(1).optional(),
  verifierProviderId: z.string().min(1).optional(),
  verifierModel: z.string().min(1).optional(),
});
