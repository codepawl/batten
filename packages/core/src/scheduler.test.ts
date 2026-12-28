import { describe, expect, test } from "bun:test";
import { computeNextCronTime, SchedulerEngine, type ScheduleRecord } from "./scheduler";

describe("scheduler", () => {
  test("parses 5-field cron expressions and rejects invalid ones", () => {
    const baseMs = Date.parse("2026-12-28T08:02:15.000Z");
    const everyFive = computeNextCronTime("*/5 * * * *", baseMs, { exactTiming: true });
    expect(everyFive.toISOString()).toBe("2026-12-28T08:05:00.000Z");

    const weekdayMorning = computeNextCronTime("0 9 * * 1-5", Date.parse("2026-12-26T10:00:00Z"), {
      exactTiming: true,
    });
    expect(weekdayMorning.getDay()).toBe(1);
    expect(weekdayMorning.getHours()).toBe(9);
    expect(weekdayMorning.getMinutes()).toBe(0);

    const withJitter = computeNextCronTime("*/5 * * * *", baseMs, {
      exactTiming: false,
      jitterMs: 7_000,
    });
    expect(withJitter.getTime() - everyFive.getTime()).toBe(7_000);

    expect(() => computeNextCronTime("invalid", baseMs)).toThrow();
    expect(() => computeNextCronTime("99 * * * *", baseMs)).toThrow();
  });

  test("fires one-shot timers and cancels early on matching messages", async () => {
    const fired: ScheduleRecord[] = [];
    const engine = new SchedulerEngine({
      onFire: (record) => {
        fired.push(record);
      },
    });

    try {
      engine.createSchedule({
        id: "timer-fire",
        threadId: "t1",
        branchId: "main",
        durationSeconds: 0.08,
        prompt: "Check build",
      });
      engine.createSchedule({
        id: "timer-cancel-any",
        threadId: "t1",
        branchId: "main",
        durationSeconds: 10,
        prompt: "Wait for any message",
        timerCondition: "any",
      });
      engine.createSchedule({
        id: "timer-cancel-sender",
        threadId: "t1",
        branchId: "main",
        durationSeconds: 10,
        prompt: "Wait for bg-1",
        timerCondition: "bg-1",
      });

      expect(engine.notifyMessageArrived("t1", "bg-1").sort()).toEqual([
        "timer-cancel-any",
        "timer-cancel-sender",
      ]);

      await Bun.sleep(160);
      expect(fired.map((entry) => entry.id)).toEqual(["timer-fire"]);
      expect(engine.list({ status: "active" })).toHaveLength(0);
    } finally {
      engine.dispose();
    }
  });

  test("respects backgroundCronWhenClosed and pause/resume lifecycle", () => {
    const engine = new SchedulerEngine();
    try {
      const cron = engine.createSchedule({
        id: "cron-1",
        threadId: "t1",
        branchId: "main",
        cronExpression: "*/5 * * * *",
        prompt: "Periodic check",
        exactTiming: true,
      });
      expect(engine.isCronPausedByAppClose(cron)).toBe(false);

      engine.setAppOpenState(false, false);
      expect(engine.isCronPausedByAppClose(cron)).toBe(true);

      engine.setAppOpenState(false, true);
      expect(engine.isCronPausedByAppClose(cron)).toBe(false);

      expect(engine.pauseSchedule("cron-1")).toBe(true);
      expect(engine.list({ threadId: "t1" })[0]?.status).toBe("paused");
      expect(engine.resumeSchedule("cron-1")).toBe(true);
      expect(engine.list({ threadId: "t1" })[0]?.status).toBe("active");
    } finally {
      engine.dispose();
    }
  });

  test("supports executionMode, expiresAt auto-expiry, recordRunOutcome, and 50-schedule cap", async () => {
    let fakeNowMs = Date.parse("2026-12-28T10:00:00.000Z");
    const firedIds: string[] = [];
    const engine = new SchedulerEngine({
      now: () => fakeNowMs,
      onFire: (record) => {
        firedIds.push(record.id);
      },
    });
    try {
      const expiring = engine.createSchedule({
        id: "exp-1",
        threadId: "t-exp",
        branchId: "main",
        durationSeconds: 0.05,
        prompt: "Should expire first",
        executionMode: "isolated",
        expiresAt: new Date(fakeNowMs + 10).toISOString(),
      });
      expect(expiring.executionMode).toBe("isolated");
      engine.recordRunOutcome("exp-1", "silent", null);
      expect(engine.getSchedule("exp-1")?.lastOutcome).toBe("silent");

      fakeNowMs += 2_000;
      engine.start();
      expect(engine.getSchedule("exp-1")?.status).toBe("expired");
      expect(firedIds).not.toContain("exp-1");

      for (let i = 0; i < 50; i += 1) {
        engine.createSchedule({
          threadId: "t-cap",
          branchId: "main",
          cronExpression: "0 * * * *",
          prompt: `Job ${i}`,
          executionMode: "isolated",
          expiresInHours: 72,
        });
      }
      expect(() =>
        engine.createSchedule({
          threadId: "t-cap",
          branchId: "main",
          cronExpression: "0 * * * *",
          prompt: "One too many",
        }),
      ).toThrow(/50/);
    } finally {
      engine.dispose();
    }
  });
});
