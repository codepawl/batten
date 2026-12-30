export type ScheduleKind = "timer" | "cron";
export type ScheduleStatus = "active" | "paused" | "fired" | "cancelled" | "expired";
export type ScheduleExecutionMode = "in_thread" | "isolated";
export type ScheduleRunOutcome = "ok" | "silent" | "error";

export const MAX_ACTIVE_SCHEDULES_PER_THREAD = 50;

export interface ScheduleRecord {
  id: string;
  threadId: string;
  branchId: string;
  kind: ScheduleKind;
  cronExpression: string | null;
  durationSeconds: number | null;
  nextFireAt: string | null;
  prompt: string;
  timerCondition: string;
  exactTiming: boolean;
  isDaemon: boolean;
  maxIterations: number | null;
  firedCount: number;
  status: ScheduleStatus;
  executionMode: ScheduleExecutionMode;
  profileId: string | null;
  model: string | null;
  expiresAt: string | null;
  lastRunAt: string | null;
  lastOutcome: ScheduleRunOutcome | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduleStoreAdapter {
  upsertSchedule(record: ScheduleRecord): void;
  getSchedule(id: string): ScheduleRecord | null;
  listSchedules(filter?: { threadId?: string; status?: ScheduleStatus }): ScheduleRecord[];
  deleteSchedule(id: string): boolean;
}

export interface CreateScheduleInput {
  id?: string;
  threadId: string;
  branchId: string;
  durationSeconds?: number;
  cronExpression?: string;
  prompt: string;
  timerCondition?: string;
  exactTiming?: boolean;
  isDaemon?: boolean;
  maxIterations?: number;
  executionMode?: ScheduleExecutionMode;
  profileId?: string | null;
  model?: string | null;
  expiresAt?: string | null;
  expiresInHours?: number | null;
}

export interface SchedulerEngineOptions {
  store?: ScheduleStoreAdapter | null;
  onFire?: (record: ScheduleRecord) => void | Promise<void>;
  onChanged?: () => void;
  now?: () => number;
}
