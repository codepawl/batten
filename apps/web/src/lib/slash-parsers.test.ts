import { describe, expect, test } from "bun:test";
import { parseGoalSlashCommand, parseLoopSlashCommand } from "./slash-parsers";

describe("parseLoopSlashCommand", () => {
  test("parses interval, flags, and default 72h isolated TTL", () => {
    const fixedNow = new Date("2026-12-28T09:15:00.000Z");
    expect(parseLoopSlashCommand("/loop 5m check CI status", fixedNow)).toEqual({
      ok: true,
      cronExpression: "*/5 * * * *",
      prompt: "check CI status",
      executionMode: "isolated",
      expiresInHours: 72,
    });
    expect(
      parseLoopSlashCommand("/loop --in-thread --no-expire 1h summarize PRs", fixedNow),
    ).toEqual({
      ok: true,
      cronExpression: "0 * * * *",
      prompt: "summarize PRs",
      executionMode: "in_thread",
      expiresInHours: null,
    });
    const daily = parseLoopSlashCommand("/loop 1d daily standup", fixedNow);
    expect(daily.ok).toBe(true);
    if (daily.ok) {
      expect(daily.cronExpression).toBe(`${fixedNow.getMinutes()} ${fixedNow.getHours()} * * *`);
    }
    expect(parseLoopSlashCommand("/loop 0m bad").ok).toBe(false);
    expect(parseLoopSlashCommand("/loop 15m").ok).toBe(false);
  });
});

describe("parseGoalSlashCommand", () => {
  test("parses --fork, --rounds, --budget, --minutes flags cleanly", () => {
    expect(
      parseGoalSlashCommand("/goal --fork --rounds 8 --budget 0.75 --minutes 45 fix tests"),
    ).toEqual({
      ok: true,
      goal: "fix tests",
      replayFork: true,
      maxRounds: 8,
      maxBudgetUsd: 0.75,
      maxDurationMinutes: 45,
    });
    expect(parseGoalSlashCommand("/goal --rounds 99 nope").ok).toBe(false);
    expect(parseGoalSlashCommand("/goal --budget -1 nope").ok).toBe(false);
    expect(parseGoalSlashCommand("/goal --fork").ok).toBe(false);
  });
});
