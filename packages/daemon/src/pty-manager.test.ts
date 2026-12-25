import { describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { PtySessionManager } from "./pty-manager";

describe("PtySessionManager", () => {
  test("opens interactive shell, exchanges stdin/stdout, resizes, and closes cleanly", async () => {
    const manager = new PtySessionManager();
    let output = "";
    let activePtyId = "";
    const exited = new Promise<void>((resolveExit) => {
      const deadline = setTimeout(() => {
        if (activePtyId) {
          manager.close(activePtyId);
        }
        resolveExit();
      }, 4000);
      const record = manager.open("thread-pty", {
        cwd: tmpdir(),
        cols: 80,
        rows: 24,
        onData: (chunk) => {
          output += chunk;
          if (output.includes("BATTEN_PTY_OK")) {
            clearTimeout(deadline);
            manager.close(record.ptyId);
            resolveExit();
          }
        },
        onExit: () => {
          clearTimeout(deadline);
          resolveExit();
        },
      });
      activePtyId = record.ptyId;
      expect(record.ptyId.startsWith("pty-")).toBe(true);
      expect(manager.resize(record.ptyId, 120, 40)).toBe(true);
      expect(manager.write(record.ptyId, "echo BATTEN_PTY_OK\n")).toBe(true);
    });

    await exited;
    manager.disposeAll();
    expect(output).toContain("BATTEN_PTY_OK");
  });
});
