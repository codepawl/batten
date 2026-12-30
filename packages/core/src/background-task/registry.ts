import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  clampMaxConcurrent,
  cloneSnapshot,
  compileWatchPattern,
  killProcessTree,
} from "./process-utils";
import { pumpTaskStream, readTaskLogTail } from "./stream-and-log";
import {
  DEFAULT_MAX_CONCURRENT,
  DEFAULT_WATCH_COOLDOWN_SECONDS,
  MAX_FINISHED_HISTORY,
  type AcquireExternalSlotInput,
  type BackgroundTaskEvent,
  type BackgroundTaskRegistryOptions,
  type BackgroundTaskSnapshot,
  type BackgroundTaskStatus,
  type BackgroundTaskStoreAdapter,
  type EnqueueShellTaskInput,
  type ExternalTaskSlot,
  type InternalTaskEntry,
} from "./types";

export class BackgroundTaskRegistry {
  private maxConcurrent: number;
  private readonly logDirectory: string | null;
  private readonly guardBinaryPath: string | null;
  private readonly store: BackgroundTaskStoreAdapter | null;
  private readonly onEvent: ((event: BackgroundTaskEvent) => void) | null;
  private readonly entries = new Map<string, InternalTaskEntry>();
  private readonly queue: string[] = [];
  private disposed = false;

  constructor(options: BackgroundTaskRegistryOptions = {}) {
    this.maxConcurrent = clampMaxConcurrent(options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT);
    this.logDirectory = options.logDirectory ?? null;
    this.guardBinaryPath = options.guardBinaryPath ?? null;
    this.store = options.store ?? null;
    this.onEvent = options.onEvent ?? null;
  }

  private persistSnapshot(snapshot: BackgroundTaskSnapshot): void {
    if (!this.store) {
      return;
    }
    try {
      this.store.upsertBackgroundTask(cloneSnapshot(snapshot));
    } catch {
      // Persistence errors must never disrupt live task execution.
    }
  }

  getMaxConcurrent(): number {
    return this.maxConcurrent;
  }

  setMaxConcurrent(limit: number): void {
    this.maxConcurrent = clampMaxConcurrent(limit);
    this.drainQueue();
  }

  private emit(event: BackgroundTaskEvent): void {
    if (!this.onEvent) {
      return;
    }
    try {
      this.onEvent({
        ...event,
        task: cloneSnapshot(event.task),
      });
    } catch {
      // Listener errors must never disrupt task lifecycle.
    }
  }

  private countRunning(): number {
    let runningCount = 0;
    for (const entry of this.entries.values()) {
      if (entry.snapshot.status === "running") {
        runningCount += 1;
      }
    }
    return runningCount;
  }

  private clearTimeoutTimer(entry: InternalTaskEntry): void {
    if (entry.timeoutTimer) {
      clearTimeout(entry.timeoutTimer);
      entry.timeoutTimer = null;
    }
  }

  private pruneFinishedHistory(): void {
    const finishedEntries = Array.from(this.entries.values())
      .filter(
        (entry) =>
          entry.snapshot.status === "completed" ||
          entry.snapshot.status === "failed" ||
          entry.snapshot.status === "killed",
      )
      .sort((left, right) =>
        (left.snapshot.finishedAt ?? left.snapshot.createdAt).localeCompare(
          right.snapshot.finishedAt ?? right.snapshot.createdAt,
        ),
      );
    const excess = finishedEntries.length - MAX_FINISHED_HISTORY;
    if (excess <= 0) {
      return;
    }
    for (let index = 0; index < excess; index += 1) {
      this.entries.delete(finishedEntries[index]!.snapshot.id);
    }
  }

