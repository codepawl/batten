import { randomUUID } from "node:crypto";

export interface PtySessionOptions {
  cwd: string;
  cols?: number;
  rows?: number;
  env?: Record<string, string>;
  onData: (chunk: string) => void;
  onExit: (exitCode: number | null) => void;
}

export type PtySessionMode = "pty" | "pipe";

export interface PtySessionRecord {
  ptyId: string;
  threadId: string;
  cwd: string;
  cols: number;
  rows: number;
  shell: string;
  mode: PtySessionMode;
  startedAt: string;
}

interface BunTerminalHandle {
  write(data: string | Uint8Array): void;
  resize(cols: number, rows: number): void;
  close?(): void;
}

interface PtySubprocessHandle {
  terminal?: BunTerminalHandle;
  stdin?: Bun.FileSink;
  stdout?: ReadableStream<Uint8Array> | null;
  stderr?: ReadableStream<Uint8Array> | null;
  exited: Promise<number>;
  kill(signal?: number | NodeJS.Signals): void;
}

interface InternalPtySession {
  record: PtySessionRecord;
  subprocess: PtySubprocessHandle;
  terminal: BunTerminalHandle | null;
  decoder: TextDecoder;
  closed: boolean;
}

const encoder = new TextEncoder();

export const MAX_PTY_SESSIONS = 8;

function clampCols(cols?: number): number {
  return Math.max(20, Math.min(300, Math.trunc(cols ?? 100)));
}

function clampRows(rows?: number): number {
  return Math.max(5, Math.min(120, Math.trunc(rows ?? 28)));
}

export function resolveInteractiveShellCommand(): string[] {
  if (process.platform === "win32") {
    const pwsh = Bun.which("pwsh");
    if (pwsh) {
      return [pwsh, "-NoLogo"];
    }
    return ["powershell.exe", "-NoLogo"];
  }
  const userShell = process.env["SHELL"];
  if (userShell && Bun.which(userShell)) {
    return [userShell, "-i"];
  }
  const bash = Bun.which("bash");
  if (bash) {
    return [bash, "-i"];
  }
  return ["/bin/sh"];
}

function resolvePipeFallbackShellCommand(): string[] {
  if (process.platform === "win32") {
    const pwsh = Bun.which("pwsh");
    if (pwsh) {
      return [pwsh, "-NoLogo", "-NoExit", "-Command", "-"];
    }
    return ["powershell.exe", "-NoLogo", "-NoExit", "-Command", "-"];
  }
  return resolveInteractiveShellCommand();
}

export class PtySessionManager {
  private readonly sessions = new Map<string, InternalPtySession>();
  private readonly maxSessions: number;

  constructor(options?: { maxSessions?: number }) {
    this.maxSessions = options?.maxSessions ?? MAX_PTY_SESSIONS;
  }

