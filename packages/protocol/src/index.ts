import { z } from "zod";
import { ChatWidgetPayloadSchema } from "./widgets";

export const DriverKindSchema = z.enum([
  "acp",
  "codex-rpc",
  "stream-cli",
  "native-llm",
]);

export type DriverKind = z.infer<typeof DriverKindSchema>;

export const ApiFormatSchema = z.enum([
  "openai",
  "anthropic",
  "google",
]);

export type ApiFormat = z.infer<typeof ApiFormatSchema>;

export const ReasoningEffortSchema = z.enum([
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "persistent",
]);

export type ReasoningEffort = z.infer<typeof ReasoningEffortSchema>;

export const EFFORT_ORDER: readonly ReasoningEffort[] = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "persistent",
];

const EFFORT_DISPLAY_LABELS: Record<ReasoningEffort, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "XHigh",
  max: "Max",
  ultra: "Ultra",
  persistent: "Persistent",
};

const NON_REASONING_MODEL_PATTERN =
  /^(?:gpt-4o|gpt-4\.1|gpt-4-turbo|gpt-3\.5|claude-3-5-haiku|claude-3-haiku|claude-3-sonnet|claude-3-opus|gemini-1\.5|gemini-2\.0-flash(?!-thinking))/i; // house-lint-disable-line code/no-old-claude-model -- matches legacy non-reasoning model IDs to hide invalid effort controls

const OPENAI_THREE_TIER_REASONING_PATTERN = /^(?:o1|o3|o4)(?:[-.]|$)/i;

export function formatEffortDisplayLabel(effort: ReasoningEffort): string {
  return EFFORT_DISPLAY_LABELS[effort];
}

export function resolveModelSupportedEfforts(
  profile: Pick<RuntimeProfile, "driver" | "supportedEfforts" | "capabilities">,
  model?: string | null,
): ReasoningEffort[] {
  if (!profile.capabilities.reasoningEffort && profile.supportedEfforts.length === 0) {
    return [];
  }
  const normalizedModel = (model ?? "").trim().replace(/^[^/]+\//, "");
  if (normalizedModel.length > 0 && NON_REASONING_MODEL_PATTERN.test(normalizedModel)) {
    return [];
  }
  const uniqueSupported = new Set<ReasoningEffort>(profile.supportedEfforts);
  if (uniqueSupported.size > 0) {
    let ordered = EFFORT_ORDER.filter((level) => uniqueSupported.has(level));
    if (
      normalizedModel.length > 0 &&
      OPENAI_THREE_TIER_REASONING_PATTERN.test(normalizedModel) &&
      !uniqueSupported.has("xhigh") &&
      ordered.includes("max")
    ) {
      ordered = ordered.filter((level) => level !== "max");
    }
    return ordered;
  }
  return ["low", "medium", "high"];
}

export function clampEffortToSupported(
  effort: ReasoningEffort,
  supported: readonly ReasoningEffort[],
): ReasoningEffort | null {
  if (supported.length === 0) {
    return null;
  }
  if (supported.includes(effort)) {
    return effort;
  }
  const targetRank = EFFORT_ORDER.indexOf(effort);
  let best = supported[0]!;
  let bestDistance = Math.abs(EFFORT_ORDER.indexOf(best) - targetRank);
  for (const candidate of supported.slice(1)) {
    const candidateRank = EFFORT_ORDER.indexOf(candidate);
    const distance = Math.abs(candidateRank - targetRank);
    if (
      distance < bestDistance ||
      (distance === bestDistance && candidateRank < EFFORT_ORDER.indexOf(best))
    ) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

export const EditFormatSchema = z.enum(["search_replace", "hashline", "auto"]);
export type EditFormat = z.infer<typeof EditFormatSchema>;

export const ExecutionModeSchema = z.enum([
  "auto",
  "plan",
  "ask",
  "accept-edits",
]);

export type ExecutionMode = z.infer<typeof ExecutionModeSchema>;

export const RuntimeCapabilitiesSchema = z.object({
  streaming: z.boolean().default(true),
  fork: z.boolean().default(false),
  hooks: z.boolean().default(false),
  mcpHttp: z.boolean().default(false),
  images: z.boolean().default(false),
  reasoningEffort: z.boolean().default(false),
  resume: z.boolean().default(true),
});

export type RuntimeCapabilities = z.infer<typeof RuntimeCapabilitiesSchema>;

export const RuntimeProfileSchema = z
  .object({
    id: z.string().min(1).regex(/^[a-z0-9][a-z0-9-_]*$/i),
    label: z.string().min(1),
    displayName: z.string().min(1).optional(),
    driver: DriverKindSchema,
    command: z.array(z.string().min(1)).optional(),
    baseUrl: z.string().url().optional(),
    apiFormat: ApiFormatSchema.optional(),
    apiKeyEnv: z.string().min(1).optional(),
    envKeys: z.array(z.string().min(1)).default([]),
    defaultModel: z.string().default(""),
    models: z.array(z.string().min(1)).default([]),
    supportedEfforts: z.array(ReasoningEffortSchema).default([]),
    defaultEffort: ReasoningEffortSchema.optional(),
    defaultMode: ExecutionModeSchema.default("auto"),
    editFormat: EditFormatSchema.optional(),
    enabled: z.boolean().default(true),
    capabilities: RuntimeCapabilitiesSchema.default({}),
  })
  .superRefine((profile, refinementContext) => {
    if (profile.driver === "native-llm") {
      if (!profile.baseUrl) {
        refinementContext.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["baseUrl"],
          message: "native-llm profiles must define baseUrl",
        });
      }
      return;
    }
    if (!profile.command || profile.command.length === 0) {
      refinementContext.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["command"],
        message: `${profile.driver} profiles must define a non-empty command array`,
      });
    }
  });

