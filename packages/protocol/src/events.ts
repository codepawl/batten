import { z } from "zod";
import { SafeSourceUrlSchema } from "./security";
import { ChatWidgetPayloadSchema } from "./widgets";

export const ApprovalRiskSchema = z.enum(["reversible", "guarded", "one_way"]);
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
    sources: z.array(z.object({ title: z.string(), url: SafeSourceUrlSchema })).optional(),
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
  recentTurns: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        text: z.string(),
      }),
    )
    .default([]),
  createdAt: z.string().datetime(),
});
export type ContextBridgePacket = z.infer<typeof ContextBridgePacketSchema>;
