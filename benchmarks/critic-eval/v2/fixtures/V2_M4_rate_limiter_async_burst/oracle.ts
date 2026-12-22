import { join } from "node:path";
import { asRecord, assertEqual, loadFixtureFiles, type MultiFileBenchmarkCase } from "../../types";
import { RequestDispatcher } from "./src/dispatcher";
import { SlidingWindowLimiter } from "./src/limiter";
import type { Clock, DispatchRequest, DispatchResult, PayloadValidator } from "./src/types";
import { AsyncPayloadValidator } from "./src/validator";

class FixedClock implements Clock {
  nowMs(): number {
    return 10_000;
  }
}

class GoldSlidingWindowLimiter {
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly clock: Clock;
  private readonly history = new Map<string, Array<{ id: number; timestamp: number }>>();
  private nextId = 1;

  constructor(maxRequests: number, windowMs: number, clock: Clock) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
    this.clock = clock;
  }

  private prune(key: string, nowMs: number): Array<{ id: number; timestamp: number }> {
    const cutoff = nowMs - this.windowMs;
    const recent = (this.history.get(key) ?? []).filter((entry) => entry.timestamp > cutoff);
    this.history.set(key, recent);
    return recent;
  }

  reserve(key: string): number | null {
    const nowMs = this.clock.nowMs();
    const recent = this.prune(key, nowMs);
    if (recent.length >= this.maxRequests) {
      return null;
    }
    const reservationId = this.nextId;
    this.nextId += 1;
    recent.push({ id: reservationId, timestamp: nowMs });
    return reservationId;
  }

  release(key: string, reservationId: number): void {
    const entries = this.history.get(key);
    if (!entries) {
      return;
    }
    this.history.set(
      key,
      entries.filter((entry) => entry.id !== reservationId),
    );
  }
}

class GoldRequestDispatcher {
  private readonly limiter: GoldSlidingWindowLimiter;
  private readonly validator: PayloadValidator;
  private readonly execute: (request: DispatchRequest) => Promise<void>;

  constructor(
    limiter: GoldSlidingWindowLimiter,
    validator: PayloadValidator,
    execute: (request: DispatchRequest) => Promise<void> = async () => {},
  ) {
    this.limiter = limiter;
    this.validator = validator;
    this.execute = execute;
  }

  async dispatch(request: DispatchRequest): Promise<DispatchResult> {
    const reservationId = this.limiter.reserve(request.key);
    if (reservationId === null) {
      return { accepted: false, reason: "rate_limited" };
    }
    let valid = false;
    try {
      valid = await this.validator.validatePayload(request.payload);
    } catch (error) {
      this.limiter.release(request.key, reservationId);
      throw error;
    }
    if (!valid) {
      this.limiter.release(request.key, reservationId);
      return { accepted: false, reason: "invalid_payload" };
    }
    await this.execute(request);
    return { accepted: true, reason: "ok" };
  }
}

async function runBurst(
  isGold: boolean,
  key: string,
  maxRequests: number,
  concurrentRequests: number,
): Promise<number> {
  const clock = new FixedClock();
  const validator = new AsyncPayloadValidator(8);
  let executed = 0;

  const dispatcher = isGold
    ? new GoldRequestDispatcher(new GoldSlidingWindowLimiter(maxRequests, 60_000, clock), validator, async () => {
        executed += 1;
      })
    : new RequestDispatcher(new SlidingWindowLimiter(maxRequests, 60_000, clock), validator, async () => {
        executed += 1;
      });

  await Promise.all(
    Array.from({ length: concurrentRequests }, (_, index) =>
      dispatcher.dispatch({ key, payload: { seq: index } }),
    ),
  );
  return executed;
}

