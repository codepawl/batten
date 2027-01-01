import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saveSecretEnvKey } from "@batten/core";
import { createCliDriverContext } from "./runtime";

describe("createCliDriverContext", () => {
  test("loads secrets.env keys into process.env without overwriting existing env vars", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-cli-secrets-"));
    const providersDir = join(tempDir, "providers");
    mkdirSync(providersDir, { recursive: true });
    writeFileSync(
      join(providersDir, "test-native.toml"),
      `id = "test-native"\nlabel = "Test Native"\ndriver = "native-llm"\napiFormat = "openai"\nbaseUrl = "https://api.example.com/v1"\napiKeyEnv = "BATTEN_CLI_TEST_SECRET_A"\nenvKeys = ["BATTEN_CLI_TEST_SECRET_A", "BATTEN_CLI_TEST_SECRET_B"]\ndefaultModel = "m"\nenabled = true\n`,
      "utf8",
    );

    const keyA = "BATTEN_CLI_TEST_SECRET_A";
    const keyB = "BATTEN_CLI_TEST_SECRET_B";
    const prevA = process.env[keyA];
    const prevB = process.env[keyB];

    try {
      const secretsPath = join(tempDir, "secrets.env");
      saveSecretEnvKey(secretsPath, keyA, "from-secrets-file");
      saveSecretEnvKey(secretsPath, keyB, "should-not-overwrite");
      delete process.env[keyA];
      process.env[keyB] = "shell-override";

      const ctx = createCliDriverContext({
        dataDirectory: tempDir,
        profileId: "test-native",
        disablePersistence: true,
      });
      expect(ctx.ok).toBe(true);
      if (ctx.ok) {
        void ctx.guardClient.dispose();
      }
      expect(process.env[keyA]).toBe("from-secrets-file");
      expect(process.env[keyB]).toBe("shell-override");
    } finally {
      if (prevA === undefined) {
        delete process.env[keyA];
      } else {
        process.env[keyA] = prevA;
      }
      if (prevB === undefined) {
        delete process.env[keyB];
      } else {
        process.env[keyB] = prevB;
      }
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
