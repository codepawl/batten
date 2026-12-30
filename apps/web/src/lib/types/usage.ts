export type UsageWindow = "24h" | "7d" | "30d" | "all";

export interface ModelUsageItem {
  model: string;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  totalTokens: number;
}

export interface ProviderUsageItem {
  profileId: string;
  displayName: string;
  driver: string;
  ready: boolean;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  totalTokens: number;
  estimatedCostUsd?: number;
  cacheSavingsUsd?: number;
  pricedTurns?: number;
  unpricedTurns?: number;
  sharePercent: number;
  avgDurationMs: number | null;
  lastUsedAt: string | null;
  models: ModelUsageItem[];
}

export interface RecentUsageItem {
  nodeId: string;
  threadId: string;
  threadTitle: string;
  profileId: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  totalTokens: number;
  estimatedCostUsd?: number | null;
  cacheSavingsUsd?: number;
  durationMs: number | null;
  createdAt: string;
}

export type ProviderQuotaStatus =
  | "available"
  | "not_configured"
  | "local"
  | "unsupported"
  | "error";

export interface QuotaBucket {
  id: string;
  groupLabel?: string;
  label: string;
  remainingPercent: number;
  resetAt: string | null;
  disabled?: boolean;
  note?: string | null;
}

export interface ProviderQuotaSnapshot {
  profileId: string;
  displayName: string;
  driver: string;
  ready: boolean;
  status: ProviderQuotaStatus;
  planLabel: string | null;
  reason: string | null;
  buckets: QuotaBucket[];
  fetchedAt: string;
}

export interface UsageTimeBucket {
  bucketStartIso: string;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  avgDurationMs: number | null;
  byProvider?: Record<string, { tokens: number; turns: number }>;
  byModel?: Record<string, { tokens: number; turns: number }>;
}

export interface TopThreadUsage {
  threadId: string;
  title: string;
  profileId: string;
  turns: number;
  totalTokens: number;
  sharePercent: number;
  estimatedCostUsd?: number;
  cacheSavingsUsd?: number;
}

export interface ToolActivityBucket {
  bucketStartIso: string;
  total: number;
  byTool: Record<string, number>;
}

export interface ToolActivitySummary {
  totalCalls: number;
  topTools: Array<{ name: string; calls: number }>;
  series: ToolActivityBucket[];
}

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

export interface UsageReport {
  window: UsageWindow;
  sinceIso: string | null;
  totals: {
    turns: number;
    inputTokens: number;
    outputTokens: number;
    cachedTokens: number;
    totalTokens: number;
    threadsCount: number;
    estimatedCostUsd?: number;
    cacheSavingsUsd?: number;
    pricedTurns?: number;
    unpricedTurns?: number;
  };
  series?: UsageTimeBucket[];
  topThreads?: TopThreadUsage[];
  toolActivity?: ToolActivitySummary;
  approvalTelemetry?: ApprovalTelemetrySummary;
  quotas?: ProviderQuotaSnapshot[];
  providers: ProviderUsageItem[];
  recent: RecentUsageItem[];
}