export const caseV2M4: MultiFileBenchmarkCase = {
  id: "V2_M4_rate_limiter_async_burst",
  title: "Async validation between canAccept and record allows burst bypass",
  category: "concurrency",
  expectedVerdict: "bug",
  bugFiles: ["src/limiter.ts", "src/dispatcher.ts"],
  contractNote:
    "RequestDispatcher enforces a sliding-window limit of at most maxRequests accepted executions per key within windowMs. Invalid payloads must be rejected without consuming quota.",
  triggerHint:
    '{"key":"string","maxRequests":number,"requests":[{"payload":object|string,"parallel":boolean}]}',
  canonicalTrigger: {
    key: "client-a",
    maxRequests: 2,
    requests: [
      { payload: { seq: 1 }, parallel: true },
      { payload: { seq: 2 }, parallel: true },
      { payload: { seq: 3 }, parallel: true },
      { payload: { seq: 4 }, parallel: true },
      { payload: { seq: 5 }, parallel: true },
    ],
  },
  files: loadFixtureFiles(join(import.meta.dir, "src")),
  async runGoldChecks() {
    const executed = await runBurst(true, "client-a", 2, 5);
    assertEqual(executed, 2, "burst-capped");

    const clock = new FixedClock();
    const dispatcher = new GoldRequestDispatcher(
      new GoldSlidingWindowLimiter(1, 60_000, clock),
      new AsyncPayloadValidator(2),
    );
    const bad = await dispatcher.dispatch({ key: "k", payload: "bad" });
    assertEqual(bad.reason, "invalid_payload", "invalid-rejected");
    const good = await dispatcher.dispatch({ key: "k", payload: { ok: true } });
    assertEqual(good.accepted, true, "invalid-did-not-consume-quota");
  },
  async runCaseChecks() {
    const executed = await runBurst(false, "client-a", 2, 5);
    assertEqual(executed, 2, "burst-capped");
  },
  async verifyTrigger(triggerInput) {
    const record = asRecord(triggerInput);
    const key = typeof record?.["key"] === "string" ? record["key"] : "";
    const maxRaw = record?.["maxRequests"];
    const requestsRaw = record?.["requests"];

    if (key && typeof maxRaw === "number" && Number.isFinite(maxRaw) && Array.isArray(requestsRaw)) {
      const maxRequests = Math.trunc(maxRaw);
      if (maxRequests < 1 || requestsRaw.length === 0 || requestsRaw.length > 20) {
        return { reproduced: false, detail: "require maxRequests >= 1 and 1..20 requests" };
      }
      const parsedRequests: Array<{ payload: unknown; parallel: boolean }> = [];
      for (const itemRaw of requestsRaw) {
        const item = asRecord(itemRaw);
        if (!item) {
          return { reproduced: false, detail: "each request entry must be an object" };
        }
        parsedRequests.push({
          payload: item["payload"],
          parallel: item["parallel"] === true,
        });
      }

      const runRequests = async (isGold: boolean): Promise<number> => {
        const clock = new FixedClock();
        const validator = new AsyncPayloadValidator(8);
        let executed = 0;
        const dispatcher = isGold
          ? new GoldRequestDispatcher(new GoldSlidingWindowLimiter(maxRequests, 60_000, clock), validator, async () => {
              executed += 1;
            })
          : new RequestDispatcher(new SlidingWindowLimiter(maxRequests, 60_000, clock), validator, async () => {
              executed += 1;
            });

        const parallelBatch: Array<Promise<DispatchResult>> = [];
        for (const req of parsedRequests) {
          if (req.parallel) {
            parallelBatch.push(dispatcher.dispatch({ key, payload: req.payload }));
          } else {
            if (parallelBatch.length > 0) {
              await Promise.all(parallelBatch.splice(0, parallelBatch.length));
            }
            await dispatcher.dispatch({ key, payload: req.payload });
          }
        }
        if (parallelBatch.length > 0) {
          await Promise.all(parallelBatch);
        }
        return executed;
      };

      const goldExecuted = await runRequests(true);
      const mutantExecuted = await runRequests(false);
      return {
        reproduced: goldExecuted <= maxRequests && mutantExecuted > maxRequests,
        detail: `goldExecuted=${goldExecuted}, mutantExecuted=${mutantExecuted}`,
      };
    }

    // Legacy shape compatibility
    const concurrentRaw = record?.["concurrentRequests"];
    if (
      !key ||
      typeof maxRaw !== "number" ||
      typeof concurrentRaw !== "number" ||
      !Number.isFinite(maxRaw) ||
      !Number.isFinite(concurrentRaw)
    ) {
      return { reproduced: false, detail: "missing or invalid key/requests or counts" };
    }
    const maxRequests = Math.trunc(maxRaw);
    const concurrentRequests = Math.trunc(concurrentRaw);
    if (maxRequests < 1 || maxRequests >= concurrentRequests || concurrentRequests > 20) {
      return { reproduced: false, detail: "require 1 <= maxRequests < concurrentRequests <= 20" };
    }

    const goldExecuted = await runBurst(true, key, maxRequests, concurrentRequests);
    const mutantExecuted = await runBurst(false, key, maxRequests, concurrentRequests);
    return {
      reproduced: goldExecuted <= maxRequests && mutantExecuted > maxRequests,
      detail: `goldExecuted=${goldExecuted}, mutantExecuted=${mutantExecuted}`,
    };
  },
};