  private startShellEntry(entry: InternalTaskEntry): void {
    const config = entry.launchConfig;
    if (!config || this.disposed) {
      return;
    }
    entry.snapshot.status = "running";
    entry.snapshot.startedAt = new Date().toISOString();

    let subprocess: Bun.Subprocess<"pipe", "pipe", "pipe">;
    try {
      const spawnArgv =
        this.guardBinaryPath && existsSync(this.guardBinaryPath)
          ? [
              this.guardBinaryPath,
              "run",
              "--parent-pid",
              String(process.pid),
              "--priority",
              "below-normal",
              "--",
              ...config.argv,
            ]
          : config.argv;
      subprocess = Bun.spawn(spawnArgv, {
        cwd: config.cwd,
        env: config.env ?? (process.env as Record<string, string>),
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      });
    } catch (spawnError) {
      entry.snapshot.status = "failed";
      entry.snapshot.finishedAt = new Date().toISOString();
      entry.snapshot.error =
        spawnError instanceof Error ? spawnError.message : String(spawnError);
      this.persistSnapshot(entry.snapshot);
      this.emit({
        type: "finished",
        task: entry.snapshot,
        message: entry.snapshot.error,
      });
      this.pruneFinishedHistory();
      this.drainQueue();
      return;
    }

    entry.subprocess = subprocess;
    this.persistSnapshot(entry.snapshot);
    if (
      !entry.snapshot.isDaemon &&
      typeof entry.snapshot.notificationTimeoutSeconds === "number" &&
      entry.snapshot.notificationTimeoutSeconds > 0
    ) {
      const timeoutMs = Math.min(
        2_147_483_000,
        Math.round(entry.snapshot.notificationTimeoutSeconds * 1000),
      );
      entry.timeoutTimer = setTimeout(() => {
        entry.timeoutTimer = null;
        if (entry.snapshot.status !== "running") {
          return;
        }
        this.emit({
          type: "timeout_notice",
          task: entry.snapshot,
          message: `Task '${entry.snapshot.label}' is still running after ${entry.snapshot.notificationTimeoutSeconds}s.`,
        });
      }, timeoutMs);
    }

    this.emit({ type: "started", task: entry.snapshot });

    const emitBound = (event: BackgroundTaskEvent) => this.emit(event);
    const stdoutPump = pumpTaskStream(entry, subprocess.stdout, emitBound);
    const stderrPump = pumpTaskStream(entry, subprocess.stderr, emitBound);

    void subprocess.exited
      .then(async (exitCode) => {
        await Promise.allSettled([stdoutPump, stderrPump]);
        this.clearTimeoutTimer(entry);
        entry.subprocess = null;
        entry.snapshot.exitCode = typeof exitCode === "number" ? exitCode : null;
        entry.snapshot.finishedAt = new Date().toISOString();
        if (entry.killedByUser) {
          entry.snapshot.status = "killed";
        } else if (exitCode === 0) {
          entry.snapshot.status = "completed";
        } else {
          entry.snapshot.status = "failed";
        }
        this.persistSnapshot(entry.snapshot);
        this.emit({ type: "finished", task: entry.snapshot });
        this.pruneFinishedHistory();
        this.drainQueue();
      })
      .catch((exitError) => {
        this.clearTimeoutTimer(entry);
        entry.subprocess = null;
        entry.snapshot.finishedAt = new Date().toISOString();
        entry.snapshot.status = entry.killedByUser ? "killed" : "failed";
        entry.snapshot.error =
          exitError instanceof Error ? exitError.message : String(exitError);
        this.persistSnapshot(entry.snapshot);
        this.emit({ type: "finished", task: entry.snapshot, message: entry.snapshot.error });
        this.pruneFinishedHistory();
        this.drainQueue();
      });
  }

  private drainQueue(): void {
    if (this.disposed) {
      return;
    }
    while (this.queue.length > 0 && this.countRunning() < this.maxConcurrent) {
      const nextId = this.queue.shift()!;
      const entry = this.entries.get(nextId);
      if (!entry || entry.snapshot.status !== "queued") {
        continue;
      }
      if (entry.externalStarter) {
        entry.externalStarter();
      } else {
        this.startShellEntry(entry);
      }
    }
  }

