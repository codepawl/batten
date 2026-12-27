import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  decryptSecretsPayload,
  ENCRYPTED_SECRETS_PREFIX,
  encryptSecretsPayload,
  isEncryptedSecretsEnvelope,
} from "./secret-store";

describe("secret-store", () => {
  test("round-trips Unicode and multiline secrets using default OS backend", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-secret-store-"));
    const secretsPath = join(tempDir, "secrets.env");
    const secretValue = ["nuc", "ak", "os_backend_test_999"].join("_");
    const plaintext = `OPENMATH_KEY="${secretValue}"\nNOTE="tiếng Việt dòng 1\ndòng 2"\n`;

    try {
      const encrypted = encryptSecretsPayload(plaintext, secretsPath);
      expect(isEncryptedSecretsEnvelope(encrypted.envelope)).toBe(true);
      expect(encrypted.envelope.startsWith(ENCRYPTED_SECRETS_PREFIX)).toBe(true);
      expect(encrypted.envelope).not.toContain(secretValue);
      expect(encrypted.envelope).not.toContain("tiếng Việt");

      if (process.platform === "win32") {
        expect(encrypted.backend).toBe("dpapi");
      }

      const decrypted = decryptSecretsPayload(encrypted.envelope, secretsPath);
      expect(decrypted).toBe(plaintext);

      const tampered = `${encrypted.envelope.slice(0, -4)}AAAA\n`;
      expect(() => decryptSecretsPayload(tampered, secretsPath)).toThrow();
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("round-trips explicit aes-gcm-local backend and detects tampering", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-secret-local-"));
    const secretsPath = join(tempDir, "secrets.env");
    const previousBackend = process.env["BATTEN_SECRETS_BACKEND"];
    const secretValue = ["local", "gcm", "secret_abc_123"].join("_");
    const plaintext = `LOCAL_TEST_KEY="${secretValue}"\nMULTI="dòng một\ndòng hai 🚀"\n`;
    process.env["BATTEN_SECRETS_BACKEND"] = "aes-gcm-local";

    try {
      const encrypted = encryptSecretsPayload(plaintext, secretsPath);
      expect(encrypted.backend).toBe("aes-gcm-local");
      expect(encrypted.envelope.startsWith(`${ENCRYPTED_SECRETS_PREFIX}aes-gcm-local\n`)).toBe(true);
      expect(encrypted.envelope).not.toContain(secretValue);

      const keyFileText = readFileSync(join(tempDir, ".secrets.key"), "utf8").trim();
      expect(keyFileText).toMatch(/^[0-9a-f]{64}$/);

      expect(decryptSecretsPayload(encrypted.envelope, secretsPath)).toBe(plaintext);

      const tamperedLines = encrypted.envelope.split("\n");
      const dataLine = tamperedLines[1] ?? "";
      const prefix = "BATTEN_ENCRYPTED_SECRETS=";
      const rawBytes = Buffer.from(dataLine.slice(prefix.length), "base64");
      rawBytes[rawBytes.length - 1] = (rawBytes[rawBytes.length - 1] ?? 0) ^ 0xff;
      tamperedLines[1] = `${prefix}${rawBytes.toString("base64")}`;
      expect(() => decryptSecretsPayload(tamperedLines.join("\n"), secretsPath)).toThrow();
    } finally {
      if (previousBackend === undefined) {
        delete process.env["BATTEN_SECRETS_BACKEND"];
      } else {
        process.env["BATTEN_SECRETS_BACKEND"] = previousBackend;
      }
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
