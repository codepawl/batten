import type { ParsedQuotaResult, QuotaBucket } from "./types";

export function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

export function clampPercent(raw: number): number {
  if (!Number.isFinite(raw)) {
    return 0;
  }
  return Math.max(0, Math.min(100, Math.round(raw)));
}

function formatPlanType(rawPlan: string | undefined): string | null {
  if (!rawPlan || rawPlan.trim().length === 0) {
    return null;
  }
  const normalized = rawPlan.trim().toLowerCase();
  if (normalized === "prolite") {
    return "Pro Lite";
  }
  if (normalized === "plus") {
    return "Plus";
  }
  if (normalized === "pro") {
    return "Pro";
  }
  if (normalized === "team") {
    return "Team";
  }
  if (normalized === "enterprise") {
    return "Enterprise";
  }
  if (normalized === "free") {
    return "Free";
  }
  return normalized
    .split(/[_\-\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function formatCodexWindowLabel(windowDurationMins: number | null, fallbackLabel: string): string {
  if (windowDurationMins === null || !Number.isFinite(windowDurationMins) || windowDurationMins <= 0) {
    return fallbackLabel;
  }
  if (windowDurationMins >= 10_000) {
    return "Weekly limit";
  }
  if (windowDurationMins === 300) {
    return "5-hour limit";
  }
  if (windowDurationMins >= 1_440) {
    const days = Math.round(windowDurationMins / 1_440);
    return `${days}-day limit`;
  }
  const hours = Math.max(1, Math.round(windowDurationMins / 60));
  return `${hours}-hour limit`;
}

function unixSecondsOrMsToIso(rawValue: unknown): string | null {
  if (typeof rawValue !== "number" || !Number.isFinite(rawValue) || rawValue <= 0) {
    return null;
  }
  const milliseconds = rawValue < 1_000_000_000_000 ? rawValue * 1000 : rawValue;
  const date = new Date(milliseconds);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function parseAgyUsageOutput(rawStdout: string): ParsedQuotaResult | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawStdout);
  } catch {
    return null;
  }
  const root = asRecord(parsed);
  const command = asRecord(root["command"]);
  const data = asRecord(command["data"]);
  const groups = data["groups"];
  if (!Array.isArray(groups)) {
    return null;
  }

  const buckets: QuotaBucket[] = [];
  for (const rawGroup of groups) {
    const group = asRecord(rawGroup);
    const groupLabel =
      typeof group["name"] === "string" && group["name"].trim().length > 0
        ? group["name"].trim()
        : undefined;
    const rawBuckets = group["buckets"];
    if (!Array.isArray(rawBuckets)) {
      continue;
    }

    const groupBuckets: Array<{ sortRank: number; bucket: QuotaBucket }> = [];
    for (const rawBucket of rawBuckets) {
      const bucketRecord = asRecord(rawBucket);
      const id =
        typeof bucketRecord["id"] === "string" && bucketRecord["id"].trim().length > 0
          ? bucketRecord["id"].trim()
          : `${groupLabel ?? "group"}-${groupBuckets.length}`;
      const windowKind =
        typeof bucketRecord["window"] === "string" ? bucketRecord["window"].trim() : "";
      const label =
        windowKind === "5h"
          ? "5-hour limit"
          : windowKind === "weekly"
            ? "Weekly limit"
            : typeof bucketRecord["name"] === "string" && bucketRecord["name"].trim().length > 0
              ? bucketRecord["name"].trim()
              : "Limit";
      const remainingFraction =
        typeof bucketRecord["remaining_fraction"] === "number"
          ? bucketRecord["remaining_fraction"]
          : 0;
      const disabled = Boolean(bucketRecord["disabled"]);
      const remainingPercent = clampPercent(remainingFraction * 100);
      const resetAt =
        typeof bucketRecord["reset_time"] === "string" && bucketRecord["reset_time"].trim().length > 0
          ? bucketRecord["reset_time"].trim()
          : null;
      const note = disabled
        ? "Paused until weekly reset"
        : remainingPercent === 0
          ? "Limit reached"
          : null;
      const sortRank = windowKind === "5h" ? 0 : windowKind === "weekly" ? 1 : 2;
      groupBuckets.push({
        sortRank,
        bucket: {
          id,
          ...(groupLabel ? { groupLabel } : {}),
          label,
          remainingPercent,
          resetAt,
          disabled,
          note,
        },
      });
    }

    groupBuckets.sort((first, second) => first.sortRank - second.sortRank);
    for (const item of groupBuckets) {
      buckets.push(item.bucket);
    }
  }

  return {
    planLabel: null,
    buckets,
  };
}

export function parseCodexRateLimitsResult(result: unknown): ParsedQuotaResult | null {
  const root = asRecord(result);
  const rateLimits = asRecord(root["rateLimits"]);
  if (Object.keys(rateLimits).length === 0) {
    return null;
  }

  const planLabel = formatPlanType(
    typeof rateLimits["planType"] === "string" ? rateLimits["planType"] : undefined,
  );
  const entries: Array<{ durationRank: number; bucket: QuotaBucket }> = [];
  const windowKeys: Array<{ key: "primary" | "secondary"; fallbackLabel: string }> = [
    { key: "primary", fallbackLabel: "Primary limit" },
    { key: "secondary", fallbackLabel: "Secondary limit" },
  ];

  for (const windowSpec of windowKeys) {
    const rawWindow = rateLimits[windowSpec.key];
    if (!rawWindow || typeof rawWindow !== "object") {
      continue;
    }
    const windowRecord = asRecord(rawWindow);
    const usedPercent =
      typeof windowRecord["usedPercent"] === "number" ? windowRecord["usedPercent"] : 0;
    const durationMins =
      typeof windowRecord["windowDurationMins"] === "number"
        ? windowRecord["windowDurationMins"]
        : null;
    const remainingPercent = clampPercent(100 - usedPercent);
    const resetAt = unixSecondsOrMsToIso(windowRecord["resetsAt"]);
    entries.push({
      durationRank: durationMins ?? Number.MAX_SAFE_INTEGER,
      bucket: {
        id: `codex-${windowSpec.key}`,
        label: formatCodexWindowLabel(durationMins, windowSpec.fallbackLabel),
        remainingPercent,
        resetAt,
        disabled: false,
        note: remainingPercent === 0 ? "Limit reached" : null,
      },
    });
  }

  entries.sort((first, second) => first.durationRank - second.durationRank);
  return {
    planLabel,
    buckets: entries.map((entry) => entry.bucket),
  };
}
