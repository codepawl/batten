import type { WebSearchResponse } from "./types";

interface CacheEntry<Value> {
  expiresAt: number;
  value: Value;
}

const DEFAULT_CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_CACHE_ENTRIES = 64;
const ENGINE_COOLDOWN_MS = 15 * 60 * 1000;

export const searchCache = new Map<string, CacheEntry<WebSearchResponse>>();
export const fetchCache = new Map<string, CacheEntry<string>>();
const engineCooldownUntil = new Map<string, number>();
const engineLastRequestAt = new Map<string, number>();
const engineQueues = new Map<string, Promise<void>>();

export function clearWebToolCaches(): void {
  searchCache.clear();
  fetchCache.clear();
  engineCooldownUntil.clear();
  engineLastRequestAt.clear();
  engineQueues.clear();
}

export function getFreeSearchEngineCooldowns(nowMs = Date.now()): Record<string, number> {
  const active: Record<string, number> = {};
  for (const [engine, until] of engineCooldownUntil.entries()) {
    if (until > nowMs) {
      active[engine] = until - nowMs;
    }
  }
  return active;
}

export function isEngineCoolingDown(engine: string, nowMs: number): boolean {
  const until = engineCooldownUntil.get(engine) ?? 0;
  return nowMs < until;
}

export function tripEngineCooldown(engine: string, nowMs: number): void {
  engineCooldownUntil.set(engine, nowMs + ENGINE_COOLDOWN_MS);
}

export async function runPacedForEngine<Result>(
  engine: string,
  minIntervalMs: number,
  nowFn: () => number,
  task: () => Promise<Result>,
): Promise<Result> {
  const previousQueue = engineQueues.get(engine) ?? Promise.resolve();
  const execution = async (): Promise<Result> => {
    const elapsed = nowFn() - (engineLastRequestAt.get(engine) ?? 0);
    if (minIntervalMs > 0 && elapsed < minIntervalMs) {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, minIntervalMs - elapsed));
    }
    engineLastRequestAt.set(engine, nowFn());
    return task();
  };
  const nextPromise = previousQueue.then(execution, execution);
  engineQueues.set(
    engine,
    nextPromise.then(
      () => undefined,
      () => undefined,
    ),
  );
  return nextPromise;
}

export function readCache<Value>(
  cache: Map<string, CacheEntry<Value>>,
  key: string,
  nowMs: number,
): Value | undefined {
  const existing = cache.get(key);
  if (!existing) {
    return undefined;
  }
  if (existing.expiresAt <= nowMs) {
    cache.delete(key);
    return undefined;
  }
  return existing.value;
}

export function writeCache<Value>(
  cache: Map<string, CacheEntry<Value>>,
  key: string,
  value: Value,
  nowMs: number,
): void {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      cache.delete(oldestKey);
    }
  }
  cache.set(key, {
    expiresAt: nowMs + DEFAULT_CACHE_TTL_MS,
    value,
  });
}
