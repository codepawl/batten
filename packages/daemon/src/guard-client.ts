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
  startedAt: number;
  tool: string;
  timer: ReturnType<typeof setTimeout>;
  resolve: (result: GuardCheckResult) => void;
  reject: (error: Error) => void;
}

const DEFAULT_GUARD_REQUEST_TIMEOUT_MS = 3000;
const DEFAULT_MAX_RESPAWNS_PER_WINDOW = 5;
const DEFAULT_RESPAWN_WINDOW_MS = 60_000;
const MAX_LATENCY_SAMPLES = 512;

interface WireGuardResponse {
  id: string;
  action: "allow" | "deny" | "ask";
  rule: string | null;
  reason: string | null;
  duration_us: number;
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
    this.recordLatency(roundTripMs);
    this.emitTrace({
      tool: waiter.tool,
      durationMs: roundTripMs,
      outcome: parsed.action,
      rule: parsed.rule,
    });
    waiter.resolve({
      available: true,
      action: parsed.action,
      rule: parsed.rule,
      reason: parsed.reason,
      durationUs: parsed.duration_us,
      roundTripMs,
    });
  }

  private failPending(error: Error): void {
    for (const [, waiter] of this.pending) {
      clearTimeout(waiter.timer);
      this.errorCount += 1;
      const elapsedMs = Number((performance.now() - waiter.startedAt).toFixed(3));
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
        startedAt,
        tool: input.tool,
        timer,
        resolve,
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
