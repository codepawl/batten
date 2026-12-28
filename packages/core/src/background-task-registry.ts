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
  watchPattern?: string | null;
  watchCooldownSeconds?: number | null;
  error?: string | null;
}

export interface BackgroundTaskEvent {
  type: "queued" | "started" | "output" | "timeout_notice" | "pattern_match" | "finished";
  task: BackgroundTaskSnapshot;
  message?: string;
  matchedLine?: string;
}

export interface BackgroundTaskStoreAdapter {
  upsertBackgroundTask(snapshot: BackgroundTaskSnapshot): void;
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
  watchPattern?: string;
  watchCooldownSeconds?: number;
}

export interface AcquireExternalSlotInput {
  id?: string;
  kind?: "subagent" | "turn";
  label: string;
  threadId: string;
  branchId: string;
}

export interface ExternalTaskSlot {
  taskId: string;
  release: (status: "completed" | "failed" | "killed", error?: string) => void;
}

export interface BackgroundTaskRegistryOptions {
  maxConcurrent?: number;
  logDirectory?: string | null;
  guardBinaryPath?: string | null;
  store?: BackgroundTaskStoreAdapter | null;
  onEvent?: (event: BackgroundTaskEvent) => void;
}

interface InternalTaskEntry {
  snapshot: BackgroundTaskSnapshot;
  launchConfig: EnqueueShellTaskInput | null;
  externalStarter: (() => void) | null;
  externalCancel: (() => void) | null;
  watchRegex: RegExp | null;
  lastWatchNotifyMs: number;
  subprocess: Bun.Subprocess<"pipe", "pipe", "pipe"> | null;
  timeoutTimer: ReturnType<typeof setTimeout> | null;
  killedByUser: boolean;
}

const MAX_LOG_RING_LINES = 200;
const MAX_FINISHED_HISTORY = 50;
const MAX_WATCH_PATTERN_LENGTH = 256;
const DEFAULT_WATCH_COOLDOWN_SECONDS = 5;
const MIN_CONCURRENT = 1;
const MAX_CONCURRENT = 32;
const DEFAULT_MAX_CONCURRENT = 4;

function clampMaxConcurrent(rawLimit: number): number {
  if (!Number.isFinite(rawLimit)) {
    return DEFAULT_MAX_CONCURRENT;
  }
  return Math.max(MIN_CONCURRENT, Math.min(MAX_CONCURRENT, Math.trunc(rawLimit)));
}

function compileWatchPattern(rawPattern: string | undefined): RegExp | null {
  if (typeof rawPattern !== "string") {
    return null;
  }
  const trimmed = rawPattern.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.length > MAX_WATCH_PATTERN_LENGTH) {
    throw new Error(`watchPattern exceeds maximum length of ${MAX_WATCH_PATTERN_LENGTH} characters.`);
  }
  try {
    return new RegExp(trimmed);
  } catch (error) {
    throw new Error(
      `Invalid watchPattern regex '${trimmed}': ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function collectPosixDescendantPids(rootPid: number): number[] {
  const visited = new Set<number>([rootPid]);
  const ordered: number[] = [];
  const queue: number[] = [rootPid];
  while (queue.length > 0 && ordered.length < 128) {
    const currentPid = queue.shift()!;
    try {
      const scan = Bun.spawnSync(["pgrep", "-P", String(currentPid)], {
        stdout: "pipe",
        stderr: "ignore",
      });
      if (scan.exitCode !== 0 || !scan.stdout) {
        continue;
      }
      const text = new TextDecoder().decode(scan.stdout);
      for (const rawLine of text.split(/\r?\n/)) {
        const childPid = Number.parseInt(rawLine.trim(), 10);
        if (Number.isInteger(childPid) && childPid > 0 && !visited.has(childPid)) {
          visited.add(childPid);
          ordered.push(childPid);
          queue.push(childPid);
        }
      }
    } catch {
      break;
    }
  }
  return ordered;
}

function killProcessTree(subprocess: Bun.Subprocess<"pipe", "pipe", "pipe"> | null): void {
  if (!subprocess) {
    return;
  }
  const processId = subprocess.pid;
  if (typeof processId === "number" && processId > 0) {
    if (process.platform === "win32") {
      try {
        Bun.spawnSync(["taskkill", "/T", "/F", "/PID", String(processId)], {
          stdout: "ignore",
          stderr: "ignore",
        });
      } catch {
        // Fall through to subprocess.kill().
      }
    } else {
      const descendants = collectPosixDescendantPids(processId);
      for (let index = descendants.length - 1; index >= 0; index -= 1) {
        try {
          process.kill(descendants[index]!, "SIGKILL");
        } catch {
          // Child may have already exited.
        }
      }
      try {
        process.kill(-processId, "SIGKILL");
      } catch {
        // Process group may not exist or already exited.
      }
    }
  }
  try {
    subprocess.kill(process.platform === "win32" ? undefined : "SIGKILL");
  } catch {
    // Process may already have exited.
  }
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
    if (entry.watchRegex && parts.length > 0 && entry.snapshot.status === "running") {
      const cooldownSeconds =
        entry.snapshot.watchCooldownSeconds ?? DEFAULT_WATCH_COOLDOWN_SECONDS;
      const cooldownMs = Math.max(0, cooldownSeconds * 1000);
      const nowMs = Date.now();
      if (nowMs - entry.lastWatchNotifyMs >= cooldownMs) {
        const matchedLine = parts.find((line) => entry.watchRegex!.test(line));
        if (matchedLine) {
          entry.lastWatchNotifyMs = nowMs;
          this.emit({
            type: "pattern_match",
            task: entry.snapshot,
            matchedLine: matchedLine.slice(0, 600),
            message: `Task '${entry.snapshot.label}' matched pattern '${entry.snapshot.watchPattern ?? ""}'.`,
          });
        }
      }
    }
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
