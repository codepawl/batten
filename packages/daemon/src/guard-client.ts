import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";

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

interface PendingGuardRequest {
  startedAt: number;
  timer: ReturnType<typeof setTimeout>;
  resolve: (result: GuardCheckResult) => void;
  reject: (error: Error) => void;
}

const GUARD_REQUEST_TIMEOUT_MS = 3000;

interface WireGuardResponse {
  id: string;
  action: "allow" | "deny" | "ask";
  rule: string | null;
  reason: string | null;
  duration_us: number;
}

export class GuardClient {
  private readonly binaryPath: string;
  private subprocess: Bun.Subprocess<"pipe", "pipe", "pipe"> | null = null;
  private readonly pending = new Map<string, PendingGuardRequest>();
  private readLoopPromise: Promise<void> | null = null;
  private disposed = false;

  constructor(binaryPath: string) {
    this.binaryPath = binaryPath;
  }

  isAvailable(): boolean {
    return existsSync(this.binaryPath);
  }

  private ensureStarted(): boolean {
    if (this.disposed || !this.isAvailable()) {
      return false;
    }
    if (this.subprocess && this.subprocess.exitCode === null) {
      return true;
    }
    this.subprocess = Bun.spawn([this.binaryPath, "guard-server"], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    this.readLoopPromise = this.consumeStdout(this.subprocess.stdout);
    return true;
  }

  private async consumeStdout(stream: ReadableStream<Uint8Array>): Promise<void> {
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
    waiter.resolve({
      available: true,
      action: parsed.action,
      rule: parsed.rule,
      reason: parsed.reason,
      durationUs: parsed.duration_us,
      roundTripMs: Number((performance.now() - waiter.startedAt).toFixed(3)),
    });
  }

  private failPending(error: Error): void {
    for (const [, waiter] of this.pending) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.pending.clear();
  }

  async check(input: GuardCheckInput): Promise<GuardCheckResult> {
    if (!this.ensureStarted() || !this.subprocess) {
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
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(
          new Error(
            `guard-server timed out after ${GUARD_REQUEST_TIMEOUT_MS}ms`,
          ),
        );
      }, GUARD_REQUEST_TIMEOUT_MS);

      this.pending.set(requestId, {
        startedAt: performance.now(),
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
        reject(
          writeError instanceof Error ? writeError : new Error(String(writeError)),
        );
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
