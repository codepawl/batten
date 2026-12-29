import { describe, expect, test } from "bun:test";
import {
  classifyTraceStatus,
  computeLogBarWidthPercent,
  formatTraceDuration,
  formatTraceRow,
  matchesTraceFilter,
} from "./trace-format";
import type { TraceEvent } from "./types";

const baseTs = "2026-12-30T00:00:00.000Z";

describe("trace-format", () => {
  test("formats durations concisely across ms and second ranges", () => {
    expect(formatTraceDuration(undefined)).toBe("");
    expect(formatTraceDuration(0)).toBe("0ms");
    expect(formatTraceDuration(0.04)).toBe("<0.1ms");
    expect(formatTraceDuration(0.842)).toBe("0.8ms");
    expect(formatTraceDuration(12.4)).toBe("12ms");
    expect(formatTraceDuration(1855.728)).toBe("1.86s");
    expect(formatTraceDuration(9271.176)).toBe("9.27s");
  });

  test("formats real trace event entries cleanly without middle dots or pipes", () => {
    const l1: TraceEvent = {
      timestamp: baseTs,
      kind: "approval_decision",
      outcome: "allow",
      detail: "ask_user (L1/guard)",
      durationMs: 0.842,
    };
    expect(formatTraceRow(l1)).toEqual({
      status: "ok",
      outcomeLabel: "Allow",
      title: "ask_user",
      subtitle: "L1/guard",
      durationLabel: "0.8ms",
    });

    const l3: TraceEvent = {
      timestamp: baseTs,
      kind: "approval_decision",
      outcome: "ask_user",
      rule: "destructive_command",
      detail: "bash (L3/guard)",
      durationMs: 0.54,
    };
    expect(formatTraceRow(l3)).toEqual({
      status: "warn",
      outcomeLabel: "Ask",
      title: "bash",
      subtitle: "destructive_command (L3/guard)",
      durationLabel: "0.5ms",
    });

    const turn: TraceEvent = {
      timestamp: baseTs,
      kind: "driver_turn",
      outcome: "cancelled",
      detail: "openmath-os/deepseek/deepseek-v4.1-flash",
      durationMs: 9271.176,
    };
    expect(formatTraceRow(turn)).toEqual({
      status: "warn",
      outcomeLabel: "Cancelled",
      title: "Turn deepseek-v4.1-flash",
      subtitle: "openmath-os/deepseek/deepseek-v4.1-flash",
      durationLabel: "9.27s",
    });

    const judge: TraceEvent = {
      timestamp: baseTs,
      kind: "classifier_call",
      outcome: "allow",
      detail: "Mistralai Mistral 5 Nano (Open Math OS)",
      durationMs: 1845,
    };
    expect(formatTraceRow(judge)).toEqual({
      status: "ok",
      outcomeLabel: "Allow",
      title: "Judge Mistral 5 Nano",
      subtitle: "Open Math OS",
      durationLabel: "1.84s",
    });
  });

  test("classifies errors and filters slow/issue events accurately", () => {
    const errEvent: TraceEvent = { timestamp: baseTs, kind: "approval_decision", outcome: "allow", error: "boom", durationMs: 2 };
    const slowOk: TraceEvent = { timestamp: baseTs, kind: "classifier_call", outcome: "allow", durationMs: 1845 };
    const fastOk: TraceEvent = { timestamp: baseTs, kind: "approval_decision", outcome: "allow", durationMs: 0.5 };
    expect(classifyTraceStatus(errEvent)).toBe("bad");
    expect(matchesTraceFilter(errEvent, "issues")).toBe(true);
    expect(matchesTraceFilter(slowOk, "issues")).toBe(false);
    expect(matchesTraceFilter(slowOk, "slow")).toBe(true);
    expect(matchesTraceFilter(fastOk, "slow")).toBe(false);
  });

  test("renders log-scale bar only for slow events >= 50ms", () => {
    expect(computeLogBarWidthPercent(0.842, 9271)).toBe(0);
    expect(computeLogBarWidthPercent(49.9, 9271)).toBe(0);
    expect(computeLogBarWidthPercent(1845, 9271)).toBeGreaterThan(70);
    expect(computeLogBarWidthPercent(9271, 9271)).toBe(100);
  });
});
