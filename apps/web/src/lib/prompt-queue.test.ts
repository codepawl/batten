import { describe, expect, it } from "bun:test";
import {
  QUEUED_PROMPTS_STORAGE_KEY,
  enqueueThreadPrompt,
  loadQueuedPromptsFromStorage,
  removeThreadQueuedPrompt,
  resolveMidTurnAction,
  saveQueuedPromptsToStorage,
  takeCoalescedThreadPrompts,
} from "./prompt-queue";

describe("prompt-queue", () => {
  it("isolates queued prompts per thread and ignores blanks", () => {
    let queues = enqueueThreadPrompt({}, "thread-a", "first", 100, "item-1");
    queues = enqueueThreadPrompt(queues, "thread-a", "   ", 110, "item-blank");
    queues = enqueueThreadPrompt(queues, "thread-b", "other thread", 120, "item-2");

    expect(queues["thread-a"]).toHaveLength(1);
    expect(queues["thread-b"]).toHaveLength(1);
    expect(queues["thread-a"]?.[0]?.text).toBe("first");
    expect(queues["thread-b"]?.[0]?.text).toBe("other thread");
  });

  it("removes a single item and deletes empty thread keys", () => {
    let queues = enqueueThreadPrompt({}, "thread-a", "one", 100, "item-1");
    queues = enqueueThreadPrompt(queues, "thread-a", "two", 200, "item-2");

    queues = removeThreadQueuedPrompt(queues, "thread-a", "item-1");
    expect(queues["thread-a"]?.map((entry) => entry.id)).toEqual(["item-2"]);

    queues = removeThreadQueuedPrompt(queues, "thread-a", "item-2");
    expect(queues["thread-a"]).toBeUndefined();
  });

  it("coalesces burst prompts for a thread with double newlines on drain", () => {
    let queues = enqueueThreadPrompt({}, "thread-a", "add unit tests", 100, "item-1");
    queues = enqueueThreadPrompt(queues, "thread-a", "check lint too", 200, "item-2");
    queues = enqueueThreadPrompt(queues, "thread-b", "keep separate", 300, "item-3");

    const drained = takeCoalescedThreadPrompts(queues, "thread-a");
    expect(drained.count).toBe(2);
    expect(drained.combinedText).toBe("add unit tests\n\ncheck lint too");
    expect(drained.next["thread-a"]).toBeUndefined();
    expect(drained.next["thread-b"]).toHaveLength(1);
  });

  it("resolves mid-turn action with invert chord", () => {
    expect(resolveMidTurnAction("queue", false)).toBe("queue");
    expect(resolveMidTurnAction("queue", true)).toBe("interrupt");
    expect(resolveMidTurnAction("interrupt", false)).toBe("interrupt");
    expect(resolveMidTurnAction("interrupt", true)).toBe("queue");
  });

  it("round-trips safely through sessionStorage", () => {
    const backing = new Map<string, string>();
    const storage = {
      getItem: (key: string) => backing.get(key) ?? null,
      setItem: (key: string, value: string) => {
        backing.set(key, value);
      },
      removeItem: (key: string) => {
        backing.delete(key);
      },
    };

    const queues = enqueueThreadPrompt({}, "thread-1", "follow up", 42, "q-1");
    saveQueuedPromptsToStorage(storage, queues);
    expect(backing.has(QUEUED_PROMPTS_STORAGE_KEY)).toBe(true);
    expect(loadQueuedPromptsFromStorage(storage)).toEqual(queues);

    saveQueuedPromptsToStorage(storage, {});
    expect(backing.has(QUEUED_PROMPTS_STORAGE_KEY)).toBe(false);

    backing.set(QUEUED_PROMPTS_STORAGE_KEY, "{bad json");
    expect(loadQueuedPromptsFromStorage(storage)).toEqual({});
  });
});
