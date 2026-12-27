import { describe, expect, test } from "bun:test";
import {
  ChatWidgetPayloadSchema,
  Tier1PrimitiveSchema,
  WIDGET_MAX_QUESTIONS,
} from "@batten/protocol";
import {
  formatQuestionBatchAnswer,
  parseAssistantQuestion,
  parseAssistantQuestionBatch,
} from "./question-parser";
import type { ChatWidgetPayload, SessionNode, SubmittedQuestionRecord } from "./types";
import {
  INLINE_WIDGET_MAX_HEIGHT_PX,
  WIDGET_MAX_PRIMARY_CTAS,
  capWidgetCtas,
  dedupeWidgetProse,
  evaluateWidgetEscalation,
} from "./widget-escalation";
import {
  buildWidgetCsp,
  mapWidgetIconName,
  resolveHostThemeColors,
  sanitizeWidgetHtmlAndCss,
  stripScriptCitations,
} from "./widget-sanitizer";
import {
  buildConciseSummaryChipText,
  buildWidgetScopeKey,
  extractStaticEscalatedWidgets,
  loadPersistedSubmittedQuestions,
  loadPersistedWidgetEscalations,
  markWidgetEscalatedOnce,
  normalizeAskQuestionItems,
  normalizePendingNativeQuestion,
  persistSubmittedQuestion,
  persistWidgetEscalation,
  reconstructSubmittedQuestionsFromNodes,
} from "./widget-state";

function createMemoryStorage(): Storage {
  const storeMap = new Map<string, string>();
  return {
    get length() {
      return storeMap.size;
    },
    clear() {
      storeMap.clear();
    },
    getItem(key: string) {
      return storeMap.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(storeMap.keys())[index] ?? null;
    },
    removeItem(key: string) {
      storeMap.delete(key);
    },
    setItem(key: string, value: string) {
      storeMap.set(key, value);
    },
  };
}

describe("Tier 1 primitive schemas and ragged-data contracts", () => {
  test("validates all 5 Tier 1 primitives including ragged row and score inputs", () => {
    const kpiStrip = Tier1PrimitiveSchema.parse({
      kind: "kpi_strip",
      title: "Build Metrics",
      items: [
        { label: "Pass Rate", value: "99.4%", delta: "+0.6%", tone: "ok", icon: "check-circle" },
        { label: "P95 Latency", value: 42, delta: "-8ms", tone: "info", icon: "gauge" },
      ],
    });
    expect(kpiStrip.kind).toBe("kpi_strip");

    const comparisonTable = Tier1PrimitiveSchema.parse({
      kind: "comparison_table",
      title: "Runtime Comparison",
      columns: ["Runtime", "Cold Start", "Memory"],
      rows: [
        ["Bun", "12ms"],
        ["Node", "48ms", "64MB", "Extra ignored cell"],
      ],
      highlightColumn: 0,
    });
    expect(comparisonTable.kind).toBe("comparison_table");
    if (comparisonTable.kind === "comparison_table") {
      expect(comparisonTable.columns).toHaveLength(3);
      expect(comparisonTable.rows[0]).toHaveLength(2);
      expect(comparisonTable.rows[1]).toHaveLength(4);
    }

    const decisionMatrix = Tier1PrimitiveSchema.parse({
      kind: "decision_matrix",
      title: "Storage Choice",
      options: ["SQLite", "Postgres", "DuckDB"],
      criteria: [
        { name: "Local speed", weight: 2, scores: [10, 7] },
        { name: "Analytics", weight: 1, scores: [6, 7, 10, 99] },
      ],
      recommendedOptionIndex: 0,
    });
    expect(decisionMatrix.kind).toBe("decision_matrix");

    const barLineChart = Tier1PrimitiveSchema.parse({
      kind: "bar_line_chart",
      title: "Throughput",
      chartType: "bar",
      labels: ["T1", "T2", "T3", "T4"],
      series: [
        { name: "Baseline", values: [10, 14] },
        { name: "Optimized", values: [12, 18, 24, 30, 99], kind: "line" },
      ],
      unit: "tok/s",
    });
    expect(barLineChart.kind).toBe("bar_line_chart");

    const checklistCard = Tier1PrimitiveSchema.parse({
      kind: "checklist_card",
      title: "Release Gate",
      items: [
        { id: "tsc", label: "Typecheck passes", checked: true, icon: "check" },
        { id: "build", label: "Bundle builds", checked: false, detail: "Run vite build" },
      ],
      interactive: true,
    });
    expect(checklistCard.kind).toBe("checklist_card");
  });

  test("validates Tier 1 and Tier 3 ChatWidgetPayload envelopes", () => {
    const tier1Payload = ChatWidgetPayloadSchema.parse({
      widgetId: "w-t1-1",
      tier: 1,
      title: "Checklist",
      icon: "todo",
      primitive: {
        kind: "checklist_card",
        items: [{ id: "step-1", label: "Verify schema", checked: false }],
      },
      actions: [
        { id: "run", label: "Run verify", variant: "primary" },
        { id: "inspect", label: "Details", variant: "secondary" },
      ],
    });
    expect(tier1Payload.tier).toBe(1);

    const tier3Payload = ChatWidgetPayloadSchema.parse({
      widgetId: "w-t3-1",
      tier: 3,
      title: "MCP Interactive App",
      kind: "mcp_app",
      serverName: "metrics",
      resourceUri: "ui://metrics/dashboard",
      initialData: { window: "7d" },
      allowedConnectOrigins: ["https://api.example.com"],
    });
    expect(tier3Payload.tier).toBe(3);
  });
});

