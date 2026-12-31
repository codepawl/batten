import { describe, expect, test } from "bun:test";
import {
  formatQuotedSnippetsForPrompt,
  formatReviewCommentRef,
  formatReviewCommentsForPrompt,
} from "./review-comments";

describe("formatReviewCommentRef", () => {
  test("formats single-line, range, and unlined refs", () => {
    expect(
      formatReviewCommentRef(
        { filePath: "apps/web/src/plasma.py", lineNumber: 12 },
        { basename: true },
      ),
    ).toBe("plasma.py:12");
    expect(
      formatReviewCommentRef(
        { filePath: "apps/web/src/plasma.py", lineNumber: 12, lineEnd: 18 },
        { basename: true },
      ),
    ).toBe("plasma.py:12-18");
    expect(
      formatReviewCommentRef(
        { filePath: "Summary Report", lineNumber: 0, blockLabel: "Callout", source: "artifact" },
      ),
    ).toBe("Summary Report (Callout)");
  });
});

describe("formatReviewCommentsForPrompt", () => {
  test("serializes selection, block, and line comments cleanly", () => {
    const result = formatReviewCommentsForPrompt([
      {
        id: "1",
        filePath: "plasma.py",
        lineNumber: 4,
        scope: "selection",
        selectedText: "s_top, top",
        codeLine: "s_top, top = top_row[x]",
        comment: "rename this pair",
      },
      {
        id: "2",
        filePath: "plasma.py",
        lineNumber: 9,
        lineEnd: 11,
        scope: "block",
        blockLabel: "def render",
        codeLine: "def render(x):\n    val = x\n    return val",
        comment: "extract helper",
      },
      {
        id: "3",
        filePath: "index.ts",
        lineNumber: 2,
        codeLine: "+const x = 1;",
        comment: "drop unused var",
      },
    ]);
    expect(result).toContain("[Inline review comments]");
    expect(result).toContain("- plasma.py:L4 (selected: `s_top, top`): rename this pair");
    expect(result).toContain("- plasma.py:L9-11 [def render]: extract helper");
    expect(result).toContain("def render(x):");
    expect(result).toContain("- index.ts:L2 (`+const x = 1;`): drop unused var");
  });

  test("returns empty string when no comments exist", () => {
    expect(formatReviewCommentsForPrompt([])).toBe("");
  });
});

describe("formatQuotedSnippetsForPrompt", () => {
  test("preserves legacy chat quote and formats sourced multi-line quotes", () => {
    const out = formatQuotedSnippetsForPrompt(
      { nodeId: "n1", preview: "First chat quote", rawText: "First chat quote" },
      [
        {
          id: "q1",
          nodeId: "file:plasma.py",
          preview: "line 1 line 2",
          rawText: "line 1\nline 2",
          sourceLabel: "plasma.py:12-13",
        },
      ],
    );
    expect(out).toBe("> First chat quote\n\n> From `plasma.py:12-13`:\n> line 1\n> line 2");
  });
});
