import { describe, expect, test } from "bun:test";
import type { ChatWidgetPayload, SessionNode, WidgetCtaAction } from "./types";
import {
  INLINE_WIDGET_MAX_HEIGHT_PX,
  INLINE_WIDGET_MAX_TABLE_COLUMNS,
  WIDGET_MAX_PRIMARY_CTAS,
  capWidgetCtas,
  dedupeWidgetProse,
  evaluateWidgetEscalation,
} from "./widget-escalation";
import {
  buildConciseSummaryChipText,
  buildWidgetScopeKey,
  extractStaticEscalatedWidgets,
  loadPersistedSubmittedQuestions,
  loadPersistedWidgetEscalations,
  markWidgetEscalatedOnce,
  normalizePendingNativeQuestion,
  persistSubmittedQuestion,
  persistWidgetEscalation,
  reconstructSubmittedQuestionsFromNodes,
} from "./widget-state";

describe("widget-escalation", () => {
  test("exports spec layout budget constants", () => {
    expect(INLINE_WIDGET_MAX_HEIGHT_PX).toBe(450);
    expect(INLINE_WIDGET_MAX_TABLE_COLUMNS).toBe(4);
    expect(WIDGET_MAX_PRIMARY_CTAS).toBe(2);
  });

  test("caps primary CTAs at 2 while preserving secondary actions", () => {
    const actions: WidgetCtaAction[] = [
      { id: "apply", label: "Apply", variant: "primary" },
      { id: "run", label: "Run checks", variant: "primary" },
      { id: "extra", label: "Extra primary", variant: "primary" },
      { id: "details", label: "Details", variant: "secondary" },
    ];

    const capped = capWidgetCtas(actions);
    expect(capped.map((action) => action.id)).toEqual(["apply", "run", "details"]);
  });

  test("deduplicates repeated summary prose from widget title or surrounding markdown", () => {
    expect(
      dedupeWidgetProse(
        "Latency Comparison",
        "**Latency Comparison**",
        "Here are the numbers.",
      ),
    ).toBeNull();

    expect(
      dedupeWidgetProse(
        "Latency Comparison",
        "Median latency dropped by 42% after warm cache.",
        "Benchmark summary:\n\n`Median latency dropped by 42% after warm cache.`\n\nNext steps below.",
      ),
    ).toBeNull();

    expect(
      dedupeWidgetProse(
        "Latency Comparison",
        "Warm cache cut p95 latency from 210ms to 95ms.",
        "Benchmark finished cleanly.",
      ),
    ).toBe("Warm cache cut p95 latency from 210ms to 95ms.");
  });

  test("keeps compact Tier 1 widgets inline and escalates wide tables, tabs, overflow, and >450px height", () => {
    const compactTable: ChatWidgetPayload = {
      widgetId: "widget-compact",
      tier: 1,
      title: "Compact Comparison",
      primitive: {
        kind: "comparison_table",
        columns: ["Model", "Latency", "Cost", "Accuracy"],
        rows: [["A", "12ms", "$1", "98%"]],
      },
    };
    expect(evaluateWidgetEscalation({ widget: compactTable, measuredHeight: 320 })).toEqual({
      escalated: false,
      reasons: [],
      primaryReason: null,
      reasonLabel: null,
    });

    const wideTable: ChatWidgetPayload = {
      widgetId: "widget-wide",
      tier: 1,
      title: "Wide Benchmark",
      primitive: {
        kind: "comparison_table",
        columns: ["Model", "p50", "p95", "Throughput", "VRAM", "Cost"],
        rows: [["Alpha", "10ms", "20ms", "120 tok/s", "8 GB", "$0.40"]],
      },
    };
    const wideDecision = evaluateWidgetEscalation({ widget: wideTable });
    expect(wideDecision.escalated).toBe(true);
    expect(wideDecision.primaryReason).toBe("wide_table");
    expect(wideDecision.reasonLabel).toBe("Opened in Inspector (6 columns)");

    const wideDecisionMatrix: ChatWidgetPayload = {
      widgetId: "widget-matrix",
      tier: 1,
      title: "Architecture Matrix",
      primitive: {
        kind: "decision_matrix",
        options: ["Opt 1", "Opt 2", "Opt 3", "Opt 4", "Opt 5"],
        criteria: [{ name: "Speed", scores: [1, 2, 3, 4, 5] }],
      },
    };
    expect(evaluateWidgetEscalation({ widget: wideDecisionMatrix }).primaryReason).toBe("wide_table");

    const filteredHtmlWidget: ChatWidgetPayload = {
      widgetId: "widget-filtered",
      tier: 3,
      title: "Metrics Explorer",
      kind: "html",
      html: "<div>Interactive explorer</div>",
    };
    expect(
      evaluateWidgetEscalation({
        widget: filteredHtmlWidget,
        sanitizedHasTabsOrFilters: true,
      }).primaryReason,
    ).toBe("tabs_or_filters");

    expect(
      evaluateWidgetEscalation({
        widget: compactTable,
        measuredHeight: 451,
      }).primaryReason,
    ).toBe("height_exceeded");

    expect(
      evaluateWidgetEscalation({
        widget: compactTable,
        measuredHeight: 450.1,
      }).reasonLabel,
    ).toBe("Opened in Inspector (451px height)");

    expect(
      evaluateWidgetEscalation({
        widget: compactTable,
        contentScrollWidth: 820,
        containerClientWidth: 740,
      }).primaryReason,
    ).toBe("horizontal_overflow");

    expect(
      evaluateWidgetEscalation({
        widget: { ...filteredHtmlWidget, widthHint: "wide" },
      }).primaryReason,
    ).toBe("width_hint_wide");
  });

  test("extracts static escalations, persists per thread:branch scope, and reconstructs asking_submission", () => {
    const createMemoryStorage = (): Storage => {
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
    };

    const storage = createMemoryStorage();
    const scopeMain = buildWidgetScopeKey("thread-1", "main");
    const scopeFork = buildWidgetScopeKey("thread-1", "fork-2");

    persistWidgetEscalation(
      scopeMain,
      { widgetId: "widget-runtime-tall", reason: "height_exceeded", measuredHeight: 520 },
      storage,
    );
    expect(Object.keys(loadPersistedWidgetEscalations(scopeMain, storage))).toEqual([
      "widget-runtime-tall",
    ]);
    expect(loadPersistedWidgetEscalations(scopeFork, storage)).toEqual({});

    const nodes: SessionNode[] = [
      {
        id: "node-widget-wide",
        threadId: "thread-1",
        branchId: "main",
        parentId: null,
        kind: "system_note",
        profileId: null,
        model: null,
        createdAt: "2026-12-25T20:00:00.000Z",
        searchText: "Wide Table",
        payload: {
          subtype: "chat_widget",
          widget: {
            widgetId: "widget-wide-node",
            tier: 1,
            title: "Wide Table",
            primitive: {
              kind: "comparison_table",
              columns: ["C1", "C2", "C3", "C4", "C5"],
              rows: [["1", "2", "3", "4", "5"]],
            },
          },
        },
      },
      {
        id: "node-widget-tall",
        threadId: "thread-1",
        branchId: "main",
        parentId: null,
        kind: "system_note",
        profileId: null,
        model: null,
        createdAt: "2026-12-25T20:01:00.000Z",
        searchText: "Tall HTML",
        payload: {
          subtype: "chat_widget",
          widget: {
            widgetId: "widget-runtime-tall",
            tier: 3,
            title: "Tall HTML",
            kind: "html",
            html: "<div>Content</div>",
          },
        },
      },
      {
        id: "node-asking-sub",
        threadId: "thread-1",
        branchId: "main",
        parentId: null,
        kind: "system_note",
        profileId: null,
        model: null,
        createdAt: "2026-12-25T20:02:00.000Z",
        searchText: "Selected option 1: Fast path",
        payload: {
          subtype: "asking_submission",
          questionId: "q-native-1",
          questions: [
            {
              id: "q1",
              question: "Which path?",
              options: ["(Recommended) Fast path", "Careful path"],
              allowFreeText: true,
              multiSelect: false,
            },
          ],
          answer: "Selected option 1: Fast path",
          status: "submitted",
          submittedAt: "2026-12-25T20:02:00.000Z",
        },
      },
    ];

    const persistedMap = loadPersistedWidgetEscalations(scopeMain, storage);
    const escalated = extractStaticEscalatedWidgets(nodes, "thread-1", "main", persistedMap);
    expect(escalated.map((entry) => entry.widgetId)).toEqual([
      "widget-wide-node",
      "widget-runtime-tall",
    ]);
    expect(escalated[1]?.measuredHeight).toBe(520);

    const tracker = new Set<string>();
    expect(markWidgetEscalatedOnce(tracker, scopeMain, "widget-wide-node")).toBe(true);
    expect(markWidgetEscalatedOnce(tracker, scopeMain, "widget-wide-node")).toBe(false);
    expect(markWidgetEscalatedOnce(tracker, scopeFork, "widget-wide-node")).toBe(true);

    const reconstructed = reconstructSubmittedQuestionsFromNodes(nodes, "thread-1", "main");
    expect(reconstructed["q-native-1"]?.summaryChipText).toBe("Answered: Fast path");
    expect(reconstructed["q-native-1"]?.questions[0]?.options[0]?.recommended).toBe(true);

    persistSubmittedQuestion(scopeMain, reconstructed["q-native-1"]!, storage);
    expect(loadPersistedSubmittedQuestions(scopeMain, storage)["q-native-1"]?.status).toBe(
      "submitted",
    );

    const normalizedNative = normalizePendingNativeQuestion({
      questionId: "q-native-2",
      threadId: "thread-1",
      branchId: "main",
      question: "Pick one?",
      options: ["(Recommended) Alpha", "Beta"],
      allowFreeText: false,
      multiSelect: false,
    });
    expect(normalizedNative[0]?.allowFreeText).toBe(true);
    expect(normalizedNative[0]?.options[0]?.recommended).toBe(true);
    expect(buildConciseSummaryChipText("", "skipped")).toBe("Skipped");
  });
});
