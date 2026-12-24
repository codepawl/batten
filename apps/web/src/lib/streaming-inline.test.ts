import { describe, expect, test } from "bun:test";
import { parseStreamingInlineRuns, parseStreamingTailStructure } from "./streaming-inline";

describe("streaming-inline parser", () => {
  test("parses bullet lists, bold labels, inline code, and closed math while streaming", () => {
    const sample = [
      "- **Mình là gì:** `batten`, chạy nhanh.",
      "- Tiếp theo là $2^k$ và **đang gõ chưa đóng",
    ].join("\n");

    const sections = parseStreamingTailStructure(sample);
    expect(sections).toHaveLength(1);
    expect(sections[0]?.kind).toBe("unordered_list");
    if (sections[0]?.kind !== "unordered_list") {
      return;
    }
    expect(sections[0].items).toHaveLength(2);

    const firstRuns = parseStreamingInlineRuns(sections[0].items[0]!);
    expect(firstRuns[0]).toEqual({
      kind: "strong",
      runs: [{ kind: "text", text: "Mình là gì:" }],
    });
    expect(firstRuns[2]).toEqual({ kind: "code", text: "batten" });

    const secondRuns = parseStreamingInlineRuns(sections[0].items[1]!);
    expect(secondRuns.some((run) => run.kind === "math" && run.expression === "2^k")).toBe(true);
    // Unclosed bold remains plain text without broken markup
    expect(secondRuns.some((run) => run.kind === "strong")).toBe(false);
    expect(secondRuns[secondRuns.length - 1]).toEqual({
      kind: "text",
      text: " và **đang gõ chưa đóng",
    });
  });

  test("ignores currency values and unsafe links", () => {
    const runs = parseStreamingInlineRuns("Giá $50 hoặc [click](javascript:alert(1)) và [docs](https://example.com).");
    expect(runs.some((run) => run.kind === "math")).toBe(false);
    expect(runs.some((run) => run.kind === "link" && run.href === "https://example.com")).toBe(true);
    expect(runs.some((run) => run.kind === "link" && run.href.startsWith("javascript"))).toBe(false);
  });

  test("parses ordered lists, headings, and blockquotes cleanly", () => {
    const sections = parseStreamingTailStructure("# Tiêu đề\n1. Bước một\n2. Bước hai\n> Lưu ý");
    expect(sections.map((section) => section.kind)).toEqual([
      "heading",
      "ordered_list",
      "blockquote",
    ]);
  });
});
