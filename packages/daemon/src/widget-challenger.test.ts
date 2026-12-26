import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getSortedCoreTools,
  McpRuntimeManager,
  NativeLlmDriver,
} from "@batten/adapters";
import {
  AutoApprovalEngine,
  buildImmutableTier0Prompt,
  estimateTokenCount,
  measureContextBudget,
} from "@batten/core";
import {
  AskUserInputSchema,
  classifyModelTier,
  isFrontierWidgetCapable,
  ShowWidgetInputSchema,
  type RuntimeProfile,
  type ThreadEvent,
} from "@batten/protocol";
import { buildTurnSystemPromptAppend, startBattenDaemon } from "./server";

function createProfile(overrides: Partial<RuntimeProfile> = {}): RuntimeProfile {
  return {
    id: "custom-cloud",
    label: "Custom Cloud",
    driver: "native-llm",
    apiFormat: "openai",
    baseUrl: "https://api.example.com/v1",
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
    ...overrides,
  };
}

describe("Challenger C1: ask_user boundary and concurrency probes", () => {
  test("enforces 1..4 question bounds, option limits, allowFreeText coercion, and rejects whitespace-only questions", async () => {
    expect(AskUserInputSchema.safeParse({ questions: [] }).success).toBe(false);
    expect(
      AskUserInputSchema.safeParse({
        questions: [
          { question: "Question 1?" },
          { question: "Question 2?" },
          { question: "Question 3?" },
          { question: "Question 4?" },
        ],
      }).success,
    ).toBe(true);
    expect(
      AskUserInputSchema.safeParse({
        questions: [
          { question: "Question 1?" },
          { question: "Question 2?" },
          { question: "Question 3?" },
          { question: "Question 4?" },
          { question: "Question 5?" },
        ],
      }).success,
    ).toBe(false);
    expect(
      AskUserInputSchema.safeParse({
        question: "Too many options?",
        options: ["1", "2", "3", "4", "5", "6", "7"],
      }).success,
    ).toBe(false);
    expect(
      AskUserInputSchema.safeParse({
        question: "Oversized option?",
        options: ["a".repeat(161)],
      }).success,
    ).toBe(false);
    expect(AskUserInputSchema.safeParse(null).success).toBe(false);
    expect(AskUserInputSchema.safeParse("malformed").success).toBe(false);

    const coerced = AskUserInputSchema.parse({
      question: "Allow free text?",
      options: [],
      allowFreeText: false,
    });
    expect("question" in coerced && coerced.allowFreeText).toBe(true);

    // Regression probe: whitespace-only questions must be rejected instead of prompting with "".
    expect(AskUserInputSchema.safeParse({ question: "   " }).success).toBe(false);
  });

  test("executes multiple ask_user calls in one step sequentially and rejects malformed or duplicate HTTP submissions", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "batten-challenger-ask-"));
    const providerDirectory = join(tempRoot, "providers");
    const workDirectory = join(tempRoot, "work");
    mkdirSync(providerDirectory, { recursive: true });
    mkdirSync(workDirectory, { recursive: true });

    const observedOrder: string[] = [];
    let step = 0;
    const directDriver = new NativeLlmDriver({
      enablePostEditDiagnostics: false,
      askUser: async (request) => {
        observedOrder.push(request.question);
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 15));
        return `reply:${request.question}`;
      },
      transport: {
        async complete() {
          step += 1;
          if (step === 1) {
            return {
              text: "",
              reasoning: "",
              toolCalls: [
                { id: "seq-1", name: "ask_user", arguments: { question: "First?" } },
                { id: "seq-2", name: "ask_user", arguments: { question: "Second?" } },
              ],
              usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0 },
            };
          }
          return {
            text: "Done.",
            reasoning: "",
            toolCalls: [],
            usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0 },
          };
        },
      },
    });

    const sseServer = Bun.serve({
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as {
          messages?: Array<{ role?: string }>;
        };
        const hasToolReply = (body.messages ?? []).some((entry) => entry.role === "tool");
        const ssePayload = hasToolReply
          ? `data: ${JSON.stringify({ choices: [{ delta: { content: "Recorded." } }] })}\n\ndata: [DONE]\n\n`
          : `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call-ask-daemon",
                        function: {
                          name: "ask_user",
                          arguments: JSON.stringify({ question: "Pick target?" }),
                        },
                      },
                    ],
                  },
                },
              ],
            })}\n\ndata: [DONE]\n\n`;
        return new Response(ssePayload, {
          headers: { "content-type": "text/event-stream" },
        });
      },
    });

    writeFileSync(
      join(providerDirectory, "ask-probe.toml"),
      [
        'id = "ask-probe"',
        'label = "Ask Probe"',
        'driver = "native-llm"',
        `baseUrl = "http://127.0.0.1:${sseServer.port}/v1"`,
        'apiFormat = "openai"',
        'defaultModel = "gpt-6.3-astra"',
        "",
      ].join("\n"),
      "utf8",
    );

    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory: tempRoot,
      databasePath: ":memory:",
      providerDirectories: [providerDirectory],
      guardBinaryPath: join(tempRoot, "missing-guard"),
      quotaCollector: async () => [],
    });

    try {
      const instance = await directDriver.createInstance(createProfile(), {
        workingDirectory: workDirectory,
      });
      await instance.startTurn(
        {
          threadId: "t-seq",
          branchId: "main",
          prompt: "Ask sequentially",
          workingDirectory: workDirectory,
        },
        () => {},
      );
      await instance.dispose();
      expect(observedOrder).toEqual(["First?", "Second?"]);

      const authResponse = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: { Authorization: `Bearer ${daemon.token}`, Origin: daemon.url },
      });
      const cookie = (authResponse.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const ticketJson = (await (
        await fetch(`${daemon.url}/api/auth/ws-ticket`, {
          method: "POST",
          headers: { Cookie: cookie, Origin: daemon.url },
        })
      ).json()) as { ticket: string };

      let askedQuestionId = "";
      const socket = new WebSocket(
        `${daemon.url.replace("http://", "ws://")}/ws?ticket=${ticketJson.ticket}`,
      );
      socket.onmessage = (messageEvent) => {
        const parsed = JSON.parse(String(messageEvent.data)) as Record<string, unknown>;
        const items =
          parsed["type"] === "event_batch" && Array.isArray(parsed["events"])
            ? (parsed["events"] as Array<Record<string, unknown>>)
            : [parsed];
        for (const item of items) {
          if (item["type"] === "user_question_requested") {
            const requestObject = item["request"] as { questionId?: string } | undefined;
            if (requestObject?.questionId) {
              askedQuestionId = requestObject.questionId;
            }
          }
        }
      };
      await new Promise<void>((resolveOpen) => {
        socket.onopen = () => resolveOpen();
      });

      const threadJson = (await (
        await fetch(`${daemon.url}/api/threads`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: cookie },
          body: JSON.stringify({ title: "Ask Concurrency", workingDirectory: workDirectory }),
        })
      ).json()) as { thread: { id: string } };

      const turnPromise = fetch(`${daemon.url}/api/threads/${threadJson.thread.id}/turns?wait=true`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ profileId: "ask-probe", prompt: "Ask" }),
      });

      while (!askedQuestionId) {
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 20));
      }

      const malformedResponse = await fetch(
        `${daemon.url}/api/threads/${threadJson.thread.id}/questions/${askedQuestionId}/answer`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: cookie },
          body: "{broken",
        },
      );
      expect(malformedResponse.status).toBe(400);

      const wrongThreadResponse = await fetch(
        `${daemon.url}/api/threads/other-thread/questions/${askedQuestionId}/answer`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: cookie },
          body: JSON.stringify({ answer: "hijack" }),
        },
      );
      expect(wrongThreadResponse.status).toBe(404);

      const [firstSubmit, secondSubmit] = await Promise.all([
        fetch(
          `${daemon.url}/api/threads/${threadJson.thread.id}/questions/${askedQuestionId}/answer`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: cookie },
            body: JSON.stringify({ answer: "first" }),
          },
        ),
        fetch(
          `${daemon.url}/api/threads/${threadJson.thread.id}/questions/${askedQuestionId}/answer`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: cookie },
            body: JSON.stringify({ answer: "second" }),
          },
        ),
      ]);
      expect([firstSubmit.status, secondSubmit.status].sort()).toEqual([200, 404]);

      await turnPromise;
      socket.close();
    } finally {
      sseServer.stop(true);
      await daemon.close();
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});

