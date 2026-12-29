import { describe, expect, test } from "bun:test";
import {
  analyzeDiffFiles,
  buildSplitRows,
  computeHunkCommonIndent,
  computeInlineWordDiff,
  detectOneSidedDiffKind,
  formatHunkHeading,
  mergeSyntaxAndInlineDiff,
  trimMergedDiffLeadingIndent,
} from "./smart-diff";
import type { LiveDiffFile } from "./types";

const TOPBAR_MOVE_PATCH = [
  "diff --git a/apps/web/src/components/Topbar.tsx b/apps/web/src/components/Topbar.tsx",
  "index 3939af8..d967578 100644",
  "--- a/apps/web/src/components/Topbar.tsx",
  "+++ b/apps/web/src/components/Topbar.tsx",
  "@@ -577,18 +577,6 @@ export function Topbar() {",
  "           </div>",
  "         </Show>",
  " ",
  "-        <button",
  "-          type=\"button\"",
  "-          aria-label=\"Toggle sidebar\"",
  "-          onClick={() => battenStore.handleToggleSidebar()}",
  "-          class={`w-7 h-7 rounded-control flex items-center justify-center transition-colors ${",
  "-            battenStore.state.sidebarOpen",
  "-              ? \"bg-surface-hover text-fg\"",
  "-              : \"text-muted hover:text-fg hover:bg-surface-hover\"",
  "-          }`}",
  "-        >",
  "-          <SidebarIcon class=\"w-4 h-4\" />",
  "-        </button>",
  "         <div class=\"hidden sm:flex items-center gap-0.5 text-muted\">",
  "           <button",
  "             type=\"button\"",
  "@@ -703,6 +691,20 @@ export function Topbar() {",
  "           }}",
  "         </Show>",
  "         <div class=\"hidden sm:block w-px h-4 bg-line mx-1\" />",
  "+        <button",
  "+          type=\"button\"",
  "+          aria-label=\"Toggle sidebar\"",
  "+          title=\"Sidebar\"",
  "+          aria-pressed={battenStore.state.sidebarOpen}",
  "+          onClick={() => battenStore.handleToggleSidebar()}",
  "+          class={`w-7 h-7 rounded-control flex items-center justify-center transition-colors ${",
  "+            battenStore.state.sidebarOpen",
  "+              ? \"bg-surface-hover text-fg\"",
  "+              : \"text-muted hover:text-fg hover:bg-surface-hover\"",
  "+          }`}",
  "+        >",
  "+          <SidebarIcon class=\"w-4 h-4\" />",
  "+        </button>",
  "         <button",
  "           type=\"button\"",
  "           aria-label=\"Toggle inspector\"",
].join("\n");

describe("formatHunkHeading", () => {
  test("extracts clean symbol name and human line range", () => {
    expect(formatHunkHeading(" export function Topbar() {", 703, 6, 691, 20)).toBe(
      "Topbar(), lines 691-710",
    );
    expect(formatHunkHeading("", 10, 4, 12, 5)).toBe("Lines 12-16");
    expect(formatHunkHeading(" class DiffEngine {", 1, 1, 1, 1)).toBe("DiffEngine, line 1");
  });
});

