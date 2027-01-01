import { describe, expect, test } from "bun:test";
import {
  AppSettingsSchema,
  ContextBridgePacketSchema,
  DEFAULT_KEYBINDINGS,
  DriverKindSchema,
  ExecutionModeSchema,
  formatModelDisplayName,
  formatProviderDisplayName,
  RuntimeProfileSchema,
  SessionNodeSchema,
  ThemePreferenceSchema,
  ThreadEventSchema,
  TurnOptionsSchema,
} from "./index";

describe("@batten/protocol schemas", () => {
  test("accepts all 4 driver kinds", () => {
    expect(DriverKindSchema.parse("acp")).toBe("acp");
    expect(DriverKindSchema.parse("codex-rpc")).toBe("codex-rpc");
    expect(DriverKindSchema.parse("stream-cli")).toBe("stream-cli");
    expect(DriverKindSchema.parse("native-llm")).toBe("native-llm");
  });

  test("validates command vs baseUrl requirements on RuntimeProfile", () => {
    const acpProfile = RuntimeProfileSchema.parse({
      id: "agy-main",
      label: "Antigravity",
      driver: "acp",
      command: ["agy", "acp", "--stdio"],
    });
    expect(acpProfile.capabilities.streaming).toBe(true);

    expect(() =>
      RuntimeProfileSchema.parse({
        id: "broken-acp",
        label: "Broken ACP",
        driver: "acp",
      }),
    ).toThrow();

    expect(() =>
      RuntimeProfileSchema.parse({
        id: "broken-ollama",
        label: "Broken Ollama",
        driver: "native-llm",
      }),
    ).toThrow();

    const ollamaProfile = RuntimeProfileSchema.parse({
      id: "local-ollama",
      label: "Local Ollama",
      driver: "native-llm",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKeyEnv: "OPENAI_API_KEY",
      envKeys: ["OPENMATHOS_API_KEY"],
    });
    expect(ollamaProfile.baseUrl).toBe("http://127.0.0.1:11434/v1");

    for (const validBaseUrl of [
      "http://[::1]:11434/v1",
      "http://192.168.1.40:8080/v1",
      "https://api.openai.com/v1",
    ]) {
      expect(
        RuntimeProfileSchema.safeParse({
          id: "valid-native",
          label: "Valid",
          driver: "native-llm",
          baseUrl: validBaseUrl,
        }).success,
      ).toBe(true);
    }

    for (const badBaseUrl of [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "https://user:pass@api.openai.com/v1",
      "http://169.254.169.254/latest/meta-data/",
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://metadata.google.internal./computeMetadata/v1/",
      "http://[::ffff:169.254.169.254]/latest/meta-data/",
    ]) {
      expect(
        RuntimeProfileSchema.safeParse({
          id: "bad-native",
          label: "Bad",
          driver: "native-llm",
          baseUrl: badBaseUrl,
        }).success,
      ).toBe(false);
    }

    for (const badEnv of ["LD_PRELOAD", "NODE_OPTIONS", "PATH", "FOO=BAR", "BAD KEY"]) {
      expect(
        RuntimeProfileSchema.safeParse({
          id: "bad-env",
          label: "Bad Env",
          driver: "native-llm",
          baseUrl: "https://api.openai.com/v1",
          apiKeyEnv: badEnv,
        }).success,
      ).toBe(false);
      expect(
        RuntimeProfileSchema.safeParse({
          id: "bad-env-list",
          label: "Bad Env List",
          driver: "native-llm",
          baseUrl: "https://api.openai.com/v1",
          envKeys: [badEnv],
        }).success,
      ).toBe(false);
    }

    const { AppSettingsSchema, resolveEffectiveEditFormat } = require("./index") as typeof import("./index");
    expect(AppSettingsSchema.safeParse({ searxngUrl: null }).success).toBe(true);
    expect(AppSettingsSchema.safeParse({ searxngUrl: "http://127.0.0.1:8080" }).success).toBe(true);
    expect(AppSettingsSchema.safeParse({ searxngUrl: "https://search.example.com" }).success).toBe(true);
    for (const badSearx of [
      "not-a-url",
      "file:///etc/passwd",
      "https://user:pass@searx.example",
      "http://169.254.169.254/",
      "http://metadata.google.internal./computeMetadata/v1/",
    ]) {
      expect(AppSettingsSchema.safeParse({ searxngUrl: badSearx }).success).toBe(false);
    }

    expect(AppSettingsSchema.safeParse({ agentSoundCustomDataUrl: null }).success).toBe(true);
    expect(
      AppSettingsSchema.safeParse({ agentSoundCustomDataUrl: "data:audio/mpeg;base64,SUQz" })
        .success,
    ).toBe(true);
    for (const badAudio of [
      "https://evil.example/sound.mp3",
      "data:text/html;base64,PHNjcmlwdD4=",
      "javascript:alert(1)",
    ]) {
      expect(AppSettingsSchema.safeParse({ agentSoundCustomDataUrl: badAudio }).success).toBe(
        false,
      );
    }

    expect(AppSettingsSchema.safeParse({ customEnvVars: { BATTEN_TEST_ENV: "yes" } }).success).toBe(
      true,
    );
    for (const badEnvMap of [
      { LD_PRELOAD: "/tmp/x.so" },
      { PATH: "/evil" },
      { "BAD KEY": "1" },
    ]) {
      expect(AppSettingsSchema.safeParse({ customEnvVars: badEnvMap }).success).toBe(false);
    }

    for (const loopbackUrl of [
      "http://[::1]:11434/v1",
      "http://[::]:11434/v1",
      "http://sub.localhost.:11434/v1",
      "http://0.0.0.0:11434/v1",
      "http://[::ffff:127.0.0.1]:11434/v1",
    ]) {
      expect(
        resolveEffectiveEditFormat({
          id: "custom",
          label: "Custom",
          baseUrl: loopbackUrl,
          editFormat: "auto",
        }),
      ).toBe("hashline");
    }
    expect(
      resolveEffectiveEditFormat({
        id: "custom",
        label: "Custom",
        baseUrl: "https://127.example.com/v1",
        editFormat: "auto",
      }),
    ).toBe("search_replace");
  });

  test("validates all 10 ThreadEvent variants", () => {
    const now = new Date().toISOString();
    const common = { threadId: "thread-1", branchId: "main", timestamp: now };
    const samples = [
      { ...common, type: "turn_started", turnId: "turn-1", profileId: "agy-main" },
      { ...common, type: "text_delta", turnId: "turn-1", delta: "hello" },
      { ...common, type: "reasoning_delta", turnId: "turn-1", delta: "thinking" },
      {
        ...common,
        type: "tool_started",
        turnId: "turn-1",
        callId: "call-1",
        toolName: "bash",
        arguments: { command: "bun test" },
      },
      { ...common, type: "tool_output", turnId: "turn-1", callId: "call-1", chunk: "ok\n" },
      { ...common, type: "tool_finished", turnId: "turn-1", callId: "call-1", status: "ok", exitCode: 0, sources: [{ title: "Docs", url: "https://example.com/docs" }] },
      {
        ...common,
        type: "approval_requested",
        request: {
          approvalId: "approval-1",
          threadId: "thread-1",
          branchId: "main",
          toolName: "bash",
          risk: "one_way",
          reason: "git push",
          requestedAt: now,
        },
      },
      {
        ...common,
        type: "approval_resolved",
        decision: {
          approvalId: "approval-1",
          action: "allow_once",
          decidedBy: "user",
          decidedAt: now,
        },
      },
      {
        ...common,
        type: "file_diff",
        turnId: "turn-1",
        filePath: "src/index.ts",
        patch: "+const value = 1;",
        additions: 1,
        deletions: 0,
      },
      {
        ...common,
        type: "turn_completed",
        turnId: "turn-1",
        status: "completed",
        usage: { inputTokens: 100, outputTokens: 25, cachedTokens: 50 },
      },
    ];

    expect(samples).toHaveLength(10);
    for (const sample of samples) {
      expect(ThreadEventSchema.parse(sample).type as string).toBe(sample.type);
    }
  });

  test("validates SessionNode and ContextBridgePacket", () => {
    const now = new Date().toISOString();
    const node = SessionNodeSchema.parse({
      id: "node-1",
      threadId: "thread-1",
      branchId: "main",
      parentId: null,
      kind: "user_message",
      createdAt: now,
      searchText: "Build milestone 1",
      payload: { text: "Build milestone 1" },
    });
    expect(node.parentId).toBeNull();

    const packet = ContextBridgePacketSchema.parse({
      sourceThreadId: "thread-1",
      sourceBranchId: "main",
      sourceNodeId: "node-1",
      sourceProfileId: "codex-personal",
      targetProfileId: "agy-main",
      goal: "Finish SQLite store",
      changedFiles: ["packages/core/src/sqlite-session-store.ts"],
      commandOutcomes: [{ command: "bun test", status: "pass", summary: "4 passed" }],
      createdAt: now,
    });
    expect(packet.targetProfileId).toBe("agy-main");
  });

  test("validates ExecutionMode and unified TurnOptions", () => {
    expect(ExecutionModeSchema.parse("auto")).toBe("auto");
    expect(ExecutionModeSchema.parse("plan")).toBe("plan");
    expect(ExecutionModeSchema.parse("ask")).toBe("ask");
    expect(ExecutionModeSchema.parse("accept-edits")).toBe("accept-edits");

    const parsed = TurnOptionsSchema.parse({
      model: "gemini-helium",
      reasoningEffort: "low",
      mode: "plan",
      systemPromptAppend: "Keep answers short.",
      additionalDirectories: ["C:/workspace/other-repo"],
      timeoutMs: 60000,
      vendorOptions: { serviceTier: "priority" },
    });
    expect(parsed.model).toBe("gemini-helium");
    expect(parsed.mode).toBe("plan");
    expect(parsed.additionalDirectories).toHaveLength(1);
    expect(() => TurnOptionsSchema.parse({ timeoutMs: -5 })).toThrow();
  });

  test("validates AppSettings defaults and display formatting helpers", () => {
    const defaults = AppSettingsSchema.parse({});
    expect(defaults.autoVerifyAfterEdit).toBe(true);
    expect(defaults.defaultWorkingDirectory).toBeNull();
    expect(defaults.theme).toBe("system");
    expect(defaults.disabledMcpServers).toEqual([]);
    expect(defaults.keybindings).toEqual({});
    expect(ThemePreferenceSchema.parse("dark")).toBe("dark");

    expect(
      formatProviderDisplayName({
        id: "agy-main",
        label: "Antigravity (ACP)",
      }),
    ).toBe("Antigravity");
    expect(
      formatProviderDisplayName({
        id: "codex-personal",
        label: "Codex (App Server RPC)",
        displayName: "Codex Studio",
      }),
    ).toBe("Codex Studio");
    expect(
      formatProviderDisplayName({
        id: "local-ollama",
        label: "Ollama (Local)",
      }),
    ).toBe("Ollama (Local)");
    expect(
      formatProviderDisplayName({
        id: "claude-cli",
        label: "Claude CLI (stream-json)",
      }),
    ).toBe("Claude CLI");
    expect(
      formatProviderDisplayName({
        id: "local-ollama",
        label: "Ollama (Local OpenAI-compatible)",
      }),
    ).toBe("Ollama (Local)");

    expect(formatModelDisplayName("gemini-helium")).toBe("Gemini Helium");
    expect(formatModelDisplayName("gemini-4-carbon")).toBe("Gemini 4 Carbon");
    expect(formatModelDisplayName("gpt-6.3-astra")).toBe("GPT-6.3 Astra");
    expect(formatModelDisplayName("gpt-6-luna")).toBe("GPT-6 Luna");
    expect(formatModelDisplayName("claude-sonnet-5-6")).toBe("Claude Sonnet 5.6");
    expect(formatModelDisplayName("claude-opus-5-6")).toBe("Claude Opus 5.6");
    expect(formatModelDisplayName("qwen3-coder")).toBe("Qwen 3 Coder");
    expect(formatModelDisplayName("qwen3-coder:latest")).toBe("Qwen 3 Coder");
    expect(formatModelDisplayName("custom-alpha-2")).toBe("Custom Alpha 2");
    expect(formatModelDisplayName("deepseek/deepseek-v4.1-flash")).toBe("DeepSeek v4.1 Flash");
  });

  test("resolves and clamps per-model reasoning efforts cleanly", () => {
    const {
      resolveModelSupportedEfforts,
      clampEffortToSupported,
      formatEffortDisplayLabel,
    } = require("./index") as typeof import("./index");

    const openAiProfile = {
      driver: "native-llm" as const,
      supportedEfforts: ["low", "medium", "high", "max"] as import("./index").ReasoningEffort[],
      capabilities: {
        streaming: true,
        fork: false,
        hooks: false,
        mcpHttp: false,
        images: true,
        reasoningEffort: true,
        resume: true,
      },
    };
    expect(resolveModelSupportedEfforts(openAiProfile, "gpt-4o")).toEqual([]);
    expect(resolveModelSupportedEfforts(openAiProfile, "openrouter/openai/gpt-4o")).toEqual([]);
    expect(resolveModelSupportedEfforts(openAiProfile, "openai/o3-mini")).toEqual([
      "low",
      "medium",
      "high",
    ]);
    expect(
      resolveModelSupportedEfforts(
        {
          ...openAiProfile,
          supportedEfforts: ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"],
        },
        "openrouter/openai/o3-mini",
      ),
    ).toEqual(["low", "medium", "high"]);
    expect(resolveModelSupportedEfforts(openAiProfile, "deepseek/deepseek-v4.1-flash")).toEqual([
      "low",
      "medium",
      "high",
      "max",
    ]);
    expect(clampEffortToSupported("max", ["low", "medium", "high"])).toBe("high");
    expect(clampEffortToSupported("max", ["low", "medium", "high", "xhigh"])).toBe("xhigh");
    expect(clampEffortToSupported("low", [])).toBeNull();
    expect(formatEffortDisplayLabel("xhigh")).toBe("XHigh");
    expect(formatEffortDisplayLabel("persistent")).toBe("Persistent");
  });

  test("uses browser-safe default keybindings for newThread", () => {
    expect(DEFAULT_KEYBINDINGS.newThread).toBe("Alt+N");
    expect(DEFAULT_KEYBINDINGS.commandPalette).toBe("Mod+K");
  });

  test("validates tool_finished source URLs and swarm ownedPaths/branch refs", () => {
    const {
      SwarmRunRecordSchema,
      SwarmWorkerRecordSchema,
      ThreadEventSchema,
    } = require("./index") as typeof import("./index");
    const now = new Date().toISOString();

    for (const badUrl of ["javascript:alert(1)", "data:text/html,<svg>", "file:///etc/passwd", "not-a-url"]) {
      expect(
        ThreadEventSchema.safeParse({
          threadId: "t1",
          branchId: "main",
          timestamp: now,
          type: "tool_finished",
          turnId: "turn-1",
          callId: "call-1",
          status: "ok",
          sources: [{ title: "Bad", url: badUrl }],
        }).success,
      ).toBe(false);
    }

    const baseWorker = {
      id: "w1",
      role: "builder",
      title: "Fix",
      prompt: "Fix bug",
      ownedPaths: ["packages/core/src/a.ts"],
      providerId: "agy-main",
      model: "gemini-helium",
      worktreeThreadId: "wt-1",
      branchName: "batten/swarm-w1",
      status: "queued" as const,
    };
    expect(SwarmWorkerRecordSchema.safeParse(baseWorker).success).toBe(true);
    expect(
      SwarmWorkerRecordSchema.safeParse({ ...baseWorker, ownedPaths: ["../evil.ts"] }).success,
    ).toBe(false);

    const baseRun = {
      id: "sw-1",
      threadId: "t1",
      branchId: "main",
      goal: "Ship fix",
      preset: "builder_balanced" as const,
      status: "running" as const,
      plannerProviderId: "agy-main",
      plannerModel: "gemini-helium",
      workerProviderId: "agy-main",
      workerModel: "gemini-helium",
      verifierProviderId: "agy-main",
      verifierModel: "gemini-helium",
      maxParallelWorkers: 2,
      workers: [baseWorker],
      mergedBranches: ["batten/swarm-w1"],
      blockedBranches: [],
      createdAt: now,
      updatedAt: now,
    };
    expect(SwarmRunRecordSchema.safeParse(baseRun).success).toBe(true);

    for (const badRef of ["-rf", "feat..main", "bad branch", "refs/heads/x.lock", "feat@{1}", "@", "a//b", "a/"]) {
      expect(SwarmWorkerRecordSchema.safeParse({ ...baseWorker, branchName: badRef }).success).toBe(
        false,
      );
      expect(SwarmRunRecordSchema.safeParse({ ...baseRun, mergedBranches: [badRef] }).success).toBe(
        false,
      );
      expect(SwarmRunRecordSchema.safeParse({ ...baseRun, blockedBranches: [badRef] }).success).toBe(
        false,
      );
    }
  });
});