describe("Challenger C1: frontier vs small/local model gating probes", () => {
  test("blocks known small/local profiles, loopback IPv4/IPv6, LAN non-reasoning profiles, and non-native prompts", () => {
    const cloudProfile = createProfile();
    expect(classifyModelTier(cloudProfile, "qwen2.5-14b-instruct")).toBe("small_or_local");
    expect(classifyModelTier(cloudProfile, "llama-3.3-70b-instruct")).toBe("frontier");
    expect(
      classifyModelTier(
        createProfile({
          id: "local-ollama",
          label: "Ollama",
          baseUrl: "http://127.0.0.1:11434/v1",
        }),
        "llama-3.3-70b-instruct",
      ),
    ).toBe("small_or_local");
    expect(classifyModelTier(cloudProfile, "gpt-4.1-mini")).toBe("small_or_local");
    // house-lint-disable-next-line code/no-old-claude-model -- tests legacy Haiku small-model gating classification
    expect(classifyModelTier(cloudProfile, "claude-3-5-haiku")).toBe("small_or_local");
    expect(classifyModelTier(cloudProfile, "ollama/qwen3:latest")).toBe("small_or_local");
    expect(
      classifyModelTier(createProfile({ baseUrl: "http://[::1]:11434/v1" }), "gpt-6.3-astra"),
    ).toBe("small_or_local");
    expect(
      classifyModelTier(
        createProfile({
          id: "lan-node",
          label: "LAN Node",
          baseUrl: "http://192.168.1.50:8080/v1",
          capabilities: {
            streaming: true,
            fork: false,
            hooks: false,
            mcpHttp: false,
            images: false,
            reasoningEffort: false,
            resume: false,
          },
        }),
        "custom-model",
      ),
    ).toBe("small_or_local");

    for (const driverCase of [
      { driver: "acp" as const, smallModel: "gemini-4-hydrogen", frontierModel: "gemini-helium" },
      { driver: "codex-rpc" as const, smallModel: "gpt-4.1-mini", frontierModel: "gpt-6.3-astra" },
      // house-lint-disable-next-line code/no-old-claude-model -- tests legacy Haiku prompt gating on stream-cli
      { driver: "stream-cli" as const, smallModel: "claude-3-5-haiku", frontierModel: "claude-sonnet-5-6" },
    ]) {
      const smallAppend = buildTurnSystemPromptAppend({
        profileId: `${driverCase.driver}-profile`,
        driver: driverCase.driver,
        prompt: "Build chart",
        workingDirectory: tmpdir(),
        model: driverCase.smallModel,
      });
      const frontierAppend = buildTurnSystemPromptAppend({
        profileId: `${driverCase.driver}-profile`,
        driver: driverCase.driver,
        prompt: "Build chart",
        workingDirectory: tmpdir(),
        model: driverCase.frontierModel,
      });
      expect(smallAppend).toContain("Tier 1 native structured outputs only");
      expect(frontierAppend).not.toContain("Tier 1 native structured outputs only");
    }
  });

  test("regression: blocks ollama/ prefixed models, underscore size tags, 0.0.0.0 bind URLs, and empty-string model bypass", async () => {
    const proxyProfile = createProfile({
      id: "custom-proxy",
      label: "Custom Proxy",
      baseUrl: "https://proxy.example.com/v1",
    });

    // Regression 1: ollama/ prefix on model string must classify as small_or_local regardless of profile id/label.
    expect(classifyModelTier(proxyProfile, "ollama/deepseek-r1:latest")).toBe("small_or_local");
    expect(classifyModelTier(proxyProfile, "ollama/qwen3:32b")).toBe("small_or_local");

    // Regression 2: underscore delimiter after parameter count (e.g. 14b_instruct) must not bypass \b boundary.
    expect(classifyModelTier(proxyProfile, "qwen2.5-14b_instruct")).toBe("small_or_local");

    // Regression 3: 0.0.0.0 local bind URL must classify as small_or_local even without capabilities metadata.
    expect(
      classifyModelTier(
        createProfile({ baseUrl: "http://0.0.0.0:11434/v1" }),
        "gpt-6.3-astra",
      ),
    ).toBe("small_or_local");

    // Regression 4: passing empty-string model "" must fall back to profile.defaultModel ("gpt-4.1-mini") instead of bypassing Tier 3 gating.
    const workDirectory = mkdtempSync(join(tmpdir(), "batten-empty-model-"));
    try {
      const seenTools: string[][] = [];
      const driver = new NativeLlmDriver({
        enablePostEditDiagnostics: false,
        transport: {
          async complete(request) {
            seenTools.push(request.tools.map((tool) => tool.name));
            return {
              text: "Done",
              reasoning: "",
              toolCalls: [],
              usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0 },
            };
          },
        },
      });
      const miniDefaultProfile = createProfile({
        id: "openai-mini",
        label: "OpenAI Mini",
        baseUrl: "https://api.openai.com/v1",
        defaultModel: "gpt-4.1-mini",
        models: ["gpt-4.1-mini"],
      });
      const instance = await driver.createInstance(miniDefaultProfile, {
        workingDirectory: workDirectory,
      });
      await instance.startTurn(
        {
          threadId: "t-empty-model",
          branchId: "main",
          prompt: "Check tools",
          model: "",
          workingDirectory: workDirectory,
        },
        () => {},
      );
      await instance.dispose();
      expect(seenTools[0]).not.toContain("show_widget");
      expect(seenTools[0]).not.toContain("read_widget_guide");
    } finally {
      rmSync(workDirectory, { recursive: true, force: true });
    }
  });
});

