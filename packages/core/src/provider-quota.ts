import { basename } from "node:path";
import { formatProviderDisplayName } from "@batten/protocol";
import { resolveExecutablePath, type ProviderStatus } from "./provider-loader";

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

export interface ParsedQuotaResult {
  planLabel: string | null;
  buckets: QuotaBucket[];
}

export interface ProbeQuotaOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const DEFAULT_TIMEOUT_MS = 5_000;
const STATUS_SORT_ORDER: Record<ProviderQuotaStatus, number> = {
  available: 0,
  local: 1,
  unsupported: 2,
  error: 3,
  not_configured: 4,
};

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function clampPercent(raw: number): number {
  if (!Number.isFinite(raw)) {
    return 0;
  }
  return Math.max(0, Math.min(100, Math.round(raw)));
}

function isLoopbackUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) {
    return false;
  }
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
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

async function runAgyUsageProbe(binaryPath: string, timeoutMs: number): Promise<ParsedQuotaResult | null> {
  const subprocess = Bun.spawn([binaryPath, "usage", "--json"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const stdoutPromise = new Response(subprocess.stdout).text();
    const timeoutPromise = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        try {
          subprocess.kill();
        } catch {
          // Process already exited.
        }
        resolve(null);
      }, timeoutMs);
    });
    const output = await Promise.race([
      stdoutPromise.then(async (text) => {
        const exitCode = await subprocess.exited;
        return exitCode === 0 ? text : null;
      }),
      timeoutPromise,
    ]);
    if (!output) {
      return null;
    }
    return parseAgyUsageOutput(output);
  } catch {
    try {
      subprocess.kill();
    } catch {
      // Ignore kill error.
    }
    return null;
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

async function runCodexRateLimitsProbe(
  binaryPath: string,
  timeoutMs: number,
): Promise<ParsedQuotaResult | null> {
  const subprocess = Bun.spawn([binaryPath, "app-server", "--listen", "stdio://"], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let timedOut = false;

  const writeMessage = (payload: Record<string, unknown>) => {
    subprocess.stdin.write(encoder.encode(`${JSON.stringify({ jsonrpc: "2.0", ...payload })}\n`));
  };

  try {
    writeMessage({
      id: 1,
      method: "initialize",
      params: {
        clientInfo: { name: "batten", version: "0.1.0" },
        capabilities: {},
      },
    });
    writeMessage({ method: "initialized", params: {} });
    writeMessage({ id: 2, method: "account/rateLimits/read", params: {} });

    const reader = subprocess.stdout.getReader();
    let buffer = "";
    const readLoop = async (): Promise<ParsedQuotaResult | null> => {
      try {
        while (!timedOut) {
          const chunk = await reader.read();
          if (chunk.done) {
            return null;
          }
          buffer += decoder.decode(chunk.value, { stream: true });
          let newlineIndex = buffer.indexOf("\n");
          while (newlineIndex >= 0) {
            const line = buffer.slice(0, newlineIndex).trim();
            buffer = buffer.slice(newlineIndex + 1);
            if (line.length > 0) {
              try {
                const parsedLine = asRecord(JSON.parse(line));
                if (parsedLine["id"] === 2 && "result" in parsedLine) {
                  return parseCodexRateLimitsResult(parsedLine["result"]);
                }
                if (parsedLine["id"] === 2 && "error" in parsedLine) {
                  return null;
                }
              } catch {
                // Skip non-JSON diagnostic lines.
              }
            }
            newlineIndex = buffer.indexOf("\n");
          }
        }
        return null;
      } finally {
        reader.releaseLock();
      }
    };

    const timeoutPromise = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true;
        try {
          subprocess.kill();
        } catch {
          // Process already exited.
        }
        resolve(null);
      }, timeoutMs);
    });

    return await Promise.race([readLoop(), timeoutPromise]);
  } catch {
    return null;
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
    try {
      subprocess.kill();
    } catch {
      // Process already exited.
    }
  }
}

function isOpenMathOsProfile(profile: ProviderStatus["profile"]): boolean {
  if (profile.id.toLowerCase().includes("openmath")) {
    return true;
  }
  if (!profile.baseUrl) {
    return false;
  }
  try {
    return new URL(profile.baseUrl).hostname.toLowerCase() === "os.openmathmodel.org";
  } catch {
    return false;
  }
}

