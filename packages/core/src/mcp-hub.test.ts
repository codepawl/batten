import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkMcpDrift, syncMcpTargets } from "./mcp-hub";
import { TraceBus } from "./trace-bus";

describe("McpHub", () => {
  test("detects drift, supports dry-run, syncs preserving unrelated keys, and prunes extras", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-mcp-hub-"));
    const canonicalPath = join(tempDir, "mcp.json");
    const targetPath = join(tempDir, "target.json");
    const traceBus = new TraceBus();

    try {
      writeFileSync(
        canonicalPath,
        JSON.stringify({
          mcpServers: {
            "ws-fast": { command: "bun", args: ["run", "ws.ts"], env: { TOKEN: "secret-123" } },
            docs: { url: "https://example.com/mcp" },
          },
        }),
        "utf8",
      );

      writeFileSync(
        targetPath,
        JSON.stringify({
          theme: "light",
          mcpServers: {
            "ws-fast": { command: "bun", args: ["run", "old.ts"] },
            legacy: { command: "node", args: ["old.js"] },
          },
        }),
        "utf8",
      );

      const driftBefore = checkMcpDrift({
        canonicalPath,
        targets: [{ id: "agy", filePath: targetPath }],
        traceBus,
      });
      expect(driftBefore.allInSync).toBe(false);
      const servers = driftBefore.targets[0]?.servers ?? [];
      expect(servers.find((entry) => entry.serverName === "docs")?.status).toBe("missing_in_target");
      expect(servers.find((entry) => entry.serverName === "legacy")?.status).toBe("extra_in_target");
      expect(servers.find((entry) => entry.serverName === "ws-fast")?.status).toBe("config_mismatch");
      expect(JSON.stringify(driftBefore)).not.toContain("secret-123");

      // Dry run must leave target untouched.
      const dryRunResults = syncMcpTargets({
        canonicalPath,
        targets: [{ id: "agy", filePath: targetPath }],
        dryRun: true,
        pruneExtra: true,
        traceBus,
      });
      expect(dryRunResults[0]?.applied).toBe(false);
      expect(dryRunResults[0]?.added).toEqual(["docs"]);
      expect(dryRunResults[0]?.updated).toEqual(["ws-fast"]);
      expect(dryRunResults[0]?.pruned).toEqual(["legacy"]);
      expect(readFileSync(targetPath, "utf8")).toContain("old.ts");

      // Real sync with pruneExtra preserves unrelated top-level "theme" key.
      const appliedResults = syncMcpTargets({
        canonicalPath,
        targets: [{ id: "agy", filePath: targetPath }],
        dryRun: false,
        pruneExtra: true,
        traceBus,
      });
      expect(appliedResults[0]?.applied).toBe(true);
      const parsedAfter = JSON.parse(readFileSync(targetPath, "utf8")) as Record<string, unknown>;
      expect(parsedAfter["theme"]).toBe("light");

      const driftAfter = checkMcpDrift({
        canonicalPath,
        targets: [{ id: "agy", filePath: targetPath }],
        traceBus,
      });
      expect(driftAfter.allInSync).toBe(true);
      expect(traceBus.query({ kind: "mcp_sync" }).length).toBeGreaterThanOrEqual(4);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