describe("Challenger C1: lazy read_widget_guide -> show_widget and prefix budget probes", () => {
  test("resets widgetGuideReadAtStep across turns, keeps IMMUTABLE_TIER0_PROMPT lean, and rejects html on mcp_app", async () => {
    const tier0Prompt = buildImmutableTier0Prompt();
    expect(estimateTokenCount(tier0Prompt)).toBeLessThan(200);
    expect(tier0Prompt).not.toContain("show_widget");
    const budgetReport = measureContextBudget({ sortedTools: getSortedCoreTools() });
    expect(budgetReport.overBudget).toBe(false);

    const workDirectory = mkdtempSync(join(tmpdir(), "batten-guide-reset-"));
    const approvalEngine = new AutoApprovalEngine({
      guardEvaluator: {
        async check() {
          return { available: true, action: "allow", rule: null, reason: null };
        },
      },
    });
    let currentTurn = 0;
    let stepInTurn = 0;
    const driver = new NativeLlmDriver({
      approvalEngine,
      enablePostEditDiagnostics: false,
      transport: {
        async complete() {
          stepInTurn += 1;
          if (stepInTurn > 1) {
            return {
              text: "Done",
              reasoning: "",
              toolCalls: [],
              usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0 },
            };
          }
          if (currentTurn === 1) {
            return {
              text: "",
              reasoning: "",
              toolCalls: [{ id: "g1", name: "read_widget_guide", arguments: { topic: "all" } }],
              usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0 },
            };
          }
          return {
            text: "",
            reasoning: "",
            toolCalls: [
              {
                id: "s2",
                name: "show_widget",
                arguments: { title: "Turn 2", kind: "html", html: "<div>Turn 2</div>" },
              },
            ],
            usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0 },
          };
        },
      },
    });

    try {
      const instance = await driver.createInstance(createProfile(), {
        workingDirectory: workDirectory,
      });
      currentTurn = 1;
      stepInTurn = 0;
      await instance.startTurn(
        { threadId: "t-reset", branchId: "main", prompt: "Turn 1", workingDirectory: workDirectory },
        () => {},
      );
      currentTurn = 2;
      stepInTurn = 0;
      const turn2Events: ThreadEvent[] = [];
      await instance.startTurn(
        { threadId: "t-reset", branchId: "main", prompt: "Turn 2", workingDirectory: workDirectory },
        (event) => turn2Events.push(event),
      );
      await instance.dispose();

      const turn2Finished = turn2Events.find(
        (event) => event.type === "tool_finished" && event.callId === "s2",
      );
      expect(turn2Finished?.type === "tool_finished" && turn2Finished.summary).toBe(
        "widget_guide_required",
      );

      // Regression probe: mcp_app must reject raw LLM-supplied html so show_widget cannot stash unguided HTML under kind='mcp_app'.
      expect(
        ShowWidgetInputSchema.safeParse({
          title: "Bypass",
          kind: "mcp_app",
          resourceUri: "ui://demo/app",
          serverName: "demo",
          html: "<script>alert(1)</script>",
        }).success,
      ).toBe(false);
    } finally {
      rmSync(workDirectory, { recursive: true, force: true });
    }
  });
});

