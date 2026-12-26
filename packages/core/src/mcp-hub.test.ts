import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkMcpDrift,
  deleteCanonicalMcpServer,
  detectDefaultMcpTargets,
  setCanonicalMcpServerEnabled,
  syncMcpTargets,
  upsertCanonicalMcpServer,
} from "./mcp-hub";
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

  test("supports canonical CRUD, enable toggle, and enriched unifiedServers metadata", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-mcp-crud-"));
    const canonicalPath = join(tempDir, "mcp.json");

    try {
      upsertCanonicalMcpServer(canonicalPath, "demo-stdio", {
        command: "node",
        args: ["server.mjs"],
        env: { API_TOKEN: "never-leak-this" },
      });
      upsertCanonicalMcpServer(canonicalPath, "demo-http", {
        url: "https://mcp.example.com/sse",
      });

      const reportAfterAdd = checkMcpDrift({ canonicalPath, targets: [] });
      const stdioEntry = reportAfterAdd.unifiedServers.find(
        (entry) => entry.serverName === "demo-stdio",
      );
      const httpEntry = reportAfterAdd.unifiedServers.find(
        (entry) => entry.serverName === "demo-http",
      );
      expect(stdioEntry?.inCanonical).toBe(true);
      expect(stdioEntry?.enabled).toBe(true);
      expect(stdioEntry?.transport).toBe("stdio");
      expect(stdioEntry?.command).toBe("node");
      expect(stdioEntry?.args).toEqual(["server.mjs"]);
      expect(stdioEntry?.envKeys).toEqual(["API_TOKEN"]);
      expect(JSON.stringify(reportAfterAdd)).not.toContain("never-leak-this");

      expect(httpEntry?.transport).toBe("http");
      expect(httpEntry?.url).toBe("https://mcp.example.com/sse");

      setCanonicalMcpServerEnabled(canonicalPath, "demo-stdio", false);
      const reportDisabled = checkMcpDrift({ canonicalPath, targets: [] });
      expect(
        reportDisabled.unifiedServers.find((entry) => entry.serverName === "demo-stdio")?.enabled,
      ).toBe(false);

      const deleted = deleteCanonicalMcpServer(canonicalPath, "demo-http");
      expect(deleted.removed).toBe(true);
      expect(deleteCanonicalMcpServer(canonicalPath, "missing").removed).toBe(false);

      const reportAfterDelete = checkMcpDrift({ canonicalPath, targets: [] });
      expect(reportAfterDelete.canonicalCount).toBe(1);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("detectDefaultMcpTargets discovers existing client configs while excluding canonicalPath", () => {
    const fakeHome = mkdtempSync(join(tmpdir(), "batten-mcp-home-"));
    try {
      const agyConfig = join(fakeHome, ".gemini", "config", "mcp_config.json");
      const codexConfig = join(fakeHome, ".codex", "config.toml");
      mkdirSync(join(fakeHome, ".gemini", "config"), { recursive: true });
      mkdirSync(join(fakeHome, ".codex"), { recursive: true });
      writeFileSync(agyConfig, JSON.stringify({ mcpServers: {} }), "utf8");
      writeFileSync(codexConfig, "", "utf8");

      const targets = detectDefaultMcpTargets(join(fakeHome, ".batten", "mcp.json"), fakeHome);
      expect(targets.map((entry) => entry.id)).toEqual(["antigravity", "codex"]);
      expect(targets.find((entry) => entry.id === "codex")?.readOnly).toBeUndefined();

      // Canonical path itself is excluded if passed directly.
      const deduped = detectDefaultMcpTargets(agyConfig, fakeHome);
      expect(deduped.map((entry) => entry.id)).toEqual(["codex"]);
    } finally {
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });

  test("surgically syncs Codex TOML mcp_servers while preserving comments and unrelated tables", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-mcp-toml-sync-"));
    const canonicalPath = join(tempDir, "mcp.json");
    const codexPath = join(tempDir, "config.toml");

    try {
      writeFileSync(
        canonicalPath,
        JSON.stringify({
          mcpServers: {
            "ws-fast": {
              command: "node",
              args: ["ws-new.mjs"],
              env: { API_MODE: "fast" },
            },
            "new.dotted": {
              url: "https://example.com/mcp",
            },
          },
        }),
        "utf8",
      );
      const originalToml = [
        "# keep me",
        'model = "gpt-5"',
        "",
        "[profiles.dev]",
        'reasoning_effort = "high"',
        "",
        "[mcp_servers.ws-fast]",
        'command = "node"',
        'args = ["ws-old.mjs"]',
        "",
        "[mcp_servers.ws-fast.env]",
        'OLD_KEY = "old"',
        "",
        "[mcp_servers.obsolete]",
        'command = "node"',
        'args = ["old.mjs"]',
        "",
      ].join("\n");
      writeFileSync(codexPath, originalToml, "utf8");

      const syncResults = syncMcpTargets({
        canonicalPath,
        targets: [{ id: "codex", label: "Codex", filePath: codexPath }],
        dryRun: false,
        pruneExtra: true,
      });
      expect(syncResults[0]?.applied).toBe(true);
      expect(syncResults[0]?.added).toEqual(["new.dotted"]);
      expect(syncResults[0]?.updated).toEqual(["ws-fast"]);
      expect(syncResults[0]?.pruned).toEqual(["obsolete"]);

      const updatedContent = readFileSync(codexPath, "utf8");
      expect(updatedContent).toContain("# keep me");
      expect(updatedContent).toContain('model = "gpt-5"');
      expect(updatedContent).toContain("[profiles.dev]");
      expect(updatedContent).toContain('reasoning_effort = "high"');
      expect(updatedContent).not.toContain("[mcp_servers.obsolete]");
      expect(updatedContent).toContain('[mcp_servers."new.dotted"]');

      const driftAfter = checkMcpDrift({
        canonicalPath,
        targets: [{ id: "codex", label: "Codex", filePath: codexPath }],
      });
      expect(driftAfter.allInSync).toBe(true);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("normalizes Antigravity disabled flag against Codex TOML enabled field", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-mcp-toml-disabled-"));
    const canonicalPath = join(tempDir, "mcp.json");
    const codexPath = join(tempDir, "config.toml");

    try {
      writeFileSync(
        canonicalPath,
        JSON.stringify({
          mcpServers: {
            "active-tool": {
              command: "node",
              args: ["active.mjs"],
              disabled: false,
            },
            "paused-tool": {
              command: "node",
              args: ["paused.mjs"],
              disabled: true,
            },
          },
        }),
        "utf8",
      );
      writeFileSync(codexPath, '[mcp_servers.active-tool]\ncommand = "node"\nargs = ["active.mjs"]\n', "utf8");

      const syncResults = syncMcpTargets({
        canonicalPath,
        targets: [{ id: "codex", label: "Codex", filePath: codexPath }],
        dryRun: false,
      });
      expect(syncResults[0]?.added).toEqual(["paused-tool"]);
      expect(syncResults[0]?.updated).toEqual([]);
      expect(syncResults[0]?.unchanged).toEqual(["active-tool"]);

      const writtenToml = readFileSync(codexPath, "utf8");
      expect(writtenToml).toContain("[mcp_servers.paused-tool]");
      expect(writtenToml).toContain("enabled = false");

      const driftAfter = checkMcpDrift({
        canonicalPath,
        targets: [{ id: "codex", label: "Codex", filePath: codexPath }],
      });
      expect(driftAfter.allInSync).toBe(true);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
