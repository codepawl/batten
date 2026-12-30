import type { Database } from "bun:sqlite";
import { estimateTokenCostUsd } from "../model-pricing";
import { decodePayload } from "./codec";
import type {
  ModelUsageSummary,
  ProviderUsageSummary,
  RecentUsageEntry,
  StoredToolCallNodeRow,
  StoredUsageNodeRow,
  ToolActivityBucket,
  ToolActivitySummary,
  TopThreadUsage,
  UsageSummary,
  UsageTimeBucket,
} from "./types";

interface ProviderAccumulator {
  profileId: string;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  estimatedCostUsd: number;
  cacheSavingsUsd: number;
  pricedTurns: number;
  unpricedTurns: number;
  durationSum: number;
  durationCount: number;
  lastUsedAt: string | null;
  models: Map<string, ModelUsageSummary>;
}

interface ThreadAccumulator {
  threadId: string;
  title: string;
  profileId: string;
  turns: number;
  totalTokens: number;
  estimatedCostUsd: number;
  cacheSavingsUsd: number;
}

interface BucketAccumulator {
  bucketStartIso: string;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  durationSum: number;
  durationCount: number;
  byProvider: Record<string, { tokens: number; turns: number }>;
  byModel: Record<string, { tokens: number; turns: number }>;
}

function summarizeToolActivity(
  database: Database,
  sinceIso: string | undefined,
  bucketAccumulators: BucketAccumulator[],
  startBucketMs: number,
  stepMs: number,
): ToolActivitySummary {
  const hasSince = Boolean(sinceIso && sinceIso.trim().length > 0);
  const toolQuery = hasSince
    ? `SELECT created_at, payload_codec, payload_data
       FROM nodes
       WHERE kind = 'tool_call' AND created_at >= ?
       ORDER BY created_at ASC`
    : `SELECT created_at, payload_codec, payload_data
       FROM nodes
       WHERE kind = 'tool_call'
       ORDER BY created_at ASC`;
  const toolStatement = database.query(toolQuery);
  const toolRows = (hasSince ? toolStatement.all(sinceIso!) : toolStatement.all()) as StoredToolCallNodeRow[];

  const toolTotals = new Map<string, number>();
  const parsedToolCalls: Array<{ timestampMs: number; name: string }> = [];
  for (const row of toolRows) {
    let payload: Record<string, unknown> = {};
    try {
      payload = decodePayload(row.payload_codec, row.payload_data);
    } catch {
      payload = {};
    }
    const rawName = payload["toolName"] ?? payload["name"];
    const toolName =
      typeof rawName === "string" && rawName.trim().length > 0 ? rawName.trim() : "other";
    const timestampMs = Date.parse(row.created_at);
    if (!Number.isFinite(timestampMs)) {
      continue;
    }
    toolTotals.set(toolName, (toolTotals.get(toolName) ?? 0) + 1);
    parsedToolCalls.push({ timestampMs, name: toolName });
  }

  const sortedToolEntries = Array.from(toolTotals.entries()).sort(
    (left, right) => right[1] - left[1] || left[0].localeCompare(right[0]),
  );
  const primaryToolNames = sortedToolEntries.slice(0, 4).map(([name]) => name);
  const primaryToolSet = new Set(primaryToolNames);
  const otherTotal = sortedToolEntries.slice(4).reduce((sum, [, count]) => sum + count, 0);
  const topTools = [
    ...sortedToolEntries.slice(0, 4).map(([name, calls]) => ({ name, calls })),
    ...(otherTotal > 0 ? [{ name: "Other", calls: otherTotal }] : []),
  ];
  const toolSeries: ToolActivityBucket[] = bucketAccumulators.map((bucket) => ({
    bucketStartIso: bucket.bucketStartIso,
    total: 0,
    byTool: {},
  }));
  for (const call of parsedToolCalls) {
    const bucketIndex = Math.floor((call.timestampMs - startBucketMs) / stepMs);
    if (bucketIndex < 0 || bucketIndex >= toolSeries.length) {
      continue;
    }
    const targetBucket = toolSeries[bucketIndex]!;
    const label = primaryToolSet.has(call.name) ? call.name : "Other";
    targetBucket.total += 1;
    targetBucket.byTool[label] = (targetBucket.byTool[label] ?? 0) + 1;
  }

  return {
    totalCalls: parsedToolCalls.length,
    topTools,
    series: toolSeries,
  };
}