export type RuntimeProfile = z.infer<typeof RuntimeProfileSchema>;

const LOCAL_SMALL_PROFILE_PATTERN = /\b(?:swage|ollama|llamacpp|llama\.cpp|lmstudio|vllm|glimmer|qwen.*(?:0\.5|1\.5|3b|4b|7b|8b))\b/i;

export function resolveEffectiveEditFormat(
  profile: Pick<RuntimeProfile, "id" | "label" | "baseUrl" | "editFormat">,
  model?: string | null,
): "search_replace" | "hashline" {
  const configured = profile.editFormat ?? "auto";
  if (configured === "hashline" || configured === "search_replace") {
    return configured;
  }
  const probe = `${profile.id} ${profile.label} ${profile.baseUrl ?? ""} ${model ?? ""}`;
  if (
    LOCAL_SMALL_PROFILE_PATTERN.test(probe) ||
    /(?:^|\/\/)(?:127\.0\.0\.1|localhost)(?::|\/|$)/i.test(profile.baseUrl ?? "")
  ) {
    return "hashline";
  }
  return "search_replace";
}

export const ApprovalRiskSchema = z.enum([
  "reversible",
  "guarded",
  "one_way",
]);

export type ApprovalRisk = z.infer<typeof ApprovalRiskSchema>;

export const ApprovalRequestSchema = z.object({
  approvalId: z.string().min(1),
  threadId: z.string().min(1),
  branchId: z.string().min(1),
  toolName: z.string().min(1),
  command: z.string().optional(),
  targetPaths: z.array(z.string()).default([]),
  risk: ApprovalRiskSchema,
  reason: z.string().min(1),
  requestedAt: z.string().datetime(),
});

export type ApprovalRequest = z.infer<typeof ApprovalRequestSchema>;

export const ApprovalDecisionActionSchema = z.enum([
  "allow_once",
  "always_allow",
  "allow_task",
  "deny_and_continue",
  "deny_stop",
]);

export type ApprovalDecisionAction = z.infer<typeof ApprovalDecisionActionSchema>;

export const ApprovalDecisionSchema = z.object({
  approvalId: z.string().min(1),
  action: ApprovalDecisionActionSchema,
  note: z.string().optional(),
  decidedBy: z.enum(["guard", "classifier", "user"]),
  decidedAt: z.string().datetime(),
});

export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>;

export const TokenUsageSchema = z.object({
  inputTokens: z.number().int().nonnegative().default(0),
  outputTokens: z.number().int().nonnegative().default(0),
  cachedTokens: z.number().int().nonnegative().default(0),
  cacheHitPercent: z.number().min(0).max(100).optional(),
});