describe("AskingPanel state transitions and multi-question batching", () => {
  test("caps multi-question prompts at 4 and forces allowFreeText=true", () => {
    const normalized = normalizeAskQuestionItems([
      { id: "q1", question: "Question 1?", options: ["(Recommended) Alpha", "Beta"], multiSelect: false },
      { id: "q2", question: "Question 2?", options: ["One", "Two"], multiSelect: true },
      { id: "q3", question: "Question 3?", options: ["Fast", "Safe"], multiSelect: false },
      { id: "q4", question: "Question 4?", options: ["Yes", "No"], multiSelect: false },
      { id: "q5", question: "Question 5?", options: ["Ignored"], multiSelect: false },
    ]);

    expect(normalized).toHaveLength(WIDGET_MAX_QUESTIONS);
    expect(normalized.every((item) => item.allowFreeText === true)).toBe(true);
    expect(normalized[0]?.options[0]?.recommended).toBe(true);
    expect(normalized[0]?.options[0]?.label).toBe("Alpha");

    const nativeNormalized = normalizePendingNativeQuestion({
      questionId: "native-1",
      threadId: "thread-a",
      branchId: "main",
      question: "Pick mode?",
      options: ["Auto", "Manual"],
      allowFreeText: false,
      multiSelect: false,
    });
    expect(nativeNormalized).toHaveLength(1);
    expect(nativeNormalized[0]?.allowFreeText).toBe(true);

    const recNormalized = normalizeAskQuestionItems([
      {
        id: "q-rec",
        question: "Which project?",
        options: [
          "Local Photo Librarian (khuyên dùng)",
          "(đề xuất) Mini compiler",
          "Dashboard (Recommended)",
          "Plain option",
        ],
        multiSelect: false,
      },
    ]);
    expect(recNormalized[0]?.options.map((option) => ({ label: option.label, recommended: option.recommended }))).toEqual([
      { label: "Local Photo Librarian", recommended: true },
      { label: "Mini compiler", recommended: true },
      { label: "Dashboard", recommended: true },
      { label: "Plain option", recommended: false },
    ]);
  });

  test("formats batch answers and persists locked 1-line summary chip state per scope", () => {
    const markdown = [
      "1. Which target runtime?",
      "A) (Recommended) Bun",
      "B) Node",
      "",
      "2. Which deploy target?",
      "1. Local",
      "2. Cloud",
    ].join("\n");

    const batch = parseAssistantQuestionBatch("msg-1", markdown);
    expect(batch).toHaveLength(2);
    const parentPrompt = parseAssistantQuestion("msg-1", markdown);
    expect(parentPrompt?.questions).toHaveLength(2);

    const formatted = formatQuestionBatchAnswer(batch, {
      [batch[0]!.id]: {
        selectedIndices: [1],
        notesByIndex: { 1: "fast tests" },
        otherSelected: false,
        otherText: "",
      },
      [batch[1]!.id]: {
        selectedIndices: [],
        notesByIndex: {},
        otherSelected: true,
        otherText: "Edge container",
      },
    });
    expect(formatted).toContain("Selected option 1: Bun");
    expect(formatted).toContain("Edge container");

    const chipText = buildConciseSummaryChipText(formatted, "submitted");
    expect(chipText.startsWith("Answered: ")).toBe(true);
    expect(chipText.length).toBeLessThanOrEqual(82);

    const storage = createMemoryStorage();
    const scopeMain = buildWidgetScopeKey("thread-1", "main");
    const scopeFork = buildWidgetScopeKey("thread-1", "fork");

    const record: SubmittedQuestionRecord = {
      id: "msg-1",
      threadId: "thread-1",
      branchId: "main",
      questions: normalizeAskQuestionItems(
        batch.map((item) => ({
          id: item.id,
          question: item.question,
          options: item.options.map((option) => option.label),
          multiSelect: item.multiSelect,
        })),
      ),
      selections: {
        [batch[0]!.id]: {
          selectedIndices: [1],
          notesByIndex: { 1: "fast tests" },
          otherSelected: false,
          otherText: "",
        },
        [batch[1]!.id]: {
          selectedIndices: [],
          notesByIndex: {},
          otherSelected: true,
          otherText: "Edge container",
        },
      },
      formattedAnswer: formatted,
      summaryChipText: chipText,
      status: "submitted",
      submittedAt: "2026-12-25T20:00:00.000Z",
    };

    persistSubmittedQuestion(scopeMain, record, storage);
    expect(loadPersistedSubmittedQuestions(scopeMain, storage)["msg-1"]?.status).toBe("submitted");
    expect(loadPersistedSubmittedQuestions(scopeFork, storage)).toEqual({});

    const noteNodes: SessionNode[] = [
      {
        id: "sys-ask-1",
        threadId: "thread-1",
        branchId: "main",
        parentId: null,
        kind: "system_note",
        profileId: null,
        model: null,
        createdAt: "2026-12-25T20:01:00.000Z",
        searchText: "Skipped",
        payload: {
          subtype: "asking_submission",
          questionId: "q-skip-1",
          questions: [{ id: "q1", question: "Continue?", options: ["Yes", "No"], multiSelect: false }],
          answer: "",
          status: "skipped",
        },
      },
    ];
    const reconstructed = reconstructSubmittedQuestionsFromNodes(noteNodes, "thread-1", "main");
    expect(reconstructed["q-skip-1"]?.status).toBe("skipped");
    expect(reconstructed["q-skip-1"]?.summaryChipText).toBe("Skipped");
  });
});

