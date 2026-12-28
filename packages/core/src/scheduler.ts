import { randomUUID } from "node:crypto";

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

interface ParsedCronField {
  values: Set<number>;
}

const MAX_TIMEOUT_MS = 2_147_483_000;
const MAX_CRON_SEARCH_MINUTES = 366 * 24 * 60;

function parseCronField(rawField: string, min: number, max: number): ParsedCronField {
  const values = new Set<number>();
  const parts = rawField.split(",").map((part) => part.trim()).filter((part) => part.length > 0);
  if (parts.length === 0) {
    throw new Error(`Invalid empty cron field: '${rawField}'`);
  }

  for (const part of parts) {
    const stepSplit = part.split("/");
    if (stepSplit.length > 2) {
      throw new Error(`Invalid cron step syntax: '${part}'`);
    }
    const base = stepSplit[0]!;
    const step = stepSplit[1] !== undefined ? Number(stepSplit[1]) : 1;
    if (!Number.isInteger(step) || step <= 0) {
      throw new Error(`Invalid cron step value: '${part}'`);
    }

    let rangeStart = min;
    let rangeEnd = max;
    if (base !== "*") {
      const rangeParts = base.split("-");
      if (rangeParts.length === 1) {
        const single = Number(rangeParts[0]);
        if (!Number.isInteger(single) || single < min || single > max) {
          throw new Error(`Cron value out of range (${min}-${max}): '${base}'`);
        }
        rangeStart = single;
        rangeEnd = stepSplit[1] !== undefined ? max : single;
      } else if (rangeParts.length === 2) {
        const startVal = Number(rangeParts[0]);
        const endVal = Number(rangeParts[1]);
        if (
          !Number.isInteger(startVal) ||
          !Number.isInteger(endVal) ||
          startVal < min ||
          endVal > max ||
          startVal > endVal
        ) {
          throw new Error(`Cron range out of bounds (${min}-${max}): '${base}'`);
        }
        rangeStart = startVal;
        rangeEnd = endVal;
      } else {
        throw new Error(`Invalid cron range: '${part}'`);
      }
    }

    for (let current = rangeStart; current <= rangeEnd; current += step) {
      values.add(current);
    }
  }

  if (values.size === 0) {
    throw new Error(`Cron field matched no values: '${rawField}'`);
  }
  return { values };
}

export function computeNextCronTime(
  expression: string,
  afterMs: number,
  options?: { exactTiming?: boolean; jitterMs?: number },
): Date {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) {
    throw new Error(`Expected 5-field cron expression, received '${expression}'.`);
  }
  const minuteField = parseCronField(fields[0]!, 0, 59);
  const hourField = parseCronField(fields[1]!, 0, 23);
  const domField = parseCronField(fields[2]!, 1, 31);
  const monthField = parseCronField(fields[3]!, 1, 12);
  const dowField = parseCronField(fields[4]!, 0, 6);

  const cursor = new Date(afterMs);
  cursor.setSeconds(0, 0);
  cursor.setMinutes(cursor.getMinutes() + 1);

  for (let offset = 0; offset < MAX_CRON_SEARCH_MINUTES; offset += 1) {
    if (
      monthField.values.has(cursor.getMonth() + 1) &&
      domField.values.has(cursor.getDate()) &&
      dowField.values.has(cursor.getDay()) &&
      hourField.values.has(cursor.getHours()) &&
      minuteField.values.has(cursor.getMinutes())
    ) {
      const jitterOffset =
        options?.exactTiming === true
          ? 0
          : typeof options?.jitterMs === "number"
            ? Math.max(0, options.jitterMs)
            : Math.floor(Math.random() * 15_000);
      return new Date(cursor.getTime() + jitterOffset);
    }
    cursor.setMinutes(cursor.getMinutes() + 1);
  }
  throw new Error(`No upcoming cron time found within 366 days for '${expression}'.`);
}

export class SchedulerEngine {
  private readonly store: ScheduleStoreAdapter | null;
  private readonly onFire: ((record: ScheduleRecord) => void | Promise<void>) | null;
  private readonly onChanged: (() => void) | null;
  private readonly now: () => number;
  private readonly memoryRecords = new Map<string, ScheduleRecord>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private appOpen = true;
  private allowCronWhenClosed = false;
  private disposed = false;

  constructor(options: SchedulerEngineOptions = {}) {
    this.store = options.store ?? null;
    this.onFire = options.onFire ?? null;
    this.onChanged = options.onChanged ?? null;
    this.now = options.now ?? (() => Date.now());
  }