describe("analyzeDiffFiles move detection", () => {
  test("detects Topbar.tsx Toggle sidebar move-with-edits (+2 inner props)", () => {
    const file: LiveDiffFile = {
      filePath: "apps/web/src/components/Topbar.tsx",
      status: "modified",
      additions: 14,
      deletions: 12,
      patch: TOPBAR_MOVE_PATCH,
      truncated: false,
    };

    const analyzed = analyzeDiffFiles([file]);
    expect(analyzed).toHaveLength(1);
    const topbar = analyzed[0]!;
    expect(topbar.movesOutCount).toBe(1);
    expect(topbar.movesInCount).toBe(1);

    const movedOutSegment = topbar.hunks[0]!.segments.find((segment) => segment.kind === "moved-out");
    const movedInSegment = topbar.hunks[1]!.segments.find((segment) => segment.kind === "moved-in");
    expect(movedOutSegment).toBeDefined();
    expect(movedInSegment).toBeDefined();

    if (movedInSegment?.kind === "moved-in") {
      expect(movedInSegment.move.direction).toBe("down");
      expect(movedInSegment.move.movedLineCount).toBe(12);
      expect(movedInSegment.move.innerAddedCount).toBe(2);
      expect(movedInSegment.move.innerDeletedCount).toBe(0);
      expect(movedInSegment.move.isPureMove).toBe(false);
      const innerAddedTexts = movedInSegment.lines
        .filter((line) => line.role === "moved-edit-add")
        .map((line) => line.text.trim());
      expect(innerAddedTexts).toEqual([
        'title="Sidebar"',
        "aria-pressed={battenStore.state.sidebarOpen}",
      ]);
      const unchangedCount = movedInSegment.lines.filter((line) => line.role === "moved-unchanged").length;
      expect(unchangedCount).toBe(12);
    }

    expect(topbar.summary).toContain("Moved 12 lines");
    expect(topbar.summary).toContain("+2 edited");
  });

  test("preserves rawPatch starting with @@ for Revert hunk", () => {
    const file: LiveDiffFile = {
      filePath: "apps/web/src/components/Topbar.tsx",
      status: "modified",
      additions: 14,
      deletions: 12,
      patch: TOPBAR_MOVE_PATCH,
      truncated: false,
    };
    const [analyzed] = analyzeDiffFiles([file]);
    expect(analyzed!.hunks[0]!.rawPatch.startsWith("@@ -577,18 +577,6 @@")).toBe(true);
    expect(analyzed!.hunks[1]!.rawPatch.startsWith("@@ -703,6 +691,20 @@")).toBe(true);
  });

  test("detects pure upward intra-file move", () => {
    const patch = [
      "@@ -10,6 +10,11 @@",
      " const header = 1;",
      "+function helperBlock(input: string) {",
      "+  const trimmed = input.trim();",
      "+  if (trimmed.length === 0) return \"\";",
      "+  return trimmed.toUpperCase();",
      "+}",
      " const middle = 2;",
      "@@ -60,11 +65,6 @@",
      " const footer = 3;",
      "-function helperBlock(input: string) {",
      "-  const trimmed = input.trim();",
      "-  if (trimmed.length === 0) return \"\";",
      "-  return trimmed.toUpperCase();",
      "-}",
      " const tail = 4;",
    ].join("\n");
    const [analyzed] = analyzeDiffFiles([
      {
        filePath: "src/helper.ts",
        status: "modified",
        additions: 5,
        deletions: 5,
        patch,
        truncated: false,
      },
    ]);
    const movedIn = analyzed!.hunks[0]!.segments.find((segment) => segment.kind === "moved-in");
    expect(movedIn?.kind).toBe("moved-in");
    if (movedIn?.kind === "moved-in") {
      expect(movedIn.move.direction).toBe("up");
      expect(movedIn.move.isPureMove).toBe(true);
      expect(movedIn.move.movedLineCount).toBe(5);
    }
  });

  test("detects cross-file move between source and target files", () => {
    const sourceFile: LiveDiffFile = {
      filePath: "src/source.ts",
      status: "modified",
      additions: 0,
      deletions: 5,
      truncated: false,
      patch: [
        "@@ -20,7 +20,2 @@",
        " export const keep = true;",
        "-export function formatBadge(value: number): string {",
        "-  const clamped = Math.max(0, Math.round(value));",
        "-  if (clamped >= 1000) return `${clamped / 1000}k`;",
        "-  return String(clamped);",
        "-}",
        " export const done = true;",
      ].join("\n"),
    };
    const targetFile: LiveDiffFile = {
      filePath: "src/target.ts",
      status: "modified",
      additions: 5,
      deletions: 0,
      truncated: false,
      patch: [
        "@@ -1,2 +1,7 @@",
        " // Helpers",
        "+export function formatBadge(value: number): string {",
        "+  const clamped = Math.max(0, Math.round(value));",
        "+  if (clamped >= 1000) return `${clamped / 1000}k`;",
        "+  return String(clamped);",
        "+}",
        " export const end = 1;",
      ].join("\n"),
    };
    const [sourceAnalyzed, targetAnalyzed] = analyzeDiffFiles([sourceFile, targetFile]);
    expect(sourceAnalyzed!.movesOutCount).toBe(1);
    expect(targetAnalyzed!.movesInCount).toBe(1);
    expect(sourceAnalyzed!.summary).toContain("target.ts");
    expect(targetAnalyzed!.summary).toContain("source.ts");
  });
});

