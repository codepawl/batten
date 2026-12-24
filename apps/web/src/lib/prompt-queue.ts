import type { FollowUpBehavior } from "@batten/protocol";

export const QUEUED_PROMPTS_STORAGE_KEY = "batten-queued-prompts-v1";

export interface QueuedPromptItem {
  id: string;
  text: string;
  createdAt: number;
}

export type QueuedPromptsByThread = Record<string, QueuedPromptItem[]>;

export function createQueuedPromptItem(
  text: string,
  nowMs = Date.now(),
  id = `q-${nowMs.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
): QueuedPromptItem {
  return { id, text, createdAt: nowMs };
}

export function enqueueThreadPrompt(
  current: QueuedPromptsByThread,
  threadId: string,
  text: string,
  nowMs = Date.now(),
  id?: string,
): QueuedPromptsByThread {
  const trimmed = text.trim();
  if (!threadId || !trimmed) {
    return current;
  }
  const existing = current[threadId] ?? [];
  const item = createQueuedPromptItem(trimmed, nowMs, id);
  return {
    ...current,
    [threadId]: [...existing, item],
  };
}

export function removeThreadQueuedPrompt(
  current: QueuedPromptsByThread,
  threadId: string,
  itemId: string,
): QueuedPromptsByThread {
  const existing = current[threadId];
  if (!existing || existing.length === 0) {
    return current;
  }
  const filtered = existing.filter((entry) => entry.id !== itemId);
  if (filtered.length === existing.length) {
    return current;
  }
  const next = { ...current };
  if (filtered.length === 0) {
    delete next[threadId];
  } else {
    next[threadId] = filtered;
  }
  return next;
}

export function takeCoalescedThreadPrompts(
  current: QueuedPromptsByThread,
  threadId: string,
): { combinedText: string | null; count: number; next: QueuedPromptsByThread } {
  const existing = current[threadId];
  if (!existing || existing.length === 0) {
    return { combinedText: null, count: 0, next: current };
  }
  const combinedText = existing
    .map((entry) => entry.text.trim())
    .filter((entry) => entry.length > 0)
    .join("\n\n");
  const next = { ...current };
  delete next[threadId];
  return {
    combinedText: combinedText.length > 0 ? combinedText : null,
    count: existing.length,
    next,
  };
}

export function resolveMidTurnAction(
  defaultBehavior: FollowUpBehavior,
  invertPressed: boolean,
): FollowUpBehavior {
  if (!invertPressed) {
    return defaultBehavior;
  }
  return defaultBehavior === "queue" ? "interrupt" : "queue";
}

export function loadQueuedPromptsFromStorage(
  storage: Pick<Storage, "getItem"> | null | undefined,
): QueuedPromptsByThread {
  if (!storage) {
    return {};
  }
  try {
    const raw = storage.getItem(QUEUED_PROMPTS_STORAGE_KEY);
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const result: QueuedPromptsByThread = {};
    for (const [threadId, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!Array.isArray(value)) {
        continue;
      }
      const items: QueuedPromptItem[] = [];
      for (const entry of value) {
        if (
          entry &&
          typeof entry === "object" &&
          typeof (entry as QueuedPromptItem).id === "string" &&
          typeof (entry as QueuedPromptItem).text === "string" &&
          (entry as QueuedPromptItem).text.trim().length > 0
        ) {
          items.push({
            id: (entry as QueuedPromptItem).id,
            text: (entry as QueuedPromptItem).text,
            createdAt:
              typeof (entry as QueuedPromptItem).createdAt === "number"
                ? (entry as QueuedPromptItem).createdAt
                : 0,
          });
        }
      }
      if (items.length > 0) {
        result[threadId] = items;
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function saveQueuedPromptsToStorage(
  storage: Pick<Storage, "setItem" | "removeItem"> | null | undefined,
  queues: QueuedPromptsByThread,
): void {
  if (!storage) {
    return;
  }
  try {
    if (Object.keys(queues).length === 0) {
      storage.removeItem(QUEUED_PROMPTS_STORAGE_KEY);
      return;
    }
    storage.setItem(QUEUED_PROMPTS_STORAGE_KEY, JSON.stringify(queues));
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}
