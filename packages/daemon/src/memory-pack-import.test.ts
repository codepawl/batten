import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBattenDaemon } from "./server";

describe("@batten/daemon memory health, importer, and pack routes", () => {
  test("scans project rules, imports selected rule, flags conflict/stale health, exports/imports pack, and rolls back dream batch", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-mem-pack-routes-"));
    const repoDir = join(tempDir, "repo");
    mkdirSync(repoDir, { recursive: true });
    writeFileSync(join(repoDir, "AGENTS.md"), "- Always use bun test for verification.\n", "utf8");
    writeFileSync(
      join(repoDir, "package.json"),
      JSON.stringify({ name: "demo", scripts: { test: "bun test" } }, null, 2),
      "utf8",
    );

    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory: tempDir,
      databasePath: join(tempDir, "sessions.sqlite"),
      providerDirectories: [join(tempDir, "providers")],
    });
    const authHeaders = {
      Authorization: `Bearer ${daemon.token}`,
      "Content-Type": "application/json",
    };

    try {
      // 1. Scan ecosystem brain.
      const scanRes = await fetch(`${daemon.url}/api/memory/import/scan`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ workingDirectory: repoDir, includeGlobal: false, includeStack: true }),
      });
      expect(scanRes.status).toBe(200);
      const scanJson = (await scanRes.json()) as {
        candidates: Array<{ id: string; tool: string; scope: string; suggestedTarget: string }>;
        stats: { stackCandidatesCount: number };
      };
      expect(scanJson.candidates.some((c) => c.tool === "open-agents")).toBe(true);
      expect(scanJson.stats.stackCandidatesCount).toBeGreaterThan(0);

      const agentsCandidate = scanJson.candidates.find((c) => c.tool === "open-agents")!;
      const applyRes = await fetch(`${daemon.url}/api/memory/import/apply`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          workingDirectory: repoDir,
          items: [{ candidateId: agentsCandidate.id, target: "learning" }],
        }),
      });
      expect(applyRes.status).toBe(200);
      const applyJson = (await applyRes.json()) as { counts: { applied: number } };
      expect(applyJson.counts.applied).toBe(1);

      // 2. Add a conflicting rule referencing a missing script and check health.
      await fetch(`${daemon.url}/api/learning`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          projectKey: repoDir,
          kind: "rule",
          title: "Run legacy jest script",
          content: "Always use jest and run npm run missing-script before push.",
        }),
      });
      const healthRes = await fetch(
        `${daemon.url}/api/learning/health?cwd=${encodeURIComponent(repoDir)}`,
        { headers: authHeaders },
      );
      expect(healthRes.status).toBe(200);
      const healthJson = (await healthRes.json()) as {
        issueCount: number;
        countsByKind: { stale_reference: number; conflict: number };
      };
      expect(healthJson.issueCount).toBeGreaterThan(0);
      expect(healthJson.countsByKind.stale_reference).toBeGreaterThan(0);

      // 3. Export & preview pack.
      const exportRes = await fetch(`${daemon.url}/api/memory/pack/export`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({}),
      });
      expect(exportRes.status).toBe(200);
      const exportJson = (await exportRes.json()) as {
        pack: { schemaVersion: string; entries: unknown[] };
      };
      expect(exportJson.pack.schemaVersion).toBe("batten-memory-pack/v1");
      expect(exportJson.pack.entries.length).toBeGreaterThan(0);

      const previewRes = await fetch(`${daemon.url}/api/memory/pack/import`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ pack: exportJson.pack, mode: "preview", workingDirectory: repoDir }),
      });
      expect(previewRes.status).toBe(200);
      const previewJson = (await previewRes.json()) as {
        ok: boolean;
        summary: { identicalCount: number };
      };
      expect(previewJson.ok).toBe(true);
      expect(previewJson.summary.identicalCount).toBeGreaterThan(0);

      // 4. Dream batch rollback endpoint accepts empty/valid list cleanly.
      const rollbackRes = await fetch(`${daemon.url}/api/learning/rollback-batch`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ ledgerIds: [] }),
      });
      expect(rollbackRes.status).toBe(200);
      const rollbackJson = (await rollbackRes.json()) as { rolledBackCount: number };
      expect(rollbackJson.rolledBackCount).toBe(0);
    } finally {
      await daemon.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
