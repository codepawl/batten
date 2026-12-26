import { describe, expect, test } from "bun:test";
import { DETERMINISTIC_COMPACTION_MODEL, type RuntimeProfile, type SessionNode } from "@batten/protocol";
import {
  buildCompactionMessages,
  parseCompactionModelSpec,
  resolveCompactionTarget,
  runCompactionCheckpoint,
} from "./compaction-runner";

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
  test("returns deterministic checkpoint without network calls when set to deterministic", async () => {
    let called = false;
    const result = await runCompactionCheckpoint({
      olderNodes: SAMPLE_NODES,
      tokensBefore: 1200,
      compactionModel: DETERMINISTIC_COMPACTION_MODEL,
      activeProfileId: "ollama",
      activeModel: "qwen2.5-coder:14b",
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

  test("auto mode uses active session profile and model with cache-safe multi-turn messages", async () => {
    const activeProfile = createProfile({
      id: "openmath-os",
      baseUrl: "https://api.example.test/v1",
      apiKeyEnv: "TEST_API_KEY",
      models: ["deepseek/deepseek-v4.1-flash"],
      defaultModel: "deepseek/deepseek-v4.1-flash",
    });

    let capturedBody: {
      model?: string;
      messages?: Array<{ role: string; content: string }>;
      temperature?: number;
      max_tokens?: number;
    } = {};

    const result = await runCompactionCheckpoint({
      olderNodes: SAMPLE_NODES,
      tokensBefore: 1200,
      compactionModel: null,
      activeProfileId: "openmath-os",
      activeModel: "deepseek/deepseek-v4.1-flash",
      systemPrompt: "Stable system prefix",
      readyProfiles: [activeProfile],
      env: { TEST_API_KEY: "test-key" },
      fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
        capturedBody = JSON.parse(String(init?.body ?? "{}")) as typeof capturedBody;
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: "Goal: Match clip motion\n\nKey Decisions:\n- Keep Bayer dither.",
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }) as unknown as typeof fetch,
    });

    expect(result.modelUsed).toBe("openmath-os:deepseek/deepseek-v4.1-flash");
    expect(capturedBody.model).toBe("deepseek/deepseek-v4.1-flash");
    expect(capturedBody.max_tokens).toBe(700);
    expect(capturedBody.temperature).toBe(0.2);
    expect(capturedBody.messages?.[0]).toEqual({ role: "system", content: "Stable system prefix" });
    expect(capturedBody.messages?.[1]).toEqual({ role: "user", content: "Fix slider animation to match clip motion." });
    expect(capturedBody.messages?.[2]).toEqual({ role: "assistant", content: "Updated effort-dither.ts with R->L stream stars." });
    expect(capturedBody.messages?.[3]?.role).toBe("user");
    expect(capturedBody.messages?.[3]?.content).toContain("Summarize the conversation history above");
  });

  test("auto mode falls back cleanly to deterministic when credentials or native profile are missing", async () => {
    const keyedProfile = createProfile({
      id: "openai",
      apiKeyEnv: "MISSING_KEY",
      baseUrl: "https://api.example.test/v1",
    });

    expect(
      resolveCompactionTarget({
        compactionModel: null,
        activeProfileId: "openai",
        activeModel: "gpt-5",
        readyProfiles: [keyedProfile],
        env: {},
      }),
    ).toBeNull();

    let called = false;
    const result = await runCompactionCheckpoint({
      olderNodes: SAMPLE_NODES,
      tokensBefore: 1200,
      compactionModel: null,
      activeProfileId: "openai",
      activeModel: "gpt-5",
      readyProfiles: [keyedProfile],
      env: {},
      fetchImpl: (async () => {
        called = true;
        throw new Error("should not call fetch");
      }) as unknown as typeof fetch,
    });

    expect(called).toBe(false);
    expect(result.modelUsed).toBeNull();
  });

  test("uses max_completion_tokens without temperature for gpt-5 and o-series models", async () => {
    const reasoningProfile = createProfile({
      id: "openai",
      baseUrl: "https://api.example.test/v1",
      apiKeyEnv: "TEST_OPENAI_KEY",
      models: ["gpt-5-mini", "o4-mini"],
      defaultModel: "gpt-5-mini",
    });

    let capturedBody: Record<string, unknown> = {};
    await runCompactionCheckpoint({
      olderNodes: SAMPLE_NODES,
      tokensBefore: 1000,
      compactionModel: null,
      activeProfileId: "openai",
      activeModel: "o4-mini",
      readyProfiles: [reasoningProfile],
      env: { TEST_OPENAI_KEY: "ok" },
      fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
        capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: "Goal: Verified o4-mini compact" } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }) as unknown as typeof fetch,
    });

    expect(capturedBody["max_completion_tokens"]).toBe(700);
    expect(capturedBody["max_tokens"]).toBeUndefined();
    expect(capturedBody["temperature"]).toBeUndefined();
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

  test("supports Anthropic format with ephemeral cache_control and falls back cleanly on HTTP 500", async () => {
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
    let capturedBody: {
      system?: Array<{ type: string; text: string; cache_control?: { type: string } }>;
      messages?: Array<{ role: string; content: unknown }>;
    } = {};

    const okResult = await runCompactionCheckpoint({
      olderNodes: SAMPLE_NODES,
      tokensBefore: 800,
      compactionModel: "claude-api:claude-haiku-test",
      systemPrompt: "Anthropic stable system",
      readyProfiles: [anthropicProfile],
      env: { TEST_ANTHROPIC_KEY: "secret-key" },
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        capturedUrl = String(url);
        capturedKey = ((init?.headers ?? {}) as Record<string, string>)["x-api-key"] ?? "";
        capturedBody = JSON.parse(String(init?.body ?? "{}")) as typeof capturedBody;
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
    expect(capturedBody.system?.[0]?.cache_control).toEqual({ type: "ephemeral" });
    expect(capturedBody.messages?.[1]?.content).toEqual([
      {
        type: "text",
        text: "Updated effort-dither.ts with R->L stream stars.",
        cache_control: { type: "ephemeral" },
      },
    ]);
    expect(capturedBody.messages?.[2]?.role).toBe("user");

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

  test("coalesces consecutive same-role turns and ensures history starts with user", () => {
    const messages = buildCompactionMessages([
      SAMPLE_NODES[1]!,
      {
        ...SAMPLE_NODES[0]!,
        id: "n-3",
        kind: "file_diff",
        payload: { filePath: "src/app.ts", additions: 4, deletions: 1 },
      },
      {
        ...SAMPLE_NODES[0]!,
        id: "n-4",
        payload: { text: "Check tests" },
      },
    ]);

    expect(messages[0]?.role).toBe("user");
    expect(messages[1]?.role).toBe("assistant");
    expect(messages[2]?.role).toBe("user");
    expect(messages[2]?.content).toContain("[File diff: src/app.ts (+4/-1)]");
    expect(messages[2]?.content).toContain("Check tests");
  });

  test("retries OpenAI-compatible compaction without temperature on opaque HTTP 400", async () => {
    const profile = createProfile({
      id: "openmath-os",
      baseUrl: "https://api.example.test/v1",
      apiKeyEnv: "TEST_API_KEY",
      models: ["mistralai/mistral-5-nano"],
      defaultModel: "mistralai/mistral-5-nano",
    });

    const bodies: Array<Record<string, unknown>> = [];
    const result = await runCompactionCheckpoint({
      olderNodes: SAMPLE_NODES,
      tokensBefore: 1200,
      compactionModel: null,
      activeProfileId: "openmath-os",
      activeModel: "mistralai/mistral-5-nano",
      readyProfiles: [profile],
      env: { TEST_API_KEY: "test-key" },
      fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        bodies.push(parsed);
        if ("temperature" in parsed) {
          return new Response(
            JSON.stringify({ error: { message: "upstream rejected the request with status 400" } }),
            { status: 400, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: "Goal: Recovered compaction" } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }) as unknown as typeof fetch,
    });

    expect(bodies).toHaveLength(2);
    expect("temperature" in (bodies[0] ?? {})).toBe(true);
    expect("temperature" in (bodies[1] ?? {})).toBe(false);
    expect(result.modelUsed).toBe("openmath-os:mistralai/mistral-5-nano");
    expect(result.goal).toBe("Recovered compaction");
  });
});
