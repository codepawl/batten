import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import type { TraceBus } from "@batten/core";

export interface GuardCheckInput {
  tool: string;
  command?: string;
  paths?: string[];
  disabledRules?: string[];
}

export interface GuardCheckResult {
  available: boolean;
  action: "allow" | "deny" | "ask";
  rule: string | null;
  reason: string | null;
  durationUs: number;
  roundTripMs: number;
}

export interface GuardGlobInput {
  root: string;
  pattern: string;
  limit?: number;
}

export interface GuardGlobResult {
  available: boolean;
  files: string[];
  truncated: boolean;
  durationUs: number;
  roundTripMs: number;
}

export interface GuardGrepInput {
  root: string;
  path?: string;
  pattern: string;
  caseSensitive?: boolean;
  limit?: number;
}

export interface GuardGrepResult {
  available: boolean;
  matches: string[];
  truncated: boolean;
  durationUs: number;
  roundTripMs: number;
}

export interface GuardClientOptions {
  traceBus?: TraceBus | null;
  requestTimeoutMs?: number;
  maxRespawnsPerWindow?: number;
  respawnWindowMs?: number;
}

export interface GuardMetrics {
  available: boolean;
  totalChecks: number;
  timeoutCount: number;
  errorCount: number;
  respawnCount: number;
  circuitOpen: boolean;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
}

interface PendingGuardRequest {
  kind: "guard" | "glob" | "grep";
  startedAt: number;
  tool: string;
  timer: ReturnType<typeof setTimeout>;
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
}

const DEFAULT_GUARD_REQUEST_TIMEOUT_MS = 3000;
const DEFAULT_SEARCH_REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_RESPAWNS_PER_WINDOW = 5;
const DEFAULT_RESPAWN_WINDOW_MS = 60_000;
const MAX_LATENCY_SAMPLES = 512;

interface WireGuardResponse {
  id: string;
  action?: "allow" | "deny" | "ask";
  rule?: string | null;
  reason?: string | null;
  duration_us?: number;
  ok?: boolean;
  files?: string[];
  matches?: string[];
  truncated?: boolean;
  error?: string;
}

function percentile(sorted: number[], ratio: number): number {
  if (sorted.length === 0) {
    return 0;
  }
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(sorted.length * ratio) - 1),
  );
  return sorted[index] ?? 0;
}

export class GuardClient {
  private readonly binaryPath: string;
  private readonly traceBus: TraceBus | null;
  private readonly requestTimeoutMs: number;
  private readonly maxRespawnsPerWindow: number;
  private readonly respawnWindowMs: number;
  private subprocess: Bun.Subprocess<"pipe", "pipe", "pipe"> | null = null;
  private readonly pending = new Map<string, PendingGuardRequest>();
  private readLoopPromise: Promise<void> | null = null;
  private disposed = false;
  private hasStartedOnce = false;
  private circuitOpen = false;
  private readonly respawnTimestamps: number[] = [];
  private readonly latencySamples: number[] = [];
  private totalChecks = 0;
  private timeoutCount = 0;
  private errorCount = 0;
  private respawnCount = 0;

  constructor(binaryPath: string, options: GuardClientOptions = {}) {
    this.binaryPath = binaryPath;
    this.traceBus = options.traceBus ?? null;
    this.requestTimeoutMs = Math.max(
      1,
      options.requestTimeoutMs ?? DEFAULT_GUARD_REQUEST_TIMEOUT_MS,
    );
    this.maxRespawnsPerWindow = Math.max(
      1,
      options.maxRespawnsPerWindow ?? DEFAULT_MAX_RESPAWNS_PER_WINDOW,
    );
    this.respawnWindowMs = Math.max(
      100,
      options.respawnWindowMs ?? DEFAULT_RESPAWN_WINDOW_MS,
    );
  }

  isAvailable(): boolean {
    return existsSync(this.binaryPath);
  }

  resetCircuit(): void {
    this.circuitOpen = false;
    this.respawnTimestamps.length = 0;
  }

