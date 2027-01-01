import { z } from "zod";
import { ExecutionModeSchema, ExecutionStrategySchema, ReasoningEffortSchema } from "./runtime";
import { AudioDataUrlSchema, EnvVarNameSchema, HttpUrlSchema } from "./security";

export const WorkspaceModeSchema = z.enum(["direct", "auto-worktree", "undo-snapshot"]);
export type WorkspaceMode = z.infer<typeof WorkspaceModeSchema>;

export const ThemePreferenceSchema = z.enum(["system", "light", "dark"]);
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
  agentSoundCustomDataUrl: AudioDataUrlSchema.nullable().default(null),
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
  customEnvVars: z.record(EnvVarNameSchema, z.string()).default({}),
  disabledMcpServers: z.array(z.string().min(1)).default([]),
  keybindings: z.record(z.string().min(1), z.string().min(1)).default({}),
  disabledGuardRules: z.array(z.string().min(1)).default([]),
  readRepoAgentsMd: z.boolean().default(false),
  contextBudgetTokens: z.number().int().positive().max(200_000).default(16_000),
  defaultStrategy: ExecutionStrategySchema.default("direct"),
  smartModeEnabled: z.boolean().default(false),
  smartPrimaryProfileId: z.string().min(1).nullable().default(null),
  smartPrimaryModel: z.string().min(1).nullable().default(null),
  escalationProfileId: z.string().min(1).nullable().default(null),
  escalationModel: z.string().min(1).nullable().default(null),
  crossCheckEnabled: z.boolean().default(false),
  criticProfileId: z.string().min(1).nullable().default(null),
  criticModel: z.string().min(1).nullable().default(null),
  exploreProfileId: z.string().min(1).nullable().default(null),
  exploreModel: z.string().min(1).nullable().default(null),
  webSearchProvider: WebSearchProviderSchema.default("auto"),
  searxngUrl: HttpUrlSchema.nullable().default(null),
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
  trackDesignDecisions: z.boolean().default(true),
});
export type AppSettings = z.infer<typeof AppSettingsSchema>;
