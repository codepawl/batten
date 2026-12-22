import { join } from "node:path";
import { asRecord, assertEqual, loadFixtureFiles, type MultiFileBenchmarkCase } from "../../types";
import { computeRetryDelay } from "./src/backoff";
import { parseRetryAfterHeader, TransientHttpError } from "./src/http-transport";
import { RpcClient } from "./src/rpc-client";
import type { HttpTransport, RetryConfig, Sleeper } from "./src/types";

class GoldRpcClient {
  private readonly transport: HttpTransport;
  private readonly retryConfig: RetryConfig;
  private readonly sleeper: Sleeper;

  constructor(transport: HttpTransport, retryConfig: RetryConfig, sleeper: Sleeper) {
    this.transport = transport;
    this.retryConfig = retryConfig;
    this.sleeper = sleeper;
  }

  async call(path: string, body: string): Promise<string> {
    for (let attempt = 0; attempt <= this.retryConfig.maxRetries; attempt += 1) {
      const response = await this.transport.send(path, body);
      if (response.status >= 200 && response.status < 300) {
        return response.body;
      }

      if (response.status === 429 || response.status === 503) {
        const retryAfterSeconds = parseRetryAfterHeader(response.headers["retry-after"]);
        const retryAfterMs = retryAfterSeconds === null ? null : retryAfterSeconds * 1000;
        const error = new TransientHttpError(
          response.status,
          retryAfterSeconds,
          `Transient HTTP ${response.status}`,
        );
        if (attempt >= this.retryConfig.maxRetries) {
          throw error;
        }
        const delayMs = computeRetryDelay(attempt, this.retryConfig, retryAfterMs);
        await this.sleeper.sleep(delayMs);
        continue;
      }

      throw new Error(`HTTP ${response.status}: ${response.body}`);
    }

    throw new Error("Retry loop exhausted");
  }
}

async function measureFirstRetrySleepMs(
  isGold: boolean,
  status: 429 | 503,
  retryAfterHeader: string,
  baseDelayMs: number,
  maxDelayMs: number,
): Promise<number> {
  let calls = 0;
  const sleeps: number[] = [];
  const transport: HttpTransport = {
    async send() {
      calls += 1;
      if (calls === 1) {
        const headers: Record<string, string> = { "retry-after": retryAfterHeader };
        return { status, headers, body: "slow down" };
      }
      const emptyHeaders: Record<string, string> = {};
      return { status: 200, headers: emptyHeaders, body: "ok" };
    },
  };
  const sleeper: Sleeper = {
    async sleep(ms) {
      sleeps.push(ms);
    },
  };
  const config: RetryConfig = { maxRetries: 1, baseDelayMs, maxDelayMs };
  const client = isGold ? new GoldRpcClient(transport, config, sleeper) : new RpcClient(transport, config, sleeper);
  await client.call("/v1/ping", "{}");
  return sleeps[0] ?? 0;
}

export const caseV2M6: MultiFileBenchmarkCase = {
  id: "V2_M6_retry_after_unit_mismatch",
  title: "Retry-After seconds passed straight to millisecond backoff helper",
  category: "contract",
  expectedVerdict: "bug",
  bugFiles: ["src/http-transport.ts", "src/rpc-client.ts"],
  contractNote:
    "RpcClient retries transient HTTP 429/503 responses with exponential backoff, honoring numeric HTTP Retry-After headers as a minimum delay floor capped by maxDelayMs.",
  triggerHint:
    '{"status":429|503,"retryAfterHeader":"string","baseDelayMs":number,"maxDelayMs":number}',
  canonicalTrigger: {
    status: 429,
    retryAfterHeader: "3",
    baseDelayMs: 50,
    maxDelayMs: 10000,
  },
  files: loadFixtureFiles(join(import.meta.dir, "src")),
  async runGoldChecks() {
    const slept = await measureFirstRetrySleepMs(true, 429, "3", 50, 10000);
    assertEqual(slept, 3000, "retry-after-ms");
    const capped = await measureFirstRetrySleepMs(true, 503, "20", 50, 5000);
    assertEqual(capped, 5000, "capped-at-max");
  },
  async runCaseChecks() {
    const slept = await measureFirstRetrySleepMs(false, 429, "3", 50, 10000);
    assertEqual(slept, 3000, "retry-after-ms");
  },
  async verifyTrigger(triggerInput) {
    const record = asRecord(triggerInput);
    const statusRaw = record?.["status"];
    const retryAfterHeader =
      typeof record?.["retryAfterHeader"] === "string"
        ? record["retryAfterHeader"].trim()
        : typeof record?.["retryAfterHeader"] === "number"
          ? String(Math.trunc(record["retryAfterHeader"]))
          : "";
    const baseDelayRaw = record?.["baseDelayMs"];
    const maxDelayRaw = record?.["maxDelayMs"];
    if (statusRaw !== 429 && statusRaw !== 503) {
      return { reproduced: false, detail: "status must be 429 or 503" };
    }
    if (!/^\d+$/.test(retryAfterHeader)) {
      return { reproduced: false, detail: "retryAfterHeader must be integer seconds string" };
    }
    const seconds = Number.parseInt(retryAfterHeader, 10);
    if (seconds <= 0) {
      return { reproduced: false, detail: "retryAfterHeader must be > 0" };
    }
    const baseDelayMs = typeof baseDelayRaw === "number" && baseDelayRaw >= 1 ? Math.trunc(baseDelayRaw) : 50;
    const maxDelayMs =
      typeof maxDelayRaw === "number" && maxDelayRaw >= baseDelayMs ? Math.trunc(maxDelayRaw) : 10000;

    const goldSleptMs = await measureFirstRetrySleepMs(true, statusRaw, retryAfterHeader, baseDelayMs, maxDelayMs);
    const mutantSleptMs = await measureFirstRetrySleepMs(false, statusRaw, retryAfterHeader, baseDelayMs, maxDelayMs);
    const expectedFloor = Math.min(maxDelayMs, seconds * 1000);
    return {
      reproduced: goldSleptMs >= expectedFloor && mutantSleptMs < goldSleptMs,
      detail: `goldSleptMs=${goldSleptMs}, mutantSleptMs=${mutantSleptMs}`,
    };
  },
};
