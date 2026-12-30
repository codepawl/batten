import { describe, expect, test } from "bun:test";
import {
  buildDecisionTrackingPromptHint,
  extractAndStripTurnDecisions,
  stripStreamingDecisionTag,
} from "./turn-decisions";
import { hasTurnReceiptContent, TurnReceiptCollector } from "./turn-receipt";

describe("turn-decisions", () => {
  test("extracts valid decisions anchored to edited files and strips tag cleanly", () => {
    const raw = [
      "Done implementing the diff viewer.",
      "",
      '<batten-decisions>[{"topic":"Diff wrap default","chosen":"Off by default","alternative":"Auto-wrap on narrow viewports","file":"DiffViewer.tsx"}]</batten-decisions>',
    ].join("\n");

    const result = extractAndStripTurnDecisions(raw, {
      editedFiles: ["apps/web/src/components/DiffViewer.tsx"],
    });
    expect(result.cleanText).toBe("Done implementing the diff viewer.");
    expect(result.decisions).toEqual([
      {
        topic: "Diff wrap default",
        chosen: "Off by default",
        alternative: "Auto-wrap on narrow viewports",
        file: "DiffViewer.tsx",
      },
    ]);
  });

  test("suppresses decisions on Q&A turns without edits while still stripping the tag", () => {
    const raw =
      'Here is the explanation.\n<batten-decisions>[{"topic":"Tone","chosen":"Brief","alternative":"Long"}]</batten-decisions>';
    const result = extractAndStripTurnDecisions(raw, { editedFiles: [], allowUnanchored: false });
    expect(result.cleanText).toBe("Here is the explanation.");
    expect(result.decisions).toEqual([]);
  });

  test("filters strawman alternatives, duplicate topics, unedited file refs, and caps at 4", () => {
    const payload = [
      { topic: "A", chosen: "One", alternative: "do nothing", file: "a.ts" },
      { topic: "B", chosen: "One", alternative: "One", file: "b.ts" },
      { topic: "C", chosen: "One", alternative: "Option Two", file: "not-edited.ts" },
      { topic: "c", chosen: "Dup", alternative: "Other choice", file: "real.ts" },
      { topic: "D", chosen: "Alpha", alternative: "Beta choice", file: "real.ts" },
      { topic: "E", chosen: "Option X", alternative: "Option Y" },
      { topic: "F", chosen: "Option P", alternative: "Option Q" },
      { topic: "G", chosen: "Overflow", alternative: "Dropped option" },
    ];
    const result = extractAndStripTurnDecisions(
      `Summary\n<batten-decisions>${JSON.stringify(payload)}</batten-decisions>`,
      { editedFiles: ["src/real.ts"] },
    );
    expect(result.decisions).toHaveLength(4);
    expect(result.decisions.map((d) => d.topic)).toEqual(["C", "D", "E", "F"]);
    expect(result.decisions[0]?.file).toBeUndefined();
    expect(result.decisions[1]?.file).toBe("real.ts");
  });

  test("leaves fenced code examples mentioning <batten-decisions> intact while stripping trailing partial tags", () => {
    const fenced = 'Example:\n```html\n<batten-decisions>[{"topic":"Demo"}]</batten-decisions>\n```';
    expect(stripStreamingDecisionTag(fenced)).toBe(fenced);

    const streaming = 'All done.\n<batten-decisions>[{"topic":"Modal';
    expect(stripStreamingDecisionTag(streaming)).toBe("All done.");
  });

  test("records decisions on TurnReceiptCollector and adapts prompt wording by experience profile", () => {
    const collector = new TurnReceiptCollector();
    collector.recordDecisions([
      { topic: "Save behavior", chosen: "Auto-apply", alternative: "Explicit Save button" },
    ]);
    const receipt = collector.finalize("2026-12-30T13:00:00.000Z");
    expect(hasTurnReceiptContent(receipt)).toBe(true);
    expect(receipt.decisions).toHaveLength(1);

    expect(buildDecisionTrackingPromptHint("guided")).toContain("plain everyday words");
    expect(buildDecisionTrackingPromptHint("pro")).toContain("concise and concrete");
  });
});