export type TokenUsage = z.infer<typeof TokenUsageSchema>;

export const ExecutionStrategySchema = z.enum([
  "direct",
  "goal",
  "replay-fork",
  "shift-tasks",
]);

export type ExecutionStrategy = z.infer<typeof ExecutionStrategySchema>;

export const PlaybookMetadataSchema = z.object({
  name: z.string().min(1),
  description: z.string().default(""),
  icon: z.string().max(64).optional(),
  source: z.enum(["builtin", "global", "project"]),
  path: z.string().min(1),
  estimatedTokens: z.number().int().nonnegative(),
});

export type PlaybookMetadata = z.infer<typeof PlaybookMetadataSchema>;

export const ContextBudgetSectionSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  tokens: z.number().int().nonnegative(),
  path: z.string().optional(),
  overCap: z.boolean().optional(),
});

export type ContextBudgetSection = z.infer<typeof ContextBudgetSectionSchema>;

export const ContextBudgetReportSchema = z.object({
  totalTokens: z.number().int().nonnegative(),
  budgetTokens: z.number().int().positive(),
  overBudget: z.boolean(),
  sections: z.array(ContextBudgetSectionSchema),
  prefixHash: z.string().min(1),
  prefixStable: z.boolean(),
});

export type ContextBudgetReport = z.infer<typeof ContextBudgetReportSchema>;

const BaseThreadEventFields = {
  threadId: z.string().min(1),
  branchId: z.string().min(1),
  nodeId: z.string().min(1).optional(),
  timestamp: z.string().datetime(),
};

export const ThreadEventSchema = z.discriminatedUnion("type", [
  z.object({
    ...BaseThreadEventFields,
    type: z.literal("turn_started"),
    turnId: z.string().min(1),
    profileId: z.string().min(1),
    model: z.string().default(""),
  }),
  z.object({
    ...BaseThreadEventFields,
    type: z.literal("text_delta"),
    turnId: z.string().min(1),
    delta: z.string(),
  }),
  z.object({
    ...BaseThreadEventFields,
    type: z.literal("reasoning_delta"),
    turnId: z.string().min(1),
    delta: z.string(),
  }),
  z.object({
    ...BaseThreadEventFields,
    type: z.literal("tool_started"),
    turnId: z.string().min(1),
    callId: z.string().min(1),
    toolName: z.string().min(1),
    arguments: z.record(z.unknown()).default({}),
  }),
  z.object({
    ...BaseThreadEventFields,
    type: z.literal("tool_output"),
    turnId: z.string().min(1),
    callId: z.string().min(1),
    stream: z.enum(["stdout", "stderr"]).default("stdout"),
    chunk: z.string(),
  }),
  z.object({
    ...BaseThreadEventFields,
    type: z.literal("tool_finished"),
    turnId: z.string().min(1),
    callId: z.string().min(1),
    status: z.enum(["ok", "error", "blocked"]),
    exitCode: z.number().int().optional(),
    summary: z.string().default(""),
    output: z.string().optional(),
    outputTruncated: z.boolean().optional(),
    sources: z.array(z.object({ title: z.string(), url: z.string() })).optional(),
    suggestedCapabilities: z.array(z.string().min(1)).optional(),
    widget: ChatWidgetPayloadSchema.optional(),
  }),
  z.object({
    ...BaseThreadEventFields,
    type: z.literal("context_compacted"),
    turnId: z.string().min(1),
    summary: z.string().optional(),
    tokensBefore: z.number().int().nonnegative().optional(),
    tokensAfter: z.number().int().nonnegative().optional(),
  }),
  z.object({
    ...BaseThreadEventFields,
    type: z.literal("subagent_event"),
    turnId: z.string().min(1),
    subagentId: z.string().min(1),
    role: z.string().min(1),
    model: z.string().optional(),
    effort: z.string().optional(),
    status: z.enum(["started", "delta", "completed", "failed"]),
    textDelta: z.string().optional(),
    finalText: z.string().optional(),
    durationMs: z.number().nonnegative().optional(),
  }),
  z.object({
    ...BaseThreadEventFields,
    type: z.literal("approval_requested"),
    request: ApprovalRequestSchema,
  }),
  z.object({
    ...BaseThreadEventFields,
    type: z.literal("approval_resolved"),
    decision: ApprovalDecisionSchema,
  }),
  z.object({
    ...BaseThreadEventFields,
    type: z.literal("file_diff"),
    turnId: z.string().min(1),
    filePath: z.string().min(1),
    patch: z.string(),
    additions: z.number().int().nonnegative().default(0),
    deletions: z.number().int().nonnegative().default(0),
  }),
  z.object({
    ...BaseThreadEventFields,
    type: z.literal("turn_completed"),
    turnId: z.string().min(1),
    status: z.enum(["completed", "cancelled", "failed"]),
    usage: TokenUsageSchema.optional(),
    errorMessage: z.string().optional(),
  }),
  z.object({
    ...BaseThreadEventFields,
    type: z.literal("prompt_suggestion"),
    turnId: z.string().min(1),
    suggestion: z.string(),
  }),
]);

