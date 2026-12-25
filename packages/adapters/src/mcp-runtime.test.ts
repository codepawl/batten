import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpRuntimeManager } from "./mcp-runtime";

const createdDirs: string[] = [];

function createFixtureServerScript(directory: string): string {
  const scriptPath = join(directory, "mock-demo-mcp.mjs");
  const source = [
    'import readline from "node:readline";',
    'const reader = readline.createInterface({ input: process.stdin });',
    'let callCount = 0;',
    'const send = (payload) => process.stdout.write(JSON.stringify(payload) + "\\n");',
    'reader.on("line", (line) => {',
    '  const trimmed = line.trim();',
    '  if (!trimmed) return;',
    '  const request = JSON.parse(trimmed);',
    '  if (request.method === "initialize") {',
    '    send({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: "2024-11-05", serverInfo: { name: "demo-mcp", version: "0.1.0" }, capabilities: { tools: {} } } });',
    '    return;',
    '  }',
    '  if (request.method === "notifications/initialized") return;',
    '  if (request.method === "tools/list") {',
    '    send({ jsonrpc: "2.0", id: request.id, result: { tools: [',
    '      { name: "demo_status", description: "Return status" },',
    '      { name: "demo_increment", description: "Increment counter" }',
    '    ] } });',
    '    return;',
    '  }',
    '  if (request.method === "tools/call") {',
    '    const toolName = request.params?.name;',
    '    if (toolName === "demo_status") {',
    '      send({ jsonrpc: "2.0", id: request.id, result: { structuredContent: { ok: true, count: callCount } } });',
    '      return;',
    '    }',
    '    if (toolName === "demo_increment") {',
    '      callCount += 1;',
    '      send({ jsonrpc: "2.0", id: request.id, result: { content: [{ type: "text", text: JSON.stringify({ ok: true, count: callCount }) }] } });',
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
        name: "demo-mcp",
        command: [process.execPath, scriptPath],
        source: "mcp_json" as const,
      };

      expect(manager.getServerRuntimeState("demo-mcp").running).toBe(false);

      const initial = await manager.callTool<Record<string, unknown>>(spec, "demo_status", {});
      expect(initial.data["ok"]).toBe(true);
      expect(initial.data["count"]).toBe(0);
      const liveState = manager.getServerRuntimeState("demo-mcp");
      expect(liveState.running).toBe(true);
      expect(liveState.tools.map((tool) => tool.name)).toEqual([
        "demo_status",
        "demo_increment",
      ]);

      const incremented = await manager.callTool<Record<string, unknown>>(spec, "demo_increment", {});
      expect(incremented.data["count"]).toBe(1);

      await new Promise((resolve) => setTimeout(resolve, 260));
      expect(manager.getServerRuntimeState("demo-mcp").running).toBe(false);

      const afterWake = await manager.callTool<Record<string, unknown>>(spec, "demo_status", {});
      expect(afterWake.data["ok"]).toBe(true);
      expect(manager.getServerRuntimeState("demo-mcp").running).toBe(true);
    } finally {
      await manager.shutdownAll();
    }
  });
});
