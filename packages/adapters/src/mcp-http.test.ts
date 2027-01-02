import { describe, expect, test } from "bun:test";
import { McpHttpClient, McpRuntimeManager } from "./mcp-runtime";

describe("McpHttpClient & McpRuntimeManager HTTP transport", () => {
  test("connects, forwards auth & session headers, and calls tools over JSON and SSE", async () => {
    let seenAuthHeader: string | null = null;
    let seenSessionOnCall: string | null = null;
    let deletedSession = false;

    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        if (req.method === "DELETE") {
          deletedSession = req.headers.get("mcp-session-id") === "sess-http-1";
          return new Response(null, { status: 204 });
        }
        seenAuthHeader = req.headers.get("authorization");
        const body = (await req.json()) as {
          id?: number;
          method: string;
          params?: Record<string, unknown>;
        };
        if (body.method === "initialize") {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              result: { protocolVersion: "2024-11-05", serverInfo: { name: "mock-http" } },
            }),
            {
              status: 200,
              headers: {
                "content-type": "application/json",
                "mcp-session-id": "sess-http-1",
              },
            },
          );
        }
        if (body.method === "notifications/initialized") {
          return new Response(null, { status: 202 });
        }
        if (body.method === "tools/list") {
          // Respond via Streamable HTTP SSE format
          const sse = [
            "event: message",
            `data: ${JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              result: {
                tools: [
                  {
                    name: "query_docs",
                    description: "Search library docs",
                    inputSchema: { type: "object", properties: { q: { type: "string" } } },
                  },
                ],
              },
            })}`,
            "",
            "",
          ].join("\n");
          return new Response(sse, {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          });
        }
        if (body.method === "tools/call") {
          seenSessionOnCall = req.headers.get("mcp-session-id");
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              result: {
                content: [{ type: "text", text: JSON.stringify({ hit: body.params }) }],
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            error: { code: -32601, message: "Method not found" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });

    const manager = new McpRuntimeManager({ idleTimeoutMs: 60_000 });
    try {
      const spec = {
        name: "docs-http",
        transport: "http" as const,
        url: `http://127.0.0.1:${server.port}/mcp`,
        headers: { Authorization: "Bearer test-token-123" },
        source: "mcp_json" as const,
      };
      const tools = await manager.listTools(spec);
      expect(tools.map((t) => t.name)).toEqual(["query_docs"]);
      expect(seenAuthHeader as string | null).toBe("Bearer test-token-123");

      const callRes = await manager.callTool<{ hit: Record<string, unknown> }>(
        spec,
        "query_docs",
        { q: "solidjs" },
      );
      expect(seenSessionOnCall as string | null).toBe("sess-http-1");
      expect(callRes.data.hit).toEqual({ name: "query_docs", arguments: { q: "solidjs" } });

      await manager.disposeServer("docs-http");
      expect(deletedSession).toBe(true);
    } finally {
      await manager.shutdownAll();
      server.stop(true);
    }
  });

  test("rejects non-http(s) URLs in McpHttpClient", () => {
    expect(
      () =>
        new McpHttpClient({
          name: "bad",
          transport: "http",
          url: "file:///etc/passwd",
          source: "mcp_json",
        }),
    ).toThrow(/Unsupported MCP URL protocol/);
  });
});
