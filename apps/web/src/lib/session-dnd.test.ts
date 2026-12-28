import { describe, expect, test } from "bun:test";
import { tokenizePastedText } from "./prompt-tokens";
import {
  BATTEN_THREAD_MIME,
  formatSessionMentionValue,
  parseSessionMentionToken,
  serializeDraggedSession,
  splitTextWithSessionMentions,
  truncateSessionChipLabel,
} from "./session-dnd";

describe("session-dnd helpers", () => {
  test("formats and parses session mention tokens", () => {
    expect(BATTEN_THREAD_MIME).toBe("application/x-batten-thread");
    const value = formatSessionMentionValue("thread-abc-123");
    expect(value).toBe("@session:thread-abc-123");
    expect(parseSessionMentionToken(value)).toBe("thread-abc-123");
    expect(parseSessionMentionToken("@something")).toBeNull();
  });

  test("serializes dragged session payload and truncates long labels", () => {
    const raw = serializeDraggedSession({
      threadId: "thread-1",
      title: "Refactor auth",
      workingDirectory: "/repo",
      branchId: "main",
    });
    expect(JSON.parse(raw)).toEqual({
      threadId: "thread-1",
      title: "Refactor auth",
      workingDirectory: "/repo",
      branchId: "main",
    });
    expect(truncateSessionChipLabel("A very long session title that definitely exceeds chip width", 20)).toBe(
      "A very long sessi...",
    );
  });

  test("splits mixed text with inline session mentions", () => {
    const segments = splitTextWithSessionMentions(
      "Check @session:thread-1 and compare with @session:thread-2.",
    );
    expect(segments).toEqual([
      { type: "text", text: "Check " },
      { type: "session", threadId: "thread-1", raw: "@session:thread-1" },
      { type: "text", text: " and compare with " },
      { type: "session", threadId: "thread-2", raw: "@session:thread-2" },
      { type: "text", text: "." },
    ]);
  });

  test("tokenizePastedText recognizes @session:<id> as session token kind", () => {
    const segments = tokenizePastedText("Ask @session:thread-xyz to run checks");
    expect(segments).toEqual([
      { type: "text", text: "Ask " },
      { type: "token", kind: "session", value: "@session:thread-xyz", label: "thread-xyz" },
      { type: "text", text: " to run checks" },
    ]);
  });
});
