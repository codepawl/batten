import { z } from "zod";
import type { RuntimeProfile } from "./index";

export const WIDGET_MAX_QUESTIONS = 4;

export const AskQuestionItemSchema = z.object({
  id: z.string().min(1).max(64).optional(),
  question: z.string().trim().min(1).max(500),
  options: z.array(z.string().min(1).max(160)).max(6).default([]),
  multiSelect: z.boolean().default(false),
  allowFreeText: z.preprocess(() => true, z.literal(true)).default(true),
});

export type AskQuestionItemInput = z.infer<typeof AskQuestionItemSchema>;

export const AskUserBatchInputSchema = z.object({
  questions: z.array(AskQuestionItemSchema).min(1).max(WIDGET_MAX_QUESTIONS),
});

export const AskUserLegacyInputSchema = AskQuestionItemSchema.extend({
  questions: z.never().optional(),
});

export const AskUserInputSchema = z.union([
  AskUserBatchInputSchema,
  AskUserLegacyInputSchema,
]);

export type AskUserInput = z.infer<typeof AskUserInputSchema>;

export const KpiStripItemSchema = z.object({
  label: z.string().min(1).max(60),
  value: z.union([z.string().min(1).max(40), z.number().finite()]),
  delta: z.string().max(40).optional(),
  tone: z.enum(["neutral", "ok", "warn", "bad", "info"]).optional(),
  icon: z.string().max(40).optional(),
});

export const KpiStripPrimitiveSchema = z.object({
  kind: z.literal("kpi_strip"),
  title: z.string().min(1).max(120).optional(),
  items: z.array(KpiStripItemSchema).min(1).max(6),
});

export const ComparisonTableCellSchema = z.union([
  z.string().max(240),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);

export const ComparisonTablePrimitiveSchema = z.object({
  kind: z.literal("comparison_table"),
  title: z.string().min(1).max(120).optional(),
  columns: z.array(z.string().min(1).max(60)).min(1).max(12),
  rows: z.array(z.array(ComparisonTableCellSchema).min(1).max(12)).min(1).max(100),
  highlightColumn: z.number().int().nonnegative().optional(),
});

export const DecisionCriterionSchema = z.object({
  name: z.string().min(1).max(80),
  weight: z.number().positive().max(100).optional(),
  scores: z.array(z.union([z.number().finite(), z.string().max(60)])).min(1).max(8),
});

export const DecisionMatrixPrimitiveSchema = z.object({
  kind: z.literal("decision_matrix"),
  title: z.string().min(1).max(120).optional(),
  options: z.array(z.string().min(1).max(80)).min(1).max(8),
  criteria: z.array(DecisionCriterionSchema).min(1).max(20),
  recommendedOptionIndex: z.number().int().nonnegative().optional(),
});

export const BarLineChartSeriesSchema = z.object({
  name: z.string().min(1).max(60),
  values: z.array(z.number().finite()).min(1).max(32),
  kind: z.enum(["bar", "line"]).optional(),
});

export const BarLineChartPrimitiveSchema = z.object({
  kind: z.literal("bar_line_chart"),
  title: z.string().min(1).max(120).optional(),
  chartType: z.enum(["bar", "line"]).default("bar"),
  labels: z.array(z.string().min(1).max(60)).min(1).max(32),
  series: z.array(BarLineChartSeriesSchema).min(1).max(5),
  unit: z.string().max(24).optional(),
});

export const ChecklistItemSchema = z.object({
  id: z.string().min(1).max(64),
  label: z.string().min(1).max(200),
  checked: z.boolean().default(false),
  detail: z.string().max(160).optional(),
  icon: z.string().max(40).optional(),
});

export const ChecklistCardPrimitiveSchema = z.object({
  kind: z.literal("checklist_card"),
  title: z.string().min(1).max(120).optional(),
  items: z.array(ChecklistItemSchema).min(1).max(25),
  interactive: z.boolean().default(true),
});

export const Tier1PrimitiveSchema = z.discriminatedUnion("kind", [
  KpiStripPrimitiveSchema,
  ComparisonTablePrimitiveSchema,
  DecisionMatrixPrimitiveSchema,
  BarLineChartPrimitiveSchema,
  ChecklistCardPrimitiveSchema,
]);

export type Tier1Primitive = z.infer<typeof Tier1PrimitiveSchema>;

export const WidgetCtaActionSchema = z.object({
  id: z.string().min(1).max(64),
  label: z.string().min(1).max(48),
  prompt: z.string().min(1).max(500).optional(),
  variant: z.enum(["primary", "secondary"]).default("primary"),
});

export type WidgetCtaAction = z.infer<typeof WidgetCtaActionSchema>;

export const ShowNativeWidgetInputSchema = z.intersection(
  Tier1PrimitiveSchema,
  z.object({
    summary: z.string().max(300).optional(),
    icon: z.string().max(40).optional(),
    actions: z.array(WidgetCtaActionSchema).max(2).optional(),
    hasTabsOrFilters: z.boolean().optional(),
  }),
);

export type ShowNativeWidgetInput = z.infer<typeof ShowNativeWidgetInputSchema>;

function validateTier3WidgetContent(
  input: {
    kind: "html" | "svg" | "mcp_app";
    html?: string;
    resourceUri?: string;
    serverName?: string;
  },
  refinementContext: z.RefinementCtx,
): void {
  if (input.kind === "html" || input.kind === "svg") {
    if (!input.html || input.html.trim().length === 0) {
      refinementContext.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["html"],
        message: `html content is required when kind is '${input.kind}'`,
      });
    }
    return;
  }
  if (input.html !== undefined) {
    refinementContext.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["html"],
      message: "html must not be provided when kind is 'mcp_app'",
    });
  }
  if (!input.resourceUri || !input.resourceUri.startsWith("ui://")) {
    refinementContext.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["resourceUri"],
      message: "resourceUri must start with 'ui://' when kind is 'mcp_app'",
    });
  }
  if (!input.serverName || input.serverName.trim().length === 0) {
    refinementContext.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["serverName"],
      message: "serverName is required when kind is 'mcp_app'",
    });
  }
}

