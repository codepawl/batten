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

  test("parses Codex TOML mcp_servers read-only, deduplicates unifiedServers, and flags conflicts", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-mcp-toml-"));
    const canonicalPath = join(tempDir, "mcp.json");
    const agyPath = join(tempDir, "mcp_config.json");
    const codexPath = join(tempDir, "config.toml");

    try {
      writeFileSync(canonicalPath, JSON.stringify({ mcpServers: {} }), "utf8");
      writeFileSync(
        agyPath,
        JSON.stringify({
          mcpServers: {
            "ws-fast": { command: "node", args: ["ws.mjs"] },
            conflict: { command: "node", args: ["v1.mjs"] },
            "agy-only": { url: "https://example.com/agy-mcp" },
          },
        }),
        "utf8",
      );
      const originalToml = [
        "[mcp_servers.ws-fast]",
        'command = "node"',
        'args = ["ws.mjs"]',
        "",
        "[mcp_servers.conflict]",
        'command = "node"',
        'args = ["v2.mjs"]',
        "",
        "[mcp_servers.codex-only]",
        'command = "bun"',
        'args = ["run", "codex-tool.ts"]',
        "",
        "[mcp_servers.codex-only.env]",
        'SECRET_KEY = "never-expose"',
        "",
      ].join("\n");
      writeFileSync(codexPath, originalToml, "utf8");

      const report = checkMcpDrift({
        canonicalPath,
        targets: [
          { id: "antigravity", label: "Antigravity", filePath: agyPath },
          { id: "codex", label: "Codex", filePath: codexPath, readOnly: true },
        ],
      });

      const byName = new Map(report.unifiedServers.map((entry) => [entry.serverName, entry]));
      expect(byName.get("ws-fast")?.scope).toBe("shared");
      expect(byName.get("ws-fast")?.hasConflict).toBe(false);
      expect(byName.get("ws-fast")?.sources).toEqual(["Antigravity", "Codex"]);
      expect(byName.get("conflict")?.hasConflict).toBe(true);
      expect(byName.get("conflict")?.changedKeys).toEqual(["args"]);
      expect(byName.get("agy-only")?.scope).toBe("single_harness");
      expect(byName.get("codex-only")?.sources).toEqual(["Codex"]);
      expect(JSON.stringify(report)).not.toContain("never-expose");

      const syncResults = syncMcpTargets({
        canonicalPath,
        targets: [{ id: "codex", label: "Codex", filePath: codexPath, readOnly: true }],
        dryRun: false,
        pruneExtra: true,
      });
      expect(syncResults[0]?.applied).toBe(false);
      expect(readFileSync(codexPath, "utf8")).toBe(originalToml);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
