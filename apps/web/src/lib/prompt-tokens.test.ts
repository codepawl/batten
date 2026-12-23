import { describe, expect, test } from "bun:test";
import { buildHighlightParts, tokenizePastedText } from "./prompt-tokens";

describe("prompt-tokens helpers", () => {
  test("tokenizes Windows file paths, folders, URLs, and slash commands", () => {
    const segments = tokenizePastedText(
      "check D:\\projects\\batten\\README.md in D:\\projects\\batten and https://github.com/codepawl/batten plus /checks",
    );
    const tokens = segments.filter((segment) => segment.type === "token");
    expect(tokens).toEqual([
      {
        type: "token",
        kind: "file",
        value: "D:\\projects\\batten\\README.md",
        label: "README.md",
      },
      {
        type: "token",
        kind: "folder",
        value: "D:\\projects\\batten",
        label: "batten",
      },
      {
        type: "token",
        kind: "url",
        value: "https://github.com/codepawl/batten",
        label: "github.com/codepawl/batten",
      },
      {
        type: "token",
        kind: "command",
        value: "/checks",
        label: "/checks",
      },
    ]);
  });

  test("keeps emails and numeric fractions as plain text", () => {
    const segments = tokenizePastedText("send mail to an@codepawl.com about 1/2 ratio");
    expect(segments.every((segment) => segment.type === "text")).toBe(true);
  });

  test("handles relative file/folder paths, @mentions, and Vietnamese prose", () => {
    const segments = tokenizePastedText(
      "xem hộ file apps/web/src/App.tsx và folder apps/web/src/ cùng @workspace-fast /research-and-verify nhé",
    );
    const tokens = segments.filter((segment) => segment.type === "token");
    expect(tokens).toEqual([
      {
        type: "token",
        kind: "file",
        value: "apps/web/src/App.tsx",
        label: "App.tsx",
      },
      {
        type: "token",
        kind: "folder",
        value: "apps/web/src/",
        label: "src",
      },
      {
        type: "token",
        kind: "mention",
        value: "@workspace-fast",
        label: "workspace-fast",
      },
      {
        type: "token",
        kind: "command",
        value: "/research-and-verify",
        label: "/research-and-verify",
      },
    ]);
  });

  test("highlights matching substrings case-insensitively", () => {
    expect(buildHighlightParts("research-and-verify", "RE")).toEqual([
      { text: "re", matched: true },
      { text: "search-and-verify", matched: false },
    ]);
    expect(buildHighlightParts("batten", "")).toEqual([{ text: "batten", matched: false }]);
  });
});
