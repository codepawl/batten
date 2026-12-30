import { fetchThreadNodes } from "../lib/api";
import type { SessionNode } from "../lib/types";
import type { BattenState, CachedThreadEntry } from "./types";

const MAX_CACHED_THREADS = 15;
const PREFETCH_FRESH_MS = 15_000;

export interface ThreadCacheDeps {
  state: BattenState;
}

export function createThreadCacheSlice(deps: ThreadCacheDeps) {
  const { state } = deps;
  const threadSessionCache = new Map<string, CachedThreadEntry>();
  const inflightThreadPrefetches = new Map<string, Promise<SessionNode[] | null>>();

  const threadCacheKey = (threadId: string, branchId?: string | null): string =>
    `${threadId}::${branchId ?? "default"}`;

  const readCachedThread = (
    threadId: string,
    branchId?: string | null,
  ): CachedThreadEntry | null => {
    const key = threadCacheKey(threadId, branchId);
    const entry = threadSessionCache.get(key);
    if (!entry) {
      return null;
    }
    threadSessionCache.delete(key);
    threadSessionCache.set(key, entry);
    return entry;
  };

  const upsertCachedThread = (
    threadId: string,
    branchId: string | null | undefined,
    patch: Partial<CachedThreadEntry>,
  ): void => {
    const key = threadCacheKey(threadId, branchId);
    const existing = threadSessionCache.get(key);
    const next: CachedThreadEntry = {
      nodes: patch.nodes ?? existing?.nodes ?? [],
      liveDiff: patch.liveDiff !== undefined ? patch.liveDiff : (existing?.liveDiff ?? null),
      threadTasks:
        patch.threadTasks !== undefined ? patch.threadTasks : (existing?.threadTasks ?? null),
      fetchedAt: patch.fetchedAt ?? existing?.fetchedAt ?? Date.now(),
    };
    if (existing) {
      threadSessionCache.delete(key);
    }
    threadSessionCache.set(key, next);
    while (threadSessionCache.size > MAX_CACHED_THREADS) {
      const oldestKey = threadSessionCache.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      threadSessionCache.delete(oldestKey);
    }
  };

  const prefetchThread = (threadId: string): void => {
    if (!threadId || state.activeThreadId === threadId) {
      return;
    }
    const targetThread = state.threads.find((entry) => entry.id === threadId);
    const branchId = targetThread?.activeBranchId ?? null;
    const key = threadCacheKey(threadId, branchId);
    const cached = threadSessionCache.get(key);
    if (cached && cached.nodes.length > 0 && Date.now() - cached.fetchedAt < PREFETCH_FRESH_MS) {
      return;
    }
    if (inflightThreadPrefetches.has(key)) {
      return;
    }
    const pendingFetch = fetchThreadNodes(threadId, branchId ?? undefined)
      .then((nodeRes) => {
        upsertCachedThread(threadId, branchId, {
          nodes: nodeRes.nodes,
          fetchedAt: Date.now(),
        });
        return nodeRes.nodes;
      })
      .catch(() => null)
      .finally(() => {
        inflightThreadPrefetches.delete(key);
      });
    inflightThreadPrefetches.set(key, pendingFetch);
  };

  const getInflightThreadPrefetch = (
    threadId: string,
    branchId?: string | null,
  ): Promise<SessionNode[] | null> | undefined =>
    inflightThreadPrefetches.get(threadCacheKey(threadId, branchId));

  return {
    threadCacheKey,
    readCachedThread,
    upsertCachedThread,
    prefetchThread,
    getInflightThreadPrefetch,
  };
}
