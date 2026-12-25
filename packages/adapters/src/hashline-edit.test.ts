import { describe, expect, test } from "bun:test";
import { applyHashlineEdit, computeLineHash, formatWithHashlines } from "./hashline-edit";

describe("hashline-edit", () => {
  test("formats lines with deterministic 4-char hashes and edits exact ranges safely", () => {
    const source = "const first = 1;\nconst second = 2;\nconst third = 3;\nconst fourth = 4;";
    const formatted = formatWithHashlines(source);
    expect(formatted).toContain(`1#${computeLineHash("const first = 1;")} | const first = 1;`);
    expect(formatted).toContain(`2#${computeLineHash("const second = 2;")} | const second = 2;`);

    const startAnchor = `2#${computeLineHash("const second = 2;")}`;
    const endAnchor = `3#${computeLineHash("const third = 3;")}`;
    const edited = applyHashlineEdit(source, {
      startHash: startAnchor,
      endHash: endAnchor,
      replacement: "const combined = 23;",
    });
    expect(edited.ok).toBe(true);
    expect(edited.content).toBe("const first = 1;\nconst combined = 23;\nconst fourth = 4;");
    expect(edited.additions).toBe(1);
    expect(edited.deletions).toBe(2);
  });

  test("rejects stale hash mismatches with nearby current lines and catches ambiguous hashes", () => {
    const source = "dup()\nother()\ndup()";
    const dupHash = computeLineHash("dup()");
    const ambiguous = applyHashlineEdit(source, {
      startHash: dupHash,
      replacement: "changed()",
    });
    expect(ambiguous.ok).toBe(false);
    expect(ambiguous.error).toContain("Ambiguous");

    const stale = applyHashlineEdit(source, {
      startHash: "2#ffff",
      replacement: "x()",
    });
    expect(stale.ok).toBe(false);
    expect(stale.error).toContain("Hash mismatch");
    expect(stale.error).toContain(`2#${computeLineHash("other()")}`);
  });
});