describe("word diff and syntax merger", () => {
  test("computes word-level inline spans and merges cleanly with Shiki tokens", () => {
    const diffResult = computeInlineWordDiff(
      "const count = request.items.length;",
      "const total = request.items.length;",
    );
    expect(diffResult).not.toBeNull();
    expect(diffResult!.oldSpans.some((span) => span.kind === "del" && span.text === "count")).toBe(true);
    expect(diffResult!.newSpans.some((span) => span.kind === "add" && span.text === "total")).toBe(true);

    const syntax = [
      { content: "const ", color: "var(--shiki-token-keyword)" },
      { content: "total", color: "var(--shiki-token-constant)" },
      { content: " = request.items.length;", color: "var(--shiki-foreground)" },
    ];
    const merged = mergeSyntaxAndInlineDiff(
      "const total = request.items.length;",
      syntax,
      diffResult!.newSpans,
    );
    expect(merged.map((token) => token.text).join("")).toBe("const total = request.items.length;");
    const highlighted = merged.find((token) => token.highlight === "add");
    expect(highlighted?.text).toBe("total");
    expect(highlighted?.color).toBe("var(--shiki-token-constant)");
  });

  test("computes hunk common indent and trims merged tokens without losing relative spacing or styles", () => {
    const common = computeHunkCommonIndent({
      segments: [
        { kind: "line", line: { text: "            top = top_row[x]" } },
        { kind: "line", line: { text: "                parts.append(x)" } },
        { kind: "line", line: { text: "   " } },
      ],
    });
    expect(common).toBe(12);

    expect(
      computeHunkCommonIndent({
        segments: [
          { kind: "line", line: { text: "  shallow()" } },
          { kind: "line", line: { text: "        deep()" } },
        ],
      }),
    ).toBe(0);

    const trimmed = trimMergedDiffLeadingIndent(
      [
        { text: "        ", color: "var(--muted)", highlight: "equal" },
        { text: "        parts", color: "var(--fg)", highlight: "add" },
        { text: ".append(x)", color: "var(--info)", highlight: "equal" },
      ],
      12,
    );
    expect(trimmed).toEqual([
      { text: "    parts", color: "var(--fg)", highlight: "add" },
      { text: ".append(x)", color: "var(--info)", highlight: "equal" },
    ]);

    const guarded = trimMergedDiffLeadingIndent(
      [{ text: "  foo()", color: "var(--fg)", highlight: "equal" }],
      12,
    );
    expect(guarded).toEqual([{ text: "foo()", color: "var(--fg)", highlight: "equal" }]);
  });
});

describe("structural noise and rename analysis", () => {
  test("detects formatting-only hunks (whitespace, quotes, semicolons)", () => {
    const patch = [
      "@@ -1,4 +1,5 @@",
      "-const label = 'hello world';",
      "+const label =",
      "+  \"hello world\"",
      " export default label;",
    ].join("\n");
    const [analyzed] = analyzeDiffFiles([
      {
        filePath: "src/format.ts",
        status: "modified",
        additions: 2,
        deletions: 1,
        patch,
        truncated: false,
      },
    ]);
    expect(analyzed!.hunks[0]!.structuralKind).toBe("formatting");
    expect(analyzed!.formattingHunkCount).toBe(1);
    expect(analyzed!.summary).toContain("Formatting only");
  });

  test("detects reordered imports hunk", () => {
    const patch = [
      "@@ -1,4 +1,4 @@",
      "-import { beta } from \"./beta\";",
      "-import { alpha } from \"./alpha\";",
      "+import { alpha } from \"./alpha\";",
      "+import { beta } from \"./beta\";",
      " export const ready = true;",
    ].join("\n");
    const [analyzed] = analyzeDiffFiles([
      {
        filePath: "src/imports.ts",
        status: "modified",
        additions: 2,
        deletions: 2,
        patch,
        truncated: false,
      },
    ]);
    expect(analyzed!.hunks[0]!.structuralKind).toBe("imports-reordered");
    expect(analyzed!.summary).toBe("Imports reordered");
  });

  test("detects repeated identifier renames", () => {
    const patch = [
      "@@ -1,6 +1,6 @@",
      "-const value = req.body;",
      "-const header = req.headers;",
      "+const value = request.body;",
      "+const header = request.headers;",
    ].join("\n");
    const [analyzed] = analyzeDiffFiles([
      {
        filePath: "src/handler.ts",
        status: "modified",
        additions: 2,
        deletions: 2,
        patch,
        truncated: false,
      },
    ]);
    expect(analyzed!.renames).toEqual([{ from: "req", to: "request", count: 2 }]);
    expect(analyzed!.summary).toContain("Renamed req -> request (2x)");
  });
});