  enqueueShellTask(input: EnqueueShellTaskInput): BackgroundTaskSnapshot {
    const watchRegex = compileWatchPattern(input.watchPattern);
    const watchCooldownSeconds =
      typeof input.watchCooldownSeconds === "number" &&
      Number.isFinite(input.watchCooldownSeconds) &&
      input.watchCooldownSeconds >= 0
        ? Math.min(3600, input.watchCooldownSeconds)
        : watchRegex
          ? DEFAULT_WATCH_COOLDOWN_SECONDS
          : null;
    const taskId = input.id?.trim() || `bg-${randomUUID().slice(0, 8)}`;
    const nowIso = new Date().toISOString();
    const logPath = this.logDirectory ? join(this.logDirectory, `${taskId}.log`) : null;
    const entry: InternalTaskEntry = {
      snapshot: {
        id: taskId,
        kind: "shell_bg",
        label: input.label,
        command: input.command,
        threadId: input.threadId,
        branchId: input.branchId,
        status: "queued",
        isDaemon: Boolean(input.isDaemon),
        createdAt: nowIso,
        startedAt: null,
        finishedAt: null,
        exitCode: null,
        logPath,
        logTail: [],
        notificationTimeoutSeconds:
          typeof input.notificationTimeoutSeconds === "number" &&
          Number.isFinite(input.notificationTimeoutSeconds) &&
          input.notificationTimeoutSeconds > 0
            ? input.notificationTimeoutSeconds
            : null,
        watchPattern: watchRegex ? input.watchPattern!.trim() : null,
        watchCooldownSeconds,
        error: null,
      },
      launchConfig: input,
      externalStarter: null,
      externalCancel: null,
      watchRegex,
      lastWatchNotifyMs: 0,
      subprocess: null,
      timeoutTimer: null,
      killedByUser: false,
    };

    this.entries.set(taskId, entry);
    if (this.countRunning() < this.maxConcurrent) {
      this.startShellEntry(entry);
    } else {
      this.queue.push(taskId);
      this.persistSnapshot(entry.snapshot);
      this.emit({ type: "queued", task: entry.snapshot });
    }
    return cloneSnapshot(entry.snapshot);
  }

  acquireExternalSlot(input: AcquireExternalSlotInput): Promise<ExternalTaskSlot> {
    const taskId = input.id?.trim() || `${input.kind ?? "subagent"}-${randomUUID().slice(0, 8)}`;
    const nowIso = new Date().toISOString();
    let released = false;

    const releaseSlot = (
      status: "completed" | "failed" | "killed",
      error?: string,
    ): void => {
      if (released) {
        return;
      }
      released = true;
      const entry = this.entries.get(taskId);
      if (!entry) {
        return;
      }
      if (
        entry.snapshot.status === "completed" ||
        entry.snapshot.status === "failed" ||
        entry.snapshot.status === "killed"
      ) {
        return;
      }
      entry.snapshot.status = status;
      entry.snapshot.finishedAt = new Date().toISOString();
      if (error) {
        entry.snapshot.error = error;
      }
      this.persistSnapshot(entry.snapshot);
      this.emit({ type: "finished", task: entry.snapshot, message: error });
      this.pruneFinishedHistory();
      this.drainQueue();
    };

    return new Promise<ExternalTaskSlot>((resolveSlot) => {
      const startExternal = () => {
        if (this.disposed || entry.killedByUser) {
          releaseSlot("killed", "Cancelled before start.");
          resolveSlot({ taskId, release: releaseSlot });
          return;
        }
        entry.snapshot.status = "running";
        entry.snapshot.startedAt = new Date().toISOString();
        this.persistSnapshot(entry.snapshot);
        this.emit({ type: "started", task: entry.snapshot });
        resolveSlot({ taskId, release: releaseSlot });
      };

      const entry: InternalTaskEntry = {
        snapshot: {
          id: taskId,
          kind: input.kind ?? "subagent",
          label: input.label,
          threadId: input.threadId,
          branchId: input.branchId,
          status: "queued",
          isDaemon: false,
          createdAt: nowIso,
          startedAt: null,
          finishedAt: null,
          exitCode: null,
          logPath: null,
          logTail: [],
          notificationTimeoutSeconds: null,
          watchPattern: null,
          watchCooldownSeconds: null,
          error: null,
        },
        launchConfig: null,
        externalStarter: startExternal,
        externalCancel: () => {
          releaseSlot("killed", "Cancelled by user.");
          resolveSlot({ taskId, release: releaseSlot });
        },
        watchRegex: null,
        lastWatchNotifyMs: 0,
        subprocess: null,
        timeoutTimer: null,
        killedByUser: false,
      };

      this.entries.set(taskId, entry);
      if (this.countRunning() < this.maxConcurrent) {
        startExternal();
      } else {
        this.queue.push(taskId);
        this.persistSnapshot(entry.snapshot);
        this.emit({ type: "queued", task: entry.snapshot });
      }
    });
  }