export type ThreadEvent = z.infer<typeof ThreadEventSchema>;

export const NodeKindSchema = z.enum([
  "user_message",
  "assistant_message",
  "tool_call",
  "tool_result",
  "approval",
  "handoff_checkpoint",
  "compaction_checkpoint",
  "goal_ledger",
  "file_diff",
  "system_note",
]);

export type NodeKind = z.infer<typeof NodeKindSchema>;

export const SessionNodeSchema = z.object({
  id: z.string().min(1),
  threadId: z.string().min(1),
  branchId: z.string().min(1),
  parentId: z.string().min(1).nullable(),
  kind: NodeKindSchema,
  profileId: z.string().min(1).nullable().default(null),
  model: z.string().nullable().default(null),
  createdAt: z.string().datetime(),
  searchText: z.string().default(""),
  payload: z.record(z.unknown()),
});

export type SessionNode = z.infer<typeof SessionNodeSchema>;

export const CommandOutcomeSchema = z.object({
  command: z.string().min(1),
  status: z.enum(["pass", "fail"]),
  summary: z.string().default(""),
});

export type CommandOutcome = z.infer<typeof CommandOutcomeSchema>;

export const ContextBridgePacketSchema = z.object({
  sourceThreadId: z.string().min(1),
  sourceBranchId: z.string().min(1),
  sourceNodeId: z.string().min(1),
  sourceProfileId: z.string().min(1),
  targetProfileId: z.string().min(1),
  goal: z.string().min(1),
  gitDiff: z.string().default(""),
  changedFiles: z.array(z.string()).default([]),
  commandOutcomes: z.array(CommandOutcomeSchema).default([]),
  openNotes: z.array(z.string()).default([]),
  createdAt: z.string().datetime(),
});

export type ContextBridgePacket = z.infer<typeof ContextBridgePacketSchema>;

export const WorkspaceModeSchema = z.enum([
  "direct",
  "auto-worktree",
  "undo-snapshot",
]);

export type WorkspaceMode = z.infer<typeof WorkspaceModeSchema>;

export const ThemePreferenceSchema = z.enum([
  "system",
  "light",
  "dark",
]);

export type ThemePreference = z.infer<typeof ThemePreferenceSchema>;

export const ShortcutActionIdSchema = z.enum([
  "commandPalette",
  "newThread",
  "openSettings",
  "toggleSidebar",
  "toggleInspector",
  "toggleTerminal",
  "forkThread",
  "zoomIn",
  "zoomOut",
  "zoomReset",
]);

export type ShortcutActionId = z.infer<typeof ShortcutActionIdSchema>;

export const DEFAULT_KEYBINDINGS: Record<ShortcutActionId, string> = {
  commandPalette: "Mod+K",
  newThread: "Alt+N",
  openSettings: "Mod+,",
  toggleSidebar: "Mod+B",
  toggleInspector: "Mod+Shift+I",
  toggleTerminal: "Mod+`",
  forkThread: "Mod+Shift+F",
  zoomIn: "Mod+=",
  zoomOut: "Mod+-",
  zoomReset: "Mod+0",
};

export const SendShortcutSchema = z.enum(["enter", "ctrl_enter"]);
export type SendShortcut = z.infer<typeof SendShortcutSchema>;

