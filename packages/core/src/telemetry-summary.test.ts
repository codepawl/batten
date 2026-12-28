import { describe, expect, test } from "bun:test";
import { summarizeApprovalAndJudgeTelemetry } from "./telemetry-summary";
import type { TraceEvent } from "./trace-bus";

function makeTrace(overrides: Partial<TraceEvent> & { traceId: string; kind: TraceEvent["kind"] }): TraceEvent {
  return {
    timestamp: "2026-12-28T08:00:00.000Z",
    ...overrides,
  };
}

describe("telemetry-summary", () => {
  test("aggregates structured meta and legacy detail decisions without double counting", () => {
    const traces: TraceEvent[] = [
      makeTrace({
        traceId: "d1",
        kind: "approval_decision",
        threadId: "t1",
        durationMs: 2,
        outcome: "allow",
        meta: { layer: 1, decidedBy: "guard" },
      }),
      makeTrace({
        traceId: "d2",
        kind: "approval_decision",
        threadId: "t1",
        durationMs: 1,
        outcome: "allow",
        detail: "bash (L1/guard)",
      }),
      makeTrace({
        traceId: "d3",
        kind: "approval_decision",
        threadId: "t1",
        durationMs: 3,
        outcome: "deny_and_continue",
        detail: "bash (L2/guard)",
      }),
      makeTrace({
        traceId: "d4",
        kind: "approval_decision",
        threadId: "t1",
        durationMs: 140,
        outcome: "allow",
        meta: { layer: 3, decidedBy: "classifier" },
      }),
      makeTrace({
        traceId: "d5",
        kind: "approval_decision",
        threadId: "t1",
        durationMs: 220,
        outcome: "ask_user",
        meta: { layer: 3, decidedBy: "classifier" },
      }),
      makeTrace({
        traceId: "d-other-thread",
        kind: "approval_decision",
        threadId: "t2",
        durationMs: 1,
        outcome: "allow",
        meta: { layer: 1, decidedBy: "guard" },
      }),
    ];

    const summary = summarizeApprovalAndJudgeTelemetry(traces, { threadId: "t1" });
    expect(summary.totalDecisions).toBe(5);
    expect(summary.layer1Count).toBe(2);
    expect(summary.layer2Count).toBe(1);
    expect(summary.layer3JudgeCount).toBe(1);
    expect(summary.layer3ManualCount).toBe(1);
    expect(summary.autoHandledPercent).toBe(80);
    expect(summary.avgLayer1Ms).toBe(1.5);
  });

  test("summarizes judge latency excluding cache hits, respects sinceIso, and sorts recent newest first", () => {
    const traces: TraceEvent[] = [
      makeTrace({
        traceId: "old-call",
        kind: "classifier_call",
        timestamp: "2026-12-27T01:00:00.000Z",
        durationMs: 999,
        outcome: "allow",
        meta: { backend: "api", modelLabel: "Old Model", inputTokens: 1000, outputTokens: 100 },
      }),
      makeTrace({
        traceId: "c1",
        kind: "classifier_call",
        timestamp: "2026-12-28T08:01:00.000Z",
        durationMs: 100,
        outcome: "allow",
        meta: {
          backend: "api",
          cacheHit: false,
          modelLabel: "DeepSeek Flash",
          inputTokens: 150,
          outputTokens: 20,
          estimatedCostUsd: 0.00006,
          commandPreview: "bun run scripts/check.ts",
          reason: "Safe local script",
        },
      }),
      makeTrace({
        traceId: "c2",
        kind: "classifier_call",
        timestamp: "2026-12-28T08:02:00.000Z",
        durationMs: 0,
        outcome: "allow",
        meta: {
          backend: "cache",
          cacheHit: true,
          modelLabel: "Verdict cache",
          estimatedCostUsd: 0,
          commandPreview: "bun run scripts/check.ts",
          reason: "Cached allow",
        },
      }),
      makeTrace({
        traceId: "c3",
        kind: "classifier_call",
        timestamp: "2026-12-28T08:03:00.000Z",
        durationMs: 300,
        outcome: "ask_user",
        meta: {
          backend: "local",
          cacheHit: false,
          modelLabel: "Qwen3 0.6B (local GGUF)",
          estimatedCostUsd: 0,
          commandPreview: "rm -rf build_custom",
          reason: "Unclear directory",
        },
      }),
      makeTrace({
        traceId: "c4",
        kind: "classifier_call",
        timestamp: "2026-12-28T08:04:00.000Z",
        durationMs: 500,
        outcome: "error",
        error: "timeout",
        meta: {
          backend: "api",
          cacheHit: false,
          modelLabel: "DeepSeek Flash",
          commandPreview: "custom-cmd",
        },
      }),
    ];

    const summary = summarizeApprovalAndJudgeTelemetry(traces, {
      sinceIso: "2026-12-28T00:00:00.000Z",
    });
    expect(summary.judge.calls).toBe(4);
    expect(summary.judge.apiCalls).toBe(2);
    expect(summary.judge.localCalls).toBe(1);
    expect(summary.judge.cacheHits).toBe(1);
    expect(summary.judge.errors).toBe(1);
    expect(summary.judge.allowCount).toBe(2);
    expect(summary.judge.askCount).toBe(1);
    expect(summary.judge.avgLatencyMs).toBe(300);
    expect(summary.judge.p95LatencyMs).toBe(500);
    expect(summary.judge.inputTokens).toBe(150);
    expect(summary.judge.outputTokens).toBe(20);
    expect(summary.judge.estimatedCostUsd).toBeCloseTo(0.00006, 8);
    expect(summary.judge.lastModelLabel).toBe("DeepSeek Flash");
    expect(summary.recentJudgeCalls.map((entry) => entry.traceId)).toEqual([
      "c4",
      "c3",
      "c2",
      "c1",
    ]);
  });
});