export function summarizeUsage(
  database: Database,
  options?: {
    sinceIso?: string;
    recentLimit?: number;
    bucketGranularity?: "hour" | "day";
    bucketCount?: number;
    nowMs?: number;
  },
): UsageSummary {
  const recentLimit = Math.max(1, Math.min(100, Math.trunc(options?.recentLimit ?? 25)));
  const granularity: "hour" | "day" = options?.bucketGranularity ?? "day";
  const stepMs = granularity === "hour" ? 3_600_000 : 86_400_000;
  const referenceNowMs = options?.nowMs ?? Date.now();
  const endBucketMs = Math.floor(referenceNowMs / stepMs) * stepMs;
  const hasSince = Boolean(options?.sinceIso && options.sinceIso.trim().length > 0);
  const query = hasSince
    ? `SELECT n.id, n.thread_id, t.title AS thread_title, n.profile_id, n.model, n.created_at, n.payload_codec, n.payload_data
       FROM nodes n
       LEFT JOIN threads t ON t.id = n.thread_id
       WHERE n.kind = 'assistant_message' AND n.undone_by_checkpoint_id IS NULL AND n.created_at >= ?
       ORDER BY n.created_at DESC`
    : `SELECT n.id, n.thread_id, t.title AS thread_title, n.profile_id, n.model, n.created_at, n.payload_codec, n.payload_data
       FROM nodes n
       LEFT JOIN threads t ON t.id = n.thread_id
       WHERE n.kind = 'assistant_message' AND n.undone_by_checkpoint_id IS NULL
       ORDER BY n.created_at DESC`;
  const statement = database.query(query);
  const rows = (hasSince ? statement.all(options!.sinceIso!) : statement.all()) as StoredUsageNodeRow[];

  const threadIds = new Set<string>();
  let totalTurns = 0;
  let totalInput = 0;
  let totalOutput = 0;
  let totalCached = 0;
  let totalEstimatedCostUsd = 0;
  let totalCacheSavingsUsd = 0;
  let totalPricedTurns = 0;
  let totalUnpricedTurns = 0;

  const providersMap = new Map<string, ProviderAccumulator>();
  const threadAccumulators = new Map<string, ThreadAccumulator>();
  const recent: RecentUsageEntry[] = [];

  let earliestRowMs = endBucketMs;
  for (const row of rows) {
    const parsedMs = Date.parse(row.created_at);
    if (Number.isFinite(parsedMs) && parsedMs < earliestRowMs) {
      earliestRowMs = parsedMs;
    }
  }
  const requestedCount = options?.bucketCount;
  const bucketCount =
    typeof requestedCount === "number" && Number.isFinite(requestedCount) && requestedCount > 0
      ? Math.max(1, Math.min(90, Math.trunc(requestedCount)))
      : granularity === "hour"
        ? 24
        : Math.max(
            7,
            Math.min(
              30,
              Math.floor((endBucketMs - Math.floor(earliestRowMs / stepMs) * stepMs) / stepMs) + 1,
            ),
          );
  const startBucketMs = endBucketMs - (bucketCount - 1) * stepMs;
  const bucketAccumulators: BucketAccumulator[] = Array.from({ length: bucketCount }, (_, index) => ({
    bucketStartIso: new Date(startBucketMs + index * stepMs).toISOString(),
    turns: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    durationSum: 0,
    durationCount: 0,
    byProvider: {},
    byModel: {},
  }));

  for (const row of rows) {
    let payload: Record<string, unknown> = {};
    try {
      payload = decodePayload(row.payload_codec, row.payload_data);
    } catch {
      payload = {};
    }
    const usageRaw = payload["usage"];
    const usageRecord =
      usageRaw && typeof usageRaw === "object" ? (usageRaw as Record<string, unknown>) : null;
    const inputTokens =
      usageRecord &&
      typeof usageRecord["inputTokens"] === "number" &&
      Number.isFinite(usageRecord["inputTokens"])
        ? Math.max(0, Math.trunc(usageRecord["inputTokens"]))
        : 0;
    const outputTokens =
      usageRecord &&
      typeof usageRecord["outputTokens"] === "number" &&
      Number.isFinite(usageRecord["outputTokens"])
        ? Math.max(0, Math.trunc(usageRecord["outputTokens"]))
        : 0;
    const cachedCandidate =
      usageRecord && typeof usageRecord["cachedTokens"] === "number"
        ? usageRecord["cachedTokens"]
        : usageRecord && typeof usageRecord["cachedReadTokens"] === "number"
          ? usageRecord["cachedReadTokens"]
          : 0;
    const cachedTokens = Number.isFinite(cachedCandidate)
      ? Math.max(0, Math.trunc(cachedCandidate))
      : 0;
    const turnTotalTokens = inputTokens + outputTokens;
    const durationRaw = payload["durationMs"];
    const durationMs =
      typeof durationRaw === "number" && Number.isFinite(durationRaw) && durationRaw >= 0
        ? Math.round(durationRaw)
        : null;

    const profileId =
      row.profile_id && row.profile_id.trim().length > 0 ? row.profile_id : "unknown";
    const modelName = row.model && row.model.trim().length > 0 ? row.model : "default";
    const costEstimate = estimateTokenCostUsd({
      model: modelName,
      profileId,
      inputTokens,
      outputTokens,
      cachedTokens,
    });
    const turnCostUsd = costEstimate.costUsd ?? 0;
    const turnSavingsUsd = costEstimate.savingsFromCacheUsd;

    threadIds.add(row.thread_id);
    totalTurns += 1;
    totalInput += inputTokens;
    totalOutput += outputTokens;
    totalCached += cachedTokens;
    if (costEstimate.matched) {
      totalEstimatedCostUsd += turnCostUsd;
      totalCacheSavingsUsd += turnSavingsUsd;
      totalPricedTurns += 1;
    } else {
      totalUnpricedTurns += 1;
    }

    const rowTimestampMs = Date.parse(row.created_at);
    if (Number.isFinite(rowTimestampMs)) {
      const bucketIndex = Math.floor((rowTimestampMs - startBucketMs) / stepMs);
      if (bucketIndex >= 0 && bucketIndex < bucketAccumulators.length) {
        const targetBucket = bucketAccumulators[bucketIndex]!;
        targetBucket.turns += 1;
        targetBucket.inputTokens += inputTokens;
        targetBucket.outputTokens += outputTokens;
        targetBucket.totalTokens += turnTotalTokens;
        if (durationMs !== null) {
          targetBucket.durationSum += durationMs;
          targetBucket.durationCount += 1;
        }
        const existingProvider = targetBucket.byProvider[profileId];
        if (existingProvider) {
          existingProvider.tokens += turnTotalTokens;
          existingProvider.turns += 1;
        } else {
          targetBucket.byProvider[profileId] = { tokens: turnTotalTokens, turns: 1 };
        }
        const existingModel = targetBucket.byModel[modelName];
        if (existingModel) {
          existingModel.tokens += turnTotalTokens;
          existingModel.turns += 1;
        } else {
          targetBucket.byModel[modelName] = { tokens: turnTotalTokens, turns: 1 };
        }
      }
    }

    const existingThread = threadAccumulators.get(row.thread_id);
    if (existingThread) {
      existingThread.turns += 1;
      existingThread.totalTokens += turnTotalTokens;
      existingThread.estimatedCostUsd += turnCostUsd;
      existingThread.cacheSavingsUsd += turnSavingsUsd;
    } else {
      threadAccumulators.set(row.thread_id, {
        threadId: row.thread_id,
        title: row.thread_title ?? "Untitled thread",
        profileId,
        turns: 1,
        totalTokens: turnTotalTokens,
        estimatedCostUsd: turnCostUsd,
        cacheSavingsUsd: turnSavingsUsd,
      });
    }

    let accumulator = providersMap.get(profileId);
    if (!accumulator) {
      accumulator = {
        profileId,
        turns: 0,
        inputTokens: 0,
        outputTokens: 0,
        cachedTokens: 0,
        estimatedCostUsd: 0,
        cacheSavingsUsd: 0,
        pricedTurns: 0,
        unpricedTurns: 0,
        durationSum: 0,
        durationCount: 0,
        lastUsedAt: row.created_at,
        models: new Map(),
      };
      providersMap.set(profileId, accumulator);
    }
    accumulator.turns += 1;
    accumulator.inputTokens += inputTokens;
    accumulator.outputTokens += outputTokens;
    accumulator.cachedTokens += cachedTokens;
    if (costEstimate.matched) {
      accumulator.estimatedCostUsd += turnCostUsd;
      accumulator.cacheSavingsUsd += turnSavingsUsd;
      accumulator.pricedTurns += 1;
    } else {
      accumulator.unpricedTurns += 1;
    }
    if (durationMs !== null) {
      accumulator.durationSum += durationMs;
      accumulator.durationCount += 1;
    }
    if (!accumulator.lastUsedAt || row.created_at > accumulator.lastUsedAt) {
      accumulator.lastUsedAt = row.created_at;
    }

    let modelEntry = accumulator.models.get(modelName);
    if (!modelEntry) {
      modelEntry = {
        model: modelName,
        turns: 0,
        inputTokens: 0,
        outputTokens: 0,
        cachedTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
        cacheSavingsUsd: 0,
      };
      accumulator.models.set(modelName, modelEntry);
    }
    modelEntry.turns += 1;
    modelEntry.inputTokens += inputTokens;
    modelEntry.outputTokens += outputTokens;
    modelEntry.cachedTokens += cachedTokens;
    modelEntry.totalTokens += turnTotalTokens;
    modelEntry.estimatedCostUsd += turnCostUsd;
    modelEntry.cacheSavingsUsd += turnSavingsUsd;

    if (recent.length < recentLimit) {
      recent.push({
        nodeId: row.id,
        threadId: row.thread_id,
        threadTitle: row.thread_title ?? "Untitled thread",
        profileId,
        model: modelName,
        inputTokens,
        outputTokens,
        cachedTokens,
        totalTokens: turnTotalTokens,
        estimatedCostUsd: costEstimate.costUsd,
        cacheSavingsUsd: turnSavingsUsd,
        durationMs,
        createdAt: row.created_at,
      });
    }
  }

  const byProvider: ProviderUsageSummary[] = Array.from(providersMap.values())
    .map((accumulator) => ({
      profileId: accumulator.profileId,
      turns: accumulator.turns,
      inputTokens: accumulator.inputTokens,
      outputTokens: accumulator.outputTokens,
      cachedTokens: accumulator.cachedTokens,
      totalTokens: accumulator.inputTokens + accumulator.outputTokens,
      estimatedCostUsd: accumulator.estimatedCostUsd,
      cacheSavingsUsd: accumulator.cacheSavingsUsd,
      pricedTurns: accumulator.pricedTurns,
      unpricedTurns: accumulator.unpricedTurns,
      avgDurationMs:
        accumulator.durationCount > 0
          ? Math.round(accumulator.durationSum / accumulator.durationCount)
          : null,
      lastUsedAt: accumulator.lastUsedAt,
      models: Array.from(accumulator.models.values()).sort(
        (first, second) => second.totalTokens - first.totalTokens || second.turns - first.turns,
      ),
    }))
    .sort((first, second) => second.totalTokens - first.totalTokens || second.turns - first.turns);

  const series: UsageTimeBucket[] = bucketAccumulators.map((bucket) => ({
    bucketStartIso: bucket.bucketStartIso,
    turns: bucket.turns,
    inputTokens: bucket.inputTokens,
    outputTokens: bucket.outputTokens,
    totalTokens: bucket.totalTokens,
    avgDurationMs:
      bucket.durationCount > 0 ? Math.round(bucket.durationSum / bucket.durationCount) : null,
    byProvider: bucket.byProvider,
    byModel: bucket.byModel,
  }));

  const grandTotalTokens = totalInput + totalOutput;
  const topThreads: TopThreadUsage[] = Array.from(threadAccumulators.values())
    .sort((left, right) => right.totalTokens - left.totalTokens || right.turns - left.turns)
    .slice(0, 10)
    .map((entry) => ({
      ...entry,
      sharePercent:
        grandTotalTokens > 0
          ? Number(((entry.totalTokens / grandTotalTokens) * 100).toFixed(1))
          : totalTurns > 0
            ? Number(((entry.turns / totalTurns) * 100).toFixed(1))
            : 0,
    }));

  const toolActivity = summarizeToolActivity(
    database,
    options?.sinceIso,
    bucketAccumulators,
    startBucketMs,
    stepMs,
  );

  return {
    totals: {
      turns: totalTurns,
      inputTokens: totalInput,
      outputTokens: totalOutput,
      cachedTokens: totalCached,
      totalTokens: grandTotalTokens,
      threadsCount: threadIds.size,
      estimatedCostUsd: totalEstimatedCostUsd,
      cacheSavingsUsd: totalCacheSavingsUsd,
      pricedTurns: totalPricedTurns,
      unpricedTurns: totalUnpricedTurns,
    },
    series,
    byProvider,
    recent,
    topThreads,
    toolActivity,
  };
}