export async function probeOpenMathOsQuota(
  baseUrl: string,
  platformKey: string,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl: typeof fetch = fetch,
): Promise<ParsedQuotaResult | null> {
  const root = baseUrl.replace(/\/+$/, "");
  const headers: Record<string, string> = {
    authorization: `Bearer ${platformKey.trim()}`,
    "content-type": "application/json",
  };
  const abortController = new AbortController();
  const timeoutHandle = setTimeout(() => abortController.abort(), timeoutMs);
  try {
    const orgsResponse = await fetchImpl(`${root}/orgs`, {
      method: "POST",
      headers,
      body: JSON.stringify({ limit: 10 }),
      signal: abortController.signal,
    });
    if (!orgsResponse.ok) {
      return null;
    }
    const orgsJson = asRecord(await orgsResponse.json());
    const orgList = Array.isArray(orgsJson["orgs"]) ? orgsJson["orgs"] : [];
    const primaryTeam = asRecord(orgList[0]);
    const teamId = typeof primaryTeam["id"] === "string" ? primaryTeam["id"].trim() : "";
    if (!teamId) {
      return null;
    }
    const usageResponse = await fetchImpl(`${root}/org_model_usage`, {
      method: "POST",
      headers,
      body: JSON.stringify({ team: teamId }),
      signal: abortController.signal,
    });
    if (!usageResponse.ok) {
      return null;
    }
    const usageJson = asRecord(await usageResponse.json());
    const rawWindows = Array.isArray(usageJson["windows"]) ? usageJson["windows"] : [];
    const buckets: QuotaBucket[] = [];
    for (const rawWindow of rawWindows) {
      const windowRecord = asRecord(rawWindow);
      const windowKey = typeof windowRecord["window"] === "string" ? windowRecord["window"] : "";
      const spentUsd = Number(windowRecord["spent_usd"] ?? 0);
      const limitUsd =
        typeof windowRecord["limit_usd"] === "number" ? windowRecord["limit_usd"] : null;
      const resetAt =
        typeof windowRecord["resets_at"] === "string" ? windowRecord["resets_at"] : null;
      if (limitUsd === null || !Number.isFinite(limitUsd) || limitUsd <= 0) {
        continue;
      }
      const remainingPercent = clampPercent((1 - spentUsd / limitUsd) * 100);
      const label =
        windowKey === "5h"
          ? "5-hour limit"
          : windowKey === "week"
            ? "Weekly limit"
            : windowKey || "Quota window";
      buckets.push({
        id: `openmath-${windowKey || buckets.length}`,
        label,
        remainingPercent,
        resetAt,
        disabled: false,
        note: `$${spentUsd.toFixed(2)} / $${limitUsd.toFixed(2)}`,
      });
    }
    const teamName = typeof primaryTeam["name"] === "string" ? primaryTeam["name"].trim() : "";
    return {
      planLabel: teamName || "Open Math OS",
      buckets,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutHandle);
  }
}

export async function probeProviderQuota(
  status: ProviderStatus,
  options: ProbeQuotaOptions = {},
): Promise<ProviderQuotaSnapshot> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchedAt = new Date().toISOString();
  const baseSnapshot = {
    profileId: status.profile.id,
    displayName: formatProviderDisplayName(status.profile),
    driver: status.profile.driver,
    ready: status.ready,
    planLabel: null as string | null,
    buckets: [] as QuotaBucket[],
    fetchedAt,
  };

  if (!status.ready) {
    const reason = status.missingEnvKey
      ? `Missing ${status.missingEnvKey}`
      : status.binaryFound === false
        ? "CLI not installed"
        : "Not configured";
    return {
      ...baseSnapshot,
      status: "not_configured",
      reason,
    };
  }

  if (status.profile.driver === "native-llm") {
    if (isLoopbackUrl(status.profile.baseUrl)) {
      return {
        ...baseSnapshot,
        status: "local",
        reason: "Local runtime (no plan limit)",
      };
    }
    if (isOpenMathOsProfile(status.profile)) {
      const platformKey = process.env["OPENMATHOS_PLATFORM_KEY"]?.trim();
      if (!platformKey) {
        return {
          ...baseSnapshot,
          status: "unsupported",
          reason: "Set OPENMATHOS_PLATFORM_KEY (nuc_oc_) for team quota bars",
        };
      }
      const parsed = await probeOpenMathOsQuota(
        status.profile.baseUrl ?? "https://os.openmathmodel.org/v1",
        platformKey,
        timeoutMs,
        options.fetchImpl,
      );
      if (!parsed || parsed.buckets.length === 0) {
        return {
          ...baseSnapshot,
          status: "error",
          reason: "Could not read Open Math OS team quota",
        };
      }
      return {
        ...baseSnapshot,
        status: "available",
        planLabel: parsed.planLabel,
        reason: null,
        buckets: parsed.buckets,
      };
    }
    return {
      ...baseSnapshot,
      status: "unsupported",
      reason: "Pay-as-you-go API",
    };
  }

  const commandBinary = status.profile.command?.[0];
  if (!commandBinary) {
    return {
      ...baseSnapshot,
      status: "unsupported",
      reason: "Plan quota unavailable from CLI",
    };
  }

  const binaryName = basename(commandBinary);
  const resolvedBinary = resolveExecutablePath(commandBinary) ?? commandBinary;

  if (status.profile.driver === "acp" && /^agy(\.exe)?$/i.test(binaryName)) {
    const parsed = await runAgyUsageProbe(resolvedBinary, timeoutMs);
    if (!parsed || parsed.buckets.length === 0) {
      return {
        ...baseSnapshot,
        status: "error",
        reason: "Could not read plan quota",
      };
    }
    return {
      ...baseSnapshot,
      status: "available",
      planLabel: parsed.planLabel,
      reason: null,
      buckets: parsed.buckets,
    };
  }

  if (status.profile.driver === "codex-rpc" && /^codex(\.exe)?$/i.test(binaryName)) {
    const parsed = await runCodexRateLimitsProbe(resolvedBinary, timeoutMs);
    if (!parsed || parsed.buckets.length === 0) {
      return {
        ...baseSnapshot,
        status: "error",
        reason: "Could not read plan quota",
      };
    }
    return {
      ...baseSnapshot,
      status: "available",
      planLabel: parsed.planLabel,
      reason: null,
      buckets: parsed.buckets,
    };
  }

  return {
    ...baseSnapshot,
    status: "unsupported",
    reason: "Plan quota unavailable from CLI",
  };
}

export async function collectProviderQuotas(
  statuses: ProviderStatus[],
  options: ProbeQuotaOptions = {},
): Promise<ProviderQuotaSnapshot[]> {
  const results = await Promise.all(
    statuses.map((status) => probeProviderQuota(status, options)),
  );
  return results.sort((first, second) => {
    const rankDiff = STATUS_SORT_ORDER[first.status] - STATUS_SORT_ORDER[second.status];
    if (rankDiff !== 0) {
      return rankDiff;
    }
    return first.displayName.localeCompare(second.displayName);
  });
}