export const FontSizeSchema = z.enum(["compact", "default", "large"]);
export type FontSizePreference = z.infer<typeof FontSizeSchema>;

export const ChatWidthSchema = z.enum(["compact", "default", "wide"]);
export type ChatWidthPreference = z.infer<typeof ChatWidthSchema>;

export const AgentSoundPresetSchema = z.enum([
  "chime",
  "marimba",
  "glass",
  "bell",
  "ping",
  "custom",
]);
export type AgentSoundPreset = z.infer<typeof AgentSoundPresetSchema>;

export const DefaultShellSchema = z.enum([
  "auto",
  "powershell",
  "pwsh",
  "git-bash",
  "cmd",
  "zsh",
  "bash",
  "sh",
]);
export type DefaultShell = z.infer<typeof DefaultShellSchema>;

export const ProjectConfigSchema = z.object({
  projectKey: z.string().min(1),
  displayName: z.string().trim().min(1).nullable().default(null),
  additionalDirectories: z.array(z.string().min(1)).default([]),
  instructions: z.string().default(""),
  readRepoAgentsMd: z.boolean().default(false),
  defaultModel: z.string().min(1).nullable().default(null),
  defaultEffort: ReasoningEffortSchema.nullable().default(null),
  defaultMode: ExecutionModeSchema.nullable().default(null),
  updatedAt: z.string().datetime(),
});

export type ProjectConfig = z.infer<typeof ProjectConfigSchema>;

export const ThreadTaskStatusSchema = z.enum([
  "pending",
  "in_progress",
  "passed",
  "failed",
]);

export type ThreadTaskStatus = z.infer<typeof ThreadTaskStatusSchema>;

export const ThreadTaskSchema = z.object({
  id: z.string().min(1),
  threadId: z.string().min(1),
  title: z.string().min(1),
  status: ThreadTaskStatusSchema.default("pending"),
  verifyCommand: z.string().nullable().default(null),
  lastEvidence: z.string().nullable().default(null),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export type ThreadTask = z.infer<typeof ThreadTaskSchema>;

export const UpdateTasksInputSchema = z.object({
  tasks: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(300),
        status: ThreadTaskStatusSchema,
        note: z.string().max(500).nullable().optional(),
      }),
    )
    .min(1)
    .max(12),
});

export type UpdateTasksInput = z.infer<typeof UpdateTasksInputSchema>;

export const FollowUpBehaviorSchema = z.enum(["queue", "interrupt"]);
export type FollowUpBehavior = z.infer<typeof FollowUpBehaviorSchema>;

export const AutoJudgeBackendSchema = z.enum(["auto", "api", "local"]);
export type AutoJudgeBackend = z.infer<typeof AutoJudgeBackendSchema>;

export const AutoApprovalStrictnessSchema = z.enum(["cautious", "balanced", "autonomous"]);
export type AutoApprovalStrictness = z.infer<typeof AutoApprovalStrictnessSchema>;

const ULTRA_FAST_JUDGE_MODEL_PATTERN =
  /(?:^|[-_/:.])(flash-lite|nano|micro|0\.5b|0\.6b|1b|1\.5b|2b|3b|4b)(?:$|[-_/:.])/i;
const FAST_JUDGE_MODEL_PATTERN =
  /(?:^|[-_/:.])(flash|mini|haiku|lite|small|fast|turbo|7b|8b|9b)(?:$|[-_/:.])/i;
const HEAVY_JUDGE_MODEL_PATTERN =
  /(?:^|[-_/:.])(opus|o1|o3|o4|o5|pro|ultra|max|thinking|reasoner|r1|70b|72b|120b|405b|671b)(?:$|[-_/:.])/i;

export function isFastJudgeModelName(model: string): boolean {
  const normalized = model.trim().toLowerCase();
  if (!normalized || HEAVY_JUDGE_MODEL_PATTERN.test(normalized)) {
    return false;
  }
  return (
    ULTRA_FAST_JUDGE_MODEL_PATTERN.test(normalized) ||
    FAST_JUDGE_MODEL_PATTERN.test(normalized)
  );
}

export const WebSearchProviderSchema = z.enum([
  "auto",
  "tavily",
  "exa",
  "exa_mcp",
  "perplexity",
  "brave",
  "searxng",
  "brave_html",
  "duckduckgo",
  "bing_rss",
  "disabled",
]);
export type WebSearchProvider = z.infer<typeof WebSearchProviderSchema>;

