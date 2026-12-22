import { existsSync } from "node:fs";
import { join } from "node:path";

export type JsonRpcId = number | string;

export interface JsonRpcNotification {
  method: string;
  params?: unknown;
}

export interface JsonRpcServerRequest {
  id: JsonRpcId;
  method: string;
  params?: unknown;
}

export interface JsonRpcErrorShape {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcClientOptions {
  command: string[];
  cwd?: string;
  env?: Record<string, string | undefined>;
  includeJsonRpcHeader?: boolean;
  defaultTimeoutMs?: number;
  execWrapperPath?: string | null;
}

export function resolveDefaultExecWrapperPath(): string | null {
  const executableName =
    process.platform === "win32" ? "batten-exec.exe" : "batten-exec";
  const candidate = join(
    import.meta.dir,
    "../../../native/batten-exec/target/release",
    executableName,
  );
  return existsSync(candidate) ? candidate : null;
}

interface PendingRpcRequest {
  method: string;
  timer: ReturnType<typeof setTimeout>;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

type NotificationHandler = (notification: JsonRpcNotification) => void;
type ServerRequestHandler = (request: JsonRpcServerRequest) => void | Promise<void>;

const MAX_STDERR_LINES = 50;

export class JsonRpcStdioClient {
  readonly wrappedWithJobObject: boolean;
  private readonly subprocess: Bun.Subprocess<"pipe", "pipe", "pipe">;
  private readonly includeJsonRpcHeader: boolean;
  private readonly defaultTimeoutMs: number;
  private readonly pendingRequests = new Map<JsonRpcId, PendingRpcRequest>();
  private readonly notificationHandlers = new Set<NotificationHandler>();
  private serverRequestHandler: ServerRequestHandler | null = null;
  private readonly stderrRing: string[] = [];
  private readonly stdoutLoop: Promise<void>;
  private readonly stderrLoop: Promise<void>;
  private nextId = 1;
  private disposed = false;

  constructor(options: JsonRpcClientOptions) {
    this.includeJsonRpcHeader = options.includeJsonRpcHeader ?? true;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 30000;

    const mergedEnv: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined) {
        mergedEnv[key] = value;
      }
    }
    if (options.env) {
      for (const [key, value] of Object.entries(options.env)) {
        if (value !== undefined) {
          mergedEnv[key] = value;
        }
      }
    }

    const wrapperCandidate =
      options.execWrapperPath === undefined
        ? resolveDefaultExecWrapperPath()
        : options.execWrapperPath;
    const useWrapper = Boolean(wrapperCandidate && existsSync(wrapperCandidate));
    const spawnCommand = useWrapper
      ? [
          wrapperCandidate as string,
          "run",
          "--parent-pid",
          String(process.pid),
          "--",
          ...options.command,
        ]
      : options.command;
    this.wrappedWithJobObject = useWrapper;

    this.subprocess = Bun.spawn(spawnCommand, {
      cwd: options.cwd,
      env: mergedEnv,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });

    this.stdoutLoop = this.consumeStdout(this.subprocess.stdout);
    this.stderrLoop = this.consumeStderr(this.subprocess.stderr);
  }

  getStderrTail(): string {
    return this.stderrRing.join("\n");
  }

  onNotification(handler: NotificationHandler): () => void {
    this.notificationHandlers.add(handler);
    return () => {
      this.notificationHandlers.delete(handler);
    };
  }

  onServerRequest(handler: ServerRequestHandler | null): void {
    this.serverRequestHandler = handler;
  }

  private writeFrame(payload: Record<string, unknown>): void {
    if (this.disposed) {
      throw new Error("JsonRpcStdioClient is already disposed");
    }
    const frame = this.includeJsonRpcHeader
      ? { jsonrpc: "2.0", ...payload }
      : payload;
    this.subprocess.stdin.write(`${JSON.stringify(frame)}\n`);
    this.subprocess.stdin.flush();
  }

