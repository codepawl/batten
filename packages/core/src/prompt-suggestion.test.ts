import { describe, expect, test } from "bun:test";
import {
  canSuggestPrompt,
  filterPromptSuggestion,
  PromptSuggestionCoordinator,
} from "./prompt-suggestion";

describe("prompt-suggestion", () => {
  test("canSuggestPrompt gates automated, failed, empty, and slash-only turns", () => {
    expect(
      canSuggestPrompt({
        enabled: true,
        finalStatus: "completed",
        promptText: "Fix the auth middleware",
      }),
    ).toBe(true);
    expect(
      canSuggestPrompt({
        enabled: false,
        finalStatus: "completed",
        promptText: "Fix the auth middleware",
      }),
    ).toBe(false);
    expect(
      canSuggestPrompt({
        enabled: true,
        finalStatus: "failed",
        promptText: "Fix the auth middleware",
      }),
    ).toBe(false);
    expect(
      canSuggestPrompt({
        enabled: true,
        finalStatus: "completed",
        promptText: "/compact",
      }),
    ).toBe(false);
    expect(
      canSuggestPrompt({
        enabled: true,
        finalStatus: "completed",
        promptText: "Run tests",
        isHiddenPrompt: true,
      }),
    ).toBe(false);
    expect(
      canSuggestPrompt({
        enabled: true,
        finalStatus: "completed",
        promptText: "Run tests",
        isScheduled: true,
      }),
    ).toBe(false);
  });

  test("filterPromptSuggestion strips quotes and rejects meta refusals, system mimics, role flips, and attachment echoes", () => {
    expect(filterPromptSuggestion("\"Run the test suite\"")).toBe("Run the test suite");
    expect(filterPromptSuggestion("Chạy test thử đi")).toBe("Chạy test thử đi");

    for (const bad of [
      "",
      "...",
      "-",
      "(Empty)",
      "empty",
      "None",
      "No clear follow-up.",
      "Next step isn't obvious, so no suggestion.",
      "Delegated task finished successfully",
      "Update on pull request #42 (checks passed)",
      "Should I proceed with pushing?",
      "Would you like me to fix the tests?",
      "line one\nline two",
      "x".repeat(161),
    ]) {
      expect(filterPromptSuggestion(bad)).toBeNull();
    }

    expect(
      filterPromptSuggestion("explain this", {
        previousPrompt: "explain this",
        previousHadAttachments: true,
      }),
    ).toBeNull();
    expect(
      filterPromptSuggestion("check the logs too", {
        previousPrompt: "explain this",
        previousHadAttachments: true,
      }),
    ).toBe("check the logs too");
  });

  test("PromptSuggestionCoordinator aborts superseded requests and stores latest result", async () => {
    const coordinator = new PromptSuggestionCoordinator();
    let abortedFirst = false;
    const resolved: Array<string | null> = [];

    coordinator.run(
      "thread-1",
      "main",
      "turn-1",
      async (signal) => {
        await new Promise((resolve) => setTimeout(resolve, 40));
        abortedFirst = signal.aborted;
        return "stale suggestion";
      },
      (record) => resolved.push(record?.text ?? null),
    );

    coordinator.run(
      "thread-1",
      "main",
      "turn-2",
      async () => "Run tests now",
      (record) => resolved.push(record?.text ?? null),
    );

    await new Promise((resolve) => setTimeout(resolve, 65));
    expect(abortedFirst).toBe(true);
    expect(resolved).toEqual(["Run tests now"]);
    expect(coordinator.get("thread-1")?.text).toBe("Run tests now");

    coordinator.cancel("thread-1");
    expect(coordinator.get("thread-1")).toBeNull();
  });
});
