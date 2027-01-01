import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getSortedCoreTools, NativeLlmDriver } from "@batten/adapters";
import { AutoApprovalEngine } from "@batten/core";
import {
  AskUserInputSchema,
  ChatWidgetPayloadSchema,
  classifyModelTier,
  isFrontierWidgetCapable,
  ShowNativeWidgetInputSchema,
  ShowWidgetInputSchema,
  ThreadEventSchema,
  WIDGET_MAX_QUESTIONS,
  type ModelWidgetProfileInput,
  type RuntimeDriver,
  type RuntimeProfile,
  type ThreadEvent,
} from "@batten/protocol";
import { startBattenDaemon } from "./server";

function createFrontierProfile(
  overrides: Partial<RuntimeProfile> = {},
): RuntimeProfile {
  return {
    id: "openai-cloud",
    label: "OpenAI Cloud",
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
    ...overrides,
  };
}

const MCP_UI_FIXTURE_SCRIPT = `
const decoder = new TextDecoder();
let buffer = "";
function send(message) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
}
for await (const chunk of process.stdin) {
  buffer += decoder.decode(chunk, { stream: true });
  let newlineIndex = buffer.indexOf("\\n");
  while (newlineIndex >= 0) {
    const line = buffer.slice(0, newlineIndex).trim();
    buffer = buffer.slice(newlineIndex + 1);
    if (line) {
      const request = JSON.parse(line);
      if (request.method === "initialize") {
        send({
          id: request.id,
          result: {
            protocolVersion: "2024-11-05",
            capabilities: { tools: {}, resources: {} },
            serverInfo: { name: "ui-acceptance-mcp", version: "1.0.0" },
          },
        });
      } else if (request.method === "tools/list") {
        send({ id: request.id, result: { tools: [] } });
      } else if (request.method === "resources/read") {
        const uri = request.params?.uri;
        if (uri === "ui://panel/text") {
          send({
            id: request.id,
            result: {
              contents: [
                {
                  uri,
                  mimeType: "text/html;profile=mcp-app",
                  text: "<main>Text MCP App</main>",
                  _meta: {
                    ui: {
                      csp: {
                        connectDomains: ["https://api.example.com"],
                        resourceDomains: ["https://cdn.example.com"],
                      },
                    },
                  },
                },
              ],
            },
          });
        } else if (uri === "ui://panel/blob") {
          const encodedHtml = Buffer.from("<svg viewBox=\\"0 0 24 24\\"></svg>", "utf8").toString("base64");
          send({
            id: request.id,
            result: {
              contents: [
                {
                  uri,
                  mimeType: "image/svg+xml",
                  blob: encodedHtml,
                },
              ],
            },
          });
        } else {
          send({
            id: request.id,
            error: { code: -32002, message: "Resource not found" },
          });
        }
      }
    }
    newlineIndex = buffer.indexOf("\\n");
  }
}
`;

