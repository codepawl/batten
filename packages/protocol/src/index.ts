import { z } from "zod";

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
});

export type TokenUsage = z.infer<typeof TokenUsageSchema>;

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
]);

export type ThreadEvent = z.infer<typeof ThreadEventSchema>;

export const NodeKindSchema = z.enum([
  "user_message",
  "assistant_message",
  "tool_call",
  "tool_result",
  "approval",
  "handoff_checkpoint",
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

export const TurnOptionsSchema = z.object({
  model: z.string().min(1).optional(),
  reasoningEffort: ReasoningEffortSchema.optional(),
  mode: ExecutionModeSchema.optional(),
  systemPromptAppend: z.string().optional(),
  additionalDirectories: z.array(z.string().min(1)).optional(),
  timeoutMs: z.number().int().positive().max(3_600_000).optional(),
  vendorOptions: z.record(z.unknown()).optional(),
});

export type TurnOptions = z.infer<typeof TurnOptionsSchema>;

export interface StartTurnInput extends TurnOptions {
  threadId: string;
  branchId: string;
  prompt: string;
  workingDirectory: string;
  bridgePacket?: ContextBridgePacket;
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
  dispose(): Promise<void>;
}

export interface RuntimeDriver {
  readonly kind: DriverKind;
  createInstance(
    profile: RuntimeProfile,
    options: { workingDirectory: string; vendorSessionId?: string },
  ): Promise<RuntimeInstance>;
}
