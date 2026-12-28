import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BackgroundTaskRegistry, type BackgroundTaskEvent } from "./background-task-registry";

function makeSleepAndEchoArgv(delayMs: number, label: string): string[] {
  return [
    process.execPath,
    "-e",
    `setTimeout(() => { console.log(${JSON.stringify(label)}); }, ${delayMs});`,
  ];
}

async function waitUntil(predicate: () => boolean, timeoutMs = 4_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await Bun.sleep(25);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

describe("BackgroundTaskRegistry", () => {
  test("enforces maxConcurrent with FIFO queueing, promotes on exit and limit raise, and reads logs", async () => {
    const logDir = mkdtempSync(join(tmpdir(), "batten-bg-reg-"));
    const events: BackgroundTaskEvent[] = [];
    const registry = new BackgroundTaskRegistry({
      maxConcurrent: 2,
      logDirectory: logDir,
      onEvent: (event) => events.push(event),
    });

    try {
      const first = registry.enqueueShellTask({
        id: "t1",
        label: "Task 1",
        command: "task-1",
        argv: makeSleepAndEchoArgv(180, "one-done"),
        cwd: logDir,
        threadId: "thread-a",
        branchId: "main",
      });
      const second = registry.enqueueShellTask({
        id: "t2",
        label: "Task 2",
        command: "task-2",
        argv: makeSleepAndEchoArgv(400, "two-done"),
        cwd: logDir,
        threadId: "thread-a",
        branchId: "main",
      });
      const third = registry.enqueueShellTask({
        id: "t3",
        label: "Task 3",
        command: "task-3",
        argv: makeSleepAndEchoArgv(100, "three-done"),
        cwd: logDir,
        threadId: "thread-a",
        branchId: "main",
      });
      const fourth = registry.enqueueShellTask({
        id: "t4",
        label: "Task 4",
        command: "task-4",
        argv: makeSleepAndEchoArgv(100, "four-done"),
        cwd: logDir,
        threadId: "thread-a",
        branchId: "main",
      });

      expect(first.status).toBe("running");
      expect(second.status).toBe("running");
      expect(third.status).toBe("queued");
      expect(fourth.status).toBe("queued");

      // Kill queued task t4 before it ever launches.
      const killedQueued = registry.kill("t4");
      expect(killedQueued.ok).toBe(true);
      expect(registry.get("t4")?.status).toBe("killed");

      // Raise concurrency limit so t3 promotes immediately without waiting for t1.
      registry.setMaxConcurrent(3);
      expect(registry.get("t3")?.status).toBe("running");

      await waitUntil(
        () =>
          registry.get("t1")?.status === "completed" &&
          registry.get("t2")?.status === "completed" &&
          registry.get("t3")?.status === "completed",
      );

      expect(registry.readLogTail("t1")).toContain("one-done");
      expect(registry.readLogTail("t3")).toContain("three-done");
      expect(events.some((event) => event.type === "queued" && event.task.id === "t3")).toBe(true);
      expect(events.some((event) => event.type === "finished" && event.task.id === "t1")).toBe(true);
    } finally {
      registry.dispose();
      rmSync(logDir, { recursive: true, force: true });
    }
  });

  test("supports sendInput, killing running process, and notificationTimeoutSeconds", async () => {
    const logDir = mkdtempSync(join(tmpdir(), "batten-bg-io-"));
    const events: BackgroundTaskEvent[] = [];
    const registry = new BackgroundTaskRegistry({
      maxConcurrent: 4,
      logDirectory: logDir,
      onEvent: (event) => events.push(event),
    });

    try {
      const interactive = registry.enqueueShellTask({
        id: "echo-stdin",
        label: "Echo stdin",
        command: "cat",
        argv: [
          process.execPath,
          "-e",
          "process.stdin.on('data', (chunk) => { console.log('GOT:' + String(chunk).trim()); }); setInterval(() => {}, 1000);",
        ],
        cwd: logDir,
        threadId: "thread-b",
        branchId: "main",
        notificationTimeoutSeconds: 0.15,
      });
      expect(interactive.status).toBe("running");

      const sent = registry.sendInput("echo-stdin", "hello\n");
      expect(sent.ok).toBe(true);

      await waitUntil(() => registry.readLogTail("echo-stdin").some((line) => line.includes("GOT:hello")));
      await waitUntil(() => events.some((event) => event.type === "timeout_notice"));

      const killed = registry.kill("echo-stdin");
      expect(killed.ok).toBe(true);
      await waitUntil(() => registry.get("echo-stdin")?.status === "killed");
    } finally {
      registry.dispose();
      rmSync(logDir, { recursive: true, force: true });
    }
  });
});
