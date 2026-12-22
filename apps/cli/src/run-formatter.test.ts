import { describe, expect, test } from "bun:test";
import {
  formatDuration,
  formatThinkingChunk,
  formatToolDisplay,
  formatToolTarget,
  formatUsageSummary,
  parseApprovalChoice,
} from "./run-formatter";

describe("run-formatter helpers", () => {
  test("formats relative paths across Windows slash styles and truncates commands", () => {
    const workspace = "C:\\workspace\\batten";
    expect(
      formatToolTarget(
        "read_file",
        { paths: ["C:\\workspace\\batten\\README.md"] },
        workspace,
      ),
    ).toBe("README.md");

    expect(
      formatToolTarget(
        "read_file",
        { Path: "/C:/workspace/batten/packages/core/src/index.ts" },
        workspace,
      ),
    ).toBe("packages/core/src/index.ts");

    expect(
      formatToolTarget(
        "bash",
        { command: "bun test --cwd C:/workspace/batten" },
        workspace,
      ),
    ).toBe("bun test --cwd C:/workspace/batten");

    expect(
      formatToolTarget("read_file", { title: "File README.md" }, workspace),
    ).toBe("File README.md");
  });

  test("formats durations and token usage summaries", () => {
    expect(formatDuration(14.2)).toBe("14ms");
    expect(formatDuration(999)).toBe("999ms");
    expect(formatDuration(1240)).toBe("1.2s");

    expect(
      formatUsageSummary({ inputTokens: 1200, outputTokens: 64, cachedTokens: 0 }),
    ).toBe("1200in/64out");
    expect(
      formatUsageSummary({ inputTokens: 36498, outputTokens: 66, cachedTokens: 25365 }),
    ).toBe("36498in/66out (25365 cached)");
  });

  test("parses interactive approval choices", () => {
    expect(parseApprovalChoice("y")).toBe("allow_once");
    expect(parseApprovalChoice("YES")).toBe("allow_once");
    expect(parseApprovalChoice("a")).toBe("allow_task");
    expect(parseApprovalChoice("task")).toBe("allow_task");
    expect(parseApprovalChoice("n")).toBe("deny_and_continue");
    expect(parseApprovalChoice("s")).toBe("deny_stop");
    expect(parseApprovalChoice("")).toBe("deny_stop");
  });

  test("formats streaming thinking chunks with visual prefix framing", () => {
    const first = formatThinkingChunk("first line\nsecond", true, false);
    expect(first.text).toBe("  | first line\n  | second");
    expect(first.endsAtLineStart).toBe(false);

    const continuation = formatThinkingChunk(" continued\n", first.endsAtLineStart, false);
    expect(continuation.text).toBe(" continued\n");
    expect(continuation.endsAtLineStart).toBe(true);

    const nextLine = formatThinkingChunk("third", continuation.endsAtLineStart, true);
    expect(nextLine.text).toBe("\x1b[2m  | third\x1b[0m");
    expect(nextLine.endsAtLineStart).toBe(false);
  });

  test("formats MCP tool calls compactly without redundant MCP Tool prefix", () => {
    const workspace = "C:\\workspace\\batten";
    expect(
      formatToolDisplay(
        "call_mcp_tool",
        {
          ToolName: "ws_search",
          title: "MCP Tool ws_search",
          Arguments: { query: "ZSTD_THRESHOLD_BYTES" },
        },
        workspace,
      ),
    ).toEqual({
      name: "mcp:ws_search",
      target: "ZSTD_THRESHOLD_BYTES",
    });

    expect(
      formatToolDisplay(
        "call_mcp_tool",
        { title: "MCP Tool ws_glob" },
        workspace,
      ),
    ).toEqual({
      name: "mcp:ws_glob",
      target: "",
    });
  });
});
