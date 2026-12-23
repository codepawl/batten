import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { dirname } from "node:path";

export type TraceKind =
  | "guard_check"
  | "approval_decision"
  | "classifier_call"
  | "driver_turn"
  | "workspace_op"
  | "verify_gate"
  | "critic_review"
  | "mcp_sync"
  | "daemon_error";

export interface TraceEvent {
  traceId: string;
  timestamp: string;
  kind: TraceKind;
  threadId?: string;
  branchId?: string;
  durationMs?: number;
  outcome?: string;
  rule?: string | null;
  detail?: string;
  error?: string;
  meta?: Record<string, unknown>;
}

export type TraceEmitInput = Omit<TraceEvent, "traceId" | "timestamp"> & {
  traceId?: string;
  timestamp?: string;
};

export interface TraceFilter {
  threadId?: string;
  branchId?: string;
  kind?: TraceKind;
  limit?: number;
}

export interface TraceStats {
  buffered: number;
  totalEmitted: number;
  writeErrorCount: number;
  countsByKind: Partial<Record<TraceKind, number>>;
}

export interface TraceBusOptions {
  maxEntries?: number;
  filePath?: string;
  maxFileBytes?: number;
  maxRotatedFiles?: number;
}

export type TraceSubscriber = (event: TraceEvent) => void;

const DEFAULT_MAX_ENTRIES = 2000;
const DEFAULT_MAX_FILE_BYTES = 5 * 1024 * 1024;
const DEFAULT_MAX_ROTATED_FILES = 3;

function matchesFilter(event: TraceEvent, filter?: TraceFilter): boolean {
  if (!filter) {
    return true;
  }
  if (filter.kind && event.kind !== filter.kind) {
    return false;
  }
  if (filter.threadId && event.threadId !== filter.threadId) {
    return false;
  }
  if (filter.branchId && event.branchId !== filter.branchId) {
    return false;
  }
  return true;
}

export class TraceBus {
  private readonly maxEntries: number;
  private readonly filePath: string | null;
  private readonly maxFileBytes: number;
  private readonly maxRotatedFiles: number;
  private readonly buffer: TraceEvent[] = [];
  private readonly subscribers = new Set<TraceSubscriber>();
  private readonly countsByKind: Partial<Record<TraceKind, number>> = {};
  private totalEmitted = 0;
  private writeErrorCount = 0;

  constructor(options: TraceBusOptions = {}) {
    this.maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
    this.filePath = options.filePath ?? null;
    this.maxFileBytes = Math.max(1024, options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES);
    this.maxRotatedFiles = Math.max(1, options.maxRotatedFiles ?? DEFAULT_MAX_ROTATED_FILES);
    if (this.filePath) {
      this.hydrateFromFile(this.filePath);
    }
  }

  private hydrateFromFile(targetPath: string): void {
    try {
      if (!existsSync(targetPath)) {
        return;
      }
      const loaded = TraceBus.readFromFile(targetPath, { limit: this.maxEntries });
      for (const event of loaded) {
        this.buffer.push(event);
        this.totalEmitted += 1;
        this.countsByKind[event.kind] = (this.countsByKind[event.kind] ?? 0) + 1;
      }
    } catch {
      // Never fail startup on an unreadable trace log.
    }
  }

  subscribe(listener: TraceSubscriber): () => void {
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  }

  emit(input: TraceEmitInput): TraceEvent {
    const event: TraceEvent = {
      ...input,
      traceId: input.traceId ?? randomUUID(),
      timestamp: input.timestamp ?? new Date().toISOString(),
    };

    this.totalEmitted += 1;
    this.countsByKind[event.kind] = (this.countsByKind[event.kind] ?? 0) + 1;
    this.buffer.push(event);
    if (this.buffer.length > this.maxEntries) {
      this.buffer.splice(0, this.buffer.length - this.maxEntries);
    }

    if (this.filePath) {
      this.appendToFile(this.filePath, event);
    }

    for (const subscriber of this.subscribers) {
      try {
        subscriber(event);
      } catch {
        // Subscriber errors must never break the caller path.
      }
    }

    return event;
  }

  query(filter?: TraceFilter): TraceEvent[] {
    const rawLimit = filter?.limit ?? 100;
    const limit = Math.max(1, Math.min(this.maxEntries, Math.trunc(rawLimit)));
    const matched = this.buffer.filter((event) => matchesFilter(event, filter));
    if (matched.length <= limit) {
      return matched;
    }
    return matched.slice(matched.length - limit);
  }

  getStats(): TraceStats {
    return {
      buffered: this.buffer.length,
      totalEmitted: this.totalEmitted,
      writeErrorCount: this.writeErrorCount,
      countsByKind: { ...this.countsByKind },
    };
  }

  private rotateFileIfNeeded(targetPath: string, incomingBytes: number): void {
    if (!existsSync(targetPath)) {
      return;
    }
    const size = statSync(targetPath).size;
    if (size + incomingBytes <= this.maxFileBytes) {
      return;
    }
    const oldestPath = `${targetPath}.${this.maxRotatedFiles}`;
    if (existsSync(oldestPath)) {
      unlinkSync(oldestPath);
    }
    for (let index = this.maxRotatedFiles - 1; index >= 1; index -= 1) {
      const sourcePath = `${targetPath}.${index}`;
      const destinationPath = `${targetPath}.${index + 1}`;
      if (existsSync(sourcePath)) {
        renameSync(sourcePath, destinationPath);
      }
    }
    renameSync(targetPath, `${targetPath}.1`);
  }

  private appendToFile(targetPath: string, event: TraceEvent): void {
    try {
      mkdirSync(dirname(targetPath), { recursive: true });
      const line = `${JSON.stringify(event)}\n`;
      this.rotateFileIfNeeded(targetPath, Buffer.byteLength(line, "utf8"));
      appendFileSync(targetPath, line, "utf8");
    } catch {
      this.writeErrorCount += 1;
    }
  }

  static readFromFile(filePath: string, filter?: TraceFilter): TraceEvent[] {
    if (!existsSync(filePath)) {
      return [];
    }
    const content = readFileSync(filePath, "utf8");
    const lines = content.split(/\r?\n/);
    const matched: TraceEvent[] = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) {
        continue;
      }
      try {
        const parsed = JSON.parse(trimmed) as TraceEvent;
        if (
          parsed &&
          typeof parsed === "object" &&
          typeof parsed.traceId === "string" &&
          typeof parsed.kind === "string" &&
          matchesFilter(parsed, filter)
        ) {
          matched.push(parsed);
        }
      } catch {
        // Ignore truncated or corrupt lines safely.
      }
    }
    const rawLimit = filter?.limit ?? 100;
    const limit = Math.max(1, Math.min(DEFAULT_MAX_ENTRIES, Math.trunc(rawLimit)));
    if (matched.length <= limit) {
      return matched;
    }
    return matched.slice(matched.length - limit);
  }
}
