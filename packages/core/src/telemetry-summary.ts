import type { TraceEvent } from "./trace-bus";

export interface RecentJudgeCallSummary {
  traceId: string;
  timestamp: string;
  outcome: "allow" | "ask_user" | "error";
  backend: "cache" | "api" | "local";
  cacheHit: boolean;
  modelLabel: string | null;
  durationMs: number;
  commandPreview: string;
  reason: string | null;
  error: string | null;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number | null;
}

export interface JudgeTelemetrySummary {
  calls: number;
  apiCalls: number;
  localCalls: number;
  cacheHits: number;
  errors: number;
  allowCount: number;
  askCount: number;
  avgLatencyMs: number | null;
  p95LatencyMs: number | null;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  lastModelLabel: string | null;
  lastCallAt: string | null;
}

export interface ApprovalTelemetrySummary {
  totalDecisions: number;
  layer1Count: number;
  layer2Count: number;
  layer3JudgeCount: number;
  layer3ManualCount: number;
  autoHandledPercent: number;
  avgLayer1Ms: number | null;
  judge: JudgeTelemetrySummary;
  recentJudgeCalls: RecentJudgeCallSummary[];
}

const LEGACY_DETAIL_PATTERN = /\(L([123])\/(guard|classifier)\)/;
const MAX_RECENT_JUDGE_CALLS = 10;