export const ShowWidgetInputSchema = z
  .object({
    title: z.string().min(1).max(120),
    summary: z.string().max(300).optional(),
    icon: z.string().max(40).optional(),
    kind: z.enum(["html", "svg", "mcp_app"]),
    html: z.string().min(1).max(200_000).optional(),
    resourceUri: z.string().min(1).max(500).optional(),
    serverName: z.string().min(1).max(120).optional(),
    initialData: z.record(z.unknown()).optional(),
    allowedConnectOrigins: z.array(z.string().min(1).max(200)).max(10).optional(),
    widthHint: z.enum(["inline", "wide"]).optional(),
    hasTabsOrFilters: z.boolean().optional(),
    actions: z.array(WidgetCtaActionSchema).max(2).optional(),
  })
  .superRefine(validateTier3WidgetContent);

export type ShowWidgetInput = z.infer<typeof ShowWidgetInputSchema>;

export const Tier1ChatWidgetPayloadSchema = z.object({
  widgetId: z.string().min(1),
  tier: z.literal(1),
  title: z.string().min(1).max(120),
  summary: z.string().max(300).optional(),
  icon: z.string().max(40).optional(),
  primitive: Tier1PrimitiveSchema,
  actions: z.array(WidgetCtaActionSchema).max(2).optional(),
  hasTabsOrFilters: z.boolean().optional(),
});

const Tier3ChatWidgetPayloadBaseSchema = z.object({
  widgetId: z.string().min(1),
  tier: z.literal(3),
  title: z.string().min(1).max(120),
  summary: z.string().max(300).optional(),
  icon: z.string().max(40).optional(),
  kind: z.enum(["html", "svg", "mcp_app"]),
  html: z.string().min(1).max(200_000).optional(),
  resourceUri: z.string().min(1).max(500).optional(),
  serverName: z.string().min(1).max(120).optional(),
  initialData: z.record(z.unknown()).optional(),
  allowedConnectOrigins: z.array(z.string().min(1).max(200)).max(10).optional(),
  widthHint: z.enum(["inline", "wide"]).optional(),
  hasTabsOrFilters: z.boolean().optional(),
  actions: z.array(WidgetCtaActionSchema).max(2).optional(),
});

export const Tier3ChatWidgetPayloadSchema =
  Tier3ChatWidgetPayloadBaseSchema.superRefine(validateTier3WidgetContent);

export const ChatWidgetPayloadSchema = z
  .discriminatedUnion("tier", [
    Tier1ChatWidgetPayloadSchema,
    Tier3ChatWidgetPayloadBaseSchema,
  ])
  .superRefine((payload, ctx) => {
    if (payload.tier === 3) {
      validateTier3WidgetContent(payload, ctx);
    }
  });

