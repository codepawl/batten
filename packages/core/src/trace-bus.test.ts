import { describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TraceBus, type TraceEvent } from "./trace-bus";

describe("TraceBus", () => {
  test("caps ring buffer, tracks stats, and isolates throwing subscribers", () => {
    const bus = new TraceBus({ maxEntries: 3 });
    const seen: TraceEvent[] = [];
    bus.subscribe(() => {
      throw new Error("subscriber boom");
    });
    bus.subscribe((event) => {
      seen.push(event);
    });

    bus.emit({ kind: "guard_check", outcome: "allow", threadId: "t1" });
    bus.emit({ kind: "approval_decision", outcome: "allow", threadId: "t1" });
    bus.emit({ kind: "guard_check", outcome: "deny", threadId: "t2" });
    bus.emit({ kind: "driver_turn", outcome: "completed", threadId: "t2" });

    expect(seen).toHaveLength(4);
    const stats = bus.getStats();
    expect(stats.buffered).toBe(3);
    expect(stats.totalEmitted).toBe(4);
    expect(stats.writeErrorCount).toBe(0);
    expect(stats.countsByKind.guard_check).toBe(2);

    const all = bus.query();
    expect(all).toHaveLength(3);
    expect(all.map((entry) => entry.kind)).toEqual([
      "approval_decision",
      "guard_check",
      "driver_turn",
    ]);

    const t2Guards = bus.query({ threadId: "t2", kind: "guard_check" });
    expect(t2Guards).toHaveLength(1);
    expect(t2Guards[0]?.outcome).toBe("deny");
  });

  test("rotates JSONL file and tolerates corrupt lines in readFromFile", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-trace-test-"));
    const tracePath = join(tempDir, "logs", "trace.jsonl");
    try {
      const bus = new TraceBus({
        filePath: tracePath,
        maxFileBytes: 1024,
        maxRotatedFiles: 2,
      });

      for (let index = 0; index < 12; index += 1) {
        bus.emit({
          kind: "workspace_op",
          threadId: "t-rot",
          outcome: "ok",
          detail: "x".repeat(180) + `-${index}`,
        });
      }

      expect(existsSync(tracePath)).toBe(true);
      expect(existsSync(`${tracePath}.1`)).toBe(true);

      appendFileSync(tracePath, "{not valid json\n\n", "utf8");
      const readBack = TraceBus.readFromFile(tracePath, { kind: "workspace_op" });
      expect(readBack.length).toBeGreaterThan(0);
      expect(readBack.every((entry) => entry.threadId === "t-rot")).toBe(true);
      expect(bus.getStats().writeErrorCount).toBe(0);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("hydrates persisted traces from JSONL file on restart", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-trace-hydrate-"));
    const tracePath = join(tempDir, "logs", "trace.jsonl");
    try {
      const firstBus = new TraceBus({ filePath: tracePath, maxEntries: 50 });
      firstBus.emit({
        kind: "driver_turn",
        threadId: "thread-persisted",
        outcome: "completed",
        durationMs: 120,
      });
      firstBus.emit({
        kind: "mcp_sync",
        outcome: "ok",
        durationMs: 2,
      });

      const restartedBus = new TraceBus({ filePath: tracePath, maxEntries: 50 });
      expect(restartedBus.getStats().buffered).toBe(2);
      expect(restartedBus.getStats().countsByKind.driver_turn).toBe(1);
      expect(restartedBus.query({ threadId: "thread-persisted" })).toHaveLength(1);
      expect(restartedBus.query()).toHaveLength(2);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
