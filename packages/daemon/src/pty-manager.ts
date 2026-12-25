import { randomUUID } from "node:crypto";

export interface PtySessionOptions {
  cwd: string;
  cols?: number;
  rows?: number;
  env?: Record<string, string>;
  onData: (chunk: string) => void;
  onExit: (exitCode: number | null) => void;
}

export interface PtySessionRecord {
  ptyId: string;
  threadId: string;
  cwd: string;
  cols: number;
  rows: number;
  shell: string;
  startedAt: string;
}

interface InternalPtySession {
  record: PtySessionRecord;
  subprocess: Bun.Subprocess<"pipe", "pipe", "pipe">;
  closed: boolean;
}

const decoder = new TextDecoder();
const encoder = new TextEncoder();

export function resolveInteractiveShellCommand(): string[] {
  if (process.platform === "win32") {
    const pwsh = Bun.which("pwsh");
    if (pwsh) {
      return [pwsh, "-NoLogo", "-NoExit", "-Command", "-"];
    }
    return ["powershell.exe", "-NoLogo", "-NoExit", "-Command", "-"];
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

export class PtySessionManager {
  private readonly sessions = new Map<string, InternalPtySession>();

  open(threadId: string, options: PtySessionOptions): PtySessionRecord {
    const ptyId = `pty-${randomUUID().slice(0, 8)}`;
    const cols = Math.max(20, Math.min(300, Math.trunc(options.cols ?? 100)));
    const rows = Math.max(5, Math.min(120, Math.trunc(options.rows ?? 28)));
    const command = resolveInteractiveShellCommand();
    const env: Record<string, string> = {
      ...(process.env as Record<string, string>),
      ...(options.env ?? {}),
      TERM: "xterm-256color",
      COLUMNS: String(cols),
      LINES: String(rows),
    };

    const subprocess = Bun.spawn(command, {
      cwd: options.cwd,
      env,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });

    const record: PtySessionRecord = {
      ptyId,
      threadId,
      cwd: options.cwd,
      cols,
      rows,
      shell: command[0] ?? "shell",
      startedAt: new Date().toISOString(),
    };

    const session: InternalPtySession = {
      record,
      subprocess,
      closed: false,
    };
    this.sessions.set(ptyId, session);

    const pump = async (stream: ReadableStream<Uint8Array> | null): Promise<void> => {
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
            options.onData(decoder.decode(value, { stream: true }));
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
        if (!session.closed) {
          session.closed = true;
          this.sessions.delete(ptyId);
          options.onExit(code);
        }
      }),
    ]);

    return record;
  }

  write(ptyId: string, data: string): boolean {
    const session = this.sessions.get(ptyId);
    if (!session || session.closed) {
      return false;
    }
    try {
      session.subprocess.stdin.write(encoder.encode(data));
      session.subprocess.stdin.flush();
      return true;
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
      if (process.platform === "win32") {
        // Send Ctrl+C byte cleanly to interactive pipe.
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
    session.record.cols = Math.max(20, Math.min(300, Math.trunc(cols)));
    session.record.rows = Math.max(5, Math.min(120, Math.trunc(rows)));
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
      session.subprocess.stdin.end();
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
