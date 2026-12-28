import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

export type BackgroundTaskKind = "shell_bg" | "subagent" | "terminal" | "turn";
export type BackgroundTaskStatus = "queued" | "running" | "completed" | "failed" | "killed";

export interface BackgroundTaskSnapshot {
  id: string;
  kind: BackgroundTaskKind;
  label: string;
  command?: string;
  threadId: string;
  branchId: string;
  status: BackgroundTaskStatus;
  isDaemon: boolean;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  exitCode: number | null;
  logPath: string | null;
  logTail: string[];
  notificationTimeoutSeconds: number | null;
  error?: string | null;
}

export interface BackgroundTaskEvent {
  type: "queued" | "started" | "output" | "timeout_notice" | "finished";
  task: BackgroundTaskSnapshot;
  message?: string;
}

export interface EnqueueShellTaskInput {
  id?: string;
  label: string;
  command: string;
  argv: string[];
  cwd: string;
  env?: Record<string, string>;
  threadId: string;
  branchId: string;
  isDaemon?: boolean;
  notificationTimeoutSeconds?: number;
}

export interface BackgroundTaskRegistryOptions {
  maxConcurrent?: number;
  logDirectory?: string | null;
  onEvent?: (event: BackgroundTaskEvent) => void;
}

interface InternalTaskEntry {
  snapshot: BackgroundTaskSnapshot;
  launchConfig: EnqueueShellTaskInput | null;
  subprocess: Bun.Subprocess<"pipe", "pipe", "pipe"> | null;
  timeoutTimer: ReturnType<typeof setTimeout> | null;
  killedByUser: boolean;
}

const MAX_LOG_RING_LINES = 200;
const MAX_FINISHED_HISTORY = 50;
const MIN_CONCURRENT = 1;
const MAX_CONCURRENT = 32;
const DEFAULT_MAX_CONCURRENT = 4;

function clampMaxConcurrent(rawLimit: number): number {
  if (!Number.isFinite(rawLimit)) {
    return DEFAULT_MAX_CONCURRENT;
  }
  return Math.max(MIN_CONCURRENT, Math.min(MAX_CONCURRENT, Math.trunc(rawLimit)));
}

function cloneSnapshot(snapshot: BackgroundTaskSnapshot): BackgroundTaskSnapshot {
  return {
    ...snapshot,
    logTail: [...snapshot.logTail],
  };
}

export class BackgroundTaskRegistry {
  private maxConcurrent: number;
  private readonly logDirectory: string | null;
  private readonly onEvent: ((event: BackgroundTaskEvent) => void) | null;
  private readonly entries = new Map<string, InternalTaskEntry>();
  private readonly queue: string[] = [];
  private disposed = false;

  constructor(options: BackgroundTaskRegistryOptions = {}) {
    this.maxConcurrent = clampMaxConcurrent(options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT);
    this.logDirectory = options.logDirectory ?? null;
    this.onEvent = options.onEvent ?? null;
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

  private appendOutputLines(entry: InternalTaskEntry, chunkText: string): void {
    if (!chunkText) {
      return;
    }
    const normalized = chunkText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const parts = normalized.split("\n").filter((line) => line.length > 0);
    for (const line of parts) {
      entry.snapshot.logTail.push(line);
    }
    if (entry.snapshot.logTail.length > MAX_LOG_RING_LINES) {
      entry.snapshot.logTail.splice(0, entry.snapshot.logTail.length - MAX_LOG_RING_LINES);
    }
    if (entry.snapshot.logPath) {
      try {
        mkdirSync(dirname(entry.snapshot.logPath), { recursive: true });
        appendFileSync(entry.snapshot.logPath, chunkText, "utf8");
      } catch {
        // Ignore transient log write failures.
      }
    }
    this.emit({ type: "output", task: entry.snapshot, message: chunkText });
  }

  private async pumpStream(
    entry: InternalTaskEntry,
    stream: ReadableStream<Uint8Array> | null,
  ): Promise<void> {
    if (!stream) {
      return;
    }
    const decoder = new TextDecoder();
    const reader = stream.getReader();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) {
          break;
        }
        if (value && value.byteLength > 0) {
          this.appendOutputLines(entry, decoder.decode(value, { stream: true }));
        }
      }
      const trailing = decoder.decode();
      if (trailing.length > 0) {
        this.appendOutputLines(entry, trailing);
      }
    } catch {
      // Ignore stream cancellation errors during kill/dispose.
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // Ignore double-release.
      }
    }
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
      subprocess = Bun.spawn(config.argv, {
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

    const stdoutPump = this.pumpStream(entry, subprocess.stdout);
    const stderrPump = this.pumpStream(entry, subprocess.stderr);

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
      this.startShellEntry(entry);
    }
  }

  enqueueShellTask(input: EnqueueShellTaskInput): BackgroundTaskSnapshot {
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
        error: null,
      },
      launchConfig: input,
      subprocess: null,
      timeoutTimer: null,
      killedByUser: false,
    };

    this.entries.set(taskId, entry);
    if (this.countRunning() < this.maxConcurrent) {
      this.startShellEntry(entry);
    } else {
      this.queue.push(taskId);
      this.emit({ type: "queued", task: entry.snapshot });
    }
    return cloneSnapshot(entry.snapshot);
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
    const clampedLines = Math.max(1, Math.min(500, Math.trunc(maxLines)));
    if (entry.snapshot.logTail.length > 0) {
      return entry.snapshot.logTail.slice(-clampedLines);
    }
    if (entry.snapshot.logPath && existsSync(entry.snapshot.logPath)) {
      try {
        const content = readFileSync(entry.snapshot.logPath, "utf8");
        return content
          .replace(/\r\n/g, "\n")
          .split("\n")
          .filter((line) => line.length > 0)
          .slice(-clampedLines);
      } catch {
        return [];
      }
    }
    return [];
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
      entry.snapshot.status = "killed";
      entry.snapshot.finishedAt = new Date().toISOString();
      this.emit({ type: "finished", task: entry.snapshot, message: "Removed from queue." });
      this.pruneFinishedHistory();
      return { ok: true, status: "killed" };
    }
    if (entry.snapshot.status !== "running") {
      return { ok: false, error: `Task already finished (status: ${entry.snapshot.status}).` };
    }
    entry.killedByUser = true;
    this.clearTimeoutTimer(entry);
    try {
      entry.subprocess?.kill();
    } catch {
      // Process may already have exited.
    }
    return { ok: true, status: "running" };
  }

  dispose(): void {
    this.disposed = true;
    this.queue.length = 0;
    for (const entry of this.entries.values()) {
      this.clearTimeoutTimer(entry);
      if (entry.subprocess) {
        entry.killedByUser = true;
        try {
          entry.subprocess.kill();
        } catch {
          // Ignore kill errors during shutdown.
        }
        entry.subprocess = null;
      }
    }
  }
}
