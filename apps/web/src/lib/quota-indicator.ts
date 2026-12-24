import type { ProviderQuotaSnapshot, QuotaBucket, UsageReport } from "./types";

export type LowQuotaLevel = "warn" | "critical";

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
