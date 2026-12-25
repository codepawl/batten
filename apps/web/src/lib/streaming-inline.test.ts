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

  test("suppresses lone pipe prefix and promotes partial header immediately to table", () => {
    expect(parseStreamingTailStructure("|")).toEqual([]);
    expect(parseStreamingTailStructure("| |")).toEqual([]);

    const partialHeader = parseStreamingTailStructure("| Model | Speed");
    expect(partialHeader).toEqual([
      {
        kind: "table",
        headers: ["Model", "Speed"],
        alignments: [null, null],
        rows: [],
      },
    ]);
  });

  test("swallows partial separator dashes without rendering raw pipes or dashes", () => {
    const partialSep = parseStreamingTailStructure("| Model | Speed |\n| --- | --");
    expect(partialSep).toEqual([
      {
        kind: "table",
        headers: ["Model", "Speed"],
        alignments: [null, null],
        rows: [],
      },
    ]);
  });

  test("parses full aligned GFM table, pads mid-stream rows, and preserves escaped/code pipes", () => {
    const sample = [
      "| Model | Align | Score |",
      "| :--- | :---: | ---: |",
      "| **Gemini** | `a | b` | 99 |",
      "| Escaped \\| pipe | Fas",
      "|",
    ].join("\n");
    const sections = parseStreamingTailStructure(sample);
    expect(sections).toEqual([
      {
        kind: "table",
        headers: ["Model", "Align", "Score"],
        alignments: ["left", "center", "right"],
        rows: [
          ["**Gemini**", "`a | b`", "99"],
          ["Escaped | pipe", "Fas", ""],
        ],
      },
    ]);
  });

  test("handles non-leading-pipe tables, hr lines, and keeps plain prose with pipe intact", () => {
    const noLeadingPipe = parseStreamingTailStructure("Col A | Col B\n--- | ---\n1 | 2");
    expect(noLeadingPipe).toEqual([
      {
        kind: "table",
        headers: ["Col A", "Col B"],
        alignments: [null, null],
        rows: [["1", "2"]],
      },
    ]);

    const proseWithPipe = parseStreamingTailStructure("Use foo | bar in shell commands");
    expect(proseWithPipe).toEqual([
      { kind: "paragraph", text: "Use foo | bar in shell commands" },
    ]);

    const withHr = parseStreamingTailStructure("# Heading\n---");
    expect(withHr.map((section) => section.kind)).toEqual(["heading", "hr"]);
  });
});
