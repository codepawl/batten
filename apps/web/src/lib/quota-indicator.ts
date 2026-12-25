import type { ProviderQuotaSnapshot, QuotaBucket, UsageReport } from "./types";

export type LowQuotaLevel = "warn" | "critical";
export type QuotaTone = "ok" | "warn" | "bad";

export interface QuotaBucketView {
  id: string;
  label: string;
  remainingPercent: number;
  tone: QuotaTone;
  resetText: string | null;
}

export interface ProviderQuotaGroupView {
  groupLabel: string | null;
  buckets: QuotaBucketView[];
}

export interface ProviderTopModelView {
  model: string;
  turns: number;
  totalTokens: number;
}

export interface ProviderQuotaSummary {
  profileId: string;
  displayName: string;
  status: ProviderQuotaSnapshot["status"];
  planLabel: string | null;
  reason: string | null;
  lowestPercent: number | null;
  tone: QuotaTone;
  hasDistinctGroups: boolean;
  groups: ProviderQuotaGroupView[];
  turns: number;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  avgDurationMs: number;
  sharePercent: number;
  topModels: ProviderTopModelView[];
}

export interface ModelRowQuota {
  remainingPercent: number;
  tone: QuotaTone;
  label: string;
  resetText: string | null;
  tooltip: string;
  hasDistinctGroups: boolean;
}

export interface LowQuotaIndicator {
  level: LowQuotaLevel;
  remainingPercent: number;
  bucketLabel: string;
  groupLabel: string | null;
  resetText: string | null;
  tooltip: string;
}

const WARN_THRESHOLD_PERCENT = 25;
const CRITICAL_THRESHOLD_PERCENT = 5;

export function resolveQuotaTone(remainingPercent: number): QuotaTone {
  const clamped = Math.max(0, Math.min(100, Math.round(remainingPercent)));
  if (clamped <= CRITICAL_THRESHOLD_PERCENT) {
    return "bad";
  }
  if (clamped <= WARN_THRESHOLD_PERCENT) {
    return "warn";
  }
  return "ok";
}

function formatResetCountdown(resetAt: string | null, nowMs: number): string | null {
  if (!resetAt) {
    return null;
  }
  const targetMs = Date.parse(resetAt);
  if (!Number.isFinite(targetMs)) {
    return null;
  }
  const diffMs = targetMs - nowMs;
  if (diffMs <= 0) {
    return "resetting soon";
  }
  const totalMinutes = Math.max(1, Math.round(diffMs / 60_000));
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) {
    return hours > 0 ? `resets in ${days}d ${hours}h` : `resets in ${days}d`;
  }
  if (hours > 0) {
    return minutes > 0 ? `resets in ${hours}h ${minutes}m` : `resets in ${hours}h`;
  }
  return `resets in ${minutes}m`;
}

export function formatQuotaResetLabel(
  resetAt: string | null,
  nowMs = Date.now(),
): string | null {
  const countdown = formatResetCountdown(resetAt, nowMs);
  if (!countdown) {
    return null;
  }
  return countdown.charAt(0).toUpperCase() + countdown.slice(1);
}

function matchesModelGroup(groupLabel: string | undefined, modelId: string | null): boolean {
  if (!groupLabel || !modelId) {
    return false;
  }
  const group = groupLabel.toLowerCase();
  const model = modelId.toLowerCase();
  if (model.includes("gemini")) {
    return group.includes("gemini");
  }
  if (
    model.includes("claude") ||
    model.includes("opus") ||
    model.includes("sonnet") ||
    model.includes("haiku")
  ) {
    return group.includes("claude");
  }
  if (model.includes("gpt") || /^o[134](?:\b|-)/i.test(model) || model.includes("codex")) {
    return group.includes("gpt") || group.includes("openai") || group.includes("codex");
  }
  return group.includes(model);
}

function selectRelevantBuckets(
  snapshot: ProviderQuotaSnapshot,
  modelId: string | null,
): QuotaBucket[] {
  const active = snapshot.buckets.filter(
    (bucket) => !bucket.disabled && Number.isFinite(bucket.remainingPercent),
  );
  if (active.length === 0) {
    return [];
  }
  const hasGroups = active.some((bucket) => Boolean(bucket.groupLabel));
  if (hasGroups && modelId) {
    const matched = active.filter((bucket) => matchesModelGroup(bucket.groupLabel, modelId));
    if (matched.length > 0) {
      return matched;
    }
  }
  return active;
}

