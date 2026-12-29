import { afterEach, describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { MAX_PTY_SESSIONS, PtySessionManager } from "./pty-manager";

const waitFor = async (predicate: () => boolean, timeoutMs = 6000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await Bun.sleep(40);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
};

describe("PtySessionManager", () => {
  const manager = new PtySessionManager();

  afterEach(() => {
    manager.disposeAll();
  });

  test("opens a real PTY session, preserves ANSI output, supports resize and interrupt", async () => {
    let output = "";
    const record = manager.open("thread-pty-test", {
      cwd: tmpdir(),
      cols: 100,
      rows: 30,
      onData: (chunk) => {
        output += chunk;
      },
      onExit: () => {},
    });

    expect(record.mode).toBe("pty");
    expect(record.cols).toBe(100);
    expect(record.rows).toBe(30);

    // Wait briefly for the interactive shell to attach on Windows ConPTY.
    await waitFor(() => output.length > 0, 5000);

    const probeCmd =
      process.platform === "win32"
        ? "Write-Output (\"TTY_OK \" + ([char]27) + \"[38;2;10;20;30mCOLOR\" + ([char]27) + \"[0m\")\r"
        : "printf 'TTY_OK \\033[38;2;10;20;30mCOLOR\\033[0m\\n'\r";
    expect(manager.write(record.ptyId, probeCmd)).toBe(true);

    // Wait for the evaluated truecolor escape sequence (not just the echoed input line).
    await waitFor(() => output.includes("\x1b[38;2;10;20;30mCOLOR"), 6000);
    expect(output).toContain("TTY_OK");
    expect(output).toContain("\x1b[38;2;10;20;30mCOLOR");

    expect(manager.resize(record.ptyId, 120, 40)).toBe(true);
    const listed = manager.listForThread("thread-pty-test");
    expect(listed).toHaveLength(1);
    expect(listed[0]?.cols).toBe(120);
    expect(listed[0]?.rows).toBe(40);

    expect(manager.sendInterrupt(record.ptyId)).toBe(true);
    expect(manager.close(record.ptyId)).toBe(true);
    expect(manager.listForThread("thread-pty-test")).toHaveLength(0);
  }, 15000);

  test("enforces max concurrent session cap", () => {
    const capped = new PtySessionManager({ maxSessions: 2 });
    try {
      const first = capped.open("t1", {
        cwd: tmpdir(),
        onData: () => {},
        onExit: () => {},
      });
      const second = capped.open("t2", {
        cwd: tmpdir(),
        onData: () => {},
        onExit: () => {},
      });
      expect(first.ptyId).not.toBe(second.ptyId);
      expect(() =>
        capped.open("t3", {
          cwd: tmpdir(),
          onData: () => {},
          onExit: () => {},
        }),
      ).toThrow(/Maximum concurrent terminal sessions/i);
    } finally {
      capped.disposeAll();
    }
    expect(MAX_PTY_SESSIONS).toBe(8);
  });
});