  list(filter?: { threadId?: string; includeFinished?: boolean }): BackgroundTaskSnapshot[] {
    const includeFinished = filter?.includeFinished ?? false;
    const threadId = filter?.threadId?.trim() || null;
    const results: BackgroundTaskSnapshot[] = [];
    for (const entry of this.entries.values()) {
      if (threadId && entry.snapshot.threadId !== threadId) {
        continue;
      }
      if (
        !includeFinished &&
        (entry.snapshot.status === "completed" ||
          entry.snapshot.status === "failed" ||
          entry.snapshot.status === "killed")
      ) {
        continue;
      }
      results.push(cloneSnapshot(entry.snapshot));
    }
    return results.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  }

  get(taskId: string): BackgroundTaskSnapshot | null {
    const entry = this.entries.get(taskId);
    return entry ? cloneSnapshot(entry.snapshot) : null;
  }

  readLogTail(taskId: string, maxLines = 50): string[] {
    const entry = this.entries.get(taskId);
    if (!entry) {
      return [];
    }
    return readTaskLogTail(entry, maxLines);
  }

  sendInput(taskId: string, inputText: string): { ok: boolean; error?: string } {
    const entry = this.entries.get(taskId);
    if (!entry) {
      return { ok: false, error: "Task not found." };
    }
    if (entry.snapshot.status !== "running" || !entry.subprocess) {
      return { ok: false, error: `Task is not running (status: ${entry.snapshot.status}).` };
    }
    try {
      entry.subprocess.stdin.write(inputText);
      entry.subprocess.stdin.flush();
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  kill(taskId: string): { ok: boolean; status?: BackgroundTaskStatus; error?: string } {
    const entry = this.entries.get(taskId);
    if (!entry) {
      return { ok: false, error: "Task not found." };
    }
    if (entry.snapshot.status === "queued") {
      const queueIndex = this.queue.indexOf(taskId);
      if (queueIndex >= 0) {
        this.queue.splice(queueIndex, 1);
      }
      entry.killedByUser = true;
      if (entry.externalCancel) {
        entry.externalCancel();
        return { ok: true, status: "killed" };
      }
      entry.snapshot.status = "killed";
      entry.snapshot.finishedAt = new Date().toISOString();
      this.persistSnapshot(entry.snapshot);
      this.emit({ type: "finished", task: entry.snapshot, message: "Removed from queue." });
      this.pruneFinishedHistory();
      return { ok: true, status: "killed" };
    }
    if (entry.snapshot.status !== "running") {
      return { ok: false, error: `Task already finished (status: ${entry.snapshot.status}).` };
    }
    entry.killedByUser = true;
    this.clearTimeoutTimer(entry);
    if (entry.externalCancel && !entry.subprocess) {
      entry.externalCancel();
      return { ok: true, status: "killed" };
    }
    killProcessTree(entry.subprocess);
    return { ok: true, status: "running" };
  }

  dispose(): void {
    this.disposed = true;
    this.queue.length = 0;
    for (const entry of this.entries.values()) {
      this.clearTimeoutTimer(entry);
      if (entry.subprocess) {
        entry.killedByUser = true;
        killProcessTree(entry.subprocess);
        entry.subprocess = null;
      } else if (entry.externalCancel && (entry.snapshot.status === "queued" || entry.snapshot.status === "running")) {
        entry.killedByUser = true;
        entry.externalCancel();
      }
    }
  }
}
