import { describe, expect, test } from "bun:test";
import { isRunnableCodeBlock, normalizeRunnableCommand } from "./code-block-run";

describe("code-block-run", () => {
  test("detects short unlabelled CLI commands like uv run", () => {
    const cmd = "uv run --no-project python plasma.py -e tunnel --fps 60";
    expect(isRunnableCodeBlock(cmd, "")).toBe(true);
    expect(isRunnableCodeBlock(cmd, null)).toBe(true);
    expect(isRunnableCodeBlock(cmd, "text")).toBe(true);
    expect(normalizeRunnableCommand(cmd)).toBe(cmd);
  });

  test("strips shell prompt prefixes cleanly", () => {
    expect(normalizeRunnableCommand("$ bun test\n")).toBe("bun test");
    expect(normalizeRunnableCommand("PS> git status")).toBe("git status");
    expect(normalizeRunnableCommand("PS D:\\workspace\\app> cargo check")).toBe("cargo check");
    expect(isRunnableCodeBlock("$ bun test", "bash")).toBe(true);
    expect(isRunnableCodeBlock("PS> git status", "powershell")).toBe(true);
  });

  test("accepts multi-line explicit shell blocks and rejects comment-only blocks", () => {
    expect(isRunnableCodeBlock("# run tests\nbun test\nbun run typecheck", "bash")).toBe(true);
    expect(isRunnableCodeBlock("# just a comment", "bash")).toBe(false);
    expect(isRunnableCodeBlock("   \n\n  ", "sh")).toBe(false);
  });

  test("rejects non-shell language fences and unlabelled non-CLI code", () => {
    expect(isRunnableCodeBlock("const x = 1;", "ts")).toBe(false);
    expect(isRunnableCodeBlock("const x = 1;", "")).toBe(false);
    expect(isRunnableCodeBlock("uv run a\nuv run b\nuv run c\nuv run d", "")).toBe(false);
    expect(isRunnableCodeBlock("print('hi')", "python")).toBe(false);
    expect(isRunnableCodeBlock('{"ok": true}', "json")).toBe(false);
  });
});
