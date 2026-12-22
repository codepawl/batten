import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBattenDaemon } from "./server";

const MOCK_DAEMON_ACP = `
const decoder = new TextDecoder();
let remainder = "";
function send(payload) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...payload }) + "\\n");
}
for await (const chunk of process.stdin) {
  remainder += decoder.decode(chunk, { stream: true });
  let newlineIndex = remainder.indexOf("\\n");
  while (newlineIndex >= 0) {
    const line = remainder.slice(0, newlineIndex).trim();
    remainder = remainder.slice(newlineIndex + 1);
    if (line) {
      const message = JSON.parse(line);
      if (message.method === "initialize") {
        send({ id: message.id, result: { protocolVersion: 1 } });
      } else if (message.method === "session/new") {
        send({ id: message.id, result: { sessionId: "daemon-acp-1", models: { availableModels: [] } } });
      } else if (message.method === "session/prompt") {
        send({
          method: "session/update",
          params: {
            sessionId: "daemon-acp-1",
            update: {
              sessionUpdate: "agent_thought_chunk",
              content: { type: "text", text: "Checking README first." },
            },
          },
        });
        send({
          method: "session/update",
          params: {
            sessionId: "daemon-acp-1",
            update: {
              sessionUpdate: "tool_call",
              toolCallId: "call-1",
              name: "read_file",
              kind: "read",
              rawInput: { Path: "README.md" },
            },
          },
        });
        send({
          method: "session/update",
          params: {
            sessionId: "daemon-acp-1",
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId: "call-1",
              status: "completed",
              title: "README.md",
            },
          },
        });
        send({
          method: "session/update",
          params: {
            sessionId: "daemon-acp-1",
            update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hello from mock driver" } },
          },
        });
        send({
          id: message.id,
          result: {
            stopReason: "end_turn",
            usage: { inputTokens: 100, outputTokens: 20, cachedReadTokens: 50 },
          },
        });
      }
    }
    newlineIndex = remainder.indexOf("\\n");
  }
}
`;

