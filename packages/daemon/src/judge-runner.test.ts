import { describe, expect, test } from "bun:test";
import type { RuntimeProfile } from "@batten/protocol";
import {
  buildJudgeCacheKey,
  classifyWithApiJudge,
  isFastJudgeModelName,
  JudgeVerdictCache,
  pickBestFastJudgeTarget,
  resolveActiveApiJudgeTarget,
} from "./judge-runner";

function makeProfile(overrides: Partial<RuntimeProfile> & { id: string }): RuntimeProfile {
  return {
    id: overrides.id,
    label: overrides.label ?? overrides.id,
    driver: overrides.driver ?? "native-llm",
    apiFormat: overrides.apiFormat ?? "openai",
    baseUrl: overrides.baseUrl ?? "https://api.example.com/v1",
    apiKeyEnv: overrides.apiKeyEnv ?? "TEST_API_KEY",
    envKeys: overrides.envKeys ?? [],
    defaultModel: overrides.defaultModel ?? overrides.models?.[0] ?? "default-model",
    models: overrides.models ?? [],
    supportedEfforts: overrides.supportedEfforts ?? ["medium"],
    defaultMode: overrides.defaultMode ?? "auto",
    enabled: overrides.enabled ?? true,
    capabilities: overrides.capabilities ?? {
      streaming: true,
      fork: true,
      hooks: false,
      mcpHttp: false,
      images: false,
      reasoningEffort: false,
      resume: true,
    },
  };
}

