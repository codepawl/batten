import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpRuntimeManager, resolvePlanishLaunchSpec } from "./mcp-runtime";

const createdDirs: string[] = [];

function createFixtureServerScript(directory: string): string {
  const scriptPath = join(directory, "mock-planish-mcp.mjs");
  const source = [
    'import readline from "node:readline";',
    'const reader = readline.createInterface({ input: process.stdin });',
    'let choiceCount = 0;',
    'const send = (payload) => process.stdout.write(JSON.stringify(payload) + "\\n");',
    'reader.on("line", (line) => {',
    '  const trimmed = line.trim();',
    '  if (!trimmed) return;',
    '  const request = JSON.parse(trimmed);',
    '  if (request.method === "initialize") {',
    '    send({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: "2024-11-05", serverInfo: { name: "planish-mock", version: "0.1.0" }, capabilities: { tools: {} } } });',
    '    return;',
    '  }',
    '  if (request.method === "notifications/initialized") return;',
    '  if (request.method === "tools/list") {',
    '    send({ jsonrpc: "2.0", id: request.id, result: { tools: [',
    '      { name: "taste_next_pair", description: "Next A/B pair" },',
    '      { name: "taste_record_choice", description: "Record pick" },',
    '      { name: "taste_export_brief", description: "Export brief" },',
    '      { name: "taste_score_render", description: "Score render" }',
    '    ] } });',
    '    return;',
    '  }',
    '  if (request.method === "tools/call") {',
    '    const toolName = request.params?.name;',
    '    const args = request.params?.arguments ?? {};',
    '    if (toolName === "taste_next_pair") {',
    '      send({ jsonrpc: "2.0", id: request.id, result: { structuredContent: { pairId: "p-1", picks: choiceCount, optionA: { id: "a", label: "Quiet" }, optionB: { id: "b", label: "Dense" } } } });',
    '      return;',
    '    }',
    '    if (toolName === "taste_record_choice") {',
    '      choiceCount += 1;',
    '      send({ jsonrpc: "2.0", id: request.id, result: { content: [{ type: "text", text: JSON.stringify({ recorded: true, winner: args.winner, picks: choiceCount }) }] } });',
    '      return;',
    '    }',
    '    if (toolName === "taste_export_brief") {',
    '      send({ jsonrpc: "2.0", id: request.id, result: { structuredContent: { summary: "Achromatic minimal", dials: args.dials ?? {} } } });',
    '      return;',
    '    }',
    '    if (toolName === "taste_score_render") {',
    '      send({ jsonrpc: "2.0", id: request.id, result: { structuredContent: { craft: 0.92, taste: 0.81, maya: 0.74, total: 0.85, mode: args.mode ?? "fast", critique: [] } } });',
    '      return;',
    '    }',
    '    send({ jsonrpc: "2.0", id: request.id, result: { isError: true, content: [{ type: "text", text: "Unknown tool" }] } });',
    '  }',
    '});',
  ].join("\n");
  writeFileSync(scriptPath, source, "utf8");
  return scriptPath;
}

afterEach(() => {
  while (createdDirs.length > 0) {
    const dir = createdDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("McpRuntimeManager", () => {
  test("lazy-spawns, parses structuredContent and JSON text, and hibernates on idle", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-mcp-runtime-"));
    createdDirs.push(tempDir);
    const scriptPath = createFixtureServerScript(tempDir);

    const manager = new McpRuntimeManager({ idleTimeoutMs: 140 });
    try {
      const spec = {
        name: "planish",
        command: [process.execPath, scriptPath],
        source: "mcp_json" as const,
      };

      expect(manager.getServerRuntimeState("planish").running).toBe(false);

      const pair = await manager.callTool<Record<string, unknown>>(spec, "taste_next_pair", {
        workspaceId: "ws-1",
      });
      expect(pair.data["pairId"]).toBe("p-1");
      const liveState = manager.getServerRuntimeState("planish");
      expect(liveState.running).toBe(true);
      expect(liveState.tools.map((tool) => tool.name)).toEqual([
        "taste_next_pair",
        "taste_record_choice",
        "taste_export_brief",
        "taste_score_render",
      ]);

      const choice = await manager.callTool<Record<string, unknown>>(spec, "taste_record_choice", {
        workspaceId: "ws-1",
        pairId: "p-1",
        winner: "a",
      });
      expect(choice.data["recorded"]).toBe(true);
      expect(choice.data["picks"]).toBe(1);

      await new Promise((resolve) => setTimeout(resolve, 260));
      expect(manager.getServerRuntimeState("planish").running).toBe(false);

      const brief = await manager.callTool<Record<string, unknown>>(spec, "taste_export_brief", {
        workspaceId: "ws-1",
        dials: { density: 0.4 },
      });
      expect(brief.data["summary"]).toBe("Achromatic minimal");
      expect(manager.getServerRuntimeState("planish").running).toBe(true);
    } finally {
      await manager.shutdownAll();
    }
  });

  test("resolvePlanishLaunchSpec respects explicit override, mcp.json, disabled list, and auto-detect", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-planish-resolve-"));
    createdDirs.push(tempDir);
    const mcpFile = join(tempDir, "mcp.json");
    writeFileSync(
      mcpFile,
      JSON.stringify({
        mcpServers: {
          planish: { command: "planish", args: ["mcp"] },
        },
      }),
      "utf8",
    );

    const fromConfig = resolvePlanishLaunchSpec({
      mcpCanonicalPath: mcpFile,
      homeDirectory: tempDir,
    });
    expect(fromConfig?.source).toBe("mcp_json");
    expect(fromConfig?.command).toEqual(["planish", "mcp"]);

    expect(
      resolvePlanishLaunchSpec({
        mcpCanonicalPath: mcpFile,
        disabledServers: ["planish"],
        homeDirectory: tempDir,
      }),
    ).toBeNull();

    const standaloneDir = join(tempDir, "Documents", "planish");
    mkdirSync(standaloneDir, { recursive: true });
    writeFileSync(join(standaloneDir, "pyproject.toml"), "[project]\nname='planish'\n", "utf8");

    const autoDetected = resolvePlanishLaunchSpec({
      homeDirectory: tempDir,
    });
    expect(autoDetected?.source).toBe("auto_detected");
    expect(autoDetected?.command).toEqual(["uv", "run", "--project", standaloneDir, "planish", "mcp"]);

    expect(
      resolvePlanishLaunchSpec({
        explicitSpec: null,
        mcpCanonicalPath: mcpFile,
        homeDirectory: tempDir,
      }),
    ).toBeNull();
  });
});
