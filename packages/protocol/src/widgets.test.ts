import { describe, expect, test } from "bun:test";
import {
  AskQuestionItemSchema,
  AskUserInputSchema,
  ChatWidgetPayloadSchema,
  classifyModelTier,
  isFrontierWidgetCapable,
  ShowNativeWidgetInputSchema,
  ShowWidgetInputSchema,
  ThreadEventSchema,
  Tier1PrimitiveSchema,
  Tier3ChatWidgetPayloadSchema,
  WIDGET_MAX_QUESTIONS,
} from "./index";

describe("@batten/protocol widgets and model gating", () => {
  test("coerces allowFreeText to true and caps ask_user questions at 4", () => {
    expect(WIDGET_MAX_QUESTIONS).toBe(4);

    const singleParsed = AskQuestionItemSchema.parse({
      question: "Pick a database",
      options: ["SQLite", "Postgres"],
      allowFreeText: false,
    });
    expect(singleParsed.allowFreeText).toBe(true);

    const batchParsed = AskUserInputSchema.parse({
      questions: [
        { id: "q1", question: "Question 1", options: ["A"], allowFreeText: false },
        { id: "q2", question: "Question 2", options: ["B"], multiSelect: true },
        { id: "q3", question: "Question 3" },
        { id: "q4", question: "Question 4", allowFreeText: false },
      ],
    });
    expect("questions" in batchParsed && Array.isArray(batchParsed.questions) && batchParsed.questions).toHaveLength(4);
    if ("questions" in batchParsed && Array.isArray(batchParsed.questions)) {
      expect(batchParsed.questions.every((item) => item.allowFreeText === true)).toBe(true);
    }

    const legacyParsed = AskUserInputSchema.parse({
      question: "Legacy question",
      allowFreeText: false,
    });
    expect("question" in legacyParsed && legacyParsed.allowFreeText).toBe(true);

    const emptyBatch = AskUserInputSchema.safeParse({ questions: [] });
    expect(emptyBatch.success).toBe(false);

    expect(AskUserInputSchema.safeParse({ question: "   " }).success).toBe(false);
    expect(
      AskUserInputSchema.safeParse({ questions: [{ question: "\t\n " }] }).success,
    ).toBe(false);

    const overCapBatch = AskUserInputSchema.safeParse({
      questions: [
        { question: "1" },
        { question: "2" },
        { question: "3" },
        { question: "4" },
        { question: "5" },
      ],
    });
    expect(overCapBatch.success).toBe(false);
  });

  test("validates all 5 Tier 1 primitives, ShowNativeWidgetInputSchema, and ShowWidgetInputSchema", () => {
    const primitives: Array<{
      kind: "kpi_strip" | "comparison_table" | "decision_matrix" | "bar_line_chart" | "checklist_card";
      [key: string]: unknown;
    }> = [
      {
        kind: "kpi_strip",
        title: "Build Health",
        items: [{ label: "Tests", value: 142, delta: "+4", tone: "ok", icon: "check" }],
      },
      {
        kind: "comparison_table",
        title: "Runtimes",
        columns: ["Name", "Latency", "Memory"],
        rows: [
          ["Bun", 12, "40 MB"],
          ["Node", 28, "72 MB"],
        ],
        highlightColumn: 0,
      },
      {
        kind: "decision_matrix",
        title: "Storage Choice",
        options: ["SQLite", "DuckDB"],
        criteria: [{ name: "Embedded", weight: 2, scores: [5, 4] }],
        recommendedOptionIndex: 0,
      },
      {
        kind: "bar_line_chart",
        title: "Throughput",
        chartType: "line",
        labels: ["Mon", "Tue"],
        series: [{ name: "Requests", values: [120, 185] }],
        unit: "req/s",
      },
      {
        kind: "checklist_card",
        title: "Release Gate",
        items: [{ id: "c1", label: "Run bun test", checked: true, detail: "Passed" }],
      },
    ];

    for (const sample of primitives) {
      expect(Tier1PrimitiveSchema.parse(sample).kind).toBe(sample.kind);
      expect(
        ShowNativeWidgetInputSchema.parse({
          ...sample,
          summary: "Short note",
          actions: [{ id: "act-1", label: "Retry", prompt: "Retry checks" }],
        }).kind,
      ).toBe(sample.kind);
    }

    expect(
      ShowNativeWidgetInputSchema.safeParse({
        kind: "kpi_strip",
        items: [{ label: "A", value: 1 }],
        actions: [
          { id: "1", label: "One" },
          { id: "2", label: "Two" },
          { id: "3", label: "Three" },
        ],
      }).success,
    ).toBe(false);

    expect(
      ShowWidgetInputSchema.parse({
        title: "Custom Plot",
        kind: "html",
        html: "<div>Plot</div>",
      }).kind,
    ).toBe("html");

    expect(
      ShowWidgetInputSchema.safeParse({
        title: "Missing HTML",
        kind: "svg",
      }).success,
    ).toBe(false);

    expect(
      ShowWidgetInputSchema.safeParse({
        title: "Bad MCP Scheme",
        kind: "mcp_app",
        resourceUri: "https://example.com/app",
        serverName: "demo",
      }).success,
    ).toBe(false);

    expect(
      ShowWidgetInputSchema.parse({
        title: "MCP App",
        kind: "mcp_app",
        resourceUri: "ui://demo/dashboard",
        serverName: "demo",
      }).resourceUri,
    ).toBe("ui://demo/dashboard");

    expect(
      ShowWidgetInputSchema.safeParse({
        title: "MCP App with raw HTML",
        kind: "mcp_app",
        resourceUri: "ui://demo/dashboard",
        serverName: "demo",
        html: "<div>Raw</div>",
      }).success,
    ).toBe(false);
  });

  test("validates ChatWidgetPayloadSchema and ThreadEventSchema tool_finished widget attachment", () => {
    const tier1Payload = ChatWidgetPayloadSchema.parse({
      widgetId: "widget-1",
      tier: 1,
      title: "Metrics",
      primitive: {
        kind: "kpi_strip",
        items: [{ label: "Pass Rate", value: "100%" }],
      },
    });
    expect(tier1Payload.tier).toBe(1);

    const tier3Payload = ChatWidgetPayloadSchema.parse({
      widgetId: "widget-2",
      tier: 3,
      title: "Dashboard",
      kind: "mcp_app",
      resourceUri: "ui://analytics/view",
      serverName: "analytics",
    });
    expect(tier3Payload.tier).toBe(3);

    expect(
      Tier3ChatWidgetPayloadSchema.safeParse({
        widgetId: "w-bad-html",
        tier: 3,
        title: "Empty HTML",
        kind: "html",
      }).success,
    ).toBe(false);
    expect(
      ChatWidgetPayloadSchema.safeParse({
        widgetId: "w-bad-svg",
        tier: 3,
        title: "Whitespace SVG",
        kind: "svg",
        html: "   ",
      }).success,
    ).toBe(false);
    expect(
      ChatWidgetPayloadSchema.safeParse({
        widgetId: "w-bad-mcp-html",
        tier: 3,
        title: "MCP with HTML",
        kind: "mcp_app",
        html: "<p>nope</p>",
        resourceUri: "ui://app/main",
        serverName: "app",
      }).success,
    ).toBe(false);
    expect(
      Tier3ChatWidgetPayloadSchema.safeParse({
        widgetId: "w-bad-mcp-uri",
        tier: 3,
        title: "MCP bad URI",
        kind: "mcp_app",
        resourceUri: "https://evil.example/app",
        serverName: "app",
      }).success,
    ).toBe(false);
    expect(
      ChatWidgetPayloadSchema.safeParse({
        widgetId: "w-bad-mcp-server",
        tier: 3,
        title: "MCP missing server",
        kind: "mcp_app",
        resourceUri: "ui://app/main",
      }).success,
    ).toBe(false);
    expect(
      Tier3ChatWidgetPayloadSchema.safeParse({
        widgetId: "w-good-html",
        tier: 3,
        title: "Valid HTML",
        kind: "html",
        html: "<div>ok</div>",
      }).success,
    ).toBe(true);

    for (const badUri of [
      "ui://",
      "ui://app/../../etc/passwd",
      "ui://app/%2e%2e/secret",
      "ui://app/%252e%252e/secret",
      "ui://app/view%0aEvil",
      "ui://app/view%00",
      "ui://user:pass@app/view",
      "ui://app/view\nheader",
    ]) {
      expect(
        ShowWidgetInputSchema.safeParse({
          title: "Bad MCP URI",
          kind: "mcp_app",
          resourceUri: badUri,
          serverName: "analytics",
        }).success,
      ).toBe(false);
      expect(
        Tier3ChatWidgetPayloadSchema.safeParse({
          widgetId: "w-bad-uri",
          tier: 3,
          title: "Bad MCP URI",
          kind: "mcp_app",
          resourceUri: badUri,
          serverName: "analytics",
        }).success,
      ).toBe(false);
    }
    for (const badServer of ["../evil", "bad server", "a/b"]) {
      expect(
        ChatWidgetPayloadSchema.safeParse({
          widgetId: "w-bad-server",
          tier: 3,
          title: "Bad Server",
          kind: "mcp_app",
          resourceUri: "ui://analytics/view",
          serverName: badServer,
        }).success,
      ).toBe(false);
    }
    expect(
      Tier3ChatWidgetPayloadSchema.safeParse({
        widgetId: "w-good-server",
        tier: 3,
        title: "Valid Server",
        kind: "mcp_app",
        resourceUri: "ui://analytics/view",
        serverName: "workspace-fast",
      }).success,
    ).toBe(true);

    const event = ThreadEventSchema.parse({
      threadId: "t1",
      branchId: "main",
      timestamp: new Date().toISOString(),
      type: "tool_finished",
      turnId: "turn-1",
      callId: "call-1",
      status: "ok",
      summary: "show_native_widget",
      widget: tier1Payload,
    });
    expect(event.type).toBe("tool_finished");
    if (event.type === "tool_finished") {
      expect(event.widget?.widgetId).toBe("widget-1");
    }
  });

  test("classifies frontier vs small/local models accurately without requiring full capabilities", () => {
    expect(
      classifyModelTier(
        {
          id: "local-ollama",
          label: "Ollama (Local OpenAI-compatible)",
          driver: "native-llm",
          baseUrl: "http://127.0.0.1:11434/v1",
        },
        "qwen3-coder:latest",
      ),
    ).toBe("small_or_local");

    expect(
      classifyModelTier(
        {
          id: "lan-server",
          label: "LAN Endpoint",
          driver: "native-llm",
          baseUrl: "http://192.168.1.40:8080/v1",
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
        "custom-model",
      ),
    ).toBe("small_or_local");

    expect(
      isFrontierWidgetCapable(
        {
          id: "agy-main",
          label: "Antigravity (ACP)",
          driver: "acp",
          baseUrl: undefined,
        },
        "gemini-4-hydrogen",
      ),
    ).toBe(false);

    expect(
      isFrontierWidgetCapable(
        {
          id: "agy-main",
          label: "Antigravity (ACP)",
          driver: "acp",
          baseUrl: undefined,
        },
        "gemini-helium",
      ),
    ).toBe(true);

    expect(
      isFrontierWidgetCapable(
        {
          id: "anthropic-api",
          label: "Anthropic Claude API",
          driver: "native-llm",
          baseUrl: "https://api.anthropic.com/v1",
        },
        "claude-sonnet-5-6",
      ),
    ).toBe(true);

    expect(
      isFrontierWidgetCapable(
        {
          id: "openai-api",
          label: "OpenAI API",
          driver: "native-llm",
          baseUrl: "https://api.openai.com/v1",
        },
        "gpt-4o-mini",
      ),
    ).toBe(false);

    expect(
      isFrontierWidgetCapable(
        {
          id: "openmath-os",
          label: "Open Math OS",
          driver: "native-llm",
          baseUrl: "https://os.openmathmodel.org/v1",
        },
        "deepseek/deepseek-v4.1-flash",
      ),
    ).toBe(true);

    expect(
      isFrontierWidgetCapable(
        {
          id: "remote-vllm-edge",
          label: "Custom Remote",
          driver: "native-llm",
          baseUrl: "https://gpu.example.com/v1",
        },
        "qwen3-8b",
      ),
    ).toBe(false);

    expect(
      isFrontierWidgetCapable(
        {
          id: "remote-deepseek",
          label: "Custom Remote",
          driver: "native-llm",
          baseUrl: "https://gpu.example.com/v1",
        },
        "deepseek-r1:latest",
      ),
    ).toBe(true);

    expect(
      isFrontierWidgetCapable(
        {
          id: "custom-proxy",
          label: "Custom Proxy",
          driver: "native-llm",
          baseUrl: "https://proxy.example.com/v1",
        },
        "ollama/deepseek-r1:latest",
      ),
    ).toBe(false);

    expect(
      isFrontierWidgetCapable(
        {
          id: "custom-proxy",
          label: "Custom Proxy",
          driver: "native-llm",
          baseUrl: "https://proxy.example.com/v1",
        },
        "qwen2.5-14b_instruct",
      ),
    ).toBe(false);

    expect(
      isFrontierWidgetCapable(
        {
          id: "bind-zero",
          label: "Local Bind",
          driver: "native-llm",
          baseUrl: "http://0.0.0.0:11434/v1",
        },
        "gpt-6.3-astra",
      ),
    ).toBe(false);

    expect(
      classifyModelTier(
        {
          id: "cloud-path-trick",
          label: "Cloud API",
          driver: "native-llm",
          baseUrl: "https://api.example.com/127.0.0.1/v1",
        },
        "gpt-6.3-astra",
      ),
    ).toBe("frontier");
    expect(
      classifyModelTier(
        {
          id: "schemeless-local",
          label: "Local Endpoint",
          driver: "native-llm",
          baseUrl: "localhost:11434",
        },
        "gpt-6.3-astra",
      ),
    ).toBe("small_or_local");
    expect(
      classifyModelTier(
        {
          id: "ipv6-local",
          label: "IPv6 Local",
          driver: "native-llm",
          baseUrl: "http://[::1]:11434/v1",
        },
        "gpt-6.3-astra",
      ),
    ).toBe("small_or_local");
    expect(
      classifyModelTier(
        {
          id: "multi-ns-latest",
          label: "OpenRouter",
          driver: "native-llm",
          baseUrl: "https://openrouter.ai/api/v1",
        },
        "openrouter/deepseek/deepseek-r1:latest",
      ),
    ).toBe("frontier");
    expect(
      classifyModelTier(
        {
          id: "multi-ns-small",
          label: "OpenRouter",
          driver: "native-llm",
          baseUrl: "https://openrouter.ai/api/v1",
        },
        "openrouter/foo/qwen3:latest",
      ),
    ).toBe("small_or_local");
    expect(
      classifyModelTier(
        {
          id: "numeric-prefix-public",
          label: "Public API",
          driver: "native-llm",
          baseUrl: "https://127.example.com/v1",
        },
        "gpt-6.3-astra",
      ),
    ).toBe("frontier");
    expect(
      classifyModelTier(
        {
          id: "ipv4-mapped-local",
          label: "Mapped Local",
          driver: "native-llm",
          baseUrl: "http://[::ffff:127.0.0.1]:11434/v1",
        },
        "gpt-6.3-astra",
      ),
    ).toBe("small_or_local");
    expect(
      classifyModelTier(
        {
          id: "ipv6-unspecified",
          label: "Unspecified Local",
          driver: "native-llm",
          baseUrl: "http://[::]:11434/v1",
        },
        "gpt-6.3-astra",
      ),
    ).toBe("small_or_local");
    expect(
      classifyModelTier(
        {
          id: "sub-localhost-dot",
          label: "Subdomain Local",
          driver: "native-llm",
          baseUrl: "http://sub.localhost.:11434/v1",
        },
        "gpt-6.3-astra",
      ),
    ).toBe("small_or_local");
  });
});