export const ExperienceProfileSchema = z.enum(["guided", "builder", "pro"]);
export type ExperienceProfile = z.infer<typeof ExperienceProfileSchema>;

export const SandboxModeSchema = z.enum([
  "auto",
  "off",
  "read-only",
  "workspace-write",
  "network-off",
]);
export type SandboxMode = z.infer<typeof SandboxModeSchema>;
export type EffectiveSandboxMode = Exclude<SandboxMode, "auto">;

export function resolveEffectiveSandboxMode(
  configured: SandboxMode,
  profile: ExperienceProfile,
): EffectiveSandboxMode {
  if (configured !== "auto") {
    return configured;
  }
  return profile === "pro" ? "off" : "workspace-write";
}

export const DETERMINISTIC_COMPACTION_MODEL = "deterministic" as const;

export const AppSettingsSchema = z.object({
  experienceProfile: ExperienceProfileSchema.default("builder"),
  onboardingCompleted: z.boolean().default(false),
  sandboxMode: SandboxModeSchema.default("auto"),
  autoVerifyAfterEdit: z.boolean().default(true),
  defaultMode: ExecutionModeSchema.default("auto"),
  defaultProfileId: z.string().min(1).nullable().default(null),
  defaultModel: z.string().min(1).nullable().default(null),
  defaultEffort: ReasoningEffortSchema.default("medium"),
  defaultWorkingDirectory: z.string().min(1).nullable().default(null),
  theme: ThemePreferenceSchema.default("system"),
  notifications: z.boolean().default(true),
  sendShortcut: SendShortcutSchema.default("enter"),
  followUpBehavior: FollowUpBehaviorSchema.default("queue"),
  fontSize: FontSizeSchema.default("default"),
  chatWidth: ChatWidthSchema.default("compact"),
  uiZoom: z.number().min(0.75).max(1.5).default(1),
  agentSound: z.boolean().default(false),
  agentSoundPreset: AgentSoundPresetSchema.default("chime"),
  agentSoundCustomDataUrl: z.string().max(400_000).nullable().default(null),
  autoJudgeEnabled: z.boolean().default(true),
  autoJudgeModelId: z.string().min(1).nullable().default(null),
  autoJudgeBackend: AutoJudgeBackendSchema.default("auto"),
  autoJudgeApiModel: z.string().min(1).nullable().default(null),
  autoApprovalStrictness: AutoApprovalStrictnessSchema.default("balanced"),
  autoJudgeCacheEnabled: z.boolean().default(true),
  defaultShell: DefaultShellSchema.default("auto"),
  useNativeGuard: z.boolean().default(true),
  guardBinaryPath: z.string().min(1).nullable().default(null),
  toolPathOverrides: z.record(z.string().min(1), z.string().min(1)).default({}),
  customEnvVars: z.record(z.string().min(1), z.string()).default({}),
  disabledMcpServers: z.array(z.string().min(1)).default([]),
  keybindings: z.record(z.string().min(1), z.string().min(1)).default({}),
  disabledGuardRules: z.array(z.string().min(1)).default([]),
  readRepoAgentsMd: z.boolean().default(false),
  contextBudgetTokens: z.number().int().positive().max(200_000).default(16_000),
  defaultStrategy: ExecutionStrategySchema.default("direct"),
  escalationProfileId: z.string().min(1).nullable().default(null),
  escalationModel: z.string().min(1).nullable().default(null),
  webSearchProvider: WebSearchProviderSchema.default("auto"),
  searxngUrl: z.string().min(1).nullable().default(null),
  autoCompactEnabled: z.boolean().default(true),
  compactThresholdRatio: z.number().min(0.4).max(0.95).default(0.75),
  compactionModel: z.string().min(1).nullable().default(null),
  preventSleepWhileRunning: z.boolean().default(true),
  confirmMoveThreadBetweenProjects: z.boolean().default(true),
  remoteAccessEnabled: z.boolean().default(false),
  backgroundCronWhenClosed: z.boolean().default(false),
  maxConcurrentBackgroundTasks: z.number().int().min(1).max(32).default(4),
  backgroundModelProfileId: z.string().nullable().default(null),
  backgroundModel: z.string().nullable().default(null),
  promptSuggestionsEnabled: z.boolean().default(true),
});