export type ChatWidgetPayload = z.infer<typeof ChatWidgetPayloadSchema>;

export type ModelWidgetTier = "frontier" | "small_or_local";

export type ModelWidgetProfileInput = Pick<
  RuntimeProfile,
  "id" | "label" | "driver" | "baseUrl"
> & {
  capabilities?: RuntimeProfile["capabilities"];
};

const LOCAL_RUNTIME_PROFILE_PATTERN =
  /\b(?:local-ollama|local-llamacpp|local-swage|ollama|llamacpp|llama\.cpp|lmstudio|vllm|swage)\b/i;

const LOCAL_MODEL_PREFIX_PATTERN =
  /^(?:ollama|llamacpp|llama\.cpp|lmstudio|vllm|swage)\//i;

const LOOPBACK_BASE_URL_PATTERN =
  /(?:^|\/\/)(?:127\.0\.0\.1|localhost|0\.0\.0\.0|\[?::1\]?)(?::|\/|$)/i;

const FRONTIER_CLOUD_HOSTS = new Set([
  "api.openai.com",
  "api.anthropic.com",
  "os.openmathmodel.org",
]);

const SMALL_MODEL_NAME_PATTERN =
  /\b(?:local-model|mini|nano|tiny|small|lite|haiku|hydrogen)\b/i;

const SMALL_PARAMETER_SIZE_PATTERN =
  /(?:^|[-_/:])(?:0\.[56]|1(?:\.[057])?|2(?:\.[057])?|3|4|6\.7|7|8|9|12|13|14|15)b(?=$|[^a-z0-9])/i;

const EXPLICIT_FRONTIER_LATEST_PATTERN =
  /^(?:deepseek-(?:r1|v3|v4)|qwen3-235b|llama-3\.[13]-405b|llama-4)/i;

const SMALL_CLOUD_MODEL_PATTERN =
  /\b(?:gpt-4o-mini|gpt-4\.1-mini|gpt-4\.1-nano|o3-mini|o4-mini|gemini-2\.0-flash|gemini-2\.5-flash-lite)\b/i;

function extractHostname(baseUrl?: string): string {
  if (!baseUrl) {
    return "";
  }
  try {
    return new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return "";
  }
}

export function classifyModelTier(
  profile: ModelWidgetProfileInput,
  model?: string | null,
): ModelWidgetTier {
  if (
    LOCAL_RUNTIME_PROFILE_PATTERN.test(profile.id) ||
    LOCAL_RUNTIME_PROFILE_PATTERN.test(profile.label)
  ) {
    return "small_or_local";
  }

  const host = extractHostname(profile.baseUrl);
  const isLoopbackHost =
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host === "[::1]" ||
    host.startsWith("127.");
  if (
    isLoopbackHost ||
    (!host && profile.baseUrl && LOOPBACK_BASE_URL_PATTERN.test(profile.baseUrl))
  ) {
    return "small_or_local";
  }
  if (
    profile.driver === "native-llm" &&
    profile.capabilities !== undefined &&
    !profile.capabilities.reasoningEffort &&
    !profile.capabilities.images &&
    !FRONTIER_CLOUD_HOSTS.has(host)
  ) {
    return "small_or_local";
  }

  const normalizedModel = (model ?? "").trim().toLowerCase();
  if (normalizedModel.length > 0) {
    if (
      LOCAL_MODEL_PREFIX_PATTERN.test(normalizedModel) ||
      SMALL_MODEL_NAME_PATTERN.test(normalizedModel) ||
      SMALL_PARAMETER_SIZE_PATTERN.test(normalizedModel) ||
      SMALL_CLOUD_MODEL_PATTERN.test(normalizedModel)
    ) {
      return "small_or_local";
    }
    if (/:latest$/i.test(normalizedModel)) {
      const baseModelName = normalizedModel
        .replace(/:latest$/i, "")
        .replace(/^(?:[^/]+\/)+/, "");
      if (
        !EXPLICIT_FRONTIER_LATEST_PATTERN.test(baseModelName) ||
        SMALL_PARAMETER_SIZE_PATTERN.test(baseModelName)
      ) {
        return "small_or_local";
      }
    }
  }

  return "frontier";
}

export function isFrontierWidgetCapable(
  profile: ModelWidgetProfileInput,
  model?: string | null,
): boolean {
  return classifyModelTier(profile, model) === "frontier";
}
