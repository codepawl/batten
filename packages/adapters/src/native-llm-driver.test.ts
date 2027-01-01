import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AutoApprovalEngine } from "@batten/core";
import type { ContextBridgePacket, RuntimeProfile, ThreadEvent } from "@batten/protocol";
import { GuardClient } from "../../daemon/src/guard-client";
import {
  formatHttpErrorDetail,
  getSortedCoreTools,
  HttpSseNativeLlmTransport,
  maskOldToolObservations,
  NativeLlmDriver,
  runIsolatedNativeSubagent,
  spillOversizedBashOutput,
} from "./native-llm-driver";

function sseResponse(lines: string[]): Response {
  const payload = lines.join("\n") + "\n\n";
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

function defaultGuardBinaryPath(): string {
  const executableName = process.platform === "win32" ? "batten-exec.exe" : "batten-exec";
  return join(import.meta.dir, "../../../native/batten-exec/target/release", executableName);
}

describe("NativeLlmDriver", () => {
  test("executes OpenAI SSE tool loop (read/write/edit/bash) with real guards, snapshot hook, and bridge injection", async () => {
    const workDir = mkdtempSync(join(tmpdir(), "batten-native-oai-"));
    writeFileSync(join(workDir, "target.txt"), "hello world\n", "utf8");
    const recordedBodies: Array<Record<string, unknown>> = [];
    let callStep = 0;

    const mockServer = Bun.serve({
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as Record<string, unknown>;
        recordedBodies.push(body);
        callStep += 1;

        if (callStep === 1) {
          return sseResponse([
            `data: ${JSON.stringify({
              choices: [{ delta: { reasoning_content: "Inspecting target." } }],
            })}`,
            "",
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      { index: 0, id: "c1", function: { name: "read", arguments: '{"path":"target.txt"}' } },
                      { index: 1, id: "c2", function: { name: "edit", arguments: '{"path":"target.txt","target":"hello","replacement":"hi"}' } },
                      { index: 2, id: "c3", function: { name: "write", arguments: '{"path":"created.txt","content":"line1\\n"}' } },
                      { index: 3, id: "c4", function: { name: "bash", arguments: '{"command":"python bad.py"}' } },
                    ],
                  },
                },
              ],
            })}`,
            "",
            `data: ${JSON.stringify({ usage: { prompt_tokens: 100, completion_tokens: 40 } })}`,
            "",
            "data: [DONE]",
          ]);
        }

        if (callStep === 2) {
          return sseResponse([
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      { index: 0, id: "c5", function: { name: "bash", arguments: '{"command":"git push origin main"}' } },
                    ],
                  },
                },
              ],
            })}`,
            "",
            `data: ${JSON.stringify({ usage: { prompt_tokens: 50, completion_tokens: 10 } })}`,
            "",
            "data: [DONE]",
          ]);
        }

        return sseResponse([
          `data: ${JSON.stringify({ choices: [{ delta: { content: "All done safely." } }] })}`,
          "",
          `data: ${JSON.stringify({ usage: { prompt_tokens: 60, completion_tokens: 12 } })}`,
          "",
          "data: [DONE]",
        ]);
      },
    });

    const guardClient = new GuardClient(defaultGuardBinaryPath());
    const approvalEngine = new AutoApprovalEngine({ guardEvaluator: guardClient });
    const mutatedPaths: string[] = [];
    const driver = new NativeLlmDriver({
      approvalEngine,
      guardBinaryPath: defaultGuardBinaryPath(),
      onBeforeFileMutate: (_threadId, filePath) => {
        mutatedPaths.push(filePath);
      },
    });

    try {
      const profile: RuntimeProfile = {
        id: "local-test",
        label: "Local Test",
        driver: "native-llm",
        apiFormat: "openai",
        baseUrl: `http://127.0.0.1:${mockServer.port}/v1`,
        envKeys: [],
        defaultModel: "mock-model",
        models: ["mock-model"],
        supportedEfforts: ["low"],
        defaultMode: "auto",
        enabled: true,
        capabilities: {
          streaming: true,
          fork: true,
          hooks: true,
          mcpHttp: false,
          images: false,
          reasoningEffort: true,
          resume: true,
        },
      };

      const instance = await driver.createInstance(profile, { workingDirectory: workDir });
      const events: ThreadEvent[] = [];
      const bridgePacket: ContextBridgePacket = {
        sourceThreadId: "src-t",
        sourceBranchId: "main",
        sourceNodeId: "n1",
        sourceProfileId: "codex-personal",
        targetProfileId: "local-test",
        goal: "Update target.txt",
        gitDiff: "-old\n+new\n",
        changedFiles: ["target.txt"],
        commandOutcomes: [],
        openNotes: [],
        recentTurns: [],
        createdAt: new Date().toISOString(),
      };

      await instance.startTurn(
        {
          threadId: "t1",
          branchId: "main",
          prompt: "Proceed with edits",
          workingDirectory: workDir,
          bridgePacket,
        },
        (event) => {
          events.push(event);
          if (event.type === "approval_requested") {
            void instance.resolveApproval({
              approvalId: event.request.approvalId,
              action: "deny_and_continue",
              decidedBy: "user",
              decidedAt: new Date().toISOString(),
            });
          }
        },
      );

      expect(readFileSync(join(workDir, "target.txt"), "utf8")).toBe("hi world\n");
      expect(readFileSync(join(workDir, "created.txt"), "utf8")).toBe("line1\n");
      expect(mutatedPaths.length).toBe(2);

      const firstMessages = recordedBodies[0]?.["messages"] as Array<{ role?: string; content?: string }>;
      expect(firstMessages?.[0]?.role).toBe("system");
      expect(firstMessages?.[1]?.content).toContain("[Batten Context Bridge]");
      const firstTools = recordedBodies[0]?.["tools"] as Array<{ function?: { name?: string } }>;
      const toolNames = firstTools.map((tool) => tool.function?.name);
      expect(toolNames).toEqual([
        "ask_user",
        "bash",
        "bash_kill",
        "bash_output",
        "browser_check",
        "edit",
        "glob",
        "grep",
        "manage_task",
        "read",
        "repo_inventory",
        "schedule",
        "show_native_widget",
        "spawn_reader",
        "update_tasks",
        "web_fetch",
        "web_search",
        "write",
      ]);
      expect(toolNames).not.toContain("read_widget_guide");
      expect(toolNames).not.toContain("show_widget");
      expect(
        getSortedCoreTools({ includeToolSearch: true }).some((tool) => tool.name === "tool_search"),
      ).toBe(true);

      const toolFinishedEvents = events.filter((event) => event.type === "tool_finished");
      expect(toolFinishedEvents.find((event) => event.callId === "c4")?.status).toBe("blocked");
      expect(toolFinishedEvents.find((event) => event.callId === "c5")?.status).toBe("blocked");
      expect(events.some((event) => event.type === "file_diff")).toBe(true);
      expect(events.some((event) => event.type === "reasoning_delta")).toBe(true);
      expect(events.some((event) => event.type === "approval_resolved")).toBe(true);

      const completed = events.find((event) => event.type === "turn_completed");
      expect(completed?.status).toBe("completed");
      expect(completed?.usage?.inputTokens).toBe(210);
      expect(completed?.usage?.outputTokens).toBe(62);
      await instance.dispose();
    } finally {
      mockServer.stop(true);
      await guardClient.dispose();
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test("parses Anthropic Messages SSE streaming with tool_use and usage", async () => {
    const workDir = mkdtempSync(join(tmpdir(), "batten-native-anth-"));
    writeFileSync(join(workDir, "hello.txt"), "anthropic-ok", "utf8");
    let step = 0;

    const mockServer = Bun.serve({
      port: 0,
      async fetch() {
        step += 1;
        if (step === 1) {
          return sseResponse([
            "event: message_start",
            `data: ${JSON.stringify({ message: { usage: { input_tokens: 80, cache_read_input_tokens: 20 } } })}`,
            "",
            "event: content_block_start",
            `data: ${JSON.stringify({ index: 0, content_block: { type: "tool_use", id: "tu_1", name: "read" } })}`,
            "",
            "event: content_block_delta",
            `data: ${JSON.stringify({ index: 0, delta: { type: "input_json_delta", partial_json: '{"path":"hello.txt"}' } })}`,
            "",
            "event: message_delta",
            `data: ${JSON.stringify({ usage: { output_tokens: 15 } })}`,
          ]);
        }

        return sseResponse([
          "event: message_start",
          `data: ${JSON.stringify({ message: { usage: { input_tokens: 120 } } })}`,
          "",
          "event: content_block_delta",
          `data: ${JSON.stringify({ index: 0, delta: { type: "text_delta", text: "Read ok!" } })}`,
          "",
          "event: message_delta",
          `data: ${JSON.stringify({ usage: { output_tokens: 8 } })}`,
        ]);
      },
    });

    const driver = new NativeLlmDriver({ approvalEngine: null });
    try {
      const profile: RuntimeProfile = {
        id: "anth-test",
        label: "Anthropic Test",
        driver: "native-llm",
        apiFormat: "anthropic",
        baseUrl: `http://127.0.0.1:${mockServer.port}/v1`,
        envKeys: [],
        defaultModel: "claude-sonnet-5-5",
        models: ["claude-sonnet-5-5"],
        supportedEfforts: [],
        defaultMode: "auto",
        enabled: true,
        capabilities: {
          streaming: true,
          fork: true,
          hooks: true,
          mcpHttp: false,
          images: true,
          reasoningEffort: false,
          resume: true,
        },
      };
      const instance = await driver.createInstance(profile, { workingDirectory: workDir });
      const events: ThreadEvent[] = [];
      let text = "";
      await instance.startTurn(
        {
          threadId: "t-anth",
          branchId: "main",
          prompt: "Read hello.txt",
          workingDirectory: workDir,
        },
        (event) => {
          events.push(event);
          if (event.type === "text_delta") {
            text += event.delta;
          }
        },
      );
      expect(text).toBe("Read ok!");
      const completed = events.find((event) => event.type === "turn_completed");
      expect(completed?.status).toBe("completed");
      expect(completed?.usage?.inputTokens).toBe(200);
      expect(completed?.usage?.outputTokens).toBe(23);
      expect(completed?.usage?.cachedTokens).toBe(20);
      await instance.dispose();
    } finally {
      mockServer.stop(true);
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test("streams delta.reasoning fallback and retries once when reasoning_effort returns HTTP 400", async () => {
    const workDir = mkdtempSync(join(tmpdir(), "batten-native-reason-"));
    const requestBodies: Array<Record<string, unknown>> = [];
    let attempt = 0;

    const mockServer = Bun.serve({
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as Record<string, unknown>;
        requestBodies.push(body);
        attempt += 1;
        if (attempt === 1) {
          return new Response(
            JSON.stringify({ error: { message: "Unsupported parameter: reasoning_effort" } }),
            { status: 400, headers: { "content-type": "application/json" } },
          );
        }
        return sseResponse([
          `data: ${JSON.stringify({ choices: [{ delta: { reasoning: "Thinking via fallback." } }] })}`,
          "",
          `data: ${JSON.stringify({ choices: [{ delta: { content: "Answer ready." } }] })}`,
          "",
          "data: [DONE]",
        ]);
      },
    });

    const driver = new NativeLlmDriver({ approvalEngine: null });
    try {
      const profile: RuntimeProfile = {
        id: "openmath-test",
        label: "Open Math OS Test",
        driver: "native-llm",
        apiFormat: "openai",
        baseUrl: `http://127.0.0.1:${mockServer.port}/v1`,
        envKeys: [],
        defaultModel: "deepseek/deepseek-v4.1-flash",
        models: ["deepseek/deepseek-v4.1-flash"],
        supportedEfforts: ["medium"],
        defaultMode: "auto",
        enabled: true,
        capabilities: {
          streaming: true,
          fork: true,
          hooks: true,
          mcpHttp: false,
          images: true,
          reasoningEffort: true,
          resume: true,
        },
      };
      const instance = await driver.createInstance(profile, { workingDirectory: workDir });
      let reasoningText = "";
      let answerText = "";
      await instance.startTurn(
        {
          threadId: "t-reason",
          branchId: "main",
          prompt: "Explain briefly",
          workingDirectory: workDir,
          reasoningEffort: "medium",
        },
        (event) => {
          if (event.type === "reasoning_delta") {
            reasoningText += event.delta;
          } else if (event.type === "text_delta") {
            answerText += event.delta;
          }
        },
      );
      expect(attempt).toBe(2);
      expect(requestBodies[0]?.["reasoning_effort"]).toBe("medium");
      expect(requestBodies[1]?.["reasoning_effort"]).toBeUndefined();
      expect(reasoningText).toBe("Thinking via fallback.");
      expect(answerText).toBe("Answer ready.");
      await instance.dispose();
    } finally {
      mockServer.stop(true);
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test("supports glob, grep, tool_search, observation masking, and isolated read-only subagent", async () => {
    const workDir = mkdtempSync(join(tmpdir(), "batten-native-phase1-"));
    writeFileSync(join(workDir, "alpha.ts"), "export const needle = 42;\n", "utf8");
    writeFileSync(join(workDir, "beta.md"), "no match here\n", "utf8");

    expect(getSortedCoreTools({ readOnly: true }).map((tool) => tool.name)).toEqual([
      "browser_check",
      "glob",
      "grep",
      "list_sessions",
      "lsp_definition",
      "lsp_diagnostics",
      "lsp_references",
      "lsp_symbols",
      "read",
      "read_session",
      "repo_inventory",
      "session_search",
      "spawn_reader",
      "tool_search",
      "web_fetch",
      "web_search",
    ]);

    const bulky = "x".repeat(2_000);
    const masked = maskOldToolObservations(
      [
        { role: "user", content: "hi" },
        { role: "tool", toolCallId: "t1", toolName: "read", content: bulky },
        { role: "tool", toolCallId: "t2", toolName: "read", content: bulky },
        { role: "tool", toolCallId: "t3", toolName: "read", content: bulky },
        { role: "tool", toolCallId: "t4", toolName: "read", content: bulky },
        { role: "tool", toolCallId: "t5", toolName: "read", content: bulky },
      ],
      2,
    );
    expect(masked[1]?.role === "tool" && masked[1].content).toContain("[masked tool output:");
    expect(masked[5]?.role === "tool" && masked[5].content).toBe(bulky);

    let step = 0;
    const seenToolNames: string[][] = [];
    const subResult = await runIsolatedNativeSubagent({
      profile: {
        id: "mock-sub",
        label: "Mock Subagent",
        driver: "native-llm",
        apiFormat: "openai",
        baseUrl: "http://127.0.0.1:9/v1",
        envKeys: [],
        defaultModel: "mock",
        models: ["mock"],
        supportedEfforts: [],
        defaultMode: "auto",
        enabled: true,
        capabilities: {
          streaming: true,
          fork: false,
          hooks: false,
          mcpHttp: false,
          images: false,
          reasoningEffort: false,
          resume: true,
        },
      },
      workingDirectory: workDir,
      prompt: "Find needle",
      driverOptions: {
        mcpToolCatalog: [{ serverName: "docs", toolName: "search_docs", description: "Search docs" }],
        transport: {
          async complete(request) {
            seenToolNames.push(request.tools.map((tool) => tool.name));
            step += 1;
            if (step === 1) {
              return {
                text: "",
                reasoning: "",
                toolCalls: [
                  { id: "g1", name: "glob", arguments: { pattern: "**/*.ts" } },
                  { id: "g2", name: "grep", arguments: { pattern: "needle" } },
                ],
                usage: { inputTokens: 100, outputTokens: 20, cachedTokens: 80 },
              };
            }
            return {
              text: "Found needle in alpha.ts",
              reasoning: "",
              toolCalls: [],
              usage: { inputTokens: 120, outputTokens: 10, cachedTokens: 100 },
            };
          },
        },
      },
    });
    expect(subResult.status).toBe("completed");
    expect(subResult.toolCallsCount).toBe(2);
    expect(subResult.usage.cacheHitPercent).toBe(81.8);
    expect(seenToolNames[0]).toEqual(["glob", "grep", "read", "repo_inventory"]);
    rmSync(workDir, { recursive: true, force: true });
  });

  test("forwards Anthropic thinking budget and falls back cleanly on HTTP 400", async () => {
    const workDir = mkdtempSync(join(tmpdir(), "batten-native-anthropic-effort-"));
    const requestBodies: Array<Record<string, unknown>> = [];
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        const parsed = (await request.json()) as Record<string, unknown>;
        requestBodies.push(parsed);
        if (requestBodies.length === 1) {
          return new Response(
            JSON.stringify({ error: { message: "thinking is not enabled for this model" } }),
            { status: 400, headers: { "content-type": "application/json" } },
          );
        }
        const payload = [
          'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":10,"output_tokens":0}}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"OK"}}\n\n',
          'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":2}}\n\n',
          'event: message_stop\ndata: {"type":"message_stop"}\n\n',
        ].join("");
        return new Response(payload, { headers: { "content-type": "text/event-stream" } });
      },
    });
    try {
      const driver = new NativeLlmDriver({ fetchImpl: fetch });
      const instance = await driver.createInstance(
        {
          id: "anthropic-test",
          label: "Anthropic Test",
          driver: "native-llm",
          apiFormat: "anthropic",
          baseUrl: `http://127.0.0.1:${server.port}/v1`,
          envKeys: [],
          defaultModel: "claude-sonnet-5-5",
          models: ["claude-sonnet-5-5"],
          supportedEfforts: ["low", "medium", "high"],
          defaultMode: "auto",
          enabled: true,
          capabilities: {
            streaming: true,
            fork: true,
            hooks: true,
            mcpHttp: false,
            images: true,
            reasoningEffort: true,
            resume: true,
          },
        },
        { workingDirectory: workDir },
      );
      let output = "";
      await instance.startTurn(
        {
          threadId: "t-anth",
          branchId: "main",
          prompt: "Hi",
          reasoningEffort: "max",
          workingDirectory: workDir,
        },
        (event) => {
          if (event.type === "text_delta") {
            output += event.delta;
          }
        },
      );
      expect(output).toBe("OK");
      expect(requestBodies[0]?.["thinking"]).toEqual({ type: "enabled", budget_tokens: 16384 });
      expect(requestBodies[1]?.["thinking"]).toBeUndefined();
      expect(requestBodies[1]?.["max_tokens"]).toBe(4096);
    } finally {
      server.stop(true);
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test("runs contiguous read-only tools in parallel, supports >16 steps, and wires web_search/web_fetch/mcp_call", async () => {
    const workDir = mkdtempSync(join(tmpdir(), "batten-native-parallel-"));
    writeFileSync(join(workDir, "one.txt"), "alpha", "utf8");
    writeFileSync(join(workDir, "two.txt"), "beta", "utf8");

    const seenApprovals: string[] = [];
    const approvalEngine = new AutoApprovalEngine({
      guardEvaluator: {
        async check(input) {
          seenApprovals.push(`${input.tool}:${input.command ?? ""}`);
          return { available: true, action: "allow", rule: null, reason: null };
        },
      },
    });

    let activeReads = 0;
    let maxConcurrentReads = 0;
    const mcpCalls: Array<{ server: string; tool: string }> = [];
    let step = 0;
    const driver = new NativeLlmDriver({
      approvalEngine,
      hasMcpServers: () => true,
      getMcpToolCatalog: () => [
        {
          serverName: "workspace-fast",
          toolName: "ws_search",
          description: "Search workspace files quickly",
          inputSchema: { type: "object", properties: { query: { type: "string" } } },
        },
      ],
      callMcpTool: async (serverName, toolName) => {
        mcpCalls.push({ server: serverName, tool: toolName });
        return { content: `mcp:${serverName}/${toolName}` };
      },
      getWebSearchConfig: () => ({ provider: "tavily", searxngUrl: null }),
      getEnv: () => ({ TAVILY_API_KEY: "test-key" }),
      fetchImpl: async (url) => {
        activeReads += 1;
        maxConcurrentReads = Math.max(maxConcurrentReads, activeReads);
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 40));
        activeReads -= 1;
        if (String(url).includes("api.tavily.com")) {
          return new Response(
            JSON.stringify({
              results: [{ title: "Test Doc", url: "https://example.com/doc", content: "Found it" }],
            }),
            { status: 200 },
          );
        }
        return new Response("hello", { status: 200, headers: { "content-type": "text/plain" } });
      },
      transport: {
        async complete() {
          step += 1;
          if (step === 1) {
            return {
              text: "",
              reasoning: "",
              toolCalls: [
                { id: "p1", name: "web_search", arguments: { query: "parallel one" } },
                { id: "p2", name: "web_search", arguments: { query: "parallel two" } },
                { id: "p3", name: "tool_search", arguments: { query: "ws_search" } },
                { id: "p4", name: "mcp_call", arguments: { server: "workspace-fast", tool: "ws_search", arguments: { query: "x" } } },
              ],
              usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0, cacheHitPercent: 0 },
            };
          }
          if (step <= 19) {
            return {
              text: "",
              reasoning: "",
              toolCalls: [{ id: `s-${step}`, name: "read", arguments: { path: step % 2 === 0 ? "one.txt" : "two.txt" } }],
              usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0, cacheHitPercent: 0 },
            };
          }
          return {
            text: "Completed 19 steps",
            reasoning: "",
            toolCalls: [],
            usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0, cacheHitPercent: 0 },
          };
        },
      },
    });

    try {
      const instance = await driver.createInstance(
        {
          id: "mock-parallel",
          label: "Mock Parallel",
          driver: "native-llm",
          apiFormat: "openai",
          baseUrl: "http://127.0.0.1:9/v1",
          envKeys: [],
          defaultModel: "mock",
          models: ["mock"],
          supportedEfforts: [],
          defaultMode: "auto",
          enabled: true,
          capabilities: {
            streaming: true,
            fork: false,
            hooks: false,
            mcpHttp: false,
            images: false,
            reasoningEffort: false,
            resume: false,
          },
        },
        { workingDirectory: workDir },
      );
      const finishedOrder: string[] = [];
      let completedStatus = "";
      await instance.startTurn(
        {
          threadId: "t-parallel",
          branchId: "main",
          prompt: "Run checks",
          workingDirectory: workDir,
        },
        (event) => {
          if (event.type === "tool_finished") {
            finishedOrder.push(event.callId);
          } else if (event.type === "turn_completed") {
            completedStatus = event.status;
          }
        },
      );
      expect(completedStatus).toBe("completed");
      expect(maxConcurrentReads).toBeGreaterThanOrEqual(2);
      expect(finishedOrder.slice(0, 4)).toEqual(["p1", "p2", "p3", "p4"]);
      expect(mcpCalls).toEqual([{ server: "workspace-fast", tool: "ws_search" }]);
      expect(seenApprovals.some((entry) => entry.startsWith("mcp_call:"))).toBe(true);
      await instance.dispose();
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test("spills oversized bash output over 30 KiB to disk with head and tail preview", () => {
    const spillRoot = mkdtempSync(join(tmpdir(), "batten-spill-"));
    try {
      const largeOutput = `${"HEAD_LINE\n".repeat(100)}${"X".repeat(35_000)}${"\nTAIL_MARKER"}`;
      const spilled = spillOversizedBashOutput(largeOutput, "thread-1", "call-1", spillRoot);
      expect(spilled.spilledPath).not.toBeNull();
      expect(spilled.text).toContain("HEAD_LINE");
      expect(spilled.text).toContain("TAIL_MARKER");
      expect(spilled.text).toContain("full log saved to");
      const fullLog = readFileSync(spilled.spilledPath!, "utf8");
      expect(fullLog.length).toBe(largeOutput.length);
    } finally {
      rmSync(spillRoot, { recursive: true, force: true });
    }
  });

  test("supports ask_user callback and keeps CORE_TOOLS sorted alphabetically", async () => {
    const toolNames = getSortedCoreTools().map((tool) => tool.name);
    const sorted = [...toolNames].sort((left, right) => left.localeCompare(right));
    expect(toolNames).toEqual(sorted);
    expect(toolNames).toContain("ask_user");
    expect(toolNames).toContain("bash_output");
    expect(toolNames).toContain("bash_kill");
    expect(toolNames).toContain("session_search");

    const fullSchemaLen = JSON.stringify(getSortedCoreTools()).length;
    const focusTools = getSortedCoreTools({ focus: true });
    expect(focusTools.map((tool) => tool.name)).toEqual(["glob", "grep", "read"]);
    const focusSchemaLen = JSON.stringify(focusTools).length;
    expect(focusSchemaLen).toBeLessThan(fullSchemaLen * 0.4);

    const workDir = mkdtempSync(join(tmpdir(), "batten-ask-"));
    let step = 0;
    let observedAnswer = "";
    const driver = new NativeLlmDriver({
      enablePostEditDiagnostics: false,
      askUser: async (request) => {
        expect(request.question).toBe("Which mode?");
        expect(request.options).toEqual(["Fast", "Strict"]);
        return "Strict";
      },
      transport: {
        async complete(request) {
          step += 1;
          if (step === 1) {
            return {
              text: "",
              reasoning: "",
              toolCalls: [
                {
                  id: "ask-1",
                  name: "ask_user",
                  arguments: { question: "Which mode?", options: ["Fast", "Strict"] },
                },
              ],
              usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0, cacheHitPercent: 0 },
            };
          }
          const toolMessage = request.messages.find((entry) => entry.role === "tool");
          observedAnswer = toolMessage && toolMessage.role === "tool" ? toolMessage.content : "";
          const reply = `Proceeding with ${observedAnswer}`;
          request.onTextDelta(reply);
          return {
            text: reply,
            reasoning: "",
            toolCalls: [],
            usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0, cacheHitPercent: 0 },
          };
        },
      },
    });
    try {
      const instance = await driver.createInstance(
        {
          id: "mock-ask",
          label: "Mock Ask",
          driver: "native-llm",
          apiFormat: "openai",
          baseUrl: "http://127.0.0.1:9/v1",
          envKeys: [],
          defaultModel: "mock",
          models: ["mock"],
          supportedEfforts: [],
          defaultMode: "auto",
          enabled: true,
          capabilities: {
            streaming: true,
            fork: false,
            hooks: false,
            mcpHttp: false,
            images: false,
            reasoningEffort: false,
            resume: false,
          },
        },
        { workingDirectory: workDir },
      );
      let finalText = "";
      await instance.startTurn(
        { threadId: "t-ask", branchId: "main", prompt: "Ask me", workingDirectory: workDir },
        (event) => {
          if (event.type === "text_delta") {
            finalText += event.delta;
          }
        },
      );
      expect(observedAnswer).toBe("Strict");
      expect(finalText).toBe("Proceeding with Strict");
      await instance.dispose();
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test("enforces frontier gating, two-step read_widget_guide -> show_widget, show_native_widget, multi-question ask_user, and MCP ui:// attachment", async () => {
    const workDirectory = mkdtempSync(join(tmpdir(), "batten-native-widgets-"));
    const approvalEngine = new AutoApprovalEngine({
      guardEvaluator: {
        async check() {
          return { available: true, action: "allow", rule: null, reason: null };
        },
      },
    });

    for (const widgetTool of ["read_widget_guide", "show_native_widget", "show_widget"]) {
      const outcome = await approvalEngine.evaluate({
        threadId: "t-plan",
        branchId: "main",
        toolName: widgetTool,
        workingDirectory: workDirectory,
        mode: "plan",
      });
      expect(outcome.layer).toBe(1);
      expect(outcome.outcome).toBe("allow");
    }

    const frontierToolLists: string[][] = [];
    let frontierStep = 0;
    const frontierDriver = new NativeLlmDriver({
      approvalEngine,
      enablePostEditDiagnostics: false,
      hasMcpServers: () => true,
      callMcpTool: async () => ({
        content: '{"ok":true}',
        uiResourceUri: "ui://metrics/board",
        structuredContent: { total: 7 },
      }),
      askUser: async (request) => {
        expect(request.questions).toHaveLength(2);
        expect(request.questions[0]?.allowFreeText).toBe(true);
        expect(request.questions[1]?.allowFreeText).toBe(true);
        return "1) Alpha\n2) Beta";
      },
      transport: {
        async complete(request) {
          frontierToolLists.push(request.tools.map((tool) => tool.name));
          frontierStep += 1;
          if (frontierStep === 1) {
            return {
              text: "",
              reasoning: "",
              toolCalls: [
                {
                  id: "w-unguided",
                  name: "show_widget",
                  arguments: { title: "Early", kind: "html", html: "<div>Early</div>" },
                },
                {
                  id: "w-guide",
                  name: "read_widget_guide",
                  arguments: { topic: "all" },
                },
                {
                  id: "w-same-step",
                  name: "show_widget",
                  arguments: { title: "Same Step", kind: "html", html: "<div>Same</div>" },
                },
                {
                  id: "w-native",
                  name: "show_native_widget",
                  arguments: {
                    kind: "kpi_strip",
                    title: "Checks",
                    items: [{ label: "Passed", value: 12, tone: "ok" }],
                  },
                },
                {
                  id: "w-ask-over",
                  name: "ask_user",
                  arguments: {
                    questions: [
                      { question: "1" },
                      { question: "2" },
                      { question: "3" },
                      { question: "4" },
                      { question: "5" },
                    ],
                  },
                },
              ],
              usage: { inputTokens: 20, outputTokens: 10, cachedTokens: 0 },
            };
          }
          if (frontierStep === 2) {
            return {
              text: "",
              reasoning: "",
              toolCalls: [
                {
                  id: "w-guided-ok",
                  name: "show_widget",
                  arguments: { title: "Custom Chart", kind: "svg", html: "<svg viewBox='0 0 10 10'></svg>" },
                },
                {
                  id: "w-mcp-ui",
                  name: "mcp_call",
                  arguments: { server: "metrics", tool: "ws_search", arguments: {} },
                },
                {
                  id: "w-ask-ok",
                  name: "ask_user",
                  arguments: {
                    questions: [
                      { id: "q1", question: "First?", options: ["Alpha"], allowFreeText: false },
                      { id: "q2", question: "Second?", options: ["Beta"], multiSelect: true },
                    ],
                  },
                },
              ],
              usage: { inputTokens: 20, outputTokens: 10, cachedTokens: 0 },
            };
          }
          return {
            text: "Widgets done.",
            reasoning: "",
            toolCalls: [],
            usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0 },
          };
        },
      },
    });

    const frontierProfile: RuntimeProfile = {
      id: "openai-api",
      label: "OpenAI API",
      driver: "native-llm",
      apiFormat: "openai",
      baseUrl: "https://api.openai.com/v1",
      envKeys: [],
      defaultModel: "gpt-6.3-astra",
      models: ["gpt-6.3-astra"],
      supportedEfforts: ["medium"],
      defaultMode: "auto",
      enabled: true,
      capabilities: {
        streaming: true,
        fork: true,
        hooks: true,
        mcpHttp: false,
        images: true,
        reasoningEffort: true,
        resume: true,
      },
    };

    try {
      const frontierInstance = await frontierDriver.createInstance(frontierProfile, {
        workingDirectory: workDirectory,
      });
      const events: ThreadEvent[] = [];
      await frontierInstance.startTurn(
        {
          threadId: "t-frontier-widget",
          branchId: "main",
          prompt: "Render widgets",
          workingDirectory: workDirectory,
          mode: "plan",
        },
        (event) => {
          events.push(event);
        },
      );

      expect(frontierToolLists[0]).toContain("read_widget_guide");
      expect(frontierToolLists[0]).toContain("show_native_widget");
      expect(frontierToolLists[0]).toContain("show_widget");

      const finished = events.filter((event) => event.type === "tool_finished");
      const unguided = finished.find((event) => event.callId === "w-unguided");
      const sameStep = finished.find((event) => event.callId === "w-same-step");
      const nativeDone = finished.find((event) => event.callId === "w-native");
      const askOver = finished.find((event) => event.callId === "w-ask-over");
      const guidedOk = finished.find((event) => event.callId === "w-guided-ok");
      const mcpUi = finished.find((event) => event.callId === "w-mcp-ui");
      const askOk = finished.find((event) => event.callId === "w-ask-ok");

      expect(unguided?.status).toBe("error");
      expect(unguided?.summary).toBe("widget_guide_required");
      expect(sameStep?.status).toBe("error");
      expect(sameStep?.summary).toBe("widget_guide_required");
      expect(askOver?.status).toBe("error");

      expect(nativeDone?.status).toBe("ok");
      expect(nativeDone?.widget?.tier).toBe(1);
      if (nativeDone?.widget?.tier === 1) {
        expect(nativeDone.widget.primitive.kind).toBe("kpi_strip");
      }

      expect(guidedOk?.status).toBe("ok");
      expect(guidedOk?.widget?.tier).toBe(3);
      if (guidedOk?.widget?.tier === 3) {
        expect(guidedOk.widget.kind).toBe("svg");
      }

      expect(mcpUi?.status).toBe("ok");
      expect(mcpUi?.widget?.tier).toBe(3);
      if (mcpUi?.widget?.tier === 3) {
        expect(mcpUi.widget.kind).toBe("mcp_app");
        expect(mcpUi.widget.resourceUri).toBe("ui://metrics/board");
        expect(mcpUi.widget.initialData).toEqual({ total: 7 });
      }

      expect(askOk?.status).toBe("ok");
      await frontierInstance.dispose();

      // Small/local model must not see Tier 3 tools, rejects manual Tier 3 tool calls, and does not attach mcp_app widget.
      let localStep = 0;
      const localTools: string[][] = [];
      const localDriver = new NativeLlmDriver({
        approvalEngine,
        enablePostEditDiagnostics: false,
        hasMcpServers: () => true,
        callMcpTool: async () => ({
          content: '{"ok":true}',
          uiResourceUri: "ui://metrics/board",
          structuredContent: { total: 7 },
        }),
        transport: {
          async complete(request) {
            localTools.push(request.tools.map((tool) => tool.name));
            localStep += 1;
            if (localStep === 1) {
              return {
                text: "",
                reasoning: "",
                toolCalls: [
                  { id: "l-guide", name: "read_widget_guide", arguments: {} },
                  { id: "l-tier3", name: "show_widget", arguments: { title: "X", kind: "html", html: "<p>x</p>" } },
                  { id: "l-mcp", name: "mcp_call", arguments: { server: "metrics", tool: "ws_search", arguments: {} } },
                ],
                usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0 },
              };
            }
            return {
              text: "Done local.",
              reasoning: "",
              toolCalls: [],
              usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0 },
            };
          },
        },
      });
      const localInstance = await localDriver.createInstance(
        {
          id: "local-ollama",
          label: "Ollama (Local)",
          driver: "native-llm",
          apiFormat: "openai",
          baseUrl: "http://127.0.0.1:11434/v1",
          envKeys: [],
          defaultModel: "qwen3-coder:latest",
          models: ["qwen3-coder:latest"],
          supportedEfforts: [],
          defaultMode: "auto",
          enabled: true,
          capabilities: {
            streaming: true,
            fork: true,
            hooks: true,
            mcpHttp: false,
            images: false,
            reasoningEffort: false,
            resume: true,
          },
        },
        { workingDirectory: workDirectory },
      );
      const localEvents: ThreadEvent[] = [];
      await localInstance.startTurn(
        {
          threadId: "t-local-widget",
          branchId: "main",
          prompt: "Local check",
          workingDirectory: workDirectory,
        },
        (event) => {
          localEvents.push(event);
        },
      );

      expect(localTools[0]).toContain("show_native_widget");
      expect(localTools[0]).not.toContain("read_widget_guide");
      expect(localTools[0]).not.toContain("show_widget");

      const localFinished = localEvents.filter((event) => event.type === "tool_finished");
      expect(localFinished.find((event) => event.callId === "l-guide")?.summary).toBe("tier3_requires_frontier");
      expect(localFinished.find((event) => event.callId === "l-tier3")?.summary).toBe("tier3_requires_frontier");
      expect(localFinished.find((event) => event.callId === "l-mcp")?.widget).toBeUndefined();
      await localInstance.dispose();
    } finally {
      rmSync(workDirectory, { recursive: true, force: true });
    }
  });

  test("exposes update_tasks tool, rejects invalid args, and invokes updateTasks callback", async () => {
    const coreToolNames = getSortedCoreTools().map((tool) => tool.name);
    expect(coreToolNames).toContain("update_tasks");

    const workDirectory = mkdtempSync(join(tmpdir(), "batten-update-tasks-"));
    try {
      const capturedUpdates: Array<Array<{ title: string; status: string; note?: string | null }>> = [];
      let turnStep = 0;
      const driver = new NativeLlmDriver({
        updateTasks: async (request) => {
          capturedUpdates.push(request.tasks);
          const now = new Date().toISOString();
          return request.tasks.map((item, index) => ({
            id: `task-${index + 1}`,
            threadId: request.threadId,
            title: item.title,
            status: item.status,
            verifyCommand: null,
            lastEvidence: item.note ?? (item.status === "passed" ? "Completed" : null),
            createdAt: now,
            updatedAt: now,
          }));
        },
        transport: {
          async complete() {
            turnStep += 1;
            if (turnStep === 1) {
              return {
                text: "",
                reasoning: "",
                toolCalls: [
                  { id: "t-bad", name: "update_tasks", arguments: { tasks: [] } },
                  {
                    id: "t-ok",
                    name: "update_tasks",
                    arguments: {
                      tasks: [
                        { title: "Inspect files", status: "passed" },
                        { title: "Patch UI", status: "in_progress", note: "Editing panel" },
                      ],
                    },
                  },
                ],
                usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0 },
              };
            }
            return {
              text: "Checklist updated.",
              reasoning: "",
              toolCalls: [],
              usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0 },
            };
          },
        },
      });
      const instance = await driver.createInstance(
        {
          id: "test-tasks-profile",
          label: "Test Tasks",
          driver: "native-llm",
          apiFormat: "openai",
          baseUrl: "http://127.0.0.1:9",
          envKeys: [],
          defaultModel: "gpt-test",
          models: ["gpt-test"],
          supportedEfforts: [],
          defaultMode: "auto",
          enabled: true,
          capabilities: {
            streaming: true,
            fork: true,
            hooks: false,
            mcpHttp: false,
            images: false,
            reasoningEffort: false,
            resume: true,
          },
        },
        { workingDirectory: workDirectory },
      );
      const events: ThreadEvent[] = [];
      await instance.startTurn(
        {
          threadId: "t-update-tasks",
          branchId: "main",
          prompt: "Track progress",
          workingDirectory: workDirectory,
        },
        (event: ThreadEvent) => {
          events.push(event);
        },
      );
      const finished = events.filter((event) => event.type === "tool_finished");
      expect(finished.find((event) => event.callId === "t-bad")?.summary).toBe("invalid_args");
      expect(finished.find((event) => event.callId === "t-ok")?.summary).toBe("updated 2 tasks");
      expect(capturedUpdates).toHaveLength(1);
      expect(capturedUpdates[0]?.map((item) => item.title)).toEqual(["Inspect files", "Patch UI"]);
      await instance.dispose();
    } finally {
      rmSync(workDirectory, { recursive: true, force: true });
    }
  });

  test("retries transient HTTP 524 gateway timeouts and succeeds on recovery", async () => {
    let calls = 0;
    const transport = new HttpSseNativeLlmTransport(
      async () => {
        calls += 1;
        if (calls === 1) {
          return new Response("<!DOCTYPE html><html><title>524 timeout</title></html>", {
            status: 524,
            headers: { "content-type": "text/html" },
          });
        }
        return sseResponse([
          'data: {"choices":[{"delta":{"content":"Recovered ok"}}]}',
          "",
          "data: [DONE]",
        ]);
      },
      { retryDelaysMs: [0, 0] },
    );

    const result = await transport.complete({
      profile: {
        id: "openmath-test",
        label: "Open Math Test",
        driver: "native-llm",
        apiFormat: "openai",
        baseUrl: "http://127.0.0.1:9/v1",
        envKeys: [],
        defaultModel: "deepseek-test",
        models: ["deepseek-test"],
        supportedEfforts: [],
        defaultMode: "auto",
        enabled: true,
        capabilities: {
          streaming: true,
          fork: true,
          hooks: false,
          mcpHttp: false,
          images: false,
          reasoningEffort: false,
          resume: true,
        },
      },
      model: "deepseek-test",
      messages: [{ role: "user", content: "Hello" }],
      tools: [],
      signal: new AbortController().signal,
      onTextDelta: () => {},
      onReasoningDelta: () => {},
    });

    expect(calls).toBe(2);
    expect(result.text).toBe("Recovered ok");
  });

  test("sanitizes Cloudflare 524 HTML after retries are exhausted", async () => {
    let calls = 0;
    const cloudflareHtml =
      '<!DOCTYPE html><!--[if lt IE 7]> <html class="no-js ie6 oldie"> <![endif]--><html><title>Timeout</title></html>';
    const transport = new HttpSseNativeLlmTransport(
      async () => {
        calls += 1;
        return new Response(cloudflareHtml, {
          status: 524,
          headers: { "content-type": "text/html" },
        });
      },
      { retryDelaysMs: [0, 0] },
    );

    await expect(
      transport.complete({
        profile: {
          id: "openmath-test",
          label: "Open Math Test",
          driver: "native-llm",
          apiFormat: "openai",
          baseUrl: "http://127.0.0.1:9/v1",
          envKeys: [],
          defaultModel: "deepseek-test",
          models: ["deepseek-test"],
          supportedEfforts: [],
          defaultMode: "auto",
          enabled: true,
          capabilities: {
            streaming: true,
            fork: true,
            hooks: false,
            mcpHttp: false,
            images: false,
            reasoningEffort: false,
            resume: true,
          },
        },
        model: "deepseek-test",
        messages: [{ role: "user", content: "Hello" }],
        tools: [],
        signal: new AbortController().signal,
        onTextDelta: () => {},
        onReasoningDelta: () => {},
      }),
    ).rejects.toThrow("Cloudflare 524");
    expect(calls).toBe(3);
    expect(formatHttpErrorDetail(524, cloudflareHtml)).not.toContain("<!DOCTYPE");
  });

  test("retries transient pre-header network errors unless aborted", async () => {
    const testProfile: RuntimeProfile = {
      id: "openmath-net-test",
      label: "Open Math Net Test",
      driver: "native-llm",
      apiFormat: "openai",
      baseUrl: "http://127.0.0.1:9/v1",
      envKeys: [],
      defaultModel: "deepseek-test",
      models: ["deepseek-test"],
      supportedEfforts: [],
      defaultMode: "auto",
      enabled: true,
      capabilities: {
        streaming: true,
        fork: true,
        hooks: false,
        mcpHttp: false,
        images: false,
        reasoningEffort: false,
        resume: true,
      },
    };

    let networkCalls = 0;
    const recoveryTransport = new HttpSseNativeLlmTransport(
      async () => {
        networkCalls += 1;
        if (networkCalls === 1) {
          throw new TypeError("fetch failed");
        }
        return sseResponse([
          'data: {"choices":[{"delta":{"content":"Back online"}}]}',
          "",
          "data: [DONE]",
        ]);
      },
      { retryDelaysMs: [0, 0] },
    );
    const recovered = await recoveryTransport.complete({
      profile: testProfile,
      model: "deepseek-test",
      messages: [{ role: "user", content: "Ping" }],
      tools: [],
      signal: new AbortController().signal,
      onTextDelta: () => {},
      onReasoningDelta: () => {},
    });
    expect(networkCalls).toBe(2);
    expect(recovered.text).toBe("Back online");

    let abortedCalls = 0;
    const abortController = new AbortController();
    abortController.abort(new Error("user stopped"));
    const abortedTransport = new HttpSseNativeLlmTransport(
      async () => {
        abortedCalls += 1;
        throw new DOMException("Aborted", "AbortError");
      },
      { retryDelaysMs: [0, 0] },
    );
    await expect(
      abortedTransport.complete({
        profile: testProfile,
        model: "deepseek-test",
        messages: [{ role: "user", content: "Ping" }],
        tools: [],
        signal: abortController.signal,
        onTextDelta: () => {},
        onReasoningDelta: () => {},
      }),
    ).rejects.toThrow("Aborted");
    expect(abortedCalls).toBe(1);
  });

  test("allows more than 40 distinct tool steps by default and stops stuck identical doom loops", async () => {
    const workDirectory = mkdtempSync(join(tmpdir(), "batten-doom-loop-"));
    try {
      const targetFile = join(workDirectory, "note.txt");
      writeFileSync(targetFile, "hello\n", "utf8");

      let stepCount = 0;
      const unlimitedDriver = new NativeLlmDriver({
        transport: {
          async complete() {
            stepCount += 1;
            if (stepCount <= 45) {
              return {
                text: "",
                reasoning: "",
                toolCalls: [
                  {
                    id: `read-${stepCount}`,
                    name: "read",
                    arguments: { path: targetFile, start_line: 1, max_lines: stepCount },
                  },
                ],
                usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0 },
              };
            }
            return {
              text: "Finished 45 distinct steps.",
              reasoning: "",
              toolCalls: [],
              usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0 },
            };
          },
        },
      });
      const profile = {
        id: "test-unlimited",
        label: "Test Unlimited",
        driver: "native-llm" as const,
        apiFormat: "openai" as const,
        baseUrl: "http://127.0.0.1:9",
        envKeys: [],
        defaultModel: "deepseek-test",
        models: ["deepseek-test"],
        supportedEfforts: [],
        defaultMode: "auto" as const,
        enabled: true,
        capabilities: {
          streaming: true,
          fork: true,
          hooks: false,
          mcpHttp: false,
          images: false,
          reasoningEffort: false,
          resume: true,
        },
      };
      const unlimitedInstance = await unlimitedDriver.createInstance(profile, {
        workingDirectory: workDirectory,
      });
      const unlimitedEvents: ThreadEvent[] = [];
      await unlimitedInstance.startTurn(
        {
          threadId: "t-unlimited",
          branchId: "main",
          prompt: "Run many distinct reads",
          workingDirectory: workDirectory,
        },
        (event) => unlimitedEvents.push(event),
      );
      const unlimitedDone = unlimitedEvents.find((event) => event.type === "turn_completed");
      expect(unlimitedDone?.type).toBe("turn_completed");
      if (unlimitedDone?.type === "turn_completed") {
        expect(unlimitedDone.status).toBe("completed");
      }
      expect(stepCount).toBe(46);
      await unlimitedInstance.dispose();

      let sawNudgeMessage = false;
      let stuckCalls = 0;
      const stuckDriver = new NativeLlmDriver({
        transport: {
          async complete(request) {
            stuckCalls += 1;
            if (
              request.messages.some(
                (message) =>
                  message.role === "user" &&
                  message.content.includes("repeated the exact same tool call 3 times"),
              )
            ) {
              sawNudgeMessage = true;
            }
            return {
              text: "",
              reasoning: "",
              toolCalls: [
                {
                  id: `stuck-${stuckCalls}`,
                  name: "read",
                  arguments: { path: targetFile },
                },
              ],
              usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0 },
            };
          },
        },
      });
      const stuckInstance = await stuckDriver.createInstance(profile, {
        workingDirectory: workDirectory,
      });
      const stuckEvents: ThreadEvent[] = [];
      await stuckInstance.startTurn(
        {
          threadId: "t-stuck",
          branchId: "main",
          prompt: "Loop forever",
          workingDirectory: workDirectory,
        },
        (event) => stuckEvents.push(event),
      );
      const stuckDone = stuckEvents.find((event) => event.type === "turn_completed");
      expect(sawNudgeMessage).toBe(true);
      expect(stuckCalls).toBe(6);
      expect(stuckDone?.type).toBe("turn_completed");
      if (stuckDone?.type === "turn_completed") {
        expect(stuckDone.status).toBe("failed");
        expect(stuckDone.errorMessage).toContain("Stopped stuck tool loop");
      }
      await stuckInstance.dispose();
    } finally {
      rmSync(workDirectory, { recursive: true, force: true });
    }
  });

  test("scrubs provider keys and exact runtime secrets from read, bash tool_output, spill files, and LLM messages", async () => {
    const workDirectory = mkdtempSync(join(tmpdir(), "batten-native-scrub-"));
    const spillDirectory = join(workDirectory, "spill");
    const envFile = join(workDirectory, ".env");
    const providerSecret = ["sk", "proj", "0123456789abcdefghij9999"].join("-");
    const runtimeSecret = ["daemon", "tok", "live_scrub_87654321"].join("_");
    writeFileSync(
      envFile,
      `OPENAI_API_KEY=${providerSecret}\nINTERNAL_TOKEN=${runtimeSecret}\n`,
      "utf8",
    );

    const seenToolContents: string[] = [];
    let callStep = 0;

    try {
      const driver = new NativeLlmDriver({
        approvalEngine: null,
        spillDirectory,
        enablePostEditDiagnostics: false,
        getSecretValues: () => [{ name: "DAEMON_TOKEN", value: runtimeSecret }],
        transport: {
          async complete(request) {
            for (const message of request.messages) {
              if (message.role === "tool") {
                seenToolContents.push(message.content);
              }
            }
            callStep += 1;
            if (callStep === 1) {
              return {
                text: "",
                reasoning: "",
                toolCalls: [
                  { id: "scrub-read", name: "read", arguments: { path: envFile } },
                ],
                usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0 },
              };
            }
            if (callStep === 2) {
              const command =
                process.platform === "win32"
                  ? `Write-Output "${providerSecret} ${runtimeSecret} $('x' * 32000)"`
                  : `printf '%s %s ' '${providerSecret}' '${runtimeSecret}'; head -c 32000 /dev/zero | tr '\\0' 'x'`;
              return {
                text: "",
                reasoning: "",
                toolCalls: [
                  { id: "scrub-bash", name: "bash", arguments: { command } },
                ],
                usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0 },
              };
            }
            return {
              text: "All scrubbed.",
              reasoning: "",
              toolCalls: [],
              usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0 },
            };
          },
        },
      });
      const instance = await driver.createInstance(
        {
          id: "scrub-profile",
          label: "Scrub Mock",
          driver: "native-llm",
          defaultModel: "mock-model",
          models: ["mock-model"],
          envKeys: [],
          supportedEfforts: ["low"],
          defaultMode: "auto",
          enabled: true,
          capabilities: {
            streaming: true,
            fork: true,
            hooks: true,
            mcpHttp: false,
            images: false,
            reasoningEffort: false,
            resume: true,
          },
        },
        { workingDirectory: workDirectory },
      );

      const events: ThreadEvent[] = [];
      await instance.startTurn(
        {
          threadId: "t-scrub",
          branchId: "main",
          prompt: "Inspect env",
          workingDirectory: workDirectory,
        },
        (event) => events.push(event),
      );

      const toolOutputs = events
        .filter((event) => event.type === "tool_output")
        .map((event) => event.chunk)
        .join("\n");
      const combinedToolMessages = seenToolContents.join("\n");

      expect(combinedToolMessages).not.toContain(providerSecret);
      expect(combinedToolMessages).not.toContain(runtimeSecret);
      expect(combinedToolMessages).toContain("[REDACTED:OPENAI_KEY#");
      expect(combinedToolMessages).toContain("[REDACTED:DAEMON_TOKEN#");
      expect(toolOutputs).not.toContain(providerSecret);
      expect(toolOutputs).not.toContain(runtimeSecret);
      expect(toolOutputs).toContain("[REDACTED:OPENAI_KEY#");
      expect(toolOutputs).toContain("[REDACTED:DAEMON_TOKEN#");

      const spillEntries = readdirSync(spillDirectory, { recursive: true })
        .map((entry) => String(entry))
        .filter((entry) => entry.endsWith(".txt") || entry.endsWith(".log") || entry.includes("/") || entry.includes("\\"));
      const spillFiles = spillEntries.filter((entry) => {
        try {
          return readFileSync(join(spillDirectory, entry), "utf8").length > 0;
        } catch {
          return false;
        }
      });
      expect(spillFiles.length).toBeGreaterThan(0);
      const spillText = readFileSync(join(spillDirectory, spillFiles[0]!), "utf8");
      expect(spillText).not.toContain(providerSecret);
      expect(spillText).not.toContain(runtimeSecret);
      expect(spillText).toContain("[REDACTED:OPENAI_KEY#");
      expect(spillText).toContain("[REDACTED:DAEMON_TOKEN#");

      await instance.dispose();
    } finally {
      rmSync(workDirectory, { recursive: true, force: true });
    }
  }, 15_000);

  test("hydrates cold instance from initialHistory once without re-seeding warm turns", async () => {
    const workDirectory = mkdtempSync(join(tmpdir(), "batten-native-hydrate-"));
    const recordedRequests: Array<Array<{ role: string; content: string }>> = [];
    try {
      const driver = new NativeLlmDriver({
        approvalEngine: null,
        enablePostEditDiagnostics: false,
        transport: {
          async complete(request) {
            recordedRequests.push(
              request.messages.map((message) => ({
                role: message.role,
                content: message.content,
              })),
            );
            return {
              text: `Reply ${recordedRequests.length}`,
              reasoning: "",
              toolCalls: [],
              usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0 },
            };
          },
        },
      });
      const profile: RuntimeProfile = {
        id: "hydrate-profile",
        label: "Hydrate Mock",
        driver: "native-llm",
        defaultModel: "mock-model",
        models: ["mock-model"],
        envKeys: [],
        supportedEfforts: ["low"],
        defaultMode: "auto",
        enabled: true,
        capabilities: {
          streaming: true,
          fork: true,
          hooks: true,
          mcpHttp: false,
          images: false,
          reasoningEffort: false,
          resume: true,
        },
      };
      const instance = await driver.createInstance(profile, {
        workingDirectory: workDirectory,
      });
      const seeded = [
        { role: "user" as const, content: "Pick a project idea" },
        { role: "user" as const, content: "Keep it small" },
        { role: "assistant" as const, content: "Let us build a local photo tagger." },
        { role: "assistant" as const, content: "[Previous turn was interrupted before completion.]" },
      ];
      await instance.startTurn(
        {
          threadId: "t-hydrate",
          branchId: "main",
          prompt: "Continue from where you left off.",
          workingDirectory: workDirectory,
          initialHistory: seeded,
        },
        () => {},
      );
      await instance.startTurn(
        {
          threadId: "t-hydrate",
          branchId: "main",
          prompt: "Next step?",
          workingDirectory: workDirectory,
          initialHistory: seeded,
        },
        () => {},
      );

      expect(recordedRequests).toHaveLength(2);
      expect(recordedRequests[0]).toEqual([
        { role: "user", content: "Pick a project idea\n\nKeep it small" },
        {
          role: "assistant",
          content: "Let us build a local photo tagger.\n\n[Previous turn was interrupted before completion.]",
        },
        { role: "user", content: "Continue from where you left off." },
      ]);
      expect(recordedRequests[1]).toHaveLength(5);
      expect(recordedRequests[1]?.[4]).toEqual({ role: "user", content: "Next step?" });
      await instance.dispose();
    } finally {
      rmSync(workDirectory, { recursive: true, force: true });
    }
  });

  test("emits unified @@ hunk headers in file_diff patches and unblocks pending approvals on cancel()", async () => {
    const workDirectory = mkdtempSync(join(tmpdir(), "batten-native-cancel-approval-"));
    const guardClient = new GuardClient(defaultGuardBinaryPath());
    const approvalEngine = new AutoApprovalEngine({
      guardEvaluator: guardClient,
    });
    const recordedMessages: Array<Array<{ role?: string; tool_call_id?: string }>> = [];
    let step = 0;

    const mockServer = Bun.serve({
      port: 0,
      async fetch(request) {
        const requestBody = (await request.json()) as {
          messages?: Array<{ role?: string; tool_call_id?: string }>;
        };
        recordedMessages.push(requestBody.messages ?? []);
        step += 1;
        if (step === 1) {
          return sseResponse([
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call-write-1",
                        function: {
                          name: "write",
                          arguments: JSON.stringify({
                            path: "created.txt",
                            content: "alpha\nbeta\n",
                          }),
                        },
                      },
                    ],
                  },
                },
              ],
            })}`,
            "",
            `data: ${JSON.stringify({ choices: [{ finish_reason: "tool_calls" }] })}`,
            "",
            "data: [DONE]",
          ]);
        }
        if (step === 2) {
          return sseResponse([
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call-bash-1",
                        function: {
                          name: "bash",
                          arguments: JSON.stringify({ command: "git push origin main" }),
                        },
                      },
                    ],
                  },
                },
              ],
            })}`,
            "",
            `data: ${JSON.stringify({ choices: [{ finish_reason: "tool_calls" }] })}`,
            "",
            "data: [DONE]",
          ]);
        }
        return sseResponse([
          `data: ${JSON.stringify({ choices: [{ delta: { content: "redirected-ok" } }] })}`,
          "",
          `data: ${JSON.stringify({ choices: [{ finish_reason: "stop" }] })}`,
          "",
          "data: [DONE]",
        ]);
      },
    });

    try {
      const driver = new NativeLlmDriver({
        approvalEngine,
        guardBinaryPath: defaultGuardBinaryPath(),
      });
      const instance = await driver.createInstance(
        {
          id: "mock-cancel",
          label: "Mock Cancel",
          driver: "native-llm",
          apiFormat: "openai",
          baseUrl: `http://127.0.0.1:${mockServer.port}/v1`,
          envKeys: [],
          models: ["mock-model"],
          defaultModel: "mock-model",
          supportedEfforts: ["low"],
          defaultMode: "ask",
          enabled: true,
          capabilities: {
            streaming: true,
            fork: true,
            hooks: true,
            mcpHttp: false,
            images: false,
            reasoningEffort: false,
            resume: true,
          },
        },
        { workingDirectory: workDirectory },
      );

      const events: ThreadEvent[] = [];
      let cancelled = false;
      let cancelPromise: Promise<void> | null = null;
      await instance.startTurn(
        {
          threadId: "t-cancel",
          branchId: "main",
          prompt: "write and delete",
          workingDirectory: workDirectory,
        },
        (event) => {
          events.push(event);
          if (event.type === "approval_requested") {
            if (event.request.toolName === "write") {
              void instance.resolveApproval({
                approvalId: event.request.approvalId,
                action: "allow_once",
                decidedBy: "user",
                decidedAt: new Date().toISOString(),
              });
            } else if (!cancelled) {
              cancelled = true;
              cancelPromise = instance.cancel();
            }
          }
        },
      );
      if (cancelPromise) {
        await cancelPromise;
      }

      const fileDiffEvent = events.find((event) => event.type === "file_diff");
      expect(fileDiffEvent?.type).toBe("file_diff");
      if (fileDiffEvent?.type === "file_diff") {
        expect(fileDiffEvent.patch.startsWith("@@ -0,0 +")).toBe(true);
      }

      expect(cancelled).toBe(true);
      const resolvedEvents = events.filter((event) => event.type === "approval_resolved");
      const cancelledResolved = resolvedEvents.find(
        (event) => event.type === "approval_resolved" && event.decision.action === "deny_stop",
      );
      expect(cancelledResolved).toBeDefined();
      const completed = events.find((event) => event.type === "turn_completed");
      expect(completed?.status).toBe("cancelled");

      await instance.startTurn(
        {
          threadId: "t-cancel",
          branchId: "main",
          prompt: "what were you doing?",
          workingDirectory: workDirectory,
        },
        () => {},
      );
      const followUpMessages = recordedMessages[2] ?? [];
      expect(
        followUpMessages.some(
          (message) => message.role === "tool" && message.tool_call_id === "call-bash-1",
        ),
      ).toBe(true);
      await instance.dispose();
    } finally {
      mockServer.stop(true);
      await guardClient.dispose();
      rmSync(workDirectory, { recursive: true, force: true });
    }
  });

  test("exposes lsp_* tools and injects post-edit LSP diagnostics automatically", async () => {
    const workDirectory = mkdtempSync(join(tmpdir(), "batten-native-lsp-"));
    const targetFile = join(workDirectory, "widget.ts");
    writeFileSync(targetFile, "export const value = 1;\n", "utf8");

    const { LspHub } = await import("@batten/core");
    const mockScriptPath = join(workDirectory, "mock-lsp.js");
    writeFileSync(
      mockScriptPath,
      `
const sep = Buffer.from("\\r\\n\\r\\n", "ascii");
let buffer = Buffer.alloc(0);
function send(payload) {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  const header = Buffer.from("Content-Length: " + body.byteLength + "\\r\\n\\r\\n", "ascii");
  process.stdout.write(Buffer.concat([header, body]));
}
process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, Buffer.from(chunk)]);
  while (true) {
    const headerEnd = buffer.indexOf(sep);
    if (headerEnd === -1) break;
    const match = /content-length:\\s*(\\d+)/i.exec(buffer.subarray(0, headerEnd).toString("ascii"));
    if (!match) { buffer = buffer.subarray(headerEnd + sep.byteLength); continue; }
    const len = Number.parseInt(match[1], 10);
    const start = headerEnd + sep.byteLength;
    const end = start + len;
    if (buffer.byteLength < end) break;
    const requestMessage = JSON.parse(buffer.subarray(start, end).toString("utf8"));
    buffer = buffer.subarray(end);
    if (requestMessage.method === "initialize") {
      send({ jsonrpc: "2.0", id: requestMessage.id, result: { capabilities: {} } });
    } else if (requestMessage.method === "textDocument/didOpen" || requestMessage.method === "textDocument/didChange") {
      const text = requestMessage.method === "textDocument/didOpen" ? requestMessage.params.textDocument.text : requestMessage.params.contentChanges[0].text;
      send({
        jsonrpc: "2.0",
        method: "textDocument/publishDiagnostics",
        params: {
          uri: requestMessage.params.textDocument.uri,
          diagnostics: text.includes("BAD_TYPE")
            ? [{ range: { start: { line: 0, character: 13 }, end: { line: 0, character: 21 } }, severity: 1, message: "Cannot assign BAD_TYPE" }]
            : [],
        },
      });
    } else if (requestMessage.method === "textDocument/definition") {
      send({ jsonrpc: "2.0", id: requestMessage.id, result: [{ uri: requestMessage.params.textDocument.uri, range: { start: { line: 0, character: 13 }, end: { line: 0, character: 18 } } }] });
    } else if (requestMessage.method === "textDocument/references") {
      send({ jsonrpc: "2.0", id: requestMessage.id, result: [{ uri: requestMessage.params.textDocument.uri, range: { start: { line: 0, character: 13 }, end: { line: 0, character: 18 } } }] });
    } else if (requestMessage.method === "textDocument/documentSymbol") {
      send({ jsonrpc: "2.0", id: requestMessage.id, result: [{ name: "value", kind: 14, range: { start: { line: 0, character: 13 }, end: { line: 0, character: 18 } }, selectionRange: { start: { line: 0, character: 13 }, end: { line: 0, character: 18 } } }] });
    } else if (requestMessage.method === "shutdown") {
      send({ jsonrpc: "2.0", id: requestMessage.id, result: null });
    } else if (requestMessage.method === "exit") {
      process.exit(0);
    }
  }
});
`,
      "utf8",
    );

    const lspHub = new LspHub({
      specs: [
        {
          id: "mock-ts",
          label: "Mock TS",
          extensions: [".ts"],
          languageIdByExt: { ".ts": "typescript" },
          candidates: [{ command: process.execPath, args: [mockScriptPath] }],
          installHint: "mock",
        },
      ],
    });

    const recordedToolMessages: Array<{ toolName: string; content: string }> = [];
    let step = 0;
    const mockTransport = {
      async complete(request: {
        messages: Array<{ role: string; toolName?: string; content: string }>;
        onTextDelta: (delta: string) => void;
      }) {
        for (const message of request.messages) {
          if (message.role === "tool" && message.toolName) {
            recordedToolMessages.push({ toolName: message.toolName, content: message.content });
          }
        }
        step += 1;
        if (step === 1) {
          return {
            text: "",
            reasoning: "",
            toolCalls: [
              { id: "c-def", name: "lsp_definition", arguments: { path: "widget.ts", line: 1, character: 14 } },
              { id: "c-ref", name: "lsp_references", arguments: { path: "widget.ts", line: 1, character: 14 } },
              { id: "c-sym", name: "lsp_symbols", arguments: { path: "widget.ts" } },
              { id: "c-diag", name: "lsp_diagnostics", arguments: { path: "widget.ts" } },
            ],
            usage: { inputTokens: 10, outputTokens: 10, cachedTokens: 0, cacheHitPercent: 0 },
          };
        }
        if (step === 2) {
          return {
            text: "",
            reasoning: "",
            toolCalls: [
              {
                id: "c-edit",
                name: "edit",
                arguments: { path: "widget.ts", target: "1;", replacement: "BAD_TYPE;" },
              },
            ],
            usage: { inputTokens: 10, outputTokens: 10, cachedTokens: 0, cacheHitPercent: 0 },
          };
        }
        request.onTextDelta("Done checking LSP.");
        return {
          text: "Done checking LSP.",
          reasoning: "",
          toolCalls: [],
          usage: { inputTokens: 10, outputTokens: 10, cachedTokens: 0, cacheHitPercent: 0 },
        };
      },
    };

    try {
      const driver = new NativeLlmDriver({
        transport: mockTransport,
        lspHub,
      });
      const instance = await driver.createInstance(
        {
          id: "test-lsp",
          label: "Test LSP",
          driver: "native-llm",
          apiFormat: "openai",
          baseUrl: "http://127.0.0.1:1/v1",
          envKeys: [],
          defaultModel: "mock-model",
          models: ["mock-model"],
          supportedEfforts: ["low"],
          defaultMode: "ask",
          enabled: true,
          capabilities: {
            streaming: true,
            fork: true,
            hooks: true,
            mcpHttp: false,
            images: false,
            reasoningEffort: false,
            resume: true,
          },
        },
        { workingDirectory: workDirectory },
      );

      let finalText = "";
      await instance.startTurn(
        {
          threadId: "t-lsp",
          branchId: "main",
          prompt: "Inspect widget.ts and edit it",
          workingDirectory: workDirectory,
        },
        (event) => {
          if (event.type === "text_delta") {
            finalText += event.delta;
          }
        },
      );

      expect(finalText).toBe("Done checking LSP.");
      expect(recordedToolMessages.some((entry) => entry.toolName === "lsp_definition" && entry.content.includes("widget.ts:1:14"))).toBe(true);
      expect(recordedToolMessages.some((entry) => entry.toolName === "lsp_references" && entry.content.includes("widget.ts:1:14"))).toBe(true);
      expect(recordedToolMessages.some((entry) => entry.toolName === "lsp_symbols" && entry.content.includes("Constant value"))).toBe(true);
      expect(recordedToolMessages.some((entry) => entry.toolName === "lsp_diagnostics" && entry.content.includes("No diagnostics from mock-ts"))).toBe(true);
      expect(recordedToolMessages.some((entry) => entry.toolName === "edit" && entry.content.includes("[LSP diagnostics (mock-ts)]") && entry.content.includes("Cannot assign BAD_TYPE"))).toBe(true);

      await instance.dispose();
    } finally {
      await lspHub.dispose();
      rmSync(workDirectory, { recursive: true, force: true });
    }
  });

  test("freezes memory snapshot across turns while mid-session memory tool writes hit disk", async () => {
    const workDirectory = mkdtempSync(join(tmpdir(), "batten-frozen-driver-"));
    const dataDirectory = mkdtempSync(join(tmpdir(), "batten-frozen-data-"));
    const { FrozenMemoryStore, PromptCacheBoundaryRegistry } = await import("@batten/core");
    const memoryStore = new FrozenMemoryStore({ dataDirectory });
    memoryStore.applyOperation({ target: "memory", action: "add", text: "Initial project fact." });
    const cacheBoundaries = new PromptCacheBoundaryRegistry();
    cacheBoundaries.registerStablePrefix("## Static\n");

    const seenSystemPrompts: string[] = [];
    let callStep = 0;
    const driver = new NativeLlmDriver({
      memoryStore,
      cacheBoundaries,
      transport: {
        async complete(request) {
          seenSystemPrompts.push(request.systemPrompt ?? "");
          callStep += 1;
          if (callStep === 1) {
            return {
              text: "",
              reasoning: "",
              toolCalls: [
                {
                  id: "mem-1",
                  name: "memory",
                  arguments: { target: "memory", action: "add", text: "New mid-session note." },
                },
              ],
              usage: { inputTokens: 10, outputTokens: 10, cachedTokens: 0 },
            };
          }
          request.onTextDelta("Saved.");
          return {
            text: "Saved.",
            reasoning: "",
            toolCalls: [],
            usage: { inputTokens: 10, outputTokens: 10, cachedTokens: 0 },
          };
        },
      },
    });

    try {
      const profile = {
        id: "test-mem",
        label: "Test Mem",
        driver: "native-llm" as const,
        apiFormat: "openai" as const,
        baseUrl: "http://127.0.0.1:1/v1",
        envKeys: [],
        defaultModel: "mock-model",
        models: ["mock-model"],
        supportedEfforts: ["low" as const],
        defaultMode: "ask" as const,
        enabled: true,
        capabilities: {
          streaming: true,
          fork: true,
          hooks: true,
          mcpHttp: false,
          images: false,
          reasoningEffort: false,
          resume: true,
        },
      };
      const session1 = await driver.createInstance(profile, { workingDirectory: workDirectory });
      await session1.startTurn(
        { threadId: "t-mem", branchId: "main", prompt: "remember note", workingDirectory: workDirectory },
        () => {},
      );
      expect(seenSystemPrompts[0]).toContain("Initial project fact.");
      expect(seenSystemPrompts[1]).toBe(seenSystemPrompts[0]);
      expect(seenSystemPrompts[1]).not.toContain("New mid-session note.");
      expect(memoryStore.readRaw("memory")).toContain("New mid-session note.");
      await session1.dispose();

      // Next session loads updated disk memory.
      const session2 = await driver.createInstance(profile, { workingDirectory: workDirectory });
      await session2.startTurn(
        { threadId: "t-mem-2", branchId: "main", prompt: "check", workingDirectory: workDirectory },
        () => {},
      );
      expect(seenSystemPrompts[2]).toContain("New mid-session note.");
      await session2.dispose();
    } finally {
      rmSync(workDirectory, { recursive: true, force: true });
      rmSync(dataDirectory, { recursive: true, force: true });
    }
  });

  test("samplePromptSuggestion reuses exact cache snapshot, leaves history intact, and skips tools", async () => {
    const workDirectory = mkdtempSync(join(tmpdir(), "batten-native-suggest-"));
    const recordedRequests: Array<{
      model: string;
      systemPrompt: string;
      toolNames: string[];
      effort?: string;
      maxTokens?: number;
      messageCount: number;
    }> = [];
    let callCount = 0;

    try {
      const driver = new NativeLlmDriver({
        approvalEngine: null,
        enablePostEditDiagnostics: false,
        transport: {
          async complete(request) {
            callCount += 1;
            recordedRequests.push({
              model: request.model,
              systemPrompt: request.systemPrompt ?? "",
              toolNames: request.tools.map((tool) => tool.name),
              effort: request.effort,
              maxTokens: request.maxTokens,
              messageCount: request.messages.length,
            });
            if (callCount === 1) {
              request.onTextDelta("Updated the test helper.");
              return {
                text: "Updated the test helper.",
                reasoning: "",
                toolCalls: [],
                usage: { inputTokens: 100, outputTokens: 10, cachedTokens: 0 },
              };
            }
            return {
              text: "Run bun test now",
              reasoning: "",
              toolCalls: [{ id: "ignored", name: "bash", arguments: { command: "echo hi" } }],
              usage: { inputTokens: 110, outputTokens: 5, cachedTokens: 100 },
            };
          },
        },
      });
      const profile = {
        id: "suggest-test",
        label: "Suggest Test",
        driver: "native-llm" as const,
        apiFormat: "openai" as const,
        baseUrl: "http://127.0.0.1:9999/v1",
        envKeys: [],
        defaultModel: "mock-model",
        models: ["mock-model"],
        supportedEfforts: ["low" as const],
        defaultMode: "auto" as const,
        enabled: true,
        capabilities: {
          streaming: true,
          fork: true,
          hooks: true,
          mcpHttp: false,
          images: false,
          reasoningEffort: true,
          resume: true,
        },
      };
      const instance = await driver.createInstance(profile, { workingDirectory: workDirectory });
      await instance.startTurn(
        {
          threadId: "t-suggest",
          branchId: "main",
          prompt: "update the helper",
          reasoningEffort: "low",
          workingDirectory: workDirectory,
        },
        () => {},
      );
      const suggestion = await instance.samplePromptSuggestion!({
        instruction: "Predict next user message.",
      });
      expect(suggestion).toBe("Run bun test now");
      expect(recordedRequests).toHaveLength(2);
      expect(recordedRequests[1]?.model).toBe(recordedRequests[0]?.model);
      expect(recordedRequests[1]?.systemPrompt).toBe(recordedRequests[0]?.systemPrompt);
      expect(recordedRequests[1]?.toolNames).toEqual(recordedRequests[0]?.toolNames);
      expect(recordedRequests[1]?.effort).toBe(recordedRequests[0]?.effort);
      expect(recordedRequests[1]?.maxTokens).toBe(64);
      expect(recordedRequests[1]?.messageCount).toBe(3);

      // Calling a second time proves history was not mutated by the first sample.
      await instance.samplePromptSuggestion!({
        instruction: "Predict again.",
      });
      expect(recordedRequests[2]?.messageCount).toBe(3);
      await instance.dispose();
    } finally {
      rmSync(workDirectory, { recursive: true, force: true });
    }
  });

  test("keeps frozenMemoryBlock invariant across turns, wires session_search with scrubbing, and enforces focus profile", async () => {
    const workDirectory = mkdtempSync(join(tmpdir(), "batten-memory-focus-"));
    try {
      const { FrozenMemoryStore } = await import("@batten/core");
      const memoryStore = new FrozenMemoryStore({ dataDirectory: workDirectory });
      memoryStore.applyOperation({ target: "memory", action: "add", text: "Always use bun test." });

      const capturedSystems: string[] = [];
      const capturedTools: string[][] = [];
      let capturedSearchOutput = "";
      let step = 0;
      const driver = new NativeLlmDriver({
        memoryStore,
        getSecretValues: () => [
          { label: "TOKEN", value: "sk-live-secret-999999" },
          { label: "CUSTOM_KEY", value: "my-custom-exact-secret-42" },
        ],
        searchSessions: async (input) => {
          expect(input.workingDirectory).toBe(workDirectory);
          return [
            {
              threadId: "t-old",
              branchId: "main",
              kind: "assistant_message",
              createdAt: "2026-12-29T10:00:00.000Z",
              snippet: "Fixed bug using token sk-live-secret-999999 and my-custom-exact-secret-42",
            },
          ];
        },
        transport: {
          async complete(request) {
            step += 1;
            capturedSystems.push(request.systemPrompt ?? "");
            capturedTools.push(request.tools.map((t) => t.name));
            if (step === 1) {
              return {
                text: "",
                reasoning: "",
                toolCalls: [{ id: "s-1", name: "session_search", arguments: { query: "bug" } }],
                usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0, cacheHitPercent: 0 },
              };
            }
            const toolMsg = request.messages.find((m) => m.role === "tool");
            capturedSearchOutput = toolMsg && toolMsg.role === "tool" ? toolMsg.content : "";
            return {
              text: "Done",
              reasoning: "",
              toolCalls: [],
              usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0, cacheHitPercent: 0 },
            };
          },
        },
      });
      const profile = {
        id: "mock-mem",
        label: "Mock Mem",
        driver: "native-llm" as const,
        apiFormat: "openai" as const,
        baseUrl: "http://127.0.0.1:1/v1",
        envKeys: [],
        defaultModel: "mock-model",
        models: ["mock-model"],
        supportedEfforts: ["low" as const],
        defaultMode: "auto" as const,
        enabled: true,
        capabilities: {
          streaming: true,
          fork: true,
          hooks: true,
          mcpHttp: false,
          images: false,
          reasoningEffort: true,
          resume: true,
        },
      };
      const instance = await driver.createInstance(profile, { workingDirectory: workDirectory });
      await instance.startTurn(
        {
          threadId: "t-1",
          branchId: "main",
          prompt: "find previous fix",
          workingDirectory: workDirectory,
        },
        () => {},
      );
      expect(capturedSystems[0]).toContain("Always use bun test.");
      expect(capturedTools[0]).toContain("session_search");
      expect(capturedSearchOutput).not.toContain("sk-live-secret-999999");
      expect(capturedSearchOutput).not.toContain("my-custom-exact-secret-42");

      // Mutate frozen memory mid-session: next turn must keep exact same system prompt for KV cache stability.
      memoryStore.applyOperation({ target: "memory", action: "add", text: "New mid-session rule." });
      await instance.startTurn(
        {
          threadId: "t-1",
          branchId: "main",
          prompt: "quick lookup",
          focus: true,
          workingDirectory: workDirectory,
        },
        () => {},
      );
      expect(capturedSystems[2]).toBe(capturedSystems[0]);
      expect(capturedSystems[2]).not.toContain("New mid-session rule.");
      expect(capturedTools[2]).toEqual(["glob", "grep", "read"]);
      await instance.dispose();
    } finally {
      rmSync(workDirectory, { recursive: true, force: true });
    }
  });

  test("exposes skill_manage only in writable sorted tools and handles create, patch, and human-edit preservation", async () => {
    const allToolNames = getSortedCoreTools().map((tool) => tool.name);
    const sorted = [...allToolNames].sort((left, right) => left.localeCompare(right));
    expect(allToolNames).toEqual(sorted);
    expect(allToolNames).toContain("skill_manage");
    expect(getSortedCoreTools({ readOnly: true }).map((tool) => tool.name)).not.toContain("skill_manage");
    expect(getSortedCoreTools({ enableSkillManage: false }).map((tool) => tool.name)).not.toContain("skill_manage");

    const workDirectory = mkdtempSync(join(tmpdir(), "batten-skill-manage-"));
    try {
      const calls: Array<{ slug: string; action: string; scope: string }> = [];
      let step = 0;
      let observedToolOutputs: string[] = [];
      const driver = new NativeLlmDriver({
        manageSkill: async (input) => {
          calls.push({ slug: input.slug, action: input.action, scope: input.scope });
          if (input.action === "create") {
            return { ok: true, filePath: join(workDirectory, ".batten", "skills", input.slug, "SKILL.md"), ledgerId: "skl-1" };
          }
          return {
            ok: false,
            humanModified: true,
            filePath: join(workDirectory, ".batten", "skills", input.slug, "SKILL.md"),
            reason: "SHA-256 mismatch",
          };
        },
        transport: {
          async complete(request) {
            step += 1;
            if (step === 1) {
              return {
                text: "",
                reasoning: "",
                toolCalls: [
                  {
                    id: "sm-1",
                    name: "skill_manage",
                    arguments: { slug: "verify-api", action: "create", content: "# Verify API" },
                  },
                  {
                    id: "sm-2",
                    name: "skill_manage",
                    arguments: { slug: "verify-api", action: "patch", oldText: "a", text: "b" },
                  },
                ],
                usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0, cacheHitPercent: 0 },
              };
            }
            observedToolOutputs = request.messages
              .filter((m) => m.role === "tool")
              .map((m) => (m.role === "tool" ? m.content : ""));
            return {
              text: "Done",
              reasoning: "",
              toolCalls: [],
              usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0, cacheHitPercent: 0 },
            };
          },
        },
      });
      const profile = {
        id: "mock-skill",
        label: "Mock Skill",
        driver: "native-llm" as const,
        apiFormat: "openai" as const,
        baseUrl: "http://127.0.0.1:1/v1",
        envKeys: [],
        defaultModel: "mock-model",
        models: ["mock-model"],
        supportedEfforts: ["low" as const],
        defaultMode: "auto" as const,
        enabled: true,
        capabilities: {
          streaming: true,
          fork: true,
          hooks: true,
          mcpHttp: false,
          images: false,
          reasoningEffort: true,
          resume: true,
        },
      };
      const instance = await driver.createInstance(profile, { workingDirectory: workDirectory });
      await instance.startTurn(
        {
          threadId: "t-skill",
          branchId: "main",
          prompt: "save workflow skill",
          workingDirectory: workDirectory,
        },
        () => {},
      );
      expect(calls).toEqual([
        { slug: "verify-api", action: "create", scope: "project" },
        { slug: "verify-api", action: "patch", scope: "project" },
      ]);
      expect(observedToolOutputs[0]).toContain("created");
      expect(observedToolOutputs[1]).toContain("Preserved existing human edits");
      await instance.dispose();
    } finally {
      rmSync(workDirectory, { recursive: true, force: true });
    }
  });
});