describe("buildSplitRows", () => {
  test("aligns context, moved-out banner, and moved-in header cleanly", () => {
    const [analyzed] = analyzeDiffFiles([
      {
        filePath: "apps/web/src/components/Topbar.tsx",
        status: "modified",
        additions: 14,
        deletions: 12,
        patch: TOPBAR_MOVE_PATCH,
        truncated: false,
      },
    ]);
    const sourceRows = buildSplitRows(analyzed!.hunks[0]!.segments);
    expect(sourceRows.some((row) => row.kind === "moved-out")).toBe(true);
    const targetRows = buildSplitRows(analyzed!.hunks[1]!.segments);
    expect(targetRows.some((row) => row.kind === "moved-in-header")).toBe(true);
    const innerAddRow = targetRows.find((row) => row.right?.role === "moved-edit-add");
    expect(innerAddRow?.left).toBeNull();
    expect(innerAddRow?.right?.text.trim()).toBe('title="Sidebar"');
  });
});

describe("headerless and simple patches", () => {
  test("parses legacy headerless +/- patches into non-empty hunks", () => {
    const [analyzed] = analyzeDiffFiles([
      {
        filePath: "scratch/_probe.py",
        status: "modified",
        additions: 2,
        deletions: 1,
        patch: ["-old_value = 1", "+new_value = 2", "+extra = 3"].join("\n"),
        truncated: false,
      },
    ]);
    expect(analyzed!.hunks).toHaveLength(1);
    expect(analyzed!.hunks[0]!.rawHeader).toBe("");
    expect(analyzed!.hunks[0]!.oldCount).toBe(1);
    expect(analyzed!.hunks[0]!.newCount).toBe(2);
    expect(analyzed!.hunks[0]!.segments).toHaveLength(3);
  });
});

describe("detectOneSidedDiffKind", () => {
  test("classifies pure new and deleted files while keeping mixed or contextual diffs split", () => {
    const [newFile, deletedFile, withContext, mixedEdit] = analyzeDiffFiles([
      {
        filePath: "README.md",
        status: "added",
        additions: 2,
        deletions: 0,
        patch: ["@@ -0,0 +1,2 @@", "+# Title", "+Body"].join("\n"),
        truncated: false,
      },
      {
        filePath: "old.ts",
        status: "deleted",
        additions: 0,
        deletions: 2,
        patch: ["@@ -1,2 +0,0 @@", "-const a = 1;", "-const b = 2;"].join("\n"),
        truncated: false,
      },
      {
        filePath: "with-context.ts",
        status: "modified",
        additions: 1,
        deletions: 0,
        patch: ["@@ -1,2 +1,3 @@", " const a = 1;", "+const b = 2;", " const c = 3;"].join("\n"),
        truncated: false,
      },
      {
        filePath: "mixed.ts",
        status: "modified",
        additions: 1,
        deletions: 1,
        patch: ["@@ -1,1 +1,1 @@", "-const a = 1;", "+const a = 2;"].join("\n"),
        truncated: false,
      },
    ]);
    expect(detectOneSidedDiffKind(newFile!)).toBe("new");
    expect(detectOneSidedDiffKind(deletedFile!)).toBe("deleted");
    expect(detectOneSidedDiffKind(withContext!)).toBeNull();
    expect(detectOneSidedDiffKind(mixedEdit!)).toBeNull();
  });
});
