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
    '  if (request.method === "resources/read") {',
    '    const uri = request.params?.uri;',
    '    if (uri === "ui://demo/text-app") {',
    '      send({ jsonrpc: "2.0", id: request.id, result: { contents: [{ uri, mimeType: "text/html;profile=mcp-app", text: "<div>Hello MCP App</div>", _meta: { ui: { csp: { connectDomains: ["https://api.example.com"], resourceDomains: ["https://cdn.example.com"] } } } }] } });',
    '      return;',
    '    }',
    '    if (uri === "ui://demo/blob-svg") {',
    '      const encoded = Buffer.from("<svg viewBox=\\"0 0 10 10\\"></svg>", "utf8").toString("base64");',
    '      send({ jsonrpc: "2.0", id: request.id, result: { contents: [{ uri, mimeType: "image/svg+xml", blob: encoded }] } });',
    '      return;',
    '    }',
    '    if (uri === "ui://demo/binary") {',
    '      send({ jsonrpc: "2.0", id: request.id, result: { contents: [{ uri, mimeType: "application/octet-stream", blob: "AAEC" }] } });',
    '      return;',
    '    }',
    '    send({ jsonrpc: "2.0", id: request.id, error: { code: -32602, message: "Resource not found" } });',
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

  test("reads ui:// text and base64 blob resources with CSP metadata and rejects unsafe schemes or binary MIMEs", async () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-mcp-ui-resource-"));
    createdDirs.push(tempDirectory);
    const scriptPath = createFixtureServerScript(tempDirectory);

    const manager = new McpRuntimeManager({ idleTimeoutMs: 5_000 });
    try {
      const spec = {
        name: "demo-mcp",
        command: [process.execPath, scriptPath],
        source: "mcp_json" as const,
      };

      const textResource = await manager.readResource(spec, "ui://demo/text-app");
      expect(textResource.uri).toBe("ui://demo/text-app");
      expect(textResource.mimeType).toBe("text/html;profile=mcp-app");
      expect(textResource.html).toBe("<div>Hello MCP App</div>");
      expect(textResource.cspMeta).toEqual({
        connectDomains: ["https://api.example.com"],
        resourceDomains: ["https://cdn.example.com"],
      });

      const blobResource = await manager.readResource(spec, "ui://demo/blob-svg");
      expect(blobResource.mimeType).toBe("image/svg+xml");
      expect(blobResource.html).toBe('<svg viewBox="0 0 10 10"></svg>');

      let badSchemeError = "";
      try {
        await manager.readResource(spec, "https://example.com/app");
      } catch (error) {
        badSchemeError = error instanceof Error ? error.message : String(error);
      }
      expect(badSchemeError).toContain("ui://");

      let binaryMimeError = "";
      try {
        await manager.readResource(spec, "ui://demo/binary");
      } catch (error) {
        binaryMimeError = error instanceof Error ? error.message : String(error);
      }
      expect(binaryMimeError).toContain("Unsupported MCP UI resource MIME type");
    } finally {
      await manager.shutdownAll();
    }
  });
});
