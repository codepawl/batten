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

  test("terminates child process tree, filters watchPattern with cooldown, and queues external slots", async () => {
    const logDir = mkdtempSync(join(tmpdir(), "batten-bg-v2-"));
    const events: BackgroundTaskEvent[] = [];
    const registry = new BackgroundTaskRegistry({
      maxConcurrent: 1,
      logDirectory: logDir,
      onEvent: (event) => events.push(event),
    });

    try {
      // Spawn parent Bun process that spawns a long-lived child Bun process and prints CHILD_PID:<pid>.
      const parentScript = [
        "const child = Bun.spawn([process.execPath, '-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'ignore', 'ignore'] });",
        "console.log('noise-line-1');",
        "console.log('CHILD_PID:' + child.pid);",
        "console.log('READY_MATCH:server-up');",
        "console.log('READY_MATCH:duplicate-suppressed');",
        "await child.exited;",
      ].join(" ");
      registry.enqueueShellTask({
        id: "tree-task",
        label: "Tree monitor task",
        command: "tree-monitor",
        argv: [process.execPath, "-e", parentScript],
        cwd: logDir,
        threadId: "thread-v2",
        branchId: "main",
        watchPattern: "READY_MATCH:",
        watchCooldownSeconds: 60,
      });

      await waitUntil(() =>
        registry.readLogTail("tree-task").some((line) => line.startsWith("CHILD_PID:")),
      );
      await waitUntil(() =>
        events.some((event) => event.type === "pattern_match"),
      );

      const matchEvents = events.filter((event) => event.type === "pattern_match");
      expect(matchEvents).toHaveLength(1);
      expect(matchEvents[0]?.matchedLine).toContain("READY_MATCH:server-up");

      const pidLine = registry
        .readLogTail("tree-task")
        .find((line) => line.startsWith("CHILD_PID:"));
      const childPid = Number(pidLine?.slice("CHILD_PID:".length).trim());
      expect(Number.isInteger(childPid) && childPid > 0).toBe(true);

      // Enqueue an external subagent slot while maxConcurrent=1 is occupied.
      let slotResolved = false;
      const slotPromise = registry
        .acquireExternalSlot({
          id: "subagent-queued-1",
          kind: "subagent",
          label: "Queued subagent",
          threadId: "thread-v2",
          branchId: "main",
        })
        .then((slot) => {
          slotResolved = true;
          return slot;
        });
      expect(slotResolved).toBe(false);
      expect(registry.get("subagent-queued-1")?.status).toBe("queued");

      const killed = registry.kill("tree-task");
      expect(killed.ok).toBe(true);
      await waitUntil(() => registry.get("tree-task")?.status === "killed");

      // Confirm child process is gone.
      await waitUntil(() => {
        try {
          process.kill(childPid, 0);
          return false;
        } catch {
          return true;
        }
      }, 3_000);

      // Confirm queued subagent slot promoted automatically once parent exited.
      const slot = await slotPromise;
      expect(registry.get(slot.taskId)?.status).toBe("running");
      slot.release("completed");
      expect(registry.get(slot.taskId)?.status).toBe("completed");
    } finally {
      registry.dispose();
      rmSync(logDir, { recursive: true, force: true });
    }
  });
});
