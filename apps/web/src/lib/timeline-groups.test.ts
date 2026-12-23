import { describe, expect, test } from "bun:test";
import type { SessionNode } from "./types";
import {
  buildTurnSteps,
  classifyToolCategory,
  extractWebSources,
  formatDisplayPath,
  formatWorkedDuration,
  inferCodeFenceLang,
  isQuotaLimitError,
  parseFileReadOutput,
  parseShellOutput,
  summarizeActivityCluster,
  tokenizeShellLine,
  type TimelineToolEntry,
} from "./timeline-groups";

describe("timeline-groups helpers", () => {
  test("classifies tools and formats activity summaries cleanly", () => {
    expect(classifyToolCategory("bash")).toBe("command");
    expect(classifyToolCategory("edit_file")).toBe("file_edit");
    expect(classifyToolCategory("read_file")).toBe("file_read");
    expect(classifyToolCategory("search_web")).toBe("web_search");
    expect(classifyToolCategory("gh-fast.list_prs")).toBe("mcp");

    const sample: TimelineToolEntry[] = [
      { callId: "1", toolName: "edit_file", category: "file_edit", target: "a.ts", status: "ok", summary: "", output: "", outputTruncated: false, sources: [] },
      { callId: "2", toolName: "bash", category: "command", target: "ls", status: "ok", summary: "", output: "", outputTruncated: false, sources: [] },
      { callId: "3", toolName: "bash", category: "command", target: "pwd", status: "ok", summary: "", output: "", outputTruncated: false, sources: [] },
      { callId: "4", toolName: "search_web", category: "web_search", target: "docs", status: "ok", summary: "", output: "", outputTruncated: false, sources: [] },
    ];
    expect(summarizeActivityCluster(sample)).toBe("Edited a file, ran 2 commands, searched the web");
  });

  test("extracts web sources from structured array and markdown fallback", () => {
    const structured = extractWebSources(
      [{ title: "Docs", url: "https://example.com/guide" }],
      "",
    );
    expect(structured).toEqual([
      { title: "Docs", url: "https://example.com/guide", domain: "example.com" },
    ]);

    const fallback = extractWebSources(
      undefined,
      "See [Spec](https://www.openai.com/spec) and [Spec dup](https://www.openai.com/spec)",
    );
    expect(fallback).toEqual([
      { title: "Spec", url: "https://www.openai.com/spec", domain: "openai.com" },
    ]);
  });

  test("formats worked duration and detects quota errors", () => {
    expect(formatWorkedDuration(0)).toBeNull();
    expect(formatWorkedDuration(18_400)).toBe("Worked for 18s");
    expect(formatWorkedDuration(289_000)).toBe("Worked for 4m 49s");
    expect(formatWorkedDuration(120_000)).toBe("Worked for 2m");

    expect(isQuotaLimitError("You're out of usage until Dec 27")).toBe(true);
    expect(isQuotaLimitError("HTTP 429 rate_limit exceeded")).toBe(true);
    expect(isQuotaLimitError("ENOENT: file not found")).toBe(false);
  });

  test("interleaves narrative, activity cluster, compaction, and subagent runs in order", () => {
    const makeNode = (
      id: string,
      kind: SessionNode["kind"],
      payload: Record<string, unknown>,
    ): SessionNode => ({
      id,
      threadId: "t1",
      branchId: "main",
      parentId: null,
      kind,
      profileId: "p1",
      model: "m1",
      createdAt: "2026-12-24T00:00:00.000Z",
      searchText: "",
      payload,
    });

    const toolCalls: TimelineToolEntry[] = [
      { callId: "c1", toolName: "bash", category: "command", target: "bun test", status: "ok", exitCode: 0, summary: "bun test", output: "pass\n", outputTruncated: false, sources: [] },
    ];
    const stepNodes: SessionNode[] = [
      makeNode("n1", "system_note", { subtype: "assistant_step", text: "Checking tests." }),
      makeNode("n2", "tool_call", { callId: "c1", toolName: "bash", arguments: { command: "bun test" } }),
      makeNode("n3", "file_diff", { filePath: "alias92.py", patch: "+x\n", additions: 1, deletions: 0 }),
      makeNode("n4", "system_note", { subtype: "context_compacted", summary: "Context automatically compacted" }),
      makeNode("n5", "system_note", { subtype: "subagent_run", subagentId: "s1", role: "V93", status: "completed", text: "Done", durationMs: 89000 }),
    ];

    const steps = buildTurnSteps(toolCalls, [stepNodes[2]!], stepNodes);
    expect(steps.map((step) => step.kind)).toEqual([
      "narrative",
      "activity_cluster",
      "compaction",
      "subagent",
    ]);
    const cluster = steps[1];
    if (cluster?.kind === "activity_cluster") {
      expect(cluster.summary).toBe("Edited a file, ran a command");
      expect(cluster.entries[0]?.output).toBe("pass\n");
      expect(cluster.entries[1]?.diff?.filePath).toBe("alias92.py");
    }
    const subagent = steps[3];
    if (subagent?.kind === "subagent") {
      expect(subagent.run.role).toBe("V93");
      expect(subagent.run.durationMs).toBe(89000);
    }
  });

  test("strips shell wrapper boilerplate and captures exit codes", () => {
    expect(
      parseShellOutput("Command exited with code 0.\n\nCommand output:\n2ad400a fix(web): ok\n\n"),
    ).toEqual({
      text: "2ad400a fix(web): ok",
      exitCode: 0,
      isEmpty: false,
    });

    expect(
      parseShellOutput("Command exited with code 1.\n\nNo output from the command."),
    ).toEqual({
      text: "",
      exitCode: 1,
      isEmpty: true,
    });

    expect(
      parseShellOutput("Command exited with code 2.\n\nStdout:\nboom\n", 137),
    ).toEqual({
      text: "boom",
      exitCode: 137,
      isEmpty: false,
    });
  });

  test("parses file read header, formats display paths, and infers fence langs", () => {
    expect(parseFileReadOutput("Showing lines 1-100 of 726\nconst a = 1;\n")).toEqual({
      rangeLabel: "L1-100 / 726",
      body: "const a = 1;\n",
    });
    expect(parseFileReadOutput("plain body")).toEqual({
      rangeLabel: null,
      body: "plain body",
    });

    expect(
      formatDisplayPath(
        "D:\\workspace\\batten\\apps\\web\\src\\App.tsx",
        "D:\\workspace\\batten",
      ),
    ).toBe("apps/web/src/App.tsx");
    expect(
      formatDisplayPath(
        "/work/repo/packages/core/src/index.ts",
        "/work/repo",
      ),
    ).toBe("packages/core/src/index.ts");
    expect(
      formatDisplayPath(
        "D:\\workspace\\other\\nested\\a\\b\\c.ts",
        "D:\\workspace\\batten",
      ),
    ).toBe("a/b/c.ts");

    expect(inferCodeFenceLang("src/App.ts")).toBe("typescript");
    expect(inferCodeFenceLang("native/guards.rs")).toBe("rust");
    expect(inferCodeFenceLang("scripts/check.py")).toBe("python");
    expect(inferCodeFenceLang("package.json")).toBe("json");
    expect(inferCodeFenceLang("Makefile")).toBe("text");
  });

  test("tokenizes git log, diff, and diagnostic shell lines", () => {
    expect(tokenizeShellLine("2ad400a fix(web): disable inspector")).toEqual([
      { text: "2ad400a", tone: "hash" },
      { text: " ", tone: "plain" },
      { text: "fix", tone: "info" },
      { text: "(web)", tone: "scope" },
      { text: ":", tone: "punct" },
      { text: " ", tone: "plain" },
      { text: "disable inspector", tone: "plain" },
    ]);
    expect(tokenizeShellLine("65ab242 feat(daemon,web): hydrate traces")).toEqual([
      { text: "65ab242", tone: "hash" },
      { text: " ", tone: "plain" },
      { text: "feat", tone: "ok" },
      { text: "(daemon,web)", tone: "scope" },
      { text: ":", tone: "punct" },
      { text: " ", tone: "plain" },
      { text: "hydrate traces", tone: "plain" },
    ]);
    expect(tokenizeShellLine("+added line")).toEqual([{ text: "+added line", tone: "ok" }]);
    expect(tokenizeShellLine("-removed line")).toEqual([{ text: "-removed line", tone: "bad" }]);
    expect(tokenizeShellLine("@@ -1,2 +1,3 @@")).toEqual([{ text: "@@ -1,2 +1,3 @@", tone: "scope" }]);
    expect(tokenizeShellLine("PASS all checks")).toEqual([{ text: "PASS all checks", tone: "ok" }]);
    expect(tokenizeShellLine("FAIL test_foo")).toEqual([{ text: "FAIL test_foo", tone: "bad" }]);
    expect(tokenizeShellLine("warning: LF will be replaced")).toEqual([
      { text: "warning: LF will be replaced", tone: "warn" },
    ]);
  });
});