describe("Inline budget, chiclet escalation, and SEP-1865 sanitization helpers", () => {
  test("enforces <= 450px inline budget, <= 2 primary CTAs, prose dedupe, and chiclet state", () => {
    expect(INLINE_WIDGET_MAX_HEIGHT_PX).toBe(450);
    expect(WIDGET_MAX_PRIMARY_CTAS).toBe(2);

    const capped = capWidgetCtas([
      { id: "a", label: "Apply", variant: "primary" },
      { id: "b", label: "Test", variant: "primary" },
      { id: "c", label: "Ignored", variant: "primary" },
      { id: "d", label: "More", variant: "secondary" },
    ]);
    expect(capped.map((item) => item.id)).toEqual(["a", "b", "d"]);

    expect(
      dedupeWidgetProse("Summary", "All checks passed.", "Done.\nAll checks passed."),
    ).toBeNull();
    expect(
      dedupeWidgetProse("Summary", "2 new metrics added.", "Done."),
    ).toBe("2 new metrics added.");

    const compactWidget: ChatWidgetPayload = {
      widgetId: "w-inline",
      tier: 1,
      title: "Compact KPI",
      primitive: {
        kind: "kpi_strip",
        items: [{ label: "Speed", value: "100ms" }],
      },
    };
    expect(evaluateWidgetEscalation({ widget: compactWidget, measuredHeight: 450 }).escalated).toBe(
      false,
    );
    const tallDecision = evaluateWidgetEscalation({ widget: compactWidget, measuredHeight: 451 });
    expect(tallDecision.escalated).toBe(true);
    expect(tallDecision.primaryReason).toBe("height_exceeded");
    expect(tallDecision.reasonLabel).toBe("Opened in Inspector (451px height)");

    const storage = createMemoryStorage();
    const scope = buildWidgetScopeKey("thread-2", "main");
    persistWidgetEscalation(
      scope,
      { widgetId: "w-inline", reason: "height_exceeded", measuredHeight: 510 },
      storage,
    );
    const persisted = loadPersistedWidgetEscalations(scope, storage);

    const widgetNode: SessionNode = {
      id: "node-w-1",
      threadId: "thread-2",
      branchId: "main",
      parentId: null,
      kind: "system_note",
      profileId: null,
      model: null,
      createdAt: "2026-12-25T20:05:00.000Z",
      searchText: "Compact KPI",
      payload: {
        subtype: "chat_widget",
        widget: compactWidget,
      },
    };
    const staticEscalations = extractStaticEscalatedWidgets([widgetNode], "thread-2", "main", persisted);
    expect(staticEscalations).toHaveLength(1);
    expect(staticEscalations[0]?.measuredHeight).toBe(510);

    const tracker = new Set<string>();
    expect(markWidgetEscalatedOnce(tracker, scope, "w-inline")).toBe(true);
    expect(markWidgetEscalatedOnce(tracker, scope, "w-inline")).toBe(false);
  });

  test("sanitizes Tier 3 HTML, enforces connect-src 'none', maps icons, strips citations, and resolves theme colors", () => {
    expect(mapWidgetIconName("warning")).toBe("alert-triangle");
    expect(mapWidgetIconName("unknown-icon-name")).toBe("file");

    const script = "const values = [1, 2];\nchartRender(); [1, 2]";
    const cleanedScript = stripScriptCitations(script);
    expect(cleanedScript).toContain("const values = [1, 2];");
    expect(cleanedScript).not.toContain("chartRender(); [1, 2]");

    const defaultCsp = buildWidgetCsp();
    expect(defaultCsp).toContain("connect-src 'none';");

    const sanitized = sanitizeWidgetHtmlAndCss(
      `<style>.box { position: fixed; height: 100vh; }</style>
       <button>One</button><button>Two</button><button>Three</button>
       <div data-widget-filters="true"></div>`,
    );
    expect(sanitized.html).not.toMatch(/position\s*:\s*fixed/i);
    expect(sanitized.html).not.toMatch(/100vh/i);
    expect(sanitized.cappedCtaCount).toBe(1);
    expect(sanitized.hasTabsOrFilters).toBe(true);

    const palette = resolveHostThemeColors({
      documentElement: {
        dataset: { theme: "dark" },
        getAttribute: (attributeName: string) =>
          attributeName === "data-theme" ? "dark" : null,
      },
    } as unknown as Document);
    expect(palette.mode).toBe("dark");
    expect(palette.bg).toBe("#111114");
  });
});
