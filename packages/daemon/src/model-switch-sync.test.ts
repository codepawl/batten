import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBattenDaemon } from "./server";

interface RecordedRequest {
  provider: "provider-a" | "provider-b";
  model: string;
  messages: Array<{ role?: string; content?: unknown }>;
  serialized: string;
}

function buildSseResponse(text: string): Response {
  const chunks = [
    `data: ${JSON.stringify({
      id: "chatcmpl-test",
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model: "mock",
      choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }],
    })}\n\n`,
    `data: ${JSON.stringify({
      id: "chatcmpl-test",
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model: "mock",
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    })}\n\n`,
    "data: [DONE]\n\n",
  ];
  return new Response(chunks.join(""), {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

function flattenContent(messages: Array<{ role?: string; content?: unknown }>): string {
  return messages
    .map((entry) => {
      if (typeof entry.content === "string") {
        return `[${entry.role ?? ""}] ${entry.content}`;
      }
      return `[${entry.role ?? ""}] ${JSON.stringify(entry.content ?? "")}`;
    })
    .join("\n");
}

function writeProviderProfile(
  dir: string,
  id: string,
  baseUrl: string,
  models: string[],
): void {
  const modelsToml = `[${models.map((model) => JSON.stringify(model)).join(", ")}]`;
  writeFileSync(
    join(dir, `${id}.toml`),
    [
      `id = ${JSON.stringify(id)}`,
      `label = ${JSON.stringify(id)}`,
      `driver = "native-llm"`,
      `apiFormat = "openai"`,
      `baseUrl = ${JSON.stringify(baseUrl)}`,
      `defaultModel = ${JSON.stringify(models[0])}`,
      `models = ${modelsToml}`,
      `supportedEfforts = ["low", "medium", "high"]`,
      `enabled = true`,
      ``,
      `[capabilities]`,
      `reasoningEffort = true`,
      ``,
    ].join("\n"),
    "utf8",
  );
}

describe("model switch, retry, undo/redo, and compact context sync", () => {
  test("preserves history across switches and clears ghosts on retry and undo/redo", async () => {
    const recorded: RecordedRequest[] = [];
    const mockLlm = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname.endsWith("/models")) {
          return Response.json({ data: [] });
        }
        const provider: "provider-a" | "provider-b" = url.pathname.startsWith("/b/")
          ? "provider-b"
          : "provider-a";
        const body = (await req.json()) as {
          model?: string;
          messages?: Array<{ role?: string; content?: unknown }>;
        };
        const messages = Array.isArray(body.messages) ? body.messages : [];
        const model = String(body.model ?? "");
        const serialized = flattenContent(messages);
        recorded.push({ provider, model, messages, serialized });
        const replyIndex = recorded.length;
        const replyTag =
          provider === "provider-b"
            ? `ProviderB reply #${replyIndex} acknowledging context.`
            : `ProviderA (${model}) reply #${replyIndex}.`;
        return buildSseResponse(replyTag);
      },
    });

    const dataDir = mkdtempSync(join(tmpdir(), "batten-switch-sync-"));
    const workDir = mkdtempSync(join(tmpdir(), "batten-switch-work-"));
    const providersDir = join(dataDir, "providers");
    mkdirSync(providersDir, { recursive: true });
    writeProviderProfile(providersDir, "provider-a", `${mockLlm.url}a/v1`, ["gpt-5.1", "gpt-5.2"]);
    writeProviderProfile(providersDir, "provider-b", `${mockLlm.url}b/v1`, ["deepseek-v4"]);

    const daemon = await startBattenDaemon({
      port: 0,
      hostname: "127.0.0.1",
      dataDirectory: dataDir,
      isolated: true,
      providerDirectories: [providersDir],
      databasePath: join(dataDir, "sessions.sqlite"),
      classifier: () => Promise.resolve(null),
    });

    const headers = {
      Authorization: `Bearer ${daemon.token}`,
      "Content-Type": "application/json",
    };

    const runTurn = async (
      threadId: string,
      payload: {
        profileId: string;
        model: string;
        prompt: string;
        retryFromUserNodeId?: string;
      },
    ) => {
      const response = await fetch(`${daemon.url}/api/threads/${threadId}/turns?wait=true`, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      });
      const json = (await response.json()) as Record<string, unknown>;
      expect(response.status, JSON.stringify(json)).toBe(200);
      return json;
    };

    const getNodes = async (threadId: string) => {
      const response = await fetch(`${daemon.url}/api/threads/${threadId}/nodes`, { headers });
      const json = (await response.json()) as {
        nodes: Array<{ id: string; kind: string; payload: Record<string, unknown> }>;
      };
      return json.nodes;
    };

    try {
      const createRes = await fetch(`${daemon.url}/api/threads`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          title: "Model switch sync test",
          workingDirectory: workDir,
          lastProfileId: "provider-a",
        }),
      });
      expect(createRes.status).toBe(201);
      const { thread } = (await createRes.json()) as { thread: { id: string } };

      // Turn 1: initial goal on provider-a / gpt-5.1
      await runTurn(thread.id, {
        profileId: "provider-a",
        model: "gpt-5.1",
        prompt: "Turn1: Design a tiny rate-limit proxy.",
      });
      // Turn 2: same-profile model switch to gpt-5.2 with critical rule ZEBRA99
      await runTurn(thread.id, {
        profileId: "provider-a",
        model: "gpt-5.2",
        prompt: "Turn2: Important rule code ZEBRA99 must be included in every header.",
      });
      // Turn 3: set 60/min rate limit
      await runTurn(thread.id, {
        profileId: "provider-a",
        model: "gpt-5.2",
        prompt: "Turn3: Set the initial rate limit to 60/min.",
      });

      const nodesBeforeSwitch = await getNodes(thread.id);
      const turn3UserNode = nodesBeforeSwitch.find(
        (node) =>
          node.kind === "user_message" &&
          String(node.payload["text"] ?? "").includes("60/min"),
      );
      expect(turn3UserNode).toBeTruthy();

      // Turn 4: cross-profile switch provider-a -> provider-b
      const beforeTurn4 = recorded.length;
      await runTurn(thread.id, {
        profileId: "provider-b",
        model: "deepseek-v4",
        prompt: "Turn4: Summarize the proxy rules we agreed on so far.",
      });
      const turn4Req = recorded[beforeTurn4]!;
      expect(turn4Req.provider).toBe("provider-b");
      expect(turn4Req.model).toBe("deepseek-v4");
      expect(turn4Req.serialized).toContain("ZEBRA99");
      expect(turn4Req.serialized).toContain("60/min");
      // Bridge prompt should be compact for native-llm when initialHistory is already hydrated.
      expect(turn4Req.serialized).not.toContain("Recent conversation:");

      // Turn 5: ping-pong switch provider-b -> provider-a
      const beforeTurn5 = recorded.length;
      await runTurn(thread.id, {
        profileId: "provider-a",
        model: "gpt-5.2",
        prompt: "Turn5: Back on provider-a, continue from what provider-b just summarized.",
      });
      const turn5Req = recorded[beforeTurn5]!;
      expect(turn5Req.provider).toBe("provider-a");
      expect(turn5Req.serialized).toContain("ZEBRA99");
      expect(turn5Req.serialized).toContain("60/min");
      expect(turn5Req.serialized).toContain("Turn4: Summarize the proxy rules");
      expect(turn5Req.serialized).toContain("ProviderB reply #");

      // Turn 6: retry from Turn 3 with a brand-new 10/min requirement
      const beforeTurn6 = recorded.length;
      await runTurn(thread.id, {
        profileId: "provider-a",
        model: "gpt-5.2",
        prompt: "RetryTurn3: Actually change the rate limit to 10/min instead.",
        retryFromUserNodeId: turn3UserNode!.id,
      });
      const turn6Req = recorded[beforeTurn6]!;
      expect(turn6Req.provider).toBe("provider-a");
      expect(turn6Req.serialized).toContain("ZEBRA99");
      expect(turn6Req.serialized).toContain("10/min");
      expect(turn6Req.serialized).not.toContain("60/min");
      expect(turn6Req.serialized).not.toContain("Turn4: Summarize the proxy rules");
      expect(turn6Req.serialized).not.toContain("ProviderB reply #");

      // Undo latest turn (Turn 6 retry) and verify Turn 7 sees zero ghosts
      const undoRes = await fetch(`${daemon.url}/api/threads/${thread.id}/time-travel/undo`, {
        method: "POST",
        headers,
        body: JSON.stringify({}),
      });
      expect(undoRes.status).toBe(200);

      const beforeTurn7 = recorded.length;
      await runTurn(thread.id, {
        profileId: "provider-a",
        model: "gpt-5.2",
        prompt: "Turn7: After undo, confirm what rules are active right now.",
      });
      const turn7Req = recorded[beforeTurn7]!;
      expect(turn7Req.provider).toBe("provider-a");
      expect(turn7Req.serialized).toContain("ZEBRA99");
      expect(turn7Req.serialized).not.toContain("60/min");
      expect(turn7Req.serialized).not.toContain("10/min");
      expect(turn7Req.serialized).not.toContain("ProviderB reply #");

      // Check redo invalidates stale RAM as well
      const undo2Res = await fetch(`${daemon.url}/api/threads/${thread.id}/time-travel/undo`, {
        method: "POST",
        headers,
        body: JSON.stringify({}),
      });
      expect(undo2Res.status).toBe(200);
      const redoRes = await fetch(`${daemon.url}/api/threads/${thread.id}/time-travel/redo`, {
        method: "POST",
        headers,
        body: JSON.stringify({}),
      });
      expect(redoRes.status).toBe(200);

      const beforeTurn8 = recorded.length;
      await runTurn(thread.id, {
        profileId: "provider-a",
        model: "gpt-5.2",
        prompt: "Turn8: After redo, what did Turn7 ask?",
      });
      const turn8Req = recorded[beforeTurn8]!;
      expect(turn8Req.serialized).toContain("Turn7: After undo");
      expect(turn8Req.serialized).not.toContain("60/min");
      expect(turn8Req.serialized).not.toContain("10/min");
    } finally {
      await daemon.close();
      mockLlm.stop(true);
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(workDir, { recursive: true, force: true });
    }
  });
});
