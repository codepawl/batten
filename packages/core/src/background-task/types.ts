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

export interface InternalTaskEntry {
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

export const MAX_LOG_RING_LINES = 200;
export const MAX_FINISHED_HISTORY = 50;
export const MAX_WATCH_PATTERN_LENGTH = 256;
export const DEFAULT_WATCH_COOLDOWN_SECONDS = 5;
export const MIN_CONCURRENT = 1;
export const MAX_CONCURRENT = 32;
export const DEFAULT_MAX_CONCURRENT = 4;