export function resolveLowQuotaIndicator(
  report: UsageReport | null | undefined,
  profileId: string | null | undefined,
  modelId: string | null | undefined,
  nowMs = Date.now(),
): LowQuotaIndicator | null {
  if (!report?.quotas || !profileId) {
    return null;
  }
  const snapshot = report.quotas.find(
    (entry) => entry.profileId === profileId && entry.status === "available",
  );
  if (!snapshot) {
    return null;
  }
  const candidates = selectRelevantBuckets(snapshot, modelId ?? null);
  if (candidates.length === 0) {
    return null;
  }
  let lowest = candidates[0]!;
  for (let index = 1; index < candidates.length; index += 1) {
    const current = candidates[index]!;
    if (current.remainingPercent < lowest.remainingPercent) {
      lowest = current;
    }
  }
  const remaining = Math.max(0, Math.min(100, Math.round(lowest.remainingPercent)));
  if (remaining > WARN_THRESHOLD_PERCENT) {
    return null;
  }
  const level: LowQuotaLevel = remaining <= CRITICAL_THRESHOLD_PERCENT ? "critical" : "warn";
  const resetText = formatResetCountdown(lowest.resetAt, nowMs);
  const label = lowest.groupLabel ? `${lowest.groupLabel} ${lowest.label}` : lowest.label;
  const heading = remaining === 0 ? "Quota exhausted" : "Quota low";
  const detailParts = [label, resetText].filter((part): part is string => Boolean(part));
  const tooltip =
    detailParts.length > 0
      ? `${heading}: ${remaining}% remaining (${detailParts.join(", ")})`
      : `${heading}: ${remaining}% remaining`;

  return {
    level,
    remainingPercent: remaining,
    bucketLabel: lowest.label,
    groupLabel: lowest.groupLabel ?? null,
    resetText,
    tooltip,
  };
}

export function resolveProviderQuotaSummary(
  report: UsageReport | null | undefined,
  profileId: string | null | undefined,
  nowMs = Date.now(),
): ProviderQuotaSummary | null {
  if (!report || !profileId) {
    return null;
  }
  const snapshot = report.quotas?.find((entry) => entry.profileId === profileId) ?? null;
  const localProvider = report.providers.find((entry) => entry.profileId === profileId) ?? null;
  if (!snapshot && !localProvider) {
    return null;
  }
  const turns = localProvider?.turns ?? 0;
  const totalTokens = localProvider?.totalTokens ?? 0;
  const inputTokens = localProvider?.inputTokens ?? 0;
  const outputTokens = localProvider?.outputTokens ?? 0;
  const avgDurationMs = localProvider?.avgDurationMs ?? 0;
  const sharePercent = localProvider?.sharePercent ?? 0;
  const topModels: ProviderTopModelView[] = (localProvider?.models ?? [])
    .slice()
    .sort((left, right) => {
      if (right.totalTokens !== left.totalTokens) {
        return right.totalTokens - left.totalTokens;
      }
      return right.turns - left.turns;
    })
    .slice(0, 3)
    .map((entry) => ({
      model: entry.model,
      turns: entry.turns,
      totalTokens: entry.totalTokens,
    }));
  if (!snapshot) {
    return {
      profileId,
      displayName: localProvider!.displayName,
      status: "unsupported",
      planLabel: null,
      reason: null,
      lowestPercent: null,
      tone: "ok",
      hasDistinctGroups: false,
      groups: [],
      turns,
      totalTokens,
      inputTokens,
      outputTokens,
      avgDurationMs,
      sharePercent,
      topModels,
    };
  }
  if (snapshot.status !== "available") {
    return {
      profileId: snapshot.profileId,
      displayName: snapshot.displayName,
      status: snapshot.status,
      planLabel: snapshot.planLabel,
      reason: snapshot.reason,
      lowestPercent: null,
      tone: "ok",
      hasDistinctGroups: false,
      groups: [],
      turns,
      totalTokens,
      inputTokens,
      outputTokens,
      avgDurationMs,
      sharePercent,
      topModels,
    };
  }

  const active = snapshot.buckets.filter(
    (bucket) => !bucket.disabled && Number.isFinite(bucket.remainingPercent),
  );
  const groupMap = new Map<string, ProviderQuotaGroupView>();
  let lowestPercent: number | null = null;
  for (const bucket of active) {
    const remaining = Math.max(0, Math.min(100, Math.round(bucket.remainingPercent)));
    if (lowestPercent === null || remaining < lowestPercent) {
      lowestPercent = remaining;
    }
    const key = bucket.groupLabel ?? "__ungrouped__";
    let group = groupMap.get(key);
    if (!group) {
      group = { groupLabel: bucket.groupLabel ?? null, buckets: [] };
      groupMap.set(key, group);
    }
    group.buckets.push({
      id: bucket.id,
      label: bucket.label,
      remainingPercent: remaining,
      tone: resolveQuotaTone(remaining),
      resetText: formatQuotaResetLabel(bucket.resetAt, nowMs),
    });
  }
  const groups = Array.from(groupMap.values());
  const distinctNamedGroups = groups.filter((entry) => Boolean(entry.groupLabel)).length;

  return {
    profileId: snapshot.profileId,
    displayName: snapshot.displayName,
    status: "available",
    planLabel: snapshot.planLabel,
    reason: snapshot.reason,
    lowestPercent,
    tone: lowestPercent === null ? "ok" : resolveQuotaTone(lowestPercent),
    hasDistinctGroups: distinctNamedGroups >= 2,
    groups,
    turns,
    totalTokens,
    inputTokens,
    outputTokens,
    avgDurationMs,
    sharePercent,
    topModels,
  };
}

