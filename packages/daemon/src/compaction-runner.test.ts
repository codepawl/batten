import { describe, expect, test } from "bun:test";
import type { RuntimeProfile, SessionNode } from "@batten/protocol";
import { parseCompactionModelSpec, runCompactionCheckpoint } from "./compaction-runner";

const SAMPLE_NODES: SessionNode[] = [
  {
    id: "n-1",
    parentId: null,
    threadId: "t-1",
    branchId: "main",
    kind: "user_message",
    profileId: "ollama",
    model: "qwen2.5-coder:14b",
    searchText: "Fix slider animation",
    payload: { text: "Fix slider animation to match clip motion." },
    createdAt: "2026-12-26T00:00:00.000Z",
  },
  {
    id: "n-2",
    parentId: "n-1",
    threadId: "t-1",
    branchId: "main",
    kind: "assistant_message",
    profileId: "ollama",
    model: "qwen2.5-coder:14b",
    searchText: "Updated effort-dither.ts",
    payload: { text: "Updated effort-dither.ts with R->L stream stars." },
    createdAt: "2026-12-26T00:01:00.000Z",
  },
];

function createProfile(overrides: Partial<RuntimeProfile>): RuntimeProfile {
  return {
    id: "ollama",
    displayName: "Ollama",
    driver: "native-llm",
    apiFormat: "openai-chat",
    baseUrl: "http://127.0.0.1:11434/v1",
    models: ["qwen2.5-coder:14b"],
    defaultModel: "qwen2.5-coder:14b",
    capabilities: {
      images: false,
      reasoningEffort: false,
      streaming: true,
      toolCalling: true,
    },
    ...overrides,
  } as RuntimeProfile;
}

describe("compaction-runner", () => {
  test("returns deterministic checkpoint without network calls when model is unset", async () => {
    let called = false;
    const result = await runCompactionCheckpoint({
      olderNodes: SAMPLE_NODES,
      tokensBefore: 1200,
      compactionModel: null,
      readyProfiles: [createProfile({})],
      env: {},
      fetchImpl: (async () => {
        called = true;
        throw new Error("should not call fetch");
      }) as unknown as typeof fetch,
    });

    expect(called).toBe(false);
    expect(result.modelUsed).toBeNull();
    expect(result.goal).toContain("Fix slider animation");
  });

  test("preserves colons in local model IDs and omits Authorization when keyless", async () => {
    const localProfile = createProfile({
      id: "ollama",
      baseUrl: "http://127.0.0.1:11434/v1/",
      apiKeyEnv: undefined,
      models: ["qwen2.5-coder:14b"],
    });
    const parsed = parseCompactionModelSpec("ollama:qwen2.5-coder:14b", [localProfile]);
    expect(parsed?.profile.id).toBe("ollama");
    expect(parsed?.model).toBe("qwen2.5-coder:14b");

    let capturedUrl = "";
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: { model?: string } = {};

    const result = await runCompactionCheckpoint({
      olderNodes: SAMPLE_NODES,
      tokensBefore: 1200,
      compactionModel: "ollama:qwen2.5-coder:14b",
      readyProfiles: [localProfile],
      env: {},
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        capturedUrl = String(url);
        capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
        capturedBody = JSON.parse(String(init?.body ?? "{}")) as { model?: string };
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: "Goal: Ship slider cosmos\n\nKey Decisions:\n- Use R->L stream.",
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }) as unknown as typeof fetch,
    });

    expect(capturedUrl).toBe("http://127.0.0.1:11434/v1/chat/completions");
    expect(capturedHeaders["Authorization"]).toBeUndefined();
    expect(capturedBody.model).toBe("qwen2.5-coder:14b");
    expect(result.modelUsed).toBe("ollama:qwen2.5-coder:14b");
    expect(result.goal).toBe("Ship slider cosmos");
    expect(result.summary).toContain("Use R->L stream.");
  });

  test("supports Anthropic format endpoints and falls back cleanly on HTTP 500", async () => {
    const anthropicProfile = createProfile({
      id: "claude-api",
      apiFormat: "anthropic",
      baseUrl: "https://api.example.test/v1",
      apiKeyEnv: "TEST_ANTHROPIC_KEY",
      models: ["claude-haiku-test"],
      defaultModel: "claude-haiku-test",
    });

    let capturedUrl = "";
    let capturedKey = "";
    const okResult = await runCompactionCheckpoint({
      olderNodes: SAMPLE_NODES,
      tokensBefore: 800,
      compactionModel: "claude-api:claude-haiku-test",
      readyProfiles: [anthropicProfile],
      env: { TEST_ANTHROPIC_KEY: "secret-key" },
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        capturedUrl = String(url);
        capturedKey = ((init?.headers ?? {}) as Record<string, string>)["x-api-key"] ?? "";
        return new Response(
          JSON.stringify({
            content: [{ type: "text", text: "Goal: Compact summary\n\nEdited Files: effort-dither.ts" }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }) as unknown as typeof fetch,
    });

    expect(capturedUrl).toBe("https://api.example.test/v1/messages");
    expect(capturedKey).toBe("secret-key");
    expect(okResult.modelUsed).toBe("claude-api:claude-haiku-test");

    const fallbackResult = await runCompactionCheckpoint({
      olderNodes: SAMPLE_NODES,
      tokensBefore: 800,
      compactionModel: "claude-api:claude-haiku-test",
      readyProfiles: [anthropicProfile],
      env: { TEST_ANTHROPIC_KEY: "secret-key" },
      fetchImpl: (async () => new Response("server error", { status: 500 })) as unknown as typeof fetch,
    });

    expect(fallbackResult.modelUsed).toBeNull();
    expect(fallbackResult.goal).toContain("Fix slider animation");
  });
});