  open(threadId: string, options: PtySessionOptions): PtySessionRecord {
    if (this.sessions.size >= this.maxSessions) {
      throw new Error(`Maximum concurrent terminal sessions (${this.maxSessions}) reached`);
    }

    const ptyId = `pty-${randomUUID().slice(0, 8)}`;
    const cols = clampCols(options.cols);
    const rows = clampRows(options.rows);
    const env: Record<string, string> = {
      ...(process.env as Record<string, string>),
      ...(options.env ?? {}),
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
      TERM_PROGRAM: "batten",
      COLUMNS: String(cols),
      LINES: String(rows),
    };
    const decoder = new TextDecoder("utf-8", { fatal: false });

    let command = resolveInteractiveShellCommand();
    let mode: PtySessionMode = "pty";
    let subprocess: PtySubprocessHandle;
    let terminal: BunTerminalHandle | null = null;
    let sessionRef: InternalPtySession | null = null;

    try {
      const spawnFn = Bun.spawn as unknown as (
        cmd: string[],
        opts: {
          cwd: string;
          env: Record<string, string>;
          terminal: {
            cols: number;
            rows: number;
            data: (_term: BunTerminalHandle, chunk: Uint8Array) => void;
          };
        },
      ) => PtySubprocessHandle;

      const ptyProc = spawnFn(command, {
        cwd: options.cwd,
        env,
        terminal: {
          cols,
          rows,
          data: (_term, chunk) => {
            if (sessionRef?.closed || !chunk || chunk.byteLength === 0) {
              return;
            }
            const text = decoder.decode(chunk, { stream: true });
            if (text) {
              options.onData(text);
            }
          },
        },
      });
      if (!ptyProc.terminal) {
        try {
          ptyProc.kill();
        } catch {
          // Ignore cleanup error if runtime did not expose terminal handle.
        }
        throw new Error("Runtime did not attach a PTY handle");
      }
      subprocess = ptyProc;
      terminal = ptyProc.terminal;
    } catch {
      command = resolvePipeFallbackShellCommand();
      mode = "pipe";
      subprocess = Bun.spawn(command, {
        cwd: options.cwd,
        env,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      });
    }

    const record: PtySessionRecord = {
      ptyId,
      threadId,
      cwd: options.cwd,
      cols,
      rows,
      shell: command[0] ?? "shell",
      mode,
      startedAt: new Date().toISOString(),
    };

    const session: InternalPtySession = {
      record,
      subprocess,
      terminal,
      decoder,
      closed: false,
    };
    sessionRef = session;
    this.sessions.set(ptyId, session);

    const finalizeExit = (code: number | null): void => {
      if (session.closed) {
        return;
      }
      session.closed = true;
      this.sessions.delete(ptyId);
      const trailing = session.decoder.decode();
      if (trailing) {
        options.onData(trailing);
      }
      options.onExit(code);
    };

    if (mode === "pipe") {
      const pump = async (stream: ReadableStream<Uint8Array> | null | undefined): Promise<void> => {
        if (!stream) {
          return;
        }
        const reader = stream.getReader();
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) {
              break;
            }
            if (!session.closed && value && value.byteLength > 0) {
              options.onData(session.decoder.decode(value, { stream: true }));
            }
          }
        } catch {
          // Stream ended when session closed.
        } finally {
          reader.releaseLock();
        }
      };

      void Promise.all([
        pump(subprocess.stdout),
        pump(subprocess.stderr),
        subprocess.exited.then((code) => {
          finalizeExit(code);
        }),
      ]);
    } else {
      void subprocess.exited.then((code) => {
        finalizeExit(code);
      });
    }

    return record;
  }

  write(ptyId: string, data: string): boolean {
    const session = this.sessions.get(ptyId);
    if (!session || session.closed) {
      return false;
    }
    try {
      if (session.terminal) {
        session.terminal.write(data);
        return true;
      }
      if (session.subprocess.stdin) {
        session.subprocess.stdin.write(encoder.encode(data));
        session.subprocess.stdin.flush();
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  sendInterrupt(ptyId: string): boolean {
    const session = this.sessions.get(ptyId);
    if (!session || session.closed) {
      return false;
    }
    try {
      if (session.terminal) {
        session.terminal.write("\x03");
        return true;
      }
      if (process.platform === "win32" && session.subprocess.stdin) {
        session.subprocess.stdin.write(encoder.encode("\x03\r\n"));
        session.subprocess.stdin.flush();
      } else {
        session.subprocess.kill("SIGINT");
      }
      return true;
    } catch {
      return false;
    }
  }

  resize(ptyId: string, cols: number, rows: number): boolean {
    const session = this.sessions.get(ptyId);
    if (!session || session.closed) {
      return false;
    }
    const nextCols = clampCols(cols);
    const nextRows = clampRows(rows);
    session.record.cols = nextCols;
    session.record.rows = nextRows;
    if (session.terminal) {
      try {
        session.terminal.resize(nextCols, nextRows);
      } catch {
        return false;
      }
    }
    return true;
  }

  close(ptyId: string): boolean {
    const session = this.sessions.get(ptyId);
    if (!session) {
      return false;
    }
    session.closed = true;
    this.sessions.delete(ptyId);
    try {
      session.terminal?.close?.();
    } catch {
      // Ignore already closed PTY handle.
    }
    try {
      session.subprocess.stdin?.end();
    } catch {
      // Ignore already closed stdin.
    }
    try {
      session.subprocess.kill();
    } catch {
      // Ignore already exited process.
    }
    return true;
  }

  listForThread(threadId: string): PtySessionRecord[] {
    return Array.from(this.sessions.values())
      .filter((entry) => entry.record.threadId === threadId)
      .map((entry) => entry.record);
  }

  disposeAll(): void {
    for (const ptyId of Array.from(this.sessions.keys())) {
      this.close(ptyId);
    }
  }
}