export function resolveModelRowQuota(
  report: UsageReport | null | undefined,
  profileId: string | null | undefined,
  modelId: string | null | undefined,
  nowMs = Date.now(),
): ModelRowQuota | null {
  if (!report?.quotas || !profileId) {
    return null;
  }
  const snapshot = report.quotas.find(
    (entry) => entry.profileId === profileId && entry.status === "available",
  );
  if (!snapshot) {
    return null;
  }
  const active = snapshot.buckets.filter(
    (bucket) => !bucket.disabled && Number.isFinite(bucket.remainingPercent),
  );
  if (active.length === 0) {
    return null;
  }
  const namedGroups = new Set(
    active.map((bucket) => bucket.groupLabel).filter((entry): entry is string => Boolean(entry)),
  );
  const candidates = selectRelevantBuckets(snapshot, modelId ?? null);
  if (candidates.length === 0) {
    return null;
  }
  let lowest = candidates[0]!;
  for (let index = 1; index < candidates.length; index += 1) {
    const current = candidates[index]!;
    if (current.remainingPercent < lowest.remainingPercent) {
      lowest = current;
    }
  }
  const remaining = Math.max(0, Math.min(100, Math.round(lowest.remainingPercent)));
  const resetText = formatQuotaResetLabel(lowest.resetAt, nowMs);
  const label = lowest.groupLabel ? `${lowest.groupLabel} ${lowest.label}` : lowest.label;
  const tooltip = resetText
    ? `${remaining}% left (${label}, ${resetText.toLowerCase()})`
    : `${remaining}% left (${label})`;
  return {
    remainingPercent: remaining,
    tone: resolveQuotaTone(remaining),
    label: lowest.label,
    resetText,
    tooltip,
    hasDistinctGroups: namedGroups.size >= 2,
  };
}

export const USAGE_CACHE_STORAGE_KEY = "batten-usage-report-v1";

function resolveDefaultStorage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

function isValidUsageReport(value: unknown): value is UsageReport {
  if (!value || typeof value !== "object") {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate["window"] === "string" &&
    Array.isArray(candidate["providers"]) &&
    candidate["totals"] !== null &&
    typeof candidate["totals"] === "object"
  );
}

export function readCachedUsageReport(storage: Storage | null = resolveDefaultStorage()): UsageReport | null {
  if (!storage) {
    return null;
  }
  try {
    const raw = storage.getItem(USAGE_CACHE_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") {
      return null;
    }
    const record = parsed as Record<string, unknown>;
    const report = record["report"] ?? record;
    return isValidUsageReport(report) ? report : null;
  } catch {
    return null;
  }
}

export function writeCachedUsageReport(
  report: UsageReport,
  storage: Storage | null = resolveDefaultStorage(),
): void {
  if (!storage) {
    return;
  }
  try {
    storage.setItem(
      USAGE_CACHE_STORAGE_KEY,
      JSON.stringify({
        cachedAt: Date.now(),
        report,
      }),
    );
  } catch {
    // Ignore storage quota or serialization errors.
  }
}
