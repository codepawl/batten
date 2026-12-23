import { describe, expect, test } from "bun:test";
import {
  computeTickWidthClass,
  findNextBookmarkedTurnIndex,
  summarizeMarkdownPreview,
} from "./turn-rail";

describe("summarizeMarkdownPreview", () => {
  test("strips headings, blockquotes, links, emphasis, and code fences", () => {
    const markdown = [
      "## Diagnosis summary",
      "> Measured on [split 86](https://example.com/86) with **Probit** and _Hazard_.",
      "```ts",
      "const score = 0.662;",
      "```",
      "Next step uses `src/features.py`.",
    ].join("\n");

    const preview = summarizeMarkdownPreview(markdown);
    expect(preview).toBe(
      "Diagnosis summary Measured on split 86 with Probit and Hazard. const score = 0.662; Next step uses src/features.py.",
    );
  });

  test("truncates long text with ellipsis", () => {
    const longText = "a ".repeat(140).trim();
    const preview = summarizeMarkdownPreview(longText, 40);
    expect(preview.length).toBeLessThanOrEqual(40);
    expect(preview.endsWith("...")).toBe(true);
  });

  test("preserves underscores inside identifiers when not italic markers", () => {
    const preview = summarizeMarkdownPreview("Updated `user_id` and **bold** text");
    expect(preview).toBe("Updated user_id and bold text");
  });
});

describe("computeTickWidthClass", () => {
  test("applies magnetic wave widths by distance", () => {
    expect(computeTickWidthClass(0, false, false)).toBe("w-5");
    expect(computeTickWidthClass(1, false, false)).toBe("w-3.5");
    expect(computeTickWidthClass(2, false, false)).toBe("w-2.5");
    expect(computeTickWidthClass(3, false, false)).toBe("w-1.5");
    expect(computeTickWidthClass(null, false, false)).toBe("w-1.5");
  });

  test("keeps active and bookmarked ticks wider at rest", () => {
    expect(computeTickWidthClass(null, true, false)).toBe("w-2.5");
    expect(computeTickWidthClass(null, false, true)).toBe("w-2.5");
    expect(computeTickWidthClass(4, true, false)).toBe("w-2.5");
    expect(computeTickWidthClass(4, false, true)).toBe("w-2.5");
  });
});

describe("findNextBookmarkedTurnIndex", () => {
  const entries = [
    { nodeId: "u-1" },
    { nodeId: "u-2" },
    { nodeId: "u-3" },
    { nodeId: "u-4" },
  ];

  test("steps forward and wraps around bookmarked turns", () => {
    const saved = new Set(["u-2", "u-4"]);
    expect(findNextBookmarkedTurnIndex(entries, saved, 0)).toBe(1);
    expect(findNextBookmarkedTurnIndex(entries, saved, 1)).toBe(3);
    expect(findNextBookmarkedTurnIndex(entries, saved, 3)).toBe(1);
  });

  test("returns the sole bookmark index or -1 when empty", () => {
    expect(findNextBookmarkedTurnIndex(entries, new Set(["u-3"]), 2)).toBe(2);
    expect(findNextBookmarkedTurnIndex(entries, new Set(), 0)).toBe(-1);
    expect(findNextBookmarkedTurnIndex([], new Set(["u-1"]), 0)).toBe(-1);
  });
});