  private saveRecord(record: ScheduleRecord): void {
    this.memoryRecords.set(record.id, { ...record });
    this.store?.upsertSchedule(record);
  }

  private notifyChanged(): void {
    if (!this.onChanged) {
      return;
    }
    try {
      this.onChanged();
    } catch {
      // Ignore subscriber errors.
    }
  }

  private clearTimer(scheduleId: string): void {
    const existing = this.timers.get(scheduleId);
    if (existing) {
      clearTimeout(existing);
      this.timers.delete(scheduleId);
    }
  }

  private shouldRunCronNow(): boolean {
    return this.appOpen || this.allowCronWhenClosed;
  }

  private isExpired(record: ScheduleRecord): boolean {
    if (!record.expiresAt) {
      return false;
    }
    const expiresMs = Date.parse(record.expiresAt);
    return Number.isFinite(expiresMs) && this.now() >= expiresMs;
  }

  private expireRecord(record: ScheduleRecord): void {
    this.clearTimer(record.id);
    record.status = "expired";
    record.nextFireAt = null;
    record.updatedAt = new Date(this.now()).toISOString();
    this.saveRecord(record);
    this.notifyChanged();
  }

  private armSchedule(record: ScheduleRecord): void {
    this.clearTimer(record.id);
    if (this.disposed || record.status !== "active" || !record.nextFireAt) {
      return;
    }
    if (this.isExpired(record)) {
      this.expireRecord(record);
      return;
    }
    if (record.kind === "cron" && !this.shouldRunCronNow()) {
      return;
    }
    const targetMs = Date.parse(record.nextFireAt);
    if (!Number.isFinite(targetMs)) {
      return;
    }
    const delayMs = Math.max(0, Math.min(MAX_TIMEOUT_MS, targetMs - this.now()));
    const handle = setTimeout(() => {
      this.timers.delete(record.id);
      if (Date.parse(record.nextFireAt ?? "") - this.now() > 1_000) {
        this.armSchedule(record);
        return;
      }
      this.handleFire(record.id);
    }, delayMs);
    this.timers.set(record.id, handle);
  }

  private handleFire(scheduleId: string): void {
    const record = this.memoryRecords.get(scheduleId);
    if (!record || record.status !== "active" || this.disposed) {
      return;
    }
    if (this.isExpired(record)) {
      this.expireRecord(record);
      return;
    }
    const firedNowIso = new Date(this.now()).toISOString();
    const nextFiredCount = record.firedCount + 1;
    record.firedCount = nextFiredCount;
    record.lastRunAt = firedNowIso;
    record.updatedAt = firedNowIso;

    if (record.kind === "timer") {
      record.status = "fired";
      record.nextFireAt = null;
      this.saveRecord(record);
    } else if (
      record.maxIterations !== null &&
      nextFiredCount >= record.maxIterations
    ) {
      record.status = "fired";
      record.nextFireAt = null;
      this.saveRecord(record);
    } else if (record.cronExpression) {
      const nextDate = computeNextCronTime(record.cronExpression, this.now(), {
        exactTiming: record.exactTiming,
      });
      const expiresMs = record.expiresAt ? Date.parse(record.expiresAt) : NaN;
      if (Number.isFinite(expiresMs) && nextDate.getTime() >= expiresMs) {
        record.status = "expired";
        record.nextFireAt = null;
        this.saveRecord(record);
      } else {
        record.nextFireAt = nextDate.toISOString();
        this.saveRecord(record);
        this.armSchedule(record);
      }
    }

    const snapshot = { ...record };
    this.notifyChanged();
    if (this.onFire) {
      Promise.resolve(this.onFire(snapshot)).catch(() => {
        // Ignore downstream wakeup errors so remaining schedules keep firing.
      });
    }
  }