describe("R1 Zod & ask_user acceptance contracts", () => {
  test("AskUserInputSchema supports legacy single and 1..4 batch questions, rejects 0 or 5+, and coerces allowFreeText=false to true", () => {
    expect(WIDGET_MAX_QUESTIONS).toBe(4);

    const legacyParsed = AskUserInputSchema.parse({
      question: "Which target should we run?",
      options: ["Web", "Desktop"],
      multiSelect: false,
      allowFreeText: false,
    });
    expect("question" in legacyParsed && legacyParsed.allowFreeText).toBe(true);

    for (const count of [1, 2, 3, 4]) {
      const questions = Array.from({ length: count }, (_unused, index) => ({
        id: `question-${index + 1}`,
        question: `Question ${index + 1}?`,
        options: ["Option A", "Option B"],
        allowFreeText: false,
      }));
      const batchParsed = AskUserInputSchema.parse({ questions });
      expect("questions" in batchParsed && Array.isArray(batchParsed.questions)).toBe(true);
      if ("questions" in batchParsed && batchParsed.questions) {
        expect(batchParsed.questions).toHaveLength(count);
        for (const item of batchParsed.questions) {
          expect(item.allowFreeText).toBe(true);
        }
      }
    }

    expect(AskUserInputSchema.safeParse({ questions: [] }).success).toBe(false);

    for (const invalidCount of [5, 6]) {
      const tooManyQuestions = Array.from({ length: invalidCount }, (_unused, index) => ({
        question: `Extra question ${index + 1}?`,
      }));
      expect(
        AskUserInputSchema.safeParse({ questions: tooManyQuestions }).success,
      ).toBe(false);
    }

    expect(
      AskUserInputSchema.safeParse({
        question: "Too many options",
        options: ["1", "2", "3", "4", "5", "6", "7"],
      }).success,
    ).toBe(false);
  });

  test("ShowNativeWidgetInputSchema and ChatWidgetPayloadSchema accept all 5 Tier 1 primitives and reject invalid or excessive shapes", () => {
    const validPrimitives = [
      {
        kind: "kpi_strip" as const,
        title: "Build Health",
        items: [
          { label: "Pass Rate", value: "100%", delta: "+2%", tone: "ok" as const },
          { label: "Duration", value: 14, tone: "neutral" as const, icon: "activity" },
        ],
      },
      {
        kind: "comparison_table" as const,
        title: "Runtime Matrix",
        columns: ["Driver", "Latency", "Tier 3", "Notes"],
        rows: [
          ["Native", 120, true, null],
          ["ACP", 240, true, "Bridged"],
        ],
        highlightColumn: 0,
      },
      {
        kind: "decision_matrix" as const,
        title: "Storage Choice",
        options: ["SQLite", "JSONL"],
        criteria: [
          { name: "Query speed", weight: 5, scores: [9, 4] },
          { name: "Simplicity", weight: 3, scores: ["High", "Medium"] },
        ],
        recommendedOptionIndex: 0,
      },
      {
        kind: "bar_line_chart" as const,
        title: "Throughput",
        chartType: "bar" as const,
        labels: ["Mon", "Tue", "Wed"],
        series: [
          { name: "Requests", values: [12, 18, 25], kind: "bar" as const },
          { name: "Target", values: [15, 15, 20], kind: "line" as const },
        ],
        unit: "req/s",
      },
      {
        kind: "checklist_card" as const,
        title: "Release Checklist",
        items: [
          { id: "c1", label: "Typecheck passes", checked: true, icon: "check" },
          { id: "c2", label: "Web build clean", checked: false, detail: "Vite bundle" },
        ],
        interactive: true,
      },
    ];

    for (const primitive of validPrimitives) {
      const nativeInput = ShowNativeWidgetInputSchema.parse({
        ...primitive,
        summary: "Concise summary",
        icon: "layers",
        actions: [{ id: "rerun", label: "Rerun", prompt: "Rerun check", variant: "primary" }],
        hasTabsOrFilters: false,
      });
      expect(nativeInput.kind).toBe(primitive.kind);

      const envelope = ChatWidgetPayloadSchema.parse({
        widgetId: `widget-${primitive.kind}`,
        tier: 1,
        title: primitive.title,
        summary: "Concise summary",
        icon: "layers",
        primitive,
        actions: [{ id: "rerun", label: "Rerun", variant: "primary" }],
      });
      expect(envelope.tier).toBe(1);

      const event = ThreadEventSchema.parse({
        type: "tool_finished",
        threadId: "thread-1",
        branchId: "main",
        turnId: "turn-1",
        callId: `call-${primitive.kind}`,
        status: "ok",
        summary: `show_native_widget ${primitive.kind}`,
        widget: envelope,
        timestamp: new Date().toISOString(),
      });
      expect(event.type).toBe("tool_finished");
    }

    const invalidInputs: unknown[] = [
      { kind: "kpi_strip", items: [] },
      {
        kind: "kpi_strip",
        items: Array.from({ length: 7 }, (_unused, index) => ({
          label: `Metric ${index}`,
          value: index,
        })),
      },
      { kind: "kpi_strip", items: [{ label: "Bad", value: Number.POSITIVE_INFINITY }] },
      {
        kind: "comparison_table",
        columns: Array.from({ length: 13 }, (_unused, index) => `Col ${index}`),
        rows: [["a"]],
      },
      {
        kind: "comparison_table",
        columns: ["Col"],
        rows: Array.from({ length: 101 }, () => ["row"]),
      },
      {
        kind: "decision_matrix",
        options: Array.from({ length: 9 }, (_unused, index) => `Opt ${index}`),
        criteria: [{ name: "Speed", scores: [1] }],
      },
      {
        kind: "decision_matrix",
        options: ["A", "B"],
        criteria: [{ name: "Zero Weight", weight: 0, scores: [1, 2] }],
      },
      {
        kind: "bar_line_chart",
        labels: Array.from({ length: 33 }, (_unused, index) => `L${index}`),
        series: [{ name: "S", values: [1] }],
      },
      {
        kind: "bar_line_chart",
        labels: ["A"],
        series: Array.from({ length: 6 }, (_unused, index) => ({
          name: `S${index}`,
          values: [1],
        })),
      },
      {
        kind: "bar_line_chart",
        labels: ["A"],
        series: [{ name: "S", values: [Number.NaN] }],
      },
      { kind: "checklist_card", items: [] },
      {
        kind: "checklist_card",
        items: Array.from({ length: 26 }, (_unused, index) => ({
          id: `item-${index}`,
          label: `Task ${index}`,
        })),
      },
      {
        kind: "kpi_strip",
        items: [{ label: "Ok", value: 1 }],
        actions: [
          { id: "a1", label: "One" },
          { id: "a2", label: "Two" },
          { id: "a3", label: "Three" },
        ],
      },
    ];

    for (const invalidInput of invalidInputs) {
      expect(ShowNativeWidgetInputSchema.safeParse(invalidInput).success).toBe(false);
    }

    expect(
      ShowWidgetInputSchema.safeParse({
        title: "Missing HTML",
        kind: "html",
      }).success,
    ).toBe(false);
    expect(
      ShowWidgetInputSchema.safeParse({
        title: "Bad Scheme",
        kind: "mcp_app",
        resourceUri: "https://example.com/app",
        serverName: "demo",
      }).success,
    ).toBe(false);
  });
});