function readNumericMeta(meta: Record<string, unknown> | undefined, key: string): number {
  const value = meta?.[key];
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

function readOptionalCostMeta(
  meta: Record<string, unknown> | undefined,
  key: string,
): number | null {
  const value = meta?.[key];
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function readStringMeta(
  meta: Record<string, unknown> | undefined,
  key: string,
): string | null {
  const value = meta?.[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function parseDecisionSource(event: TraceEvent): {
  layer: 1 | 2 | 3;
  decidedBy: "guard" | "classifier";
} {
  const metaLayer = event.meta?.["layer"];
  const metaDecidedBy = event.meta?.["decidedBy"];
  if (
    (metaLayer === 1 || metaLayer === 2 || metaLayer === 3) &&
    (metaDecidedBy === "guard" || metaDecidedBy === "classifier")
  ) {
    return { layer: metaLayer, decidedBy: metaDecidedBy };
  }

  const detailMatch = event.detail ? LEGACY_DETAIL_PATTERN.exec(event.detail) : null;
  if (detailMatch?.[1] && detailMatch[2]) {
    return {
      layer: Number(detailMatch[1]) as 1 | 2 | 3,
      decidedBy: detailMatch[2] as "guard" | "classifier",
    };
  }

  if (event.outcome === "deny_and_continue") {
    return { layer: 2, decidedBy: "guard" };
  }
  if (event.outcome === "ask_user") {
    return { layer: 3, decidedBy: "guard" };
  }
  return { layer: 1, decidedBy: "guard" };
}

function resolveJudgeBackend(event: TraceEvent): {
  backend: "cache" | "api" | "local";
  cacheHit: boolean;
} {
  const rawBackend = event.meta?.["backend"];
  const rawCacheHit = event.meta?.["cacheHit"] === true;
  if (rawBackend === "cache" || rawCacheHit) {
    return { backend: "cache", cacheHit: true };
  }
  if (rawBackend === "local") {
    return { backend: "local", cacheHit: false };
  }
  if (rawBackend === "api") {
    return { backend: "api", cacheHit: false };
  }
  const detailLower = (event.detail ?? "").toLowerCase();
  if (detailLower.includes("cache")) {
    return { backend: "cache", cacheHit: true };
  }
  if (detailLower.includes("local")) {
    return { backend: "local", cacheHit: false };
  }
  return { backend: "api", cacheHit: false };
}

function computePercentile(sortedValues: readonly number[], percentile: number): number | null {
  if (sortedValues.length === 0) {
    return null;
  }
  const rank = Math.ceil((percentile / 100) * sortedValues.length) - 1;
  const clampedIndex = Math.max(0, Math.min(sortedValues.length - 1, rank));
  return Math.round(sortedValues[clampedIndex]!);
}

export function summarizeApprovalAndJudgeTelemetry(
  traces: readonly TraceEvent[],
  options?: { sinceIso?: string; threadId?: string },
): ApprovalTelemetrySummary {
  const sinceIso = options?.sinceIso?.trim() || null;
  const threadId = options?.threadId?.trim() || null;

  let totalDecisions = 0;
  let layer1Count = 0;
  let layer2Count = 0;
  let layer3JudgeCount = 0;
  let layer3ManualCount = 0;
  let layer1DurationSum = 0;
  let layer1DurationCount = 0;

  let judgeCalls = 0;
  let apiCalls = 0;
  let localCalls = 0;
  let cacheHits = 0;
  let errors = 0;
  let allowCount = 0;
  let askCount = 0;
  let judgeInputTokens = 0;
  let judgeOutputTokens = 0;
  let judgeCostUsd = 0;
  let lastModelLabel: string | null = null;
  let lastCallAt: string | null = null;
  const nonCacheLatencies: number[] = [];
  const collectedJudgeCalls: RecentJudgeCallSummary[] = [];

  for (const event of traces) {
    if (sinceIso && event.timestamp < sinceIso) {
      continue;
    }
    if (threadId && event.threadId !== threadId) {
      continue;
    }

    if (event.kind === "approval_decision") {
      totalDecisions += 1;
      const source = parseDecisionSource(event);
      if (event.outcome === "ask_user") {
        layer3ManualCount += 1;
      } else if (source.layer === 2 || event.outcome === "deny_and_continue") {
        layer2Count += 1;
      } else if (source.decidedBy === "classifier") {
        layer3JudgeCount += 1;
      } else {
        layer1Count += 1;
        if (typeof event.durationMs === "number" && Number.isFinite(event.durationMs) && event.durationMs >= 0) {
          layer1DurationSum += event.durationMs;
          layer1DurationCount += 1;
        }
      }
      continue;
    }

    if (event.kind === "classifier_call") {
      judgeCalls += 1;
      const { backend, cacheHit } = resolveJudgeBackend(event);
      if (cacheHit) {
        cacheHits += 1;
      } else if (backend === "local") {
        localCalls += 1;
      } else {
        apiCalls += 1;
      }

      const rawOutcome = event.outcome;
      const outcome: "allow" | "ask_user" | "error" =
        rawOutcome === "allow"
          ? "allow"
          : rawOutcome === "error" || Boolean(event.error)
            ? "error"
            : "ask_user";
      if (outcome === "allow") {
        allowCount += 1;
      } else if (outcome === "error") {
        errors += 1;
      } else {
        askCount += 1;
      }

      const durationMs =
        typeof event.durationMs === "number" && Number.isFinite(event.durationMs) && event.durationMs >= 0
          ? Math.round(event.durationMs)
          : 0;
      if (!cacheHit && typeof event.durationMs === "number" && Number.isFinite(event.durationMs) && event.durationMs >= 0) {
        nonCacheLatencies.push(event.durationMs);
      }

      const inputTokens = Math.trunc(readNumericMeta(event.meta, "inputTokens"));
      const outputTokens = Math.trunc(readNumericMeta(event.meta, "outputTokens"));
      const estimatedCostUsd = readOptionalCostMeta(event.meta, "estimatedCostUsd");
      const modelLabel = readStringMeta(event.meta, "modelLabel");
      const commandPreview = readStringMeta(event.meta, "commandPreview") ?? event.detail ?? "";
      const reason = readStringMeta(event.meta, "reason");

      judgeInputTokens += inputTokens;
      judgeOutputTokens += outputTokens;
      if (estimatedCostUsd !== null) {
        judgeCostUsd += estimatedCostUsd;
      }

      if (!lastCallAt || event.timestamp >= lastCallAt) {
        lastCallAt = event.timestamp;
        if (modelLabel) {
          lastModelLabel = modelLabel;
        }
      }

      collectedJudgeCalls.push({
        traceId: event.traceId,
        timestamp: event.timestamp,
        outcome,
        backend,
        cacheHit,
        modelLabel,
        durationMs,
        commandPreview,
        reason,
        error: event.error ?? null,
        inputTokens,
        outputTokens,
        estimatedCostUsd,
      });
    }
  }

  nonCacheLatencies.sort((left, right) => left - right);
  const avgLatencyMs =
    nonCacheLatencies.length > 0
      ? Math.round(
          nonCacheLatencies.reduce((sum, value) => sum + value, 0) / nonCacheLatencies.length,
        )
      : null;
  const p95LatencyMs = computePercentile(nonCacheLatencies, 95);
  const avgLayer1Ms =
    layer1DurationCount > 0 ? Math.round((layer1DurationSum / layer1DurationCount) * 10) / 10 : null;
  const autoHandledPercent =
    totalDecisions > 0
      ? Math.round(((totalDecisions - layer3ManualCount) / totalDecisions) * 1000) / 10
      : 100;

  collectedJudgeCalls.sort((left, right) => right.timestamp.localeCompare(left.timestamp));

  return {
    totalDecisions,
    layer1Count,
    layer2Count,
    layer3JudgeCount,
    layer3ManualCount,
    autoHandledPercent,
    avgLayer1Ms,
    judge: {
      calls: judgeCalls,
      apiCalls,
      localCalls,
      cacheHits,
      errors,
      allowCount,
      askCount,
      avgLatencyMs,
      p95LatencyMs,
      inputTokens: judgeInputTokens,
      outputTokens: judgeOutputTokens,
      estimatedCostUsd: judgeCostUsd,
      lastModelLabel,
      lastCallAt,
    },
    recentJudgeCalls: collectedJudgeCalls.slice(0, MAX_RECENT_JUDGE_CALLS),
  };
}