  start(): void {
    if (this.store) {
      const persisted = this.store.listSchedules();
      for (const record of persisted) {
        this.memoryRecords.set(record.id, { ...record });
      }
    }
    for (const record of this.memoryRecords.values()) {
      if (record.status !== "active") {
        continue;
      }
      if (this.isExpired(record)) {
        this.expireRecord(record);
        continue;
      }
      if (record.kind === "cron" && record.cronExpression) {
        const parsedMs = record.nextFireAt ? Date.parse(record.nextFireAt) : NaN;
        if (!Number.isFinite(parsedMs) || parsedMs < this.now()) {
          const nextDate = computeNextCronTime(record.cronExpression, this.now(), {
            exactTiming: record.exactTiming,
          });
          const expiresMs = record.expiresAt ? Date.parse(record.expiresAt) : NaN;
          if (Number.isFinite(expiresMs) && nextDate.getTime() >= expiresMs) {
            this.expireRecord(record);
            continue;
          }
          record.nextFireAt = nextDate.toISOString();
          record.updatedAt = new Date(this.now()).toISOString();
          this.saveRecord(record);
        }
      }
      this.armSchedule(record);
    }
  }

  setAppOpenState(isAppOpen: boolean, allowCronWhenClosed: boolean): void {
    const previouslyAllowed = this.shouldRunCronNow();
    this.appOpen = isAppOpen;
    this.allowCronWhenClosed = allowCronWhenClosed;
    const nowAllowed = this.shouldRunCronNow();
    if (previouslyAllowed === nowAllowed) {
      return;
    }
    let touchedCron = false;
    for (const record of this.memoryRecords.values()) {
      if (record.kind !== "cron" || record.status !== "active") {
        continue;
      }
      touchedCron = true;
      if (!nowAllowed) {
        this.clearTimer(record.id);
      } else {
        if (record.cronExpression) {
          const parsedMs = record.nextFireAt ? Date.parse(record.nextFireAt) : NaN;
          if (!Number.isFinite(parsedMs) || parsedMs < this.now()) {
            record.nextFireAt = computeNextCronTime(record.cronExpression, this.now(), {
              exactTiming: record.exactTiming,
            }).toISOString();
            record.updatedAt = new Date(this.now()).toISOString();
            this.saveRecord(record);
          }
        }
        this.armSchedule(record);
      }
    }
    if (touchedCron) {
      this.notifyChanged();
    }
  }

