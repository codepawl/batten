import { describe, expect, test } from "bun:test";
import type { AnalyzedHunk } from "./smart-diff-types";
import {
  detectCodeCommentUnit,
  detectDiffCommentUnit,
  findMarkdownBlockLineRange,
} from "./review-target-detector";

describe("detectDiffCommentUnit", () => {
  const sampleHunk: AnalyzedHunk = {
    key: "h1",
    rawHeader: "@@ -1,6 +1,7 @@",
    rawPatch: "",
    displayHeading: "render",
    symbolName: "render",
    oldStart: 1,
    oldCount: 6,
    newStart: 1,
    newCount: 7,
    structuralKind: "logic",
    changedLineCount: 4,
    segments: [
      {
        kind: "line",
        line: {
          key: "l1",
          kind: "context",
          role: "context",
          oldLineNumber: 1,
          newLineNumber: 1,
          text: "const a = 1;",
          inlineSpans: null,
        },
      },
      {
        kind: "line",
        line: {
          key: "l2",
          kind: "add",
          role: "add",
          oldLineNumber: null,
          newLineNumber: 2,
          text: "const b = 2;",
          inlineSpans: null,
        },
      },
      {
        kind: "line",
        line: {
          key: "l3",
          kind: "add",
          role: "add",
          oldLineNumber: null,
          newLineNumber: 3,
          text: "const c = 3;",
          inlineSpans: null,
        },
      },
      {
        kind: "line",
        line: {
          key: "l4",
          kind: "del",
          role: "del",
          oldLineNumber: 2,
          newLineNumber: null,
          text: "const old = 0;",
          inlineSpans: null,
        },
      },
      {
        kind: "line",
        line: {
          key: "l5",
          kind: "context",
          role: "context",
          oldLineNumber: 3,
          newLineNumber: 4,
          text: "return a;",
          inlineSpans: null,
        },
      },
      {
        kind: "line",
        line: {
          key: "l6",
          kind: "add",
          role: "add",
          oldLineNumber: null,
          newLineNumber: 5,
          text: "console.log(a);",
          inlineSpans: null,
        },
      },
    ],
  };

  test("targets a single line for context lines", () => {
    const unit = detectDiffCommentUnit(sampleHunk, "l1");
    expect(unit?.scope).toBe("line");
    expect(unit?.lineStart).toBe(1);
    expect(unit?.lineEnd).toBe(1);
    expect(unit?.lineKeys).toEqual(["l1"]);
    expect(unit?.alternate).toBeUndefined();
  });

  test("groups contiguous add/del diff lines into a block with single-line alternate", () => {
    const unit = detectDiffCommentUnit(sampleHunk, "l3");
    expect(unit?.scope).toBe("block");
    expect(unit?.label).toBe("Change block");
    expect(unit?.lineStart).toBe(2);
    expect(unit?.lineEnd).toBe(3);
    expect(unit?.lineKeys).toEqual(["l2", "l3", "l4"]);
    expect(unit?.alternate?.scope).toBe("line");
    expect(unit?.alternate?.lineStart).toBe(3);
  });

  test("keeps isolated single added line as line scope", () => {
    const unit = detectDiffCommentUnit(sampleHunk, "l6");
    expect(unit?.scope).toBe("line");
    expect(unit?.lineStart).toBe(5);
    expect(unit?.lineEnd).toBe(5);
  });
});

describe("detectCodeCommentUnit", () => {
  const pythonLines = [
    "#!/usr/bin/env python3",
    '"""',
    "plasma - terminal effects",
    "pure python",
    '"""',
    "import math",
    "import sys",
    "",
    "def render(x):",
    "    val = math.sin(x)",
    "    return val",
    "",
    "RESET = 0",
  ];

  test("detects Python docstring block", () => {
    const unit = detectCodeCommentUnit(pythonLines, 1, "python");
    expect(unit.scope).toBe("block");
    expect(unit.label).toBe("Docstring");
    expect(unit.lineStart).toBe(2);
    expect(unit.lineEnd).toBe(5);
    expect(unit.alternate?.scope).toBe("line");
    expect(unit.alternate?.lineStart).toBe(2);
  });

  test("detects contiguous imports", () => {
    const unit = detectCodeCommentUnit(pythonLines, 5, "python");
    expect(unit.scope).toBe("block");
    expect(unit.label).toBe("Imports");
    expect(unit.lineStart).toBe(6);
    expect(unit.lineEnd).toBe(7);
  });

  test("detects Python def block header and keeps inner line single by default with enclosing alternate", () => {
    const headerUnit = detectCodeCommentUnit(pythonLines, 8, "python");
    expect(headerUnit.scope).toBe("block");
    expect(headerUnit.label).toBe("def render");
    expect(headerUnit.lineStart).toBe(9);
    expect(headerUnit.lineEnd).toBe(11);

    const innerUnit = detectCodeCommentUnit(pythonLines, 9, "python");
    expect(innerUnit.scope).toBe("line");
    expect(innerUnit.lineStart).toBe(10);
    expect(innerUnit.alternate?.scope).toBe("block");
    expect(innerUnit.alternate?.lineStart).toBe(9);
    expect(innerUnit.alternate?.lineEnd).toBe(11);
  });

  test("detects TypeScript brace block and line comment run", () => {
    const tsLines = [
      "// first note",
      "// second note",
      "export function greet(name: string) {",
      "  const msg = `hi ${name}`;",
      "  return msg;",
      "}",
    ];
    const commentUnit = detectCodeCommentUnit(tsLines, 0, "typescript");
    expect(commentUnit.scope).toBe("block");
    expect(commentUnit.label).toBe("Comment block");
    expect(commentUnit.lineStart).toBe(1);
    expect(commentUnit.lineEnd).toBe(2);

    const fnUnit = detectCodeCommentUnit(tsLines, 2, "typescript");
    expect(fnUnit.scope).toBe("block");
    expect(fnUnit.lineStart).toBe(3);
    expect(fnUnit.lineEnd).toBe(6);
  });
});

describe("findMarkdownBlockLineRange", () => {
  const md = [
    "# Overview",
    "",
    "> IMPORTANT",
    "> Four live issues exist inside batten right now.",
    "",
    "Final paragraph stays clean.",
  ].join("\n");

  test("maps unique block text back to raw markdown lines", () => {
    const range = findMarkdownBlockLineRange(
      md,
      "IMPORTANT\nFour live issues exist inside batten right now.",
    );
    expect(range).toEqual({ lineStart: 3, lineEnd: 4 });
  });

  test("returns null when block text is absent or empty", () => {
    expect(findMarkdownBlockLineRange(md, "")).toBeNull();
    expect(findMarkdownBlockLineRange(md, "completely missing phrase")).toBeNull();
  });
});
