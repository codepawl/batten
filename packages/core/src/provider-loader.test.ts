import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  discoverOpenAiModels,
  inspectProviderStatus,
  loadProviderCatalog,
  loadSecretEnvFile,
  saveSecretEnvKey,
  saveUserProviderProfile,
} from "./provider-loader";

describe("provider-loader secrets, discovery, and Open Math OS template", () => {
  test("saves and loads local secrets.env keys without throwing on missing file", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-secrets-"));
    const secretsPath = join(tempDir, "secrets.env");
    const testKey = "BATTEN_TEST_OPENMATH_KEY";
    const previous = process.env[testKey];
    delete process.env[testKey];

    try {
      expect(loadSecretEnvFile(secretsPath)).toEqual({});
      saveSecretEnvKey(secretsPath, testKey, "nuc_ak_mock_123");
      expect(process.env[testKey]).toBe("nuc_ak_mock_123");
      expect(readFileSync(secretsPath, "utf8")).toContain(`${testKey}="nuc_ak_mock_123"`);

      delete process.env[testKey];
      const loaded = loadSecretEnvFile(secretsPath);
      expect(loaded[testKey]).toBe("nuc_ak_mock_123");
      expect(process.env[testKey]).toBe("nuc_ak_mock_123");

      saveSecretEnvKey(secretsPath, testKey, "   ");
      expect(process.env[testKey]).toBeUndefined();
      expect(() => saveSecretEnvKey(secretsPath, "bad-key", "abc")).toThrow();
    } finally {
      if (previous === undefined) {
        delete process.env[testKey];
      } else {
        process.env[testKey] = previous;
      }
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("discoverOpenAiModels parses OpenAI /models catalog, handles 401 and empty list", async () => {
    let seenAuth = "";
    const okResult = await discoverOpenAiModels(
      "https://os.openmathmodel.org/v1/",
      "nuc_ak_test",
      {
        fetchImpl: (async (url, init) => {
          expect(String(url)).toBe("https://os.openmathmodel.org/v1/models");
          seenAuth = (init?.headers as Record<string, string>)?.["authorization"] ?? "";
          return new Response(
            JSON.stringify({
              data: [
                { id: "deepseek/deepseek-v4.1-flash" },
                { id: "moonshot/kimi-k2.5" },
                { id: "deepseek/deepseek-v4.1-flash" },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }) as typeof fetch,
      },
    );
    expect(seenAuth).toBe("Bearer nuc_ak_test");
    expect(okResult.ok).toBe(true);
    expect(okResult.models).toEqual([
      "deepseek/deepseek-v4.1-flash",
      "moonshot/kimi-k2.5",
    ]);

    const unauthorized = await discoverOpenAiModels("https://example.com/v1", "bad", {
      fetchImpl: (async () => new Response("{}", { status: 401 })) as unknown as typeof fetch,
    });
    expect(unauthorized.ok).toBe(false);
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.message).toContain("Authentication failed");

    const empty = await discoverOpenAiModels("https://example.com/v1", undefined, {
      fetchImpl: (async () =>
        new Response(JSON.stringify({ data: [] }), { status: 200 })) as unknown as typeof fetch,
    });
    expect(empty.ok).toBe(true);
    expect(empty.models).toEqual([]);
  });

  test("loads built-in openmath-os.toml template cleanly", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-tpl-"));
    try {
      const templatesDir = join(import.meta.dir, "../../../templates/providers");
      const catalog = loadProviderCatalog(templatesDir, tempDir);
      expect(catalog.errors).toEqual([]);
      const openMath = catalog.templates.find((entry) => entry.id === "openmath-os");
      expect(openMath).toBeDefined();
      expect(openMath?.baseUrl).toBe("https://os.openmathmodel.org/v1");
      expect(openMath?.apiKeyEnv).toBe("OPENMATHOS_API_KEY");
      expect(openMath?.driver).toBe("native-llm");
      expect(openMath?.apiFormat).toBe("openai");

      const localSwage = catalog.templates.find((entry) => entry.id === "local-swage");
      expect(localSwage).toBeDefined();
      expect(localSwage?.baseUrl).toBe("http://127.0.0.1:8080/v1");
      expect(localSwage?.driver).toBe("native-llm");
      expect(localSwage?.apiFormat).toBe("openai");
      expect(localSwage?.envKeys).toEqual([]);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("loadProviderCatalog auto-detects only configured templates plus all user providers", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-autodetect-"));
    const templatesDir = join(import.meta.dir, "../../../templates/providers");
    const savedOpenAiKey = process.env["OPENAI_API_KEY"];
    const savedAnthropicKey = process.env["ANTHROPIC_API_KEY"];
    const savedOpenMathKey = process.env["OPENMATHOS_API_KEY"];
    delete process.env["OPENAI_API_KEY"];
    delete process.env["ANTHROPIC_API_KEY"];
    delete process.env["OPENMATHOS_API_KEY"];

    try {
      const emptyCatalog = loadProviderCatalog(templatesDir, tempDir);
      expect(emptyCatalog.templates).toHaveLength(9);
      const emptyIds = emptyCatalog.statuses.map((entry) => entry.profile.id);
      expect(emptyIds).not.toContain("openai-api");
      expect(emptyIds).not.toContain("anthropic-api");
      expect(emptyIds).not.toContain("openmath-os");

      // Setting OPENAI_API_KEY surfaces the openai-api template automatically.
      process.env["OPENAI_API_KEY"] = "test-key-present";
      const withKeyCatalog = loadProviderCatalog(templatesDir, tempDir);
      const openAiStatus = withKeyCatalog.statuses.find(
        (entry) => entry.profile.id === "openai-api",
      );
      expect(openAiStatus).toBeDefined();
      expect(openAiStatus?.ready).toBe(true);
      expect(openAiStatus?.source).toBe("template");

      // User-added providers always remain visible even when their API key is missing.
      saveUserProviderProfile(tempDir, {
        id: "custom-endpoint",
        label: "Custom Endpoint",
        driver: "native-llm",
        apiFormat: "openai",
        baseUrl: "https://example.com/v1",
        apiKeyEnv: "BATTEN_CUSTOM_MISSING_KEY_123",
        envKeys: ["BATTEN_CUSTOM_MISSING_KEY_123"],
        defaultModel: "demo-model",
        models: ["demo-model"],
        supportedEfforts: [],
        defaultMode: "auto",
        enabled: true,
      });
      const withUserCatalog = loadProviderCatalog(templatesDir, tempDir);
      const customStatus = withUserCatalog.statuses.find(
        (entry) => entry.profile.id === "custom-endpoint",
      );
      expect(customStatus).toBeDefined();
      expect(customStatus?.source).toBe("user");
      expect(customStatus?.ready).toBe(false);
      expect(customStatus?.missingEnvKey).toBe("BATTEN_CUSTOM_MISSING_KEY_123");

      // User-added local-ollama endpoint stays binaryFound: null regardless of local binary.
      const ollamaTemplate = withUserCatalog.templates.find(
        (entry) => entry.id === "local-ollama",
      );
      expect(ollamaTemplate).toBeDefined();
      if (ollamaTemplate) {
        expect(inspectProviderStatus(ollamaTemplate, "user").binaryFound).toBeNull();
        const templateStatus = inspectProviderStatus(ollamaTemplate, "template");
        expect(typeof templateStatus.binaryFound).toBe("boolean");
      }
    } finally {
      if (savedOpenAiKey === undefined) {
        delete process.env["OPENAI_API_KEY"];
      } else {
        process.env["OPENAI_API_KEY"] = savedOpenAiKey;
      }
      if (savedAnthropicKey === undefined) {
        delete process.env["ANTHROPIC_API_KEY"];
      } else {
        process.env["ANTHROPIC_API_KEY"] = savedAnthropicKey;
      }
      if (savedOpenMathKey === undefined) {
        delete process.env["OPENMATHOS_API_KEY"];
      } else {
        process.env["OPENMATHOS_API_KEY"] = savedOpenMathKey;
      }
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