export type AppSettings = z.infer<typeof AppSettingsSchema>;

const KNOWN_MODEL_LABELS: Record<string, string> = {
  "gemini-helium": "Gemini Helium",
  "gemini-4-neon": "Gemini 4 Neon",
  "gemini-4-carbon": "Gemini 4 Carbon",
  "gemini-4-hydrogen": "Gemini 4 Hydrogen",
  "gemini-3.1-pro": "Gemini 3.1 Pro",
  "gemini-2.5-pro": "Gemini 2.5 Pro",
  "gemini-2.5-flash": "Gemini 2.5 Flash",
  "gpt-6.3-astra": "GPT-6.3 Astra",
  "gpt-6.2-astra": "GPT-6.2 Astra",
  "gpt-6.2-sol": "GPT-6.2 Sol",
  "gpt-6-luna": "GPT-6 Luna",
  "gpt-5.3-codex": "GPT-5.3 Codex",
  "gpt-4.1": "GPT-4.1",
  "claude-opus-5-6": "Claude Opus 5.6",
  "claude-sonnet-5-6": "Claude Sonnet 5.6",
  "claude-opus-5-5": "Claude Opus 5.5",
  "claude-sonnet-5-5": "Claude Sonnet 5.5",
  "claude-haiku-5-5": "Claude Haiku 5.5",
  "qwen3": "Qwen 3",
  "qwen3-coder": "Qwen 3 Coder",
};

const PROTOCOL_SUFFIX_PATTERN =
  /\s*\((?:acp|app server rpc|stream cli|stream-json|native llm|rpc|stdio|api)\)\s*$/i;

export function formatProviderDisplayName(
  profile: Pick<RuntimeProfile, "id" | "label" | "displayName">,
): string {
  if (profile.displayName && profile.displayName.trim().length > 0) {
    return profile.displayName.trim();
  }
  const stripped = profile.label
    .replace(PROTOCOL_SUFFIX_PATTERN, "")
    .replace(/\s*\(Local OpenAI-compatible\)\s*$/i, " (Local)")
    .trim();
  if (stripped.length > 0) {
    return stripped;
  }
  return profile.id;
}

export function formatModelDisplayName(modelId: string): string {
  const trimmed = modelId.trim().replace(/:latest$/i, "");
  if (trimmed.length === 0) {
    return "Default model";
  }
  const lowered = trimmed.toLowerCase();
  const known = KNOWN_MODEL_LABELS[lowered];
  if (known) {
    return known;
  }
  const segments = trimmed
    .split(/[-_/]+/)
    .filter((segment) => segment.length > 0);
  const deduped: string[] = [];
  for (const segment of segments) {
    const previous = deduped[deduped.length - 1];
    if (previous && previous.toLowerCase() === segment.toLowerCase()) {
      continue;
    }
    deduped.push(segment);
  }
  return deduped
    .map((segment) => {
      const lower = segment.toLowerCase();
      if (lower === "gpt") {
        return "GPT";
      }
      if (lower === "deepseek") {
        return "DeepSeek";
      }
      if (/^v?\d+(\.\d+)*$/i.test(segment)) {
        return segment;
      }
      return segment.charAt(0).toUpperCase() + segment.slice(1);
    })
    .join(" ");
}

export const TurnOptionsSchema = z.object({
  model: z.string().min(1).optional(),
  reasoningEffort: ReasoningEffortSchema.optional(),
  mode: ExecutionModeSchema.optional(),
  strategy: ExecutionStrategySchema.optional(),
  maxGoalRounds: z.number().int().positive().max(10).optional(),
  verifyCommand: z.string().min(1).optional(),
  readOnly: z.boolean().optional(),
  focus: z.boolean().optional(),
  allowedTools: z.array(z.string().min(1)).optional(),
  systemPromptOverride: z.string().optional(),
  systemPromptAppend: z.string().optional(),
  additionalDirectories: z.array(z.string().min(1)).optional(),
  timeoutMs: z.number().int().positive().max(3_600_000).optional(),
  vendorOptions: z.record(z.unknown()).optional(),
});