describe("R2 frontier vs small/local gating & two-step lazy loading", () => {
  test("classifyModelTier and isFrontierWidgetCapable separate frontier models from local, LAN non-reasoning, and small models", () => {
    const cloudFrontier = createFrontierProfile();
    const anthropicCloud = createFrontierProfile({
      id: "anthropic-cloud",
      label: "Anthropic",
      apiFormat: "anthropic",
      baseUrl: "https://api.anthropic.com/v1",
      defaultModel: "claude-sonnet-5-6",
    });
    const geminiCloud = createFrontierProfile({
      id: "openmath-cloud",
      label: "Gemini Cloud",
      baseUrl: "https://os.openmathmodel.org/v1",
      defaultModel: "gemini-4-neon",
    });
    const lanNoReasoningNoImage: ModelWidgetProfileInput = {
      id: "lan-inference",
      label: "LAN Inference",
      driver: "native-llm",
      baseUrl: "http://198.51.100.20:8080/v1",
      capabilities: {
        streaming: true,
        fork: false,
        hooks: false,
        mcpHttp: false,
        images: false,
        reasoningEffort: false,
        resume: false,
      },
    };
    const lanWithReasoning: ModelWidgetProfileInput = {
      ...lanNoReasoningNoImage,
      capabilities: {
        streaming: true,
        fork: false,
        hooks: false,
        mcpHttp: false,
        images: false,
        reasoningEffort: true,
        resume: false,
      },
    };
    const loopbackProfile = createFrontierProfile({
      id: "custom-loopback",
      label: "Custom Loopback",
      baseUrl: "http://127.0.0.1:11434/v1",
    });
    const localOllamaProfile = createFrontierProfile({
      id: "local-ollama",
      label: "Ollama Local",
      baseUrl: "https://ollama.example.com/v1",
    });

    const cases: Array<{
      name: string;
      profile: ModelWidgetProfileInput;
      model: string;
      expectedTier: "frontier" | "small_or_local";
    }> = [
      { name: "claude-sonnet-5-6", profile: anthropicCloud, model: "claude-sonnet-5-6", expectedTier: "frontier" },
      { name: "gpt-6.3-astra", profile: cloudFrontier, model: "gpt-6.3-astra", expectedTier: "frontier" },
      { name: "gemini-4-neon", profile: geminiCloud, model: "gemini-4-neon", expectedTier: "frontier" },
      { name: "gemini-3.1-pro", profile: geminiCloud, model: "gemini-3.1-pro", expectedTier: "frontier" },
      { name: "deepseek-v4:latest", profile: cloudFrontier, model: "deepseek-v4:latest", expectedTier: "frontier" },
      { name: "LAN with reasoning", profile: lanWithReasoning, model: "deepseek-v4", expectedTier: "frontier" },
      { name: "local-ollama profile", profile: localOllamaProfile, model: "gpt-6.3-astra", expectedTier: "small_or_local" },
      { name: "127.0.0.1 loopback", profile: loopbackProfile, model: "gpt-6.3-astra", expectedTier: "small_or_local" },
      { name: "LAN non-reasoning/non-image", profile: lanNoReasoningNoImage, model: "custom-model", expectedTier: "small_or_local" },
      { name: "qwen3-0.6b", profile: cloudFrontier, model: "qwen3-0.6b", expectedTier: "small_or_local" },
      { name: "llama-3-8b", profile: cloudFrontier, model: "llama-3-8b", expectedTier: "small_or_local" },
      { name: "gpt-4o-mini", profile: cloudFrontier, model: "gpt-4o-mini", expectedTier: "small_or_local" },
      { name: "gemini-4-hydrogen", profile: geminiCloud, model: "gemini-4-hydrogen", expectedTier: "small_or_local" },
      { name: "qwen3-coder:latest", profile: cloudFrontier, model: "qwen3-coder:latest", expectedTier: "small_or_local" },
    ];

    for (const testCase of cases) {
      expect(classifyModelTier(testCase.profile, testCase.model)).toBe(testCase.expectedTier);
      expect(isFrontierWidgetCapable(testCase.profile, testCase.model)).toBe(
        testCase.expectedTier === "frontier",
      );
    }
  });

  test("NativeLlmDriver preserves readOnly plan tools, gates Tier 3 tools by model tier, and enforces two-step lazy read_widget_guide -> show_widget", async () => {
    const readOnlyNames = getSortedCoreTools({ readOnly: true }).map((tool) => tool.name);
    expect(readOnlyNames).toEqual([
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

    const workDirectory = mkdtempSync(join(tmpdir(), "batten-widget-driver-"));
    const approvalEngine = new AutoApprovalEngine({
      guardEvaluator: {
        async check() {
          return { available: true, action: "allow", rule: null, reason: null };
        },
      },
    });

    try {
      // 1. Small/local model: only show_native_widget + ask_user exposed, never read_widget_guide / show_widget.
      let smallStep = 0;
      const smallToolLists: string[][] = [];
      const smallDriver = new NativeLlmDriver({
        approvalEngine,
        enablePostEditDiagnostics: false,
        hasMcpServers: () => true,
        callMcpTool: async () => ({
          content: '{"status":"ok"}',
          uiResourceUri: "ui://metrics/board",
          structuredContent: { count: 3 },
        }),
        transport: {
          async complete(request) {
            smallToolLists.push(request.tools.map((tool) => tool.name));
            smallStep += 1;
            if (smallStep === 1) {
              return {
                text: "",
                reasoning: "",
                toolCalls: [
                  {
                    id: "small-native",
                    name: "show_native_widget",
                    arguments: {
                      kind: "kpi_strip",
                      items: [{ label: "Local", value: 1 }],
                    },
                  },
                  { id: "small-guide", name: "read_widget_guide", arguments: {} },
                  {
                    id: "small-tier3",
                    name: "show_widget",
                    arguments: { title: "Blocked", kind: "html", html: "<p>No</p>" },
                  },
                  {
                    id: "small-mcp",
                    name: "mcp_call",
                    arguments: { server: "metrics", tool: "ws_search", arguments: {} },
                  },
                ],
                usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0 },
              };
            }
            return {
              text: "Small model complete.",
              reasoning: "",
              toolCalls: [],
              usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0 },
            };
          },
        },
      });

      const smallProfile = createFrontierProfile({
        id: "local-ollama",
        label: "Ollama",
        baseUrl: "http://127.0.0.1:11434/v1",
        defaultModel: "qwen3-0.6b",
        models: ["qwen3-0.6b"],
        capabilities: {
          streaming: true,
          fork: false,
          hooks: false,
          mcpHttp: false,
          images: false,
          reasoningEffort: false,
          resume: false,
        },
      });
      const smallInstance = await smallDriver.createInstance(smallProfile, {
        workingDirectory: workDirectory,
      });
      const smallEvents: ThreadEvent[] = [];
      await smallInstance.startTurn(
        {
          threadId: "thread-small",
          branchId: "main",
          prompt: "Show metrics",
          workingDirectory: workDirectory,
          model: "qwen3-0.6b",
        },
        (event) => smallEvents.push(event),
      );
      await smallInstance.dispose();

      expect(smallToolLists[0]).toContain("show_native_widget");
      expect(smallToolLists[0]).toContain("ask_user");
      expect(smallToolLists[0]).not.toContain("read_widget_guide");
      expect(smallToolLists[0]).not.toContain("show_widget");

      const smallFinished = smallEvents.filter((event) => event.type === "tool_finished");
      expect(smallFinished.find((event) => event.callId === "small-native")?.status).toBe("ok");
      expect(smallFinished.find((event) => event.callId === "small-native")?.widget?.tier).toBe(1);
      expect(smallFinished.find((event) => event.callId === "small-guide")?.status).toBe("error");
      expect(smallFinished.find((event) => event.callId === "small-tier3")?.status).toBe("error");
      expect(smallFinished.find((event) => event.callId === "small-mcp")?.widget).toBeUndefined();

      // 2. Frontier model: enforces read_widget_guide in an earlier step before show_widget (html/svg).
      let frontierStep = 0;
      const frontierToolLists: string[][] = [];
      const frontierDriver = new NativeLlmDriver({
        approvalEngine,
        enablePostEditDiagnostics: false,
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
                    id: "f-before-guide",
                    name: "show_widget",
                    arguments: { title: "Early HTML", kind: "html", html: "<div>Early</div>" },
                  },
                ],
                usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0 },
              };
            }
            if (frontierStep === 2) {
              return {
                text: "",
                reasoning: "",
                toolCalls: [
                  { id: "f-read-guide", name: "read_widget_guide", arguments: { topic: "all" } },
                  {
                    id: "f-same-step-svg",
                    name: "show_widget",
                    arguments: { title: "Same Step", kind: "svg", html: "<svg></svg>" },
                  },
                ],
                usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0 },
              };
            }
            if (frontierStep === 3) {
              return {
                text: "",
                reasoning: "",
                toolCalls: [
                  {
                    id: "f-later-html",
                    name: "show_widget",
                    arguments: { title: "Guided HTML", kind: "html", html: "<div>Guided</div>" },
                  },
                  {
                    id: "f-later-svg",
                    name: "show_widget",
                    arguments: { title: "Guided SVG", kind: "svg", html: "<svg viewBox='0 0 10 10'></svg>" },
                  },
                  {
                    id: "f-later-mcp",
                    name: "show_widget",
                    arguments: {
                      title: "Guided MCP App",
                      kind: "mcp_app",
                      resourceUri: "ui://panel/dash",
                      serverName: "dash",
                    },
                  },
                ],
                usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0 },
              };
            }
            return {
              text: "Frontier widgets done.",
              reasoning: "",
              toolCalls: [],
              usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0 },
            };
          },
        },
      });

      const frontierProfile = createFrontierProfile({ defaultModel: "claude-sonnet-5-6" });
      const frontierInstance = await frontierDriver.createInstance(frontierProfile, {
        workingDirectory: workDirectory,
      });
      const frontierEvents: ThreadEvent[] = [];
      await frontierInstance.startTurn(
        {
          threadId: "thread-frontier",
          branchId: "main",
          prompt: "Render custom chart",
          workingDirectory: workDirectory,
          model: "claude-sonnet-5-6",
        },
        (event) => frontierEvents.push(event),
      );
      await frontierInstance.dispose();

      expect(frontierToolLists[0]).toContain("read_widget_guide");
      expect(frontierToolLists[0]).toContain("show_widget");
      expect(frontierToolLists[0]).toContain("show_native_widget");
      expect(frontierToolLists[0]).toContain("ask_user");

      const frontierFinished = frontierEvents.filter((event) => event.type === "tool_finished");
      expect(frontierFinished.find((event) => event.callId === "f-before-guide")?.status).toBe("error");
      expect(frontierFinished.find((event) => event.callId === "f-before-guide")?.summary).toBe(
        "widget_guide_required",
      );
      expect(frontierFinished.find((event) => event.callId === "f-read-guide")?.status).toBe("ok");
      expect(frontierFinished.find((event) => event.callId === "f-same-step-svg")?.status).toBe("error");
      expect(frontierFinished.find((event) => event.callId === "f-same-step-svg")?.summary).toBe(
        "widget_guide_required",
      );

      const guidedHtml = frontierFinished.find((event) => event.callId === "f-later-html");
      const guidedSvg = frontierFinished.find((event) => event.callId === "f-later-svg");
      const guidedMcp = frontierFinished.find((event) => event.callId === "f-later-mcp");
      expect(guidedHtml?.status).toBe("ok");
      expect(guidedHtml?.widget?.tier).toBe(3);
      expect(guidedSvg?.status).toBe("ok");
      expect(guidedSvg?.widget?.tier).toBe(3);
      expect(guidedMcp?.status).toBe("ok");
      expect(guidedMcp?.widget?.tier).toBe(3);
      if (guidedMcp?.widget?.tier === 3) {
        expect(guidedMcp.widget.kind).toBe("mcp_app");
        expect(guidedMcp.widget.resourceUri).toBe("ui://panel/dash");
      }
    } finally {
      rmSync(workDirectory, { recursive: true, force: true });
    }
  });
});

