import { describe, expect, test } from "bun:test";
import { EditorHistory, type EditorSnapshot } from "./editor-history";

const textSnap = (text: string, caretOffset = text.length): EditorSnapshot => ({
  segments: text ? [{ type: "text", text }] : [],
  caretOffset,
});

describe("EditorHistory", () => {
  test("coalesces rapid keystrokes and breaks history on forced paste/token steps", () => {
    const history = new EditorHistory(50, 450);
    history.reset(textSnap(""));

    history.record(textSnap("h"), { timestamp: 100 });
    history.record(textSnap("he"), { timestamp: 180 });
    history.record(textSnap("hel"), { timestamp: 260 });

    const pasted: EditorSnapshot = {
      segments: [
        { type: "text", text: "hel " },
        { type: "token", kind: "url", value: "https://example.com", label: "example.com" },
      ],
      caretOffset: 5,
    };
    history.record(pasted, { force: true, timestamp: 300 });

    expect(history.canUndo()).toBe(true);
    expect(history.undo()).toEqual(textSnap("hel"));
    expect(history.undo()).toEqual(textSnap(""));
    expect(history.undo()).toBeNull();
    expect(history.redo()).toEqual(textSnap("hel"));
    expect(history.redo()).toEqual(pasted);
    expect(history.redo()).toBeNull();
  });

  test("deduplicates identical snapshots, clears redo tail on branch, and caps size", () => {
    const history = new EditorHistory(3, 450);
    history.reset(textSnap(""));
    expect(history.record(textSnap(""), { force: true, timestamp: 10 })).toBe(false);

    history.record(textSnap("one"), { force: true, timestamp: 100 });
    history.record(textSnap("two"), { force: true, timestamp: 800 });
    history.record(textSnap("three"), { force: true, timestamp: 1600 });

    // Max capacity 3 keeps ["one", "two", "three"].
    expect(history.undo()).toEqual(textSnap("two"));
    expect(history.canRedo()).toBe(true);

    // Branching clears redo tail.
    history.record(textSnap("branch", 3), { force: true, timestamp: 2400 });
    expect(history.canRedo()).toBe(false);
    expect(history.current()).toEqual(textSnap("branch", 3));
    expect(history.undo()).toEqual(textSnap("two"));
    expect(history.undo()).toEqual(textSnap("one"));
    expect(history.undo()).toBeNull();
  });
});