describe("Challenger C1: MCP ui:// readResource and /api/mcp/ui-resource boundary probes", () => {
  test("handles concurrent readResource, UTF-8 base64 blobs, binary MIME rejection, non-ui:// schemes, and disabled/unknown servers", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "batten-challenger-mcp-"));
    const mcpScriptPath = join(tempRoot, "ui-mcp.mjs");
    writeFileSync(
      mcpScriptPath,
      [
        'import readline from "node:readline";',
        'const reader = readline.createInterface({ input: process.stdin });',
        'const send = (payload) => process.stdout.write(JSON.stringify(payload) + "\\n");',
        'reader.on("line", (line) => {',
        '  if (!line.trim()) return;',
        '  const request = JSON.parse(line);',
        '  if (request.method === "initialize") return send({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: "2024-11-05", serverInfo: { name: "ui-probe", version: "1" }, capabilities: {} } });',
        '  if (request.method === "notifications/initialized") return;',
        '  if (request.method === "tools/list") return send({ jsonrpc: "2.0", id: request.id, result: { tools: [] } });',
        '  if (request.method === "resources/read") {',
        '    const uri = request.params?.uri;',
        '    if (uri === "ui://utf8/app") {',
        '      const html = "<div>Xin chào 🚀 Batten</div>";',
        '      return send({ jsonrpc: "2.0", id: request.id, result: { contents: [{ uri, mimeType: "text/html", blob: Buffer.from(html, "utf8").toString("base64") }] } });',
        '    }',
        '    if (uri === "ui://binary/data") {',
        '      return send({ jsonrpc: "2.0", id: request.id, result: { contents: [{ uri, mimeType: "application/octet-stream", blob: "AAEC" }] } });',
        '    }',
        '    return send({ jsonrpc: "2.0", id: request.id, error: { code: -32002, message: "not found" } });',
        '  }',
        '});',
      ].join("\n"),
      "utf8",
    );

    const mcpCanonicalPath = join(tempRoot, "mcp.json");
    writeFileSync(
      mcpCanonicalPath,
      JSON.stringify({
        mcpServers: {
          enabled_ui: { command: process.execPath, args: [mcpScriptPath], enabled: true },
          disabled_ui: { command: process.execPath, args: [mcpScriptPath], enabled: false },
          settings_disabled_ui: { command: process.execPath, args: [mcpScriptPath], enabled: true },
        },
      }),
      "utf8",
    );

    const manager = new McpRuntimeManager({ idleTimeoutMs: 5_000 });
    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory: tempRoot,
      databasePath: ":memory:",
      mcpCanonicalPath,
      guardBinaryPath: join(tempRoot, "missing-guard"),
      quotaCollector: async () => [],
    });

    try {
      const spec = {
        name: "enabled_ui",
        command: [process.execPath, mcpScriptPath],
        source: "mcp_json" as const,
      };
      const concurrentResources = await Promise.all([
        manager.readResource(spec, "ui://utf8/app"),
        manager.readResource(spec, "ui://utf8/app"),
      ]);
      expect(concurrentResources[0].html).toBe("<div>Xin chào 🚀 Batten</div>");
      expect(concurrentResources[1].html).toBe("<div>Xin chào 🚀 Batten</div>");

      const authResponse = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: { Authorization: `Bearer ${daemon.token}`, Origin: daemon.url },
      });
      const cookie = (authResponse.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

      await fetch(`${daemon.url}/api/settings`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ disabledMcpServers: ["settings_disabled_ui"] }),
      });

      const utf8Response = await fetch(
        `${daemon.url}/api/mcp/ui-resource?server=enabled_ui&uri=${encodeURIComponent("ui://utf8/app")}`,
        { headers: { Cookie: cookie } },
      );
      expect(utf8Response.status).toBe(200);
      expect(((await utf8Response.json()) as { html: string }).html).toBe(
        "<div>Xin chào 🚀 Batten</div>",
      );

      const binaryResponse = await fetch(
        `${daemon.url}/api/mcp/ui-resource?server=enabled_ui&uri=${encodeURIComponent("ui://binary/data")}`,
        { headers: { Cookie: cookie } },
      );
      expect(binaryResponse.status).toBe(400);

      for (const badSchemeUri of [
        "http://evil.com/app",
        "file:///etc/passwd",
        "javascript:alert(1)",
        "UI://upper/case",
      ]) {
        const badResponse = await fetch(
          `${daemon.url}/api/mcp/ui-resource?server=enabled_ui&uri=${encodeURIComponent(badSchemeUri)}`,
          { headers: { Cookie: cookie } },
        );
        expect(badResponse.status).toBe(400);
      }

      for (const inactiveServer of ["unknown_server", "disabled_ui", "settings_disabled_ui"]) {
        const missingResponse = await fetch(
          `${daemon.url}/api/mcp/ui-resource?server=${inactiveServer}&uri=${encodeURIComponent("ui://utf8/app")}`,
          { headers: { Cookie: cookie } },
        );
        expect(missingResponse.status).toBe(404);
      }
    } finally {
      await manager.shutdownAll();
      await daemon.close();
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