  createSchedule(input: CreateScheduleInput): ScheduleRecord {
    const hasDuration = typeof input.durationSeconds === "number";
    const hasCron = typeof input.cronExpression === "string" && input.cronExpression.trim().length > 0;
    if (hasDuration === hasCron) {
      throw new Error("Provide exactly one of durationSeconds or cronExpression.");
    }
    const prompt = input.prompt.trim();
    if (prompt.length === 0) {
      throw new Error("Schedule prompt cannot be empty.");
    }

    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    let activeForThread = 0;
    for (const existing of this.memoryRecords.values()) {
      if (
        existing.threadId === input.threadId &&
        (existing.status === "active" || existing.status === "paused")
      ) {
        activeForThread += 1;
      }
    }
    if (activeForThread >= MAX_ACTIVE_SCHEDULES_PER_THREAD) {
      throw new Error(
        `Maximum of ${MAX_ACTIVE_SCHEDULES_PER_THREAD} active schedules per thread reached.`,
      );
    }
    let expiresAt: string | null = null;
    if (typeof input.expiresAt === "string" && input.expiresAt.trim().length > 0) {
      const parsedExpires = Date.parse(input.expiresAt.trim());
      if (Number.isFinite(parsedExpires)) {
        expiresAt = new Date(parsedExpires).toISOString();
      }
    } else if (
      typeof input.expiresInHours === "number" &&
      Number.isFinite(input.expiresInHours) &&
      input.expiresInHours > 0
    ) {
      expiresAt = new Date(nowMs + input.expiresInHours * 3_600_000).toISOString();
    }
    let kind: ScheduleKind = "timer";
    let durationSeconds: number | null = null;
    let cronExpression: string | null = null;
    let nextFireAt: string;

    if (hasDuration) {
      const clampedDuration = Math.max(0.05, Math.min(86_400 * 7, input.durationSeconds!));
      kind = "timer";
      durationSeconds = clampedDuration;
      nextFireAt = new Date(nowMs + clampedDuration * 1000).toISOString();
    } else {
      kind = "cron";
      cronExpression = input.cronExpression!.trim();
      nextFireAt = computeNextCronTime(cronExpression, nowMs, {
        exactTiming: Boolean(input.exactTiming),
      }).toISOString();
    }

    const record: ScheduleRecord = {
      id: input.id?.trim() || `sched-${randomUUID().slice(0, 8)}`,
      threadId: input.threadId,
      branchId: input.branchId,
      kind,
      cronExpression,
      durationSeconds,
      nextFireAt,
      prompt,
      timerCondition: input.timerCondition?.trim() || "never",
      exactTiming: Boolean(input.exactTiming),
      isDaemon: Boolean(input.isDaemon),
      maxIterations:
        typeof input.maxIterations === "number" &&
        Number.isInteger(input.maxIterations) &&
        input.maxIterations > 0
          ? input.maxIterations
          : null,
      firedCount: 0,
      status: "active",
      executionMode: input.executionMode === "isolated" ? "isolated" : "in_thread",
      profileId: input.profileId?.trim() || null,
      model: input.model?.trim() || null,
      expiresAt,
      lastRunAt: null,
      lastOutcome: null,
      lastError: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    this.saveRecord(record);
    this.armSchedule(record);
    this.notifyChanged();
    return { ...record };
  }

  recordRunOutcome(
    id: string,
    outcome: ScheduleRunOutcome,
    errorMessage?: string | null,
  ): void {
    const record = this.memoryRecords.get(id);
    if (!record) {
      return;
    }
    const nowIso = new Date(this.now()).toISOString();
    record.lastRunAt = nowIso;
    record.lastOutcome = outcome;
    record.lastError = errorMessage?.trim() || null;
    record.updatedAt = nowIso;
    this.saveRecord(record);
    this.notifyChanged();
  }

  notifyMessageArrived(threadId: string, senderId?: string): string[] {
    const cancelled: string[] = [];
    const nowIso = new Date(this.now()).toISOString();
    for (const record of this.memoryRecords.values()) {
      if (record.kind !== "timer" || record.status !== "active" || record.threadId !== threadId) {
        continue;
      }
      const matchesAny = record.timerCondition === "any";
      const matchesSender = Boolean(senderId && record.timerCondition === senderId);
      if (!matchesAny && !matchesSender) {
        continue;
      }
      this.clearTimer(record.id);
      record.status = "cancelled";
      record.nextFireAt = null;
      record.updatedAt = nowIso;
      this.saveRecord(record);
      cancelled.push(record.id);
    }
    if (cancelled.length > 0) {
      this.notifyChanged();
    }
    return cancelled;
  }

  cancelSchedule(id: string): boolean {
    const record = this.memoryRecords.get(id);
    if (!record) {
      return false;
    }
    this.clearTimer(id);
    record.status = "cancelled";
    record.nextFireAt = null;
    record.updatedAt = new Date(this.now()).toISOString();
    this.saveRecord(record);
    this.notifyChanged();
    return true;
  }

  pauseSchedule(id: string): boolean {
    const record = this.memoryRecords.get(id);
    if (!record || record.status !== "active") {
      return false;
    }
    this.clearTimer(id);
    record.status = "paused";
    record.updatedAt = new Date(this.now()).toISOString();
    this.saveRecord(record);
    this.notifyChanged();
    return true;
  }

  resumeSchedule(id: string): boolean {
    const record = this.memoryRecords.get(id);
    if (!record || record.status !== "paused") {
      return false;
    }
    record.status = "active";
    if (record.kind === "cron" && record.cronExpression) {
      const parsedMs = record.nextFireAt ? Date.parse(record.nextFireAt) : NaN;
      if (!Number.isFinite(parsedMs) || parsedMs < this.now()) {
        record.nextFireAt = computeNextCronTime(record.cronExpression, this.now(), {
          exactTiming: record.exactTiming,
        }).toISOString();
      }
    }
    record.updatedAt = new Date(this.now()).toISOString();
    this.saveRecord(record);
    this.armSchedule(record);
    this.notifyChanged();
    return true;
  }

  isCronPausedByAppClose(record: ScheduleRecord): boolean {
    return record.kind === "cron" && record.status === "active" && !this.shouldRunCronNow();
  }

  getSchedule(id: string): ScheduleRecord | null {
    const record = this.memoryRecords.get(id);
    return record ? { ...record } : null;
  }

  list(filter?: { threadId?: string; status?: ScheduleStatus }): ScheduleRecord[] {
    const results: ScheduleRecord[] = [];
    for (const record of this.memoryRecords.values()) {
      if (filter?.threadId && record.threadId !== filter.threadId) {
        continue;
      }
      if (filter?.status && record.status !== filter.status) {
        continue;
      }
      results.push({ ...record });
    }
    return results.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  }

  dispose(): void {
    this.disposed = true;
    for (const handle of this.timers.values()) {
      clearTimeout(handle);
    }
    this.timers.clear();
  }
}