describe("judge-runner", () => {
  test("detects fast judge models and auto-picks the cheapest ready option", () => {
    expect(isFastJudgeModelName("gemini-2.5-flash")).toBe(true);
    expect(isFastJudgeModelName("claude-haiku-5-5")).toBe(true);
    expect(isFastJudgeModelName("gpt-4.1-mini")).toBe(true);
    expect(isFastJudgeModelName("gpt-5-nano")).toBe(true);
    expect(isFastJudgeModelName("o4-mini")).toBe(false);
    expect(isFastJudgeModelName("o5-mini")).toBe(false);
    expect(isFastJudgeModelName("claude-opus-5-6")).toBe(false);
    expect(isFastJudgeModelName("qwen3-coder:70b")).toBe(false);

    const heavyProfile = makeProfile({
      id: "anthropic",
      apiFormat: "anthropic",
      apiKeyEnv: "ANTHROPIC_KEY",
      defaultModel: "claude-opus-5-6",
      models: ["claude-opus-5-6", "claude-sonnet-5-6"],
    });
    const flashProfile = makeProfile({
      id: "google",
      apiKeyEnv: "GOOGLE_KEY",
      defaultModel: "gemini-2.5-pro",
      models: ["gemini-2.5-pro", "gemini-2.5-flash-lite"],
    });
    const missingKeyProfile = makeProfile({
      id: "no-key",
      apiKeyEnv: "MISSING_KEY",
      defaultModel: "gpt-4.1-nano",
      models: ["gpt-4.1-nano"],
    });

    const picked = pickBestFastJudgeTarget(
      [heavyProfile, flashProfile, missingKeyProfile],
      { ANTHROPIC_KEY: "k1", GOOGLE_KEY: "k2" },
    );
    expect(picked?.profile.id).toBe("google");
    expect(picked?.model).toBe("gemini-2.5-flash-lite");
    expect(picked?.source).toBe("auto");

    expect(
      resolveActiveApiJudgeTarget({
        backend: "local",
        apiModel: "google:gemini-2.5-flash-lite",
        readyProfiles: [flashProfile],
        env: { GOOGLE_KEY: "k2" },
      }),
    ).toBeNull();

    // Explicit API model that is unavailable must fail closed instead of switching silently.
    expect(
      resolveActiveApiJudgeTarget({
        backend: "api",
        apiModel: "no-key:gpt-4.1-nano",
        readyProfiles: [flashProfile, missingKeyProfile],
        env: { GOOGLE_KEY: "k2" },
      }),
    ).toBeNull();
  });

  test("JudgeVerdictCache normalizes keys, expires entries, evicts LRU, and clears cleanly", () => {
    const cache = new JudgeVerdictCache({ maxEntries: 2, ttlMs: 1_000 });
    const k1 = buildJudgeCacheKey(
      { toolName: "bash", command: "bun  run   check", workingDirectory: "/Repo" },
      "balanced",
    );
    const k1Same = buildJudgeCacheKey(
      { toolName: "BASH", command: "BUN run check", workingDirectory: "/repo" },
      "balanced",
    );
    expect(k1).toBe(k1Same);

    const k1Cautious = buildJudgeCacheKey(
      { toolName: "bash", command: "bun run check", workingDirectory: "/repo" },
      "cautious",
    );
    expect(k1Cautious).not.toBe(k1);

    cache.setAllow(k1, "Safe check", 100);
    expect(cache.get(k1Same, 200)?.outcome).toBe("allow");

    const k2 = buildJudgeCacheKey(
      { toolName: "bash", command: "cmd-two", workingDirectory: "/repo" },
      "balanced",
    );
    const k3 = buildJudgeCacheKey(
      { toolName: "bash", command: "cmd-three", workingDirectory: "/repo" },
      "balanced",
    );
    cache.setAllow(k2, "Two", 250);
    // Access k1 so k2 becomes oldest LRU.
    cache.get(k1, 260);
    cache.setAllow(k3, "Three", 300);

    expect(cache.size()).toBe(2);
    expect(cache.get(k2, 310)).toBeNull();
    expect(cache.get(k1, 310)?.outcome).toBe("allow");
    // TTL expiration.
    expect(cache.get(k1, 1_500)).toBeNull();
    expect(cache.clear()).toBe(1);
    expect(cache.size()).toBe(0);
  });

  test("classifies via OpenAI-compatible and Anthropic endpoints and fails closed on bad output", async () => {
    let lastOpenAiBody: Record<string, unknown> | null = null;
    let openAiReply = '{"verdict":"allow","reason":"Safe local script"}';
    const openAiServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        lastOpenAiBody = (await req.json()) as Record<string, unknown>;
        return Response.json({
          choices: [{ message: { content: openAiReply } }],
          usage: {
            prompt_tokens: 180,
            completion_tokens: 24,
            prompt_tokens_details: { cached_tokens: 60 },
          },
        });
      },
    });

    const capturedHeaders: { apiKey: string | null; anthropicVersion: string | null } = {
      apiKey: null,
      anthropicVersion: null,
    };
    const anthropicServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        capturedHeaders.apiKey = req.headers.get("x-api-key");
        capturedHeaders.anthropicVersion = req.headers.get("anthropic-version");
        return Response.json({
          content: [{ type: "text", text: '{"verdict":"ask","reason":"Modifies lockfile"}' }],
          usage: { input_tokens: 140, output_tokens: 18, cache_read_input_tokens: 40 },
        });
      },
    });

    try {
      const openAiTarget = {
        profile: makeProfile({
          id: "local-qwen",
          baseUrl: `http://127.0.0.1:${openAiServer.port}/v1`,
          apiKeyEnv: "LOCAL_KEY",
          defaultModel: "qwen3-4b",
        }),
        model: "qwen3-4b",
        source: "configured" as const,
      };
      const allowRes = await classifyWithApiJudge({
        target: openAiTarget,
        input: { toolName: "bash", command: "bun run scripts/check.ts", workingDirectory: "/repo" },
        strictness: "balanced",
        env: { LOCAL_KEY: "secret-token" },
      });
      expect(allowRes.outcome).toBe("allow");
      expect(allowRes.modelId).toBe("local-qwen:qwen3-4b");
      expect(allowRes.inputTokens).toBe(180);
      expect(allowRes.outputTokens).toBe(24);
      expect(allowRes.cachedTokens).toBe(60);
      const messages = (lastOpenAiBody?.["messages"] ?? []) as Array<{ content?: string }>;
      expect(messages[1]?.content?.startsWith("/no_think\n")).toBe(true);

      openAiReply = "unparseable output";
      const failClosed = await classifyWithApiJudge({
        target: openAiTarget,
        input: { toolName: "bash", command: "mystery", workingDirectory: "/repo" },
        strictness: "balanced",
        env: { LOCAL_KEY: "secret-token" },
      });
      expect(failClosed.outcome).toBe("ask_user");

      const anthropicTarget = {
        profile: makeProfile({
          id: "anthropic",
          apiFormat: "anthropic",
          baseUrl: `http://127.0.0.1:${anthropicServer.port}/v1`,
          apiKeyEnv: "ANTHROPIC_KEY",
          defaultModel: "claude-haiku-5-5",
        }),
        model: "claude-haiku-5-5",
        source: "auto" as const,
      };
      const askRes = await classifyWithApiJudge({
        target: anthropicTarget,
        input: { toolName: "bash", command: "npm install lodash", workingDirectory: "/repo" },
        strictness: "cautious",
        env: { ANTHROPIC_KEY: "ant-key" },
      });
      expect(askRes.outcome).toBe("ask_user");
      expect(askRes.inputTokens).toBe(140);
      expect(askRes.outputTokens).toBe(18);
      expect(askRes.cachedTokens).toBe(40);
      expect(capturedHeaders.apiKey).toBe("ant-key");
      expect(capturedHeaders.anthropicVersion).toBe("2023-06-01");
    } finally {
      openAiServer.stop(true);
      anthropicServer.stop(true);
    }
  });

  test("handles gpt-5 max_completion_tokens, gemini reasoning_effort fallback, and HTTP 400 retry", async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    let attemptIndex = 0;
    const compatServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const parsedBody = (await request.json()) as Record<string, unknown>;
        capturedBodies.push(parsedBody);
        attemptIndex += 1;
        if (parsedBody["model"] === "gemini-2.5-flash" && "reasoning_effort" in parsedBody) {
          return new Response("Unknown parameter: reasoning_effort", { status: 400 });
        }
        if (parsedBody["model"] === "legacy-proxy" && "max_tokens" in parsedBody) {
          return new Response("Use max_completion_tokens instead of max_tokens", { status: 400 });
        }
        if (parsedBody["model"] === "opaque-proxy" && "temperature" in parsedBody) {
          return Response.json(
            { error: { message: "upstream rejected the request with status 400" } },
            { status: 400 },
          );
        }
        if (parsedBody["model"] === "truncated-model" && parsedBody["max_tokens"] !== 2048) {
          return Response.json({
            choices: [{ finish_reason: "length", message: { content: "" } }],
          });
        }
        return Response.json({
          choices: [{ message: { content: '{"verdict":"allow","reason":"OK"}' } }],
        });
      },
    });

    try {
      const baseProfile = makeProfile({
        id: "compat",
        baseUrl: `http://127.0.0.1:${compatServer.port}/v1`,
        apiKeyEnv: "COMPAT_KEY",
      });

      const gpt5Result = await classifyWithApiJudge({
        target: { profile: baseProfile, model: "gpt-5-nano", source: "configured" },
        input: { toolName: "bash", command: "bun run check", workingDirectory: "/repo" },
        strictness: "balanced",
        env: { COMPAT_KEY: "test-key" },
      });
      expect(gpt5Result.outcome).toBe("allow");
      expect(capturedBodies[0]?.["max_completion_tokens"]).toBe(1024);
      expect("temperature" in (capturedBodies[0] ?? {})).toBe(false);
      expect("max_tokens" in (capturedBodies[0] ?? {})).toBe(false);

      const geminiResult = await classifyWithApiJudge({
        target: { profile: baseProfile, model: "gemini-2.5-flash", source: "auto" },
        input: { toolName: "bash", command: "bun run check", workingDirectory: "/repo" },
        strictness: "balanced",
        env: { COMPAT_KEY: "test-key" },
      });
      expect(geminiResult.outcome).toBe("allow");
      expect(capturedBodies[1]?.["reasoning_effort"]).toBe("none");
      expect("reasoning_effort" in (capturedBodies[2] ?? {})).toBe(false);

      const retryResult = await classifyWithApiJudge({
        target: { profile: baseProfile, model: "legacy-proxy", source: "configured" },
        input: { toolName: "bash", command: "bun run check", workingDirectory: "/repo" },
        strictness: "balanced",
        env: { COMPAT_KEY: "test-key" },
      });
      expect(retryResult.outcome).toBe("allow");
      expect(capturedBodies[3]?.["max_tokens"]).toBe(1024);
      expect(capturedBodies[4]?.["max_completion_tokens"]).toBe(1024);
      expect("max_tokens" in (capturedBodies[4] ?? {})).toBe(false);

      const opaqueResult = await classifyWithApiJudge({
        target: { profile: baseProfile, model: "opaque-proxy", source: "configured" },
        input: { toolName: "bash", command: "bun run check", workingDirectory: "/repo" },
        strictness: "balanced",
        env: { COMPAT_KEY: "test-key" },
      });
      expect(opaqueResult.outcome).toBe("allow");
      expect("temperature" in (capturedBodies[5] ?? {})).toBe(true);
      expect("temperature" in (capturedBodies[6] ?? {})).toBe(false);

      const truncatedResult = await classifyWithApiJudge({
        target: { profile: baseProfile, model: "truncated-model", source: "configured" },
        input: { toolName: "bash", command: "bun run check", workingDirectory: "/repo" },
        strictness: "balanced",
        env: { COMPAT_KEY: "test-key" },
      });
      expect(truncatedResult.outcome).toBe("allow");
      expect(capturedBodies[8]?.["max_tokens"]).toBe(2048);
      expect(attemptIndex).toBe(9);
    } finally {
      compatServer.stop(true);
    }
  });
});