export type TurnOptions = z.infer<typeof TurnOptionsSchema>;

export interface TurnHistoryMessage {
  role: "user" | "assistant";
  content: string;
}

export interface StartTurnInput extends TurnOptions {
  threadId: string;
  branchId: string;
  prompt: string;
  workingDirectory: string;
  bridgePacket?: ContextBridgePacket;
  initialHistory?: TurnHistoryMessage[];
}

export interface RuntimeInstance {
  readonly profile: RuntimeProfile;
  readonly vendorSessionId: string | null;
  startTurn(
    input: StartTurnInput,
    onEvent: (event: ThreadEvent) => void,
  ): Promise<void>;
  cancel(): Promise<void>;
  resolveApproval(decision: ApprovalDecision): Promise<void>;
  compactThread?(): Promise<{ compacted: boolean; summary?: string }>;
  samplePromptSuggestion?(input: {
    instruction: string;
    signal?: AbortSignal;
  }): Promise<string | null>;
  dispose(): Promise<void>;
}

export * from "./widgets";

export interface RuntimeDriver {
  readonly kind: DriverKind;
  createInstance(
    profile: RuntimeProfile,
    options: { workingDirectory: string; vendorSessionId?: string },
  ): Promise<RuntimeInstance>;
}

export const SwarmPresetSchema = z.enum(["guided_auto", "builder_balanced", "pro_custom"]);
export type SwarmPreset = z.infer<typeof SwarmPresetSchema>;

export const SwarmRunStatusSchema = z.enum([
  "planning",
  "running",
  "verifying",
  "merging",
  "completed",
  "failed",
  "cancelled",
]);
export type SwarmRunStatus = z.infer<typeof SwarmRunStatusSchema>;

export const SwarmWorkerStatusSchema = z.enum([
  "queued",
  "running",
  "verifying",
  "passed",
  "failed",
  "merged",
  "blocked",
  "cancelled",
]);
export type SwarmWorkerStatus = z.infer<typeof SwarmWorkerStatusSchema>;

export const SwarmWorkerRecordSchema = z.object({
  id: z.string().min(1),
  role: z.string().min(1),
  title: z.string().min(1),
  prompt: z.string().min(1),
  ownedPaths: z.array(z.string()).default([]),
  providerId: z.string().min(1),
  model: z.string().min(1),
  worktreeThreadId: z.string().min(1),
  worktreePath: z.string().nullable().default(null),
  branchName: z.string().nullable().default(null),
  status: SwarmWorkerStatusSchema,
  summary: z.string().default(""),
  verifyPassed: z.boolean().nullable().default(null),
  verifySummary: z.string().default(""),
  diffFilesCount: z.number().int().nonnegative().default(0),
  additions: z.number().int().nonnegative().default(0),
  deletions: z.number().int().nonnegative().default(0),
  costUsd: z.number().nonnegative().default(0),
  durationMs: z.number().nonnegative().default(0),
  error: z.string().nullable().default(null),
});
export type SwarmWorkerRecord = z.infer<typeof SwarmWorkerRecordSchema>;

export const SwarmRunRecordSchema = z.object({
  id: z.string().min(1),
  threadId: z.string().min(1),
  branchId: z.string().min(1),
  goal: z.string().min(1),
  preset: SwarmPresetSchema,
  status: SwarmRunStatusSchema,
  plannerProviderId: z.string().min(1),
  plannerModel: z.string().min(1),
  workerProviderId: z.string().min(1),
  workerModel: z.string().min(1),
  verifierProviderId: z.string().min(1),
  verifierModel: z.string().min(1),
  maxParallelWorkers: z.number().int().positive().max(8),
  workers: z.array(SwarmWorkerRecordSchema).default([]),
  verifierVerdict: z.enum(["pass", "warn", "fail"]).optional(),
  verifierSummary: z.string().optional(),
  mergedBranches: z.array(z.string()).default([]),
  blockedBranches: z.array(z.string()).default([]),
  totalCostUsd: z.number().nonnegative().default(0),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
  completedAt: z.string().optional(),
  error: z.string().optional(),
});
export type SwarmRunRecord = z.infer<typeof SwarmRunRecordSchema>;
