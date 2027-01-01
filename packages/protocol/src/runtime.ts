import { z } from "zod";
import type { ApprovalDecision, ContextBridgePacket, ThreadEvent } from "./events";
import { EnvVarNameSchema, HttpUrlSchema, isLoopbackBaseUrl } from "./security";

export const DriverKindSchema = z.enum([
  "acp",
  "codex-rpc",
  "stream-cli",
  "native-llm",
]);
export type DriverKind = z.infer<typeof DriverKindSchema>;

export const ApiFormatSchema = z.enum(["openai", "anthropic", "google"]);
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
const OPENAI_THREE_TIER_EFFORTS = new Set<ReasoningEffort>(["low", "medium", "high"]);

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
  const normalizedModel = (model ?? "").trim().replace(/^(?:[^/]+\/)+/, "");
  if (normalizedModel.length > 0 && NON_REASONING_MODEL_PATTERN.test(normalizedModel)) {
    return [];
  }
  const uniqueSupported = new Set<ReasoningEffort>(profile.supportedEfforts);
  if (uniqueSupported.size > 0) {
    let ordered = EFFORT_ORDER.filter((level) => uniqueSupported.has(level));
    if (
      normalizedModel.length > 0 &&
      OPENAI_THREE_TIER_REASONING_PATTERN.test(normalizedModel)
    ) {
      ordered = ordered.filter((level) => OPENAI_THREE_TIER_EFFORTS.has(level));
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

export const ExecutionModeSchema = z.enum(["auto", "plan", "ask", "accept-edits"]);
export type ExecutionMode = z.infer<typeof ExecutionModeSchema>;

export const ExecutionStrategySchema = z.enum([
  "direct",
  "goal",
  "replay-fork",
  "shift-tasks",
]);
export type ExecutionStrategy = z.infer<typeof ExecutionStrategySchema>;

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
    baseUrl: HttpUrlSchema.optional(),
    apiFormat: ApiFormatSchema.optional(),
    apiKeyEnv: EnvVarNameSchema.optional(),
    envKeys: z.array(EnvVarNameSchema).default([]),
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

const LOCAL_SMALL_PROFILE_PATTERN =
  /\b(?:swage|ollama|llamacpp|llama\.cpp|lmstudio|vllm|glimmer|qwen.*(?:0\.5|1\.5|3b|4b|7b|8b))\b/i;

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
    isLoopbackBaseUrl(profile.baseUrl)
  ) {
    return "hashline";
  }
  return "search_replace";
}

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
  qwen3: "Qwen 3",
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
  return stripped.length > 0 ? stripped : profile.id;
}

export function formatModelDisplayName(modelId: string): string {
  const trimmed = modelId.trim().replace(/:latest$/i, "");
  if (trimmed.length === 0) {
    return "Default model";
  }
  const known = KNOWN_MODEL_LABELS[trimmed.toLowerCase()];
  if (known) {
    return known;
  }
  const segments = trimmed.split(/[-_/]+/).filter((segment) => segment.length > 0);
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
      if (lower === "gpt") return "GPT";
      if (lower === "deepseek") return "DeepSeek";
      if (/^v?\d+(\.\d+)*$/i.test(segment)) return segment;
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

export interface RuntimeDriver {
  readonly kind: DriverKind;
  createInstance(
    profile: RuntimeProfile,
    options: { workingDirectory: string; vendorSessionId?: string },
  ): Promise<RuntimeInstance>;
}
