import { describe, expect, test } from "bun:test";
import { formatTurnReceiptSummary, TurnReceiptCollector } from "./turn-receipt";

describe("TurnReceiptCollector", () => {
  test("tracks reads, edits, commands, and flags unverified edits until a verify command passes", () => {
    const collector = new TurnReceiptCollector();
    collector.recordToolStarted("c1", "read", { path: "src/app.ts" }, 100);
    collector.recordToolFinished("c1", "ok", 0, 120);

    collector.recordToolStarted("c2", "edit", { path: "src/app.ts" }, 130);
    collector.recordToolFinished("c2", "ok", 0, 150);
    collector.recordFileDiff("src/app.ts", 4, 1);

    const beforeVerify = collector.finalize("2026-12-25T16:00:00.000Z");
    expect(beforeVerify.filesRead).toEqual(["src/app.ts"]);
    expect(beforeVerify.filesEdited).toEqual([{ path: "src/app.ts", additions: 4, deletions: 1 }]);
    expect(beforeVerify.verifyStatus).toBe("unverified");
    expect(beforeVerify.unverifiedEditsWarning).toBe(true);
    expect(formatTurnReceiptSummary(beforeVerify)).toBe("1 read, 1 edited, Unverified");

    collector.recordToolStarted("c3", "bash", { command: "bun test" }, 200);
    collector.recordToolFinished("c3", "ok", 0, 450);

    const afterVerify = collector.finalize("2026-12-25T16:00:01.000Z");
    expect(afterVerify.commandsRun).toHaveLength(1);
    expect(afterVerify.commandsRun[0]).toEqual({
      command: "bun test",
      exitCode: 0,
      durationMs: 250,
      passed: true,
    });
    expect(afterVerify.verifyStatus).toBe("passed");
    expect(afterVerify.unverifiedEditsWarning).toBe(false);
    expect(formatTurnReceiptSummary(afterVerify)).toBe("1 read, 1 edited, 1 cmd (exit 0), Verified");
  });

  test("invalidates earlier passing check when a subsequent edit occurs", () => {
    const collector = new TurnReceiptCollector();
    collector.recordToolStarted("c1", "bash", { command: "bun run typecheck" }, 10);
    collector.recordToolFinished("c1", "ok", 0, 50);
    collector.recordFileDiff("src/late.ts", 2, 0);

    const receipt = collector.finalize("2026-12-25T16:00:00.000Z");
    expect(receipt.verifyStatus).toBe("unverified");
    expect(receipt.unverifiedEditsWarning).toBe(true);
  });

  test("records failing verify gate accurately", () => {
    const collector = new TurnReceiptCollector();
    collector.recordFileDiff("src/broken.ts", 3, 2);
    collector.recordVerifyGate(false, 1, 2);

    const receipt = collector.finalize("2026-12-25T16:00:00.000Z");
    expect(receipt.verifyStatus).toBe("failed");
    expect(receipt.verifySummary).toBe("1/2 checks passed");
    expect(receipt.unverifiedEditsWarning).toBe(true);
  });

  test("records recalled memory attribution, frozen memory flag, and newly learned count", () => {
    const collector = new TurnReceiptCollector();
    collector.recordMemoryContext({
      recalled: [
        {
          id: "lrn-1",
          title: "Run typecheck after schema edits",
          kind: "rule",
          status: "active",
          helpfulCount: 2,
          harmfulCount: 0,
        },
      ],
      frozenMemoryActive: true,
    });
    collector.recordLessonCaptured(1);

    const receipt = collector.finalize("2026-12-25T16:00:00.000Z");
    expect(receipt.frozenMemoryActive).toBe(true);
    expect(receipt.learnedCount).toBe(1);
    expect(receipt.recalledMemory).toHaveLength(1);
    expect(receipt.recalledMemory?.[0]?.id).toBe("lrn-1");
  });
});
