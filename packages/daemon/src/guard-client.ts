import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import type { TraceBus } from "@batten/core";
import {
  buildGlobResultFromWire,
  buildGrepResultFromWire,
  buildGuardResultFromWire,
  buildInventoryResultFromWire,
  parseWireResponseLine,
  percentile,
  roundElapsedMs,
  serializeCheckRequest,
  serializeGlobRequest,
  serializeGrepRequest,
  serializeInventoryRequest,
  unavailableGlobResult,
  unavailableGrepResult,
  unavailableGuardResult,
  unavailableInventoryResult,
} from "./guard-client/helpers";
import {
  DEFAULT_GUARD_REQUEST_TIMEOUT_MS,
  DEFAULT_INVENTORY_REQUEST_TIMEOUT_MS,
  DEFAULT_MAX_RESPAWNS_PER_WINDOW,
  DEFAULT_RESPAWN_WINDOW_MS,
  DEFAULT_SEARCH_REQUEST_TIMEOUT_MS,
  MAX_LATENCY_SAMPLES,
  type GuardAuditInventory,
  type GuardCheckInput,
  type GuardCheckResult,
  type GuardClientOptions,
  type GuardGlobInput,
  type GuardGlobResult,
  type GuardGrepInput,
  type GuardGrepResult,
  type GuardInventoryFileEntry,
  type GuardInventoryHotspot,
  type GuardInventoryInput,
  type GuardInventoryResult,
  type GuardInventorySummary,
  type GuardInventorySymbol,
  type GuardInventoryTodo,
  type GuardInventoryTreeDir,
  type GuardMetrics,
  type PendingGuardRequest,
} from "./guard-client/types";

export type {
  GuardAuditInventory,
  GuardCheckInput,
  GuardCheckResult,
  GuardClientOptions,
  GuardGlobInput,
  GuardGlobResult,
  GuardGrepInput,
  GuardGrepResult,
  GuardInventoryFileEntry,
  GuardInventoryHotspot,
  GuardInventoryInput,
  GuardInventoryResult,
  GuardInventorySummary,
  GuardInventorySymbol,
  GuardInventoryTodo,
  GuardInventoryTreeDir,
  GuardMetrics,
} from "./guard-client/types";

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
    const parsed = parseWireResponseLine(line);
    if (!parsed) {
      return;
    }
    const waiter = this.pending.get(parsed.id);
    if (!waiter) {
      return;
    }
    this.pending.delete(parsed.id);
    clearTimeout(waiter.timer);
    const roundTripMs = roundElapsedMs(waiter.startedAt);
    const durationUs = typeof parsed.duration_us === "number" ? parsed.duration_us : 0;

    if (waiter.kind === "glob") {
      this.emitTrace({
        tool: waiter.tool,
        durationMs: roundTripMs,
        outcome: parsed.ok ? "ok" : "error",
        error: parsed.ok ? undefined : parsed.error,
      });
      waiter.resolve(buildGlobResultFromWire(parsed, durationUs, roundTripMs));
      return;
    }

    if (waiter.kind === "grep") {
      this.emitTrace({
        tool: waiter.tool,
        durationMs: roundTripMs,
        outcome: parsed.ok ? "ok" : "error",
        error: parsed.ok ? undefined : parsed.error,
      });
      waiter.resolve(buildGrepResultFromWire(parsed, durationUs, roundTripMs));
      return;
    }

    if (waiter.kind === "inventory") {
      this.emitTrace({
        tool: waiter.tool,
        durationMs: roundTripMs,
        outcome: parsed.ok ? "ok" : "error",
        error: parsed.ok ? undefined : parsed.error,
      });
      waiter.resolve(buildInventoryResultFromWire(parsed, durationUs, roundTripMs));
      return;
    }

    this.recordLatency(roundTripMs);
    const result = buildGuardResultFromWire(parsed, durationUs, roundTripMs);
    this.emitTrace({
      tool: waiter.tool,
      durationMs: roundTripMs,
      outcome: result.action,
      rule: result.rule,
    });
    waiter.resolve(result);
  }

  private failPending(error: Error): void {
    for (const [, waiter] of this.pending) {
      clearTimeout(waiter.timer);
      const elapsedMs = roundElapsedMs(waiter.startedAt);
      if (waiter.kind === "glob") {
        waiter.resolve(unavailableGlobResult(elapsedMs));
        continue;
      }
      if (waiter.kind === "grep") {
        waiter.resolve(unavailableGrepResult(elapsedMs));
        continue;
      }
      if (waiter.kind === "inventory") {
        waiter.resolve(unavailableInventoryResult(elapsedMs));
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
      return unavailableGuardResult("guard_binary_unavailable");
    }

    const requestId = randomUUID();
    const wirePayload = serializeCheckRequest(requestId, input);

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
          durationMs: roundElapsedMs(startedAt),
          outcome: "error",
          error: error.message,
        });
        reject(error);
      }
    });
  }

  private async sendSearchRequest<T>(
    kind: "glob" | "grep" | "inventory",
    requestId: string,
    wirePayload: string,
    makeFallback: (elapsedMs: number) => T,
    minTimeoutMs = DEFAULT_SEARCH_REQUEST_TIMEOUT_MS,
  ): Promise<T> {
    const timeoutMs = Math.max(this.requestTimeoutMs, minTimeoutMs);
    return new Promise<T>((resolve, reject) => {
      const startedAt = performance.now();
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        resolve(makeFallback(roundElapsedMs(startedAt)));
      }, timeoutMs);

      this.pending.set(requestId, {
        kind,
        startedAt,
        tool: kind,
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
        resolve(makeFallback(roundElapsedMs(startedAt)));
      }
    });
  }

  async glob(input: GuardGlobInput): Promise<GuardGlobResult> {
    const startState = this.ensureStarted();
    if (startState !== "ready" || !this.subprocess) {
      return unavailableGlobResult(0);
    }
    const requestId = randomUUID();
    return this.sendSearchRequest(
      "glob",
      requestId,
      serializeGlobRequest(requestId, input),
      unavailableGlobResult,
    );
  }

  async grep(input: GuardGrepInput): Promise<GuardGrepResult> {
    const startState = this.ensureStarted();
    if (startState !== "ready" || !this.subprocess) {
      return unavailableGrepResult(0);
    }
    const requestId = randomUUID();
    return this.sendSearchRequest(
      "grep",
      requestId,
      serializeGrepRequest(requestId, input),
      unavailableGrepResult,
    );
  }

  async inventory(input: GuardInventoryInput): Promise<GuardInventoryResult> {
    const startState = this.ensureStarted();
    if (startState !== "ready" || !this.subprocess) {
      return unavailableInventoryResult(0);
    }
    const requestId = randomUUID();
    return this.sendSearchRequest(
      "inventory",
      requestId,
      serializeInventoryRequest(requestId, input),
      unavailableInventoryResult,
      DEFAULT_INVENTORY_REQUEST_TIMEOUT_MS,
    );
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