describe("@batten/daemon HTTP and WebSocket auth", () => {
  test("enforces CSWSH, CORS, 2-step auth, full turn persistence, CRUD, export, and FTS cleanup", async () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-daemon-"));
    const providersDirectory = join(tempDirectory, "providers");
    const mockScriptPath = join(tempDirectory, "mock-acp.ts");
    mkdirSync(providersDirectory, { recursive: true });
    writeFileSync(mockScriptPath, MOCK_DAEMON_ACP, "utf8");
    writeFileSync(
      join(providersDirectory, "mock-acp.toml"),
      [
        'id = "mock-acp"',
        'label = "Mock ACP"',
        'driver = "acp"',
        `command = [${JSON.stringify(process.execPath)}, "run", ${JSON.stringify(mockScriptPath)}]`,
        "",
      ].join("\n"),
      "utf8",
    );

    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory: tempDirectory,
      databasePath: ":memory:",
      providerDirectories: [
        join(import.meta.dir, "../../../templates/providers"),
        providersDirectory,
      ],
    });

    try {
      const healthResponse = await fetch(`${daemon.url}/api/health`);
      expect(healthResponse.status).toBe(200);
      const healthJson = (await healthResponse.json()) as {
        ok: boolean;
        providersCount: number;
        drivers: string[];
      };
      expect(healthJson.ok).toBe(true);
      expect(healthJson.providersCount).toBe(8);
      expect(healthJson.drivers).toContain("acp");
      expect(healthJson.drivers).toContain("codex-rpc");

      const preflightOk = await fetch(`${daemon.url}/api/threads`, {
        method: "OPTIONS",
        headers: { Origin: daemon.url },
      });
      expect(preflightOk.status).toBe(204);
      expect(preflightOk.headers.get("access-control-allow-origin")).toBe(daemon.url);

      const evilOrigin = await fetch(`${daemon.url}/api/health`, {
        headers: { Origin: "https://evil.example" },
      });
      expect(evilOrigin.status).toBe(403);

      const unauthThreads = await fetch(`${daemon.url}/api/threads`);
      expect(unauthThreads.status).toBe(401);

      const sessionResponse = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${daemon.token}`,
          Origin: daemon.url,
        },
      });
      expect(sessionResponse.status).toBe(200);
      const setCookie = sessionResponse.headers.get("set-cookie") ?? "";
      expect(setCookie).toContain("HttpOnly");
      expect(setCookie).toContain("SameSite=Strict");
      const cookiePair = setCookie.split(";")[0] ?? "";

      const providersResponse = await fetch(`${daemon.url}/api/providers`, {
        headers: { Cookie: cookiePair },
      });
      const providersJson = (await providersResponse.json()) as {
        templates: unknown[];
        statuses: Array<{ profile: { id: string }; ready: boolean }>;
      };
      expect(providersJson.templates).toHaveLength(7);
      expect(providersJson.statuses.some((entry) => entry.profile.id === "openai-api" && !entry.ready)).toBe(true);

      const ticketResponse = await fetch(`${daemon.url}/api/auth/ws-ticket`, {
        method: "POST",
        headers: { Cookie: cookiePair, Origin: daemon.url },
      });
      const ticketJson = (await ticketResponse.json()) as {
        ticket: string;
        expiresInMs: number;
      };
      expect(ticketJson.expiresInMs).toBe(30000);

      const wsUrl = `${daemon.url.replace("http://", "ws://")}/ws?ticket=${ticketJson.ticket}`;
      const helloMessage = await new Promise<string>((resolve, reject) => {
        const socket = new WebSocket(wsUrl);
        socket.onmessage = (event) => {
          const text = String(event.data);
          socket.close();
          resolve(text);
        };
        socket.onerror = () => reject(new Error("WebSocket failed"));
      });
      expect(helloMessage).toContain("daemon_hello");

      const replayResponse = await fetch(`${daemon.url}/ws?ticket=${ticketJson.ticket}`);
      expect(replayResponse.status).toBe(401);

      const createThreadResponse = await fetch(`${daemon.url}/api/threads`, {
        method: "POST",
        headers: {
          Cookie: cookiePair,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          title: "Daemon API thread",
          workingDirectory: tempDirectory,
        }),
      });
      expect(createThreadResponse.status).toBe(201);
      const created = (await createThreadResponse.json()) as {
        thread: { id: string; activeBranchId: string };
      };

      const turnResponse = await fetch(
        `${daemon.url}/api/threads/${created.thread.id}/turns?wait=true`,
        {
          method: "POST",
          headers: {
            Cookie: cookiePair,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            profileId: "mock-acp",
            prompt: "say hi",
          }),
        },
      );
      expect(turnResponse.status).toBe(200);
      const turnJson = (await turnResponse.json()) as {
        ok: boolean;
        assistantText: string;
        usage: { inputTokens: number };
      };
      expect(turnJson.ok).toBe(true);
      expect(turnJson.assistantText).toBe("Hello from mock driver");
      expect(turnJson.usage.inputTokens).toBe(100);

      // Verify full turn persistence: user_message, tool_call, tool_result, assistant_message.
      const nodesJson = (await (
        await fetch(`${daemon.url}/api/threads/${created.thread.id}/nodes`, {
          headers: { Cookie: cookiePair },
        })
      ).json()) as { nodes: Array<{ kind: string; payload: Record<string, unknown> }> };
      expect(nodesJson.nodes.map((node) => node.kind)).toEqual([
        "user_message",
        "tool_call",
        "tool_result",
        "assistant_message",
      ]);
      expect(nodesJson.nodes[3]?.payload["reasoning"]).toBe("Checking README first.");

      const detailResponse = await fetch(
        `${daemon.url}/api/threads/${created.thread.id}`,
        { headers: { Cookie: cookiePair } },
      );
      expect(detailResponse.status).toBe(200);

      const exportResponse = await fetch(
        `${daemon.url}/api/threads/${created.thread.id}/export?format=md`,
        { headers: { Cookie: cookiePair } },
      );
      expect(exportResponse.status).toBe(200);
      const markdown = await exportResponse.text();
      expect(markdown).toContain("Tool: `read_file`");
      expect(markdown).toContain("<details><summary>Thinking</summary>");
      expect(markdown).toContain("_Tokens: 100in/20out (50 cached)_");

      const searchBefore = (await (
        await fetch(`${daemon.url}/api/search?q=mock`, {
          headers: { Cookie: cookiePair },
        })
      ).json()) as { hits: unknown[] };
      expect(searchBefore.hits.length).toBeGreaterThanOrEqual(1);

      const deleteResponse = await fetch(
        `${daemon.url}/api/threads/${created.thread.id}`,
        { method: "DELETE", headers: { Cookie: cookiePair } },
      );
      expect(deleteResponse.status).toBe(200);

      const missingNodes = await fetch(
        `${daemon.url}/api/threads/${created.thread.id}/nodes`,
        { headers: { Cookie: cookiePair } },
      );
      expect(missingNodes.status).toBe(404);

      const missingFork = await fetch(
        `${daemon.url}/api/threads/${created.thread.id}/fork`,
        {
          method: "POST",
          headers: { Cookie: cookiePair, "content-type": "application/json" },
          body: JSON.stringify({ fromNodeId: "x", label: "y" }),
        },
      );
      expect(missingFork.status).toBe(404);

      const searchAfter = (await (
        await fetch(`${daemon.url}/api/search?q=mock`, {
          headers: { Cookie: cookiePair },
        })
      ).json()) as { hits: unknown[] };
      expect(searchAfter.hits).toHaveLength(0);
    } finally {
      await daemon.close();
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  test("returns 409 Conflict when two turns overlap on the same thread branch", async () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-daemon-race-"));
    const providersDirectory = join(tempDirectory, "providers");
    const slowScriptPath = join(tempDirectory, "slow-acp.ts");
    mkdirSync(providersDirectory, { recursive: true });
    writeFileSync(
      slowScriptPath,
      `
const decoder = new TextDecoder();
let remainder = "";
function send(payload) { process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...payload }) + "\\n"); }
for await (const chunk of process.stdin) {
  remainder += decoder.decode(chunk, { stream: true });
  let newlineIndex = remainder.indexOf("\\n");
  while (newlineIndex >= 0) {
    const line = remainder.slice(0, newlineIndex).trim();
    remainder = remainder.slice(newlineIndex + 1);
    if (line) {
      const message = JSON.parse(line);
      if (message.method === "initialize") {
        send({ id: message.id, result: { protocolVersion: 1 } });
      } else if (message.method === "session/new") {
        send({ id: message.id, result: { sessionId: "slow-1", models: { availableModels: [] } } });
      } else if (message.method === "session/prompt") {
        setTimeout(() => send({ id: message.id, result: { stopReason: "end_turn" } }), 250);
      }
    }
    newlineIndex = remainder.indexOf("\\n");
  }
}
`,
      "utf8",
    );
    writeFileSync(
      join(providersDirectory, "slow-acp.toml"),
      [
        'id = "slow-acp"',
        'label = "Slow ACP"',
        'driver = "acp"',
        `command = [${JSON.stringify(process.execPath)}, "run", ${JSON.stringify(slowScriptPath)}]`,
        "",
      ].join("\n"),
      "utf8",
    );

    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory: tempDirectory,
      databasePath: ":memory:",
      providerDirectories: [
        join(import.meta.dir, "../../../templates/providers"),
        providersDirectory,
      ],
    });

    try {
      const sessionResponse = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: { Authorization: `Bearer ${daemon.token}`, Origin: daemon.url },
      });
      const cookiePair = (sessionResponse.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const created = (await (
        await fetch(`${daemon.url}/api/threads`, {
          method: "POST",
          headers: { Cookie: cookiePair, "content-type": "application/json" },
          body: JSON.stringify({ title: "Race test", workingDirectory: tempDirectory }),
        })
      ).json()) as { thread: { id: string } };

      const first = await fetch(`${daemon.url}/api/threads/${created.thread.id}/turns`, {
        method: "POST",
        headers: { Cookie: cookiePair, "content-type": "application/json" },
        body: JSON.stringify({ profileId: "slow-acp", prompt: "first" }),
      });
      expect(first.status).toBe(202);

      const second = await fetch(`${daemon.url}/api/threads/${created.thread.id}/turns`, {
        method: "POST",
        headers: { Cookie: cookiePair, "content-type": "application/json" },
        body: JSON.stringify({ profileId: "slow-acp", prompt: "second" }),
      });
      expect(second.status).toBe(409);
    } finally {
      await daemon.close();
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });
});
