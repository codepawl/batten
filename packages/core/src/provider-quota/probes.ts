import type { ProviderStatus } from "../provider-loader";
import {
  asRecord,
  clampPercent,
  parseAgyUsageOutput,
  parseCodexRateLimitsResult,
} from "./parsers";
import {
  DEFAULT_TIMEOUT_MS,
  type ParsedQuotaResult,
  type QuotaBucket,
} from "./types";

export async function runAgyUsageProbe(
  binaryPath: string,
  timeoutMs: number,
): Promise<ParsedQuotaResult | null> {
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

export async function runCodexRateLimitsProbe(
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

export function isOpenMathOsProfile(profile: ProviderStatus["profile"]): boolean {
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