  getMetrics(): GuardMetrics {
    const sorted = [...this.latencySamples].sort((left, right) => left - right);
    return {
      available: this.isAvailable(),
      totalChecks: this.totalChecks,
      timeoutCount: this.timeoutCount,
      errorCount: this.errorCount,
      respawnCount: this.respawnCount,
      circuitOpen: this.circuitOpen,
      p50Ms: percentile(sorted, 0.5),
      p95Ms: percentile(sorted, 0.95),
      maxMs: sorted.length > 0 ? (sorted[sorted.length - 1] ?? 0) : 0,
    };
  }

  private recordLatency(roundTripMs: number): void {
    this.latencySamples.push(roundTripMs);
    if (this.latencySamples.length > MAX_LATENCY_SAMPLES) {
      this.latencySamples.splice(0, this.latencySamples.length - MAX_LATENCY_SAMPLES);
    }
  }

  private emitTrace(entry: {
    tool: string;
    durationMs: number;
    outcome: string;
    rule?: string | null;
    error?: string;
  }): void {
    this.traceBus?.emit({
      kind: "guard_check",
      durationMs: entry.durationMs,
      outcome: entry.outcome,
      rule: entry.rule ?? null,
      detail: entry.tool,
      error: entry.error,
    });
  }

  private ensureStarted(): "ready" | "unavailable" | "circuit_open" {
    if (this.disposed || !this.isAvailable()) {
      return "unavailable";
    }
    if (this.subprocess && this.subprocess.exitCode === null) {
      return "ready";
    }
    if (this.circuitOpen) {
      return "circuit_open";
    }
    if (this.hasStartedOnce) {
      const nowMs = Date.now();
      const cutoff = nowMs - this.respawnWindowMs;
      while (this.respawnTimestamps.length > 0 && (this.respawnTimestamps[0] ?? 0) < cutoff) {
        this.respawnTimestamps.shift();
      }
      if (this.respawnTimestamps.length >= this.maxRespawnsPerWindow) {
        this.circuitOpen = true;
        return "circuit_open";
      }
      this.respawnTimestamps.push(nowMs);
      this.respawnCount += 1;
    }
    this.hasStartedOnce = true;
    this.subprocess = Bun.spawn([this.binaryPath, "guard-server"], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    this.readLoopPromise = this.consumeStdout(this.subprocess.stdout, this.subprocess);
    return "ready";
  }

  private async consumeStdout(
    stream: ReadableStream<Uint8Array>,
    subprocess: Bun.Subprocess<"pipe", "pipe", "pipe">,
  ): Promise<void> {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let remainder = "";

    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) {
          break;
        }
        remainder += decoder.decode(chunk.value, { stream: true });
        let newlineIndex = remainder.indexOf("\n");
        while (newlineIndex >= 0) {
          const line = remainder.slice(0, newlineIndex).trim();
          remainder = remainder.slice(newlineIndex + 1);
          if (line.length > 0) {
            this.handleResponseLine(line);
          }
          newlineIndex = remainder.indexOf("\n");
        }
      }
    } finally {
      reader.releaseLock();
      if (this.subprocess === subprocess) {
        this.subprocess = null;
      }
      this.failPending(new Error("guard-server closed stdout"));
    }
  }

  private handleResponseLine(line: string): void {
    let parsed: WireGuardResponse;
    try {
      parsed = JSON.parse(line) as WireGuardResponse;
    } catch {
      return;
    }
    const waiter = this.pending.get(parsed.id);
    if (!waiter) {
      return;
    }
    this.pending.delete(parsed.id);
    clearTimeout(waiter.timer);
    const roundTripMs = Number((performance.now() - waiter.startedAt).toFixed(3));
    const durationUs = typeof parsed.duration_us === "number" ? parsed.duration_us : 0;

    if (waiter.kind === "glob") {
      this.emitTrace({
        tool: waiter.tool,
        durationMs: roundTripMs,
        outcome: parsed.ok ? "ok" : "error",
        error: parsed.ok ? undefined : parsed.error,
      });
      if (!parsed.ok) {
        waiter.resolve({
          available: false,
          files: [],
          truncated: false,
          durationUs,
          roundTripMs,
        } satisfies GuardGlobResult);
        return;
      }
      waiter.resolve({
        available: true,
        files: Array.isArray(parsed.files) ? parsed.files : [],
        truncated: Boolean(parsed.truncated),
        durationUs,
        roundTripMs,
      } satisfies GuardGlobResult);
      return;
    }

    if (waiter.kind === "grep") {
      this.emitTrace({
        tool: waiter.tool,
        durationMs: roundTripMs,
        outcome: parsed.ok ? "ok" : "error",
        error: parsed.ok ? undefined : parsed.error,
      });
      if (!parsed.ok) {
        waiter.resolve({
          available: false,
          matches: [],
          truncated: false,
          durationUs,
          roundTripMs,
        } satisfies GuardGrepResult);
        return;
      }
      waiter.resolve({
        available: true,
        matches: Array.isArray(parsed.matches) ? parsed.matches : [],
        truncated: Boolean(parsed.truncated),
        durationUs,
        roundTripMs,
      } satisfies GuardGrepResult);
      return;
    }

    this.recordLatency(roundTripMs);
    const action = parsed.action ?? "allow";
    const rule = parsed.rule ?? null;
    const reason = parsed.reason ?? null;
    this.emitTrace({
      tool: waiter.tool,
      durationMs: roundTripMs,
      outcome: action,
      rule,
    });
    waiter.resolve({
      available: true,
      action,
      rule,
      reason,
      durationUs,
      roundTripMs,
    } satisfies GuardCheckResult);
  }

  private failPending(error: Error): void {
    for (const [, waiter] of this.pending) {
      clearTimeout(waiter.timer);
      const elapsedMs = Number((performance.now() - waiter.startedAt).toFixed(3));
      if (waiter.kind === "glob") {
        waiter.resolve({
          available: false,
          files: [],
          truncated: false,
          durationUs: 0,
          roundTripMs: elapsedMs,
        } satisfies GuardGlobResult);
        continue;
      }
      if (waiter.kind === "grep") {
        waiter.resolve({
          available: false,
          matches: [],
          truncated: false,
          durationUs: 0,
          roundTripMs: elapsedMs,
        } satisfies GuardGrepResult);
        continue;
      }
      this.errorCount += 1;
      this.emitTrace({
        tool: waiter.tool,
        durationMs: elapsedMs,
        outcome: "error",
        error: error.message,
      });
      waiter.reject(error);
    }
    this.pending.clear();
  }

  async check(input: GuardCheckInput): Promise<GuardCheckResult> {
    this.totalChecks += 1;
    const startState = this.ensureStarted();
    if (startState === "circuit_open") {
      this.errorCount += 1;
      const error = new Error("guard-server circuit open: repeated crashes");
      this.emitTrace({
        tool: input.tool,
        durationMs: 0,
        outcome: "circuit_open",
        error: error.message,
      });
      throw error;
    }
    if (startState === "unavailable" || !this.subprocess) {
      this.emitTrace({
        tool: input.tool,
        durationMs: 0,
        outcome: "unavailable",
      });
      return {
        available: false,
        action: "allow",
        rule: null,
        reason: "guard_binary_unavailable",
        durationUs: 0,
        roundTripMs: 0,
      };
    }

    const requestId = randomUUID();
    const wirePayload = `${JSON.stringify({
      id: requestId,
      tool: input.tool,
      command: input.command ?? "",
      paths: input.paths ?? [],
      disabled_rules: input.disabledRules ?? [],
    })}\n`;

    return new Promise<GuardCheckResult>((resolve, reject) => {
      const startedAt = performance.now();
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        this.timeoutCount += 1;
        this.errorCount += 1;
        const message = `guard-server timed out after ${this.requestTimeoutMs}ms`;
        this.emitTrace({
          tool: input.tool,
          durationMs: this.requestTimeoutMs,
          outcome: "timeout",
          error: message,
        });
        reject(new Error(message));
      }, this.requestTimeoutMs);

      this.pending.set(requestId, {
        kind: "guard",
        startedAt,
        tool: input.tool,
        timer,
        resolve: resolve as (result: unknown) => void,
        reject,
      });
      try {
        this.subprocess?.stdin.write(wirePayload);
        this.subprocess?.stdin.flush();
      } catch (writeError) {
        clearTimeout(timer);
        this.pending.delete(requestId);
        this.errorCount += 1;
        const error =
          writeError instanceof Error ? writeError : new Error(String(writeError));
        this.emitTrace({
          tool: input.tool,
          durationMs: Number((performance.now() - startedAt).toFixed(3)),
          outcome: "error",
          error: error.message,
        });
        reject(error);
      }
    });
  }

  async glob(input: GuardGlobInput): Promise<GuardGlobResult> {
    const startState = this.ensureStarted();
    if (startState !== "ready" || !this.subprocess) {
      return {
        available: false,
        files: [],
        truncated: false,
        durationUs: 0,
        roundTripMs: 0,
      };
    }

    const requestId = randomUUID();
    const timeoutMs = Math.max(this.requestTimeoutMs, DEFAULT_SEARCH_REQUEST_TIMEOUT_MS);
    const wirePayload = `${JSON.stringify({
      op: "glob",
      id: requestId,
      root: input.root,
      pattern: input.pattern,
      limit: input.limit ?? 200,
    })}\n`;

    return new Promise<GuardGlobResult>((resolve, reject) => {
      const startedAt = performance.now();
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        resolve({
          available: false,
          files: [],
          truncated: false,
          durationUs: 0,
          roundTripMs: Number((performance.now() - startedAt).toFixed(3)),
        });
      }, timeoutMs);

      this.pending.set(requestId, {
        kind: "glob",
        startedAt,
        tool: "glob",
        timer,
        resolve: resolve as (result: unknown) => void,
        reject,
      });
      try {
        this.subprocess?.stdin.write(wirePayload);
        this.subprocess?.stdin.flush();
      } catch {
        clearTimeout(timer);
        this.pending.delete(requestId);
        resolve({
          available: false,
          files: [],
          truncated: false,
          durationUs: 0,
          roundTripMs: Number((performance.now() - startedAt).toFixed(3)),
        });
      }
    });
  }

  async grep(input: GuardGrepInput): Promise<GuardGrepResult> {
    const startState = this.ensureStarted();
    if (startState !== "ready" || !this.subprocess) {
      return {
        available: false,
        matches: [],
        truncated: false,
        durationUs: 0,
        roundTripMs: 0,
      };
    }

    const requestId = randomUUID();
    const timeoutMs = Math.max(this.requestTimeoutMs, DEFAULT_SEARCH_REQUEST_TIMEOUT_MS);
    const wirePayload = `${JSON.stringify({
      op: "grep",
      id: requestId,
      root: input.root,
      ...(input.path ? { path: input.path } : {}),
      pattern: input.pattern,
      case_sensitive: Boolean(input.caseSensitive),
      limit: input.limit ?? 200,
    })}\n`;

    return new Promise<GuardGrepResult>((resolve, reject) => {
      const startedAt = performance.now();
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        resolve({
          available: false,
          matches: [],
          truncated: false,
          durationUs: 0,
          roundTripMs: Number((performance.now() - startedAt).toFixed(3)),
        });
      }, timeoutMs);

      this.pending.set(requestId, {
        kind: "grep",
        startedAt,
        tool: "grep",
        timer,
        resolve: resolve as (result: unknown) => void,
        reject,
      });
      try {
        this.subprocess?.stdin.write(wirePayload);
        this.subprocess?.stdin.flush();
      } catch {
        clearTimeout(timer);
        this.pending.delete(requestId);
        resolve({
          available: false,
          matches: [],
          truncated: false,
          durationUs: 0,
          roundTripMs: Number((performance.now() - startedAt).toFixed(3)),
        });
      }
    });
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    const activeProcess = this.subprocess;
    this.subprocess = null;
    if (activeProcess) {
      try {
        activeProcess.stdin.end();
      } catch {
        // Ignore already-closed stdin.
      }
      activeProcess.kill();
      await activeProcess.exited.catch(() => {});
    }
    if (this.readLoopPromise) {
      await this.readLoopPromise.catch(() => {});
      this.readLoopPromise = null;
    }
    this.failPending(new Error("guard-client disposed"));
  }
}