describe("R2 daemon persistence & MCP ui:// resource bridge", () => {
  test("persists asking_submission & chat_widget system_notes, broadcasts node_appended, and validates/reads /api/mcp/ui-resource", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "batten-widget-daemon-"));
    const providerDirectory = join(tempRoot, "providers");
    const workDirectory = join(tempRoot, "workspace");
    mkdirSync(providerDirectory, { recursive: true });
    mkdirSync(workDirectory, { recursive: true });

    const mcpScriptPath = join(tempRoot, "ui-mcp-fixture.ts");
    const mcpCanonicalPath = join(tempRoot, "mcp.json");
    writeFileSync(mcpScriptPath, MCP_UI_FIXTURE_SCRIPT, "utf8");
    writeFileSync(
      mcpCanonicalPath,
      JSON.stringify({
        mcpServers: {
          "ui-mcp": {
            command: process.execPath,
            args: [mcpScriptPath],
            enabled: true,
          },
        },
      }),
      "utf8",
    );

    const mockSseServer = Bun.serve({
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as {
          messages?: Array<{ role?: string }>;
        };
        const hasToolReply = (body.messages ?? []).some((entry) => entry.role === "tool");
        const ssePayload = hasToolReply
          ? [
              `data: ${JSON.stringify({ choices: [{ delta: { content: "Recorded your answers." } }] })}`,
              "",
              "data: [DONE]",
              "",
            ].join("\n")
          : [
              `data: ${JSON.stringify({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: "call-ask-acceptance",
                          function: {
                            name: "ask_user",
                            arguments: JSON.stringify({
                              questions: [
                                {
                                  id: "q-env",
                                  question: "Which environment?",
                                  options: ["Staging", "Production"],
                                  allowFreeText: false,
                                },
                                {
                                  id: "q-mode",
                                  question: "Enable dry run?",
                                  options: ["Yes", "No"],
                                  allowFreeText: false,
                                },
                              ],
                            }),
                          },
                        },
                      ],
                    },
                  },
                ],
              })}`,
              "",
              "data: [DONE]",
              "",
            ].join("\n");
        return new Response(ssePayload, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      },
    });

    writeFileSync(
      join(providerDirectory, "ask-local.toml"),
      [
        'id = "ask-local"',
        'label = "Ask Local"',
        'driver = "native-llm"',
        `baseUrl = "http://127.0.0.1:${mockSseServer.port}/v1"`,
        'apiFormat = "openai"',
        'defaultModel = "qwen3-0.6b"',
        "",
      ].join("\n"),
      "utf8",
    );
    writeFileSync(
      join(providerDirectory, "widget-acp.toml"),
      [
        'id = "widget-acp"',
        'label = "Widget ACP"',
        'driver = "acp"',
        'command = ["mock-widget-acp"]',
        'defaultModel = "claude-sonnet-5-6"',
        "",
      ].join("\n"),
      "utf8",
    );

    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory: tempRoot,
      databasePath: ":memory:",
      providerDirectories: [providerDirectory],
      mcpCanonicalPath,
      guardBinaryPath: join(tempRoot, "missing-guard"),
      quotaCollector: async () => [],
    });

    const widgetDriver: RuntimeDriver = {
      kind: "acp",
      async createInstance(profile) {
        return {
          profile,
          vendorSessionId: "widget-acceptance-session",
          async startTurn(input, onEvent) {
            const turnId = "turn-widget-acceptance";
            const now = () => new Date().toISOString();
            onEvent({
              type: "turn_started",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId,
              profileId: profile.id,
              model: "claude-sonnet-5-6",
              timestamp: now(),
            });
            onEvent({
              type: "tool_finished",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId,
              callId: "call-tier1",
              status: "ok",
              summary: "show_native_widget checklist_card",
              widget: {
                widgetId: "widget-checklist-1",
                tier: 1,
                title: "Verification",
                primitive: {
                  kind: "checklist_card",
                  title: "Verification",
                  items: [{ id: "step-1", label: "Check schema", checked: true }],
                  interactive: true,
                },
              },
              timestamp: now(),
            });
            onEvent({
              type: "tool_finished",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId,
              callId: "call-tier3",
              status: "ok",
              summary: "show_widget html",
              widget: {
                widgetId: "widget-html-1",
                tier: 3,
                title: "Custom View",
                kind: "html",
                html: "<section>Ready</section>",
              },
              timestamp: now(),
            });
            onEvent({
              type: "text_delta",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId,
              delta: "Widgets emitted.",
              timestamp: now(),
            });
            onEvent({
              type: "turn_completed",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId,
              status: "completed",
              timestamp: now(),
            });
          },
          async resolveApproval() {},
          async cancel() {},
          async dispose() {},
        };
      },
    };
    daemon.driverRegistry.register(widgetDriver);

    try {
      const authResponse = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: { Authorization: `Bearer ${daemon.token}`, Origin: daemon.url },
      });
      expect(authResponse.status).toBe(200);
      const cookie = (authResponse.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const headers = { "Content-Type": "application/json", Cookie: cookie };

      const ticketJson = (await (
        await fetch(`${daemon.url}/api/auth/ws-ticket`, {
          method: "POST",
          headers: { Cookie: cookie, Origin: daemon.url },
        })
      ).json()) as { ticket: string };

      const socketEvents: Array<Record<string, unknown>> = [];
      const socket = new WebSocket(
        `${daemon.url.replace("http://", "ws://")}/ws?ticket=${ticketJson.ticket}`,
      );
      await new Promise<void>((resolveOpen) => {
        socket.onopen = () => resolveOpen();
      });
      socket.onmessage = (messageEvent) => {
        const parsed = JSON.parse(String(messageEvent.data)) as Record<string, unknown>;
        if (parsed["type"] === "event_batch" && Array.isArray(parsed["events"])) {
          for (const entry of parsed["events"]) {
            socketEvents.push(entry as Record<string, unknown>);
          }
        } else {
          socketEvents.push(parsed);
        }
      };

      const threadResponse = await fetch(`${daemon.url}/api/threads`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          title: "Widget Acceptance Thread",
          workingDirectory: workDirectory,
        }),
      });
      expect(threadResponse.status).toBe(201);
      const { thread } = (await threadResponse.json()) as {
        thread: { id: string; activeBranchId: string };
      };

      // 1. tool_finished.widget persists chat_widget system_note & broadcasts node_appended.
      const widgetTurnResponse = await fetch(`${daemon.url}/api/threads/${thread.id}/turns?wait=true`, {
        method: "POST",
        headers,
        body: JSON.stringify({ profileId: "widget-acp", prompt: "Emit widgets" }),
      });
      expect(widgetTurnResponse.status).toBe(200);
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 40));

      const nodesAfterWidgets = (await (
        await fetch(`${daemon.url}/api/threads/${thread.id}/nodes`, {
          headers: { Cookie: cookie },
        })
      ).json()) as {
        nodes: Array<{ kind: string; payload: Record<string, unknown> }>;
      };
      const chatWidgetNodes = nodesAfterWidgets.nodes.filter(
        (node) => node.kind === "system_note" && node.payload["subtype"] === "chat_widget",
      );
      expect(chatWidgetNodes).toHaveLength(2);
      expect(
        chatWidgetNodes.map((node) => (node.payload["widget"] as { widgetId?: string })?.widgetId),
      ).toEqual(["widget-checklist-1", "widget-html-1"]);

      const broadcastedWidgetIds = socketEvents
        .filter(
          (event) =>
            event["type"] === "node_appended" &&
            (event["node"] as { payload?: { subtype?: string } })?.payload?.subtype ===
              "chat_widget",
        )
        .map(
          (event) =>
            (event["node"] as { payload?: { widget?: { widgetId?: string } } })?.payload?.widget
              ?.widgetId,
        );
      expect(broadcastedWidgetIds).toContain("widget-checklist-1");
      expect(broadcastedWidgetIds).toContain("widget-html-1");

      // 2. GET /api/mcp/ui-resource rejects non-ui:// schemes and reads text + blob ui:// resources.
      for (const invalidUri of ["https://example.com/bad", "file:///tmp/bad", ""]) {
        const badUriResponse = await fetch(
          `${daemon.url}/api/mcp/ui-resource?server=ui-mcp&uri=${encodeURIComponent(invalidUri)}`,
          { headers: { Cookie: cookie } },
        );
        expect(badUriResponse.status).toBe(400);
      }

      const textResourceResponse = await fetch(
        `${daemon.url}/api/mcp/ui-resource?server=ui-mcp&uri=${encodeURIComponent("ui://panel/text")}`,
        { headers: { Cookie: cookie } },
      );
      expect(textResourceResponse.status).toBe(200);
      const textResourceJson = (await textResourceResponse.json()) as {
        uri: string;
        mimeType: string;
        html: string;
        cspMeta?: { connectDomains?: string[]; resourceDomains?: string[] };
      };
      expect(textResourceJson.uri).toBe("ui://panel/text");
      expect(textResourceJson.mimeType).toBe("text/html;profile=mcp-app");
      expect(textResourceJson.html).toBe("<main>Text MCP App</main>");
      expect(textResourceJson.cspMeta).toEqual({
        connectDomains: ["https://api.example.com"],
        resourceDomains: ["https://cdn.example.com"],
      });

      const blobResourceResponse = await fetch(
        `${daemon.url}/api/mcp/ui-resource?server=ui-mcp&uri=${encodeURIComponent("ui://panel/blob")}`,
        { headers: { Cookie: cookie } },
      );
      expect(blobResourceResponse.status).toBe(200);
      const blobResourceJson = (await blobResourceResponse.json()) as {
        uri: string;
        mimeType: string;
        html: string;
      };
      expect(blobResourceJson.uri).toBe("ui://panel/blob");
      expect(blobResourceJson.mimeType).toBe("image/svg+xml");
      expect(blobResourceJson.html).toBe('<svg viewBox="0 0 24 24"></svg>');

      // 3. POST /api/threads/:id/questions/:questionId/answer persists asking_submission & broadcasts node_appended.
      const askTurnPromise = fetch(`${daemon.url}/api/threads/${thread.id}/turns?wait=true`, {
        method: "POST",
        headers,
        body: JSON.stringify({ profileId: "ask-local", prompt: "Ask questions" }),
      });

      const pendingQuestion = await new Promise<{
        questionId: string;
        questions: Array<{ id: string; allowFreeText: boolean }>;
      }>((resolveQuestion, rejectQuestion) => {
        const timeoutHandle = setTimeout(
          () => rejectQuestion(new Error("Timed out waiting for user_question_requested")),
          5_000,
        );
        const pollInterval = setInterval(() => {
          const event = socketEvents.find(
            (entry) => entry["type"] === "user_question_requested",
          );
          if (event && event["request"] && typeof event["request"] === "object") {
            clearTimeout(timeoutHandle);
            clearInterval(pollInterval);
            resolveQuestion(
              event["request"] as {
                questionId: string;
                questions: Array<{ id: string; allowFreeText: boolean }>;
              },
            );
          }
        }, 20);
      });

      expect(pendingQuestion.questions).toHaveLength(2);
      expect(pendingQuestion.questions[0]?.allowFreeText).toBe(true);
      expect(pendingQuestion.questions[1]?.allowFreeText).toBe(true);

      const answerResponse = await fetch(
        `${daemon.url}/api/threads/${thread.id}/questions/${encodeURIComponent(pendingQuestion.questionId)}/answer`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ answer: "1) Staging\n2) Yes" }),
        },
      );
      expect(answerResponse.status).toBe(200);

      const completedAskTurn = await askTurnPromise;
      expect(completedAskTurn.status).toBe(200);
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 40));

      const nodesAfterAnswer = (await (
        await fetch(`${daemon.url}/api/threads/${thread.id}/nodes`, {
          headers: { Cookie: cookie },
        })
      ).json()) as {
        nodes: Array<{ kind: string; payload: Record<string, unknown> }>;
      };
      const submissionNote = nodesAfterAnswer.nodes.find(
        (node) =>
          node.kind === "system_note" &&
          node.payload["subtype"] === "asking_submission" &&
          node.payload["questionId"] === pendingQuestion.questionId,
      );
      expect(submissionNote).toBeDefined();
      expect(submissionNote?.payload["status"]).toBe("submitted");
      expect(submissionNote?.payload["answer"]).toBe("1) Staging\n2) Yes");
      expect(
        socketEvents.some(
          (event) =>
            event["type"] === "node_appended" &&
            (event["node"] as { payload?: { subtype?: string; questionId?: string } })?.payload
              ?.subtype === "asking_submission" &&
            (event["node"] as { payload?: { questionId?: string } })?.payload?.questionId ===
              pendingQuestion.questionId,
        ),
      ).toBe(true);

      socket.close();
    } finally {
      mockSseServer.stop(true);
      await daemon.close();
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
