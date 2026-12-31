import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteSessionStore } from "@batten/core";
import { startBattenDaemon } from "./server";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore Windows temp cleanup race.
    }
  }
});

describe("POST /api/fs/write-file", () => {
  test("saves files inside workspace, rejects outside paths, and checks mtimeMs conflicts", async () => {
    const dataDir = makeTempDir("batten-fswrite-data-");
    const workspaceDir = makeTempDir("batten-fswrite-ws-");
    const outsideDir = makeTempDir("batten-fswrite-out-");
    const targetFile = join(workspaceDir, "demo.py");
    const outsideFile = join(outsideDir, "secret.txt");
    writeFileSync(targetFile, "print('old')\n", "utf8");
    writeFileSync(outsideFile, "nope\n", "utf8");

    const daemon = startBattenDaemon({
      dataDirectory: dataDir,
      port: 0,
      isolated: true,
    });
    try {
      const store = new SqliteSessionStore(join(dataDir, "sessions.sqlite"));
      const thread = store.createThread({
        title: "FS Write Test",
        workingDirectory: workspaceDir,
        lastProfileId: null,
        lastModel: null,
      });
      store.close();

      const authHeaders = {
        authorization: `Bearer ${daemon.token}`,
        "content-type": "application/json",
      };

      const readRes = await fetch(
        `${daemon.url}/api/fs/read-file?path=${encodeURIComponent("demo.py")}&threadId=${encodeURIComponent(thread.id)}`,
        { headers: { authorization: `Bearer ${daemon.token}` } },
      );
      expect(readRes.status).toBe(200);
      const readData = (await readRes.json()) as { content: string; mtimeMs: number };
      expect(readData.content).toBe("print('old')\n");
      expect(typeof readData.mtimeMs).toBe("number");

      // Outside workspace must be rejected
      const outsideRes = await fetch(`${daemon.url}/api/fs/write-file`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          path: outsideFile,
          threadId: thread.id,
          content: "hacked",
        }),
      });
      expect(outsideRes.status).toBe(403);
      expect(readFileSync(outsideFile, "utf8")).toBe("nope\n");

      // Save inside workspace succeeds
      const saveRes = await fetch(`${daemon.url}/api/fs/write-file`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          path: "demo.py",
          threadId: thread.id,
          content: "print('new')\n",
          expectedMtimeMs: readData.mtimeMs,
        }),
      });
      expect(saveRes.status).toBe(200);
      const savedData = (await saveRes.json()) as { content: string; mtimeMs: number };
      expect(savedData.content).toBe("print('new')\n");
      expect(readFileSync(targetFile, "utf8")).toBe("print('new')\n");

      // Modify file externally -> stale expectedMtimeMs must return 409
      const futureTime = new Date(Date.now() + 10_000);
      utimesSync(targetFile, futureTime, futureTime);
      const conflictRes = await fetch(`${daemon.url}/api/fs/write-file`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          path: "demo.py",
          threadId: thread.id,
          content: "print('conflict')\n",
          expectedMtimeMs: savedData.mtimeMs,
        }),
      });
      expect(conflictRes.status).toBe(409);
      const conflictData = (await conflictRes.json()) as { error: string };
      expect(conflictData.error).toBe("file_modified_on_disk");
      expect(readFileSync(targetFile, "utf8")).toBe("print('new')\n");

      // Force overwrite succeeds
      const forceRes = await fetch(`${daemon.url}/api/fs/write-file`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          path: "demo.py",
          threadId: thread.id,
          content: "print('forced')\n",
          expectedMtimeMs: savedData.mtimeMs,
          force: true,
        }),
      });
      expect(forceRes.status).toBe(200);
      expect(readFileSync(targetFile, "utf8")).toBe("print('forced')\n");
    } finally {
      await daemon.close();
    }
  });
});