  request<T = unknown>(
    method: string,
    params?: unknown,
    timeoutMs?: number,
  ): Promise<T> {
    if (this.disposed) {
      return Promise.reject(new Error(`Cannot send '${method}': client disposed`));
    }
    const requestId = this.nextId;
    this.nextId += 1;
    const effectiveTimeout = timeoutMs ?? this.defaultTimeoutMs;

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(requestId);
        reject(
          new Error(
            `RPC request '${method}' (id=${requestId}) timed out after ${effectiveTimeout}ms`,
          ),
        );
      }, effectiveTimeout);

      this.pendingRequests.set(requestId, {
        method,
        timer,
        resolve: resolve as (value: unknown) => void,
        reject,
      });

      try {
        const frame: Record<string, unknown> = { id: requestId, method };
        if (params !== undefined) {
          frame["params"] = params;
        }
        this.writeFrame(frame);
      } catch (writeError) {
        clearTimeout(timer);
        this.pendingRequests.delete(requestId);
        reject(
          writeError instanceof Error ? writeError : new Error(String(writeError)),
        );
      }
    });
  }

  notify(method: string, params?: unknown): void {
    if (this.disposed) {
      return;
    }
    const frame: Record<string, unknown> = { method };
    if (params !== undefined) {
      frame["params"] = params;
    }
    this.writeFrame(frame);
  }

  respond(id: JsonRpcId, result: unknown): void {
    if (this.disposed) {
      return;
    }
    this.writeFrame({ id, result });
  }

  respondError(id: JsonRpcId, code: number, message: string, data?: unknown): void {
    if (this.disposed) {
      return;
    }
    const errorPayload: JsonRpcErrorShape = { code, message };
    if (data !== undefined) {
      errorPayload.data = data;
    }
    this.writeFrame({ id, error: errorPayload });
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
            this.handleIncomingLine(line);
          }
          newlineIndex = remainder.indexOf("\n");
        }
      }
    } finally {
      reader.releaseLock();
      this.failAllPending(
        new Error(
          `RPC transport closed.${this.stderrRing.length > 0 ? ` stderr: ${this.getStderrTail()}` : ""}`,
        ),
      );
    }
  }

  private async consumeStderr(stream: ReadableStream<Uint8Array>): Promise<void> {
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
            this.stderrRing.push(line);
            if (this.stderrRing.length > MAX_STDERR_LINES) {
              this.stderrRing.shift();
            }
          }
          newlineIndex = remainder.indexOf("\n");
        }
      }
    } catch {
      // Ignore stderr stream close errors during shutdown.
    } finally {
      reader.releaseLock();
    }
  }

  private handleIncomingLine(line: string): void {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== "object") {
      return;
    }

    const hasId = parsed["id"] !== undefined && parsed["id"] !== null;
    const method = typeof parsed["method"] === "string" ? parsed["method"] : null;
    const hasResult = "result" in parsed;
    const hasError = "error" in parsed;

    // Lenient framing: Codex app-server omits "jsonrpc": "2.0" on wire messages.
    if (hasId && !method && (hasResult || hasError)) {
      const responseId = parsed["id"] as JsonRpcId;
      const pending = this.pendingRequests.get(responseId);
      if (!pending) {
        return;
      }
      this.pendingRequests.delete(responseId);
      clearTimeout(pending.timer);
      if (hasError) {
        const rawError = parsed["error"] as { code?: number; message?: string } | undefined;
        pending.reject(
          new Error(
            rawError?.message ?? `RPC error for '${pending.method}' (code=${rawError?.code ?? "unknown"})`,
          ),
        );
      } else {
        pending.resolve(parsed["result"]);
      }
      return;
    }

    if (hasId && method) {
      const serverRequest: JsonRpcServerRequest = {
        id: parsed["id"] as JsonRpcId,
        method,
        params: parsed["params"],
      };
      if (this.serverRequestHandler) {
        Promise.resolve(this.serverRequestHandler(serverRequest)).catch((handlerError) => {
          const errorMessage =
            handlerError instanceof Error ? handlerError.message : String(handlerError);
          this.respondError(serverRequest.id, -32000, errorMessage);
        });
      } else {
        this.respondError(serverRequest.id, -32601, `Unhandled server request: ${method}`);
      }
      return;
    }

    if (method) {
      const notification: JsonRpcNotification = {
        method,
        params: parsed["params"],
      };
      for (const handler of this.notificationHandlers) {
        handler(notification);
      }
    }
  }

  private failAllPending(error: Error): void {
    for (const [, pending] of this.pendingRequests) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pendingRequests.clear();
  }

  async dispose(): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.failAllPending(new Error("JsonRpcStdioClient disposed"));
    try {
      this.subprocess.stdin.end();
    } catch {
      // Ignore already-closed stdin.
    }
    this.subprocess.kill();
    await Promise.race([
      this.subprocess.exited.catch(() => {}),
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 500);
        if (typeof timer.unref === "function") {
          timer.unref();
        }
      }),
    ]);
    await Promise.race([
      Promise.allSettled([this.stdoutLoop, this.stderrLoop]),
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 500);
        if (typeof timer.unref === "function") {
          timer.unref();
        }
      }),
    ]);
  }
}
