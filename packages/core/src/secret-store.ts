import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export type SecretStoreBackend = "dpapi" | "keychain" | "secret-tool" | "aes-gcm-local";

export const ENCRYPTED_SECRETS_PREFIX = "# batten-secrets-v1:";
const ENVELOPE_VALUE_PREFIX = "BATTEN_ENCRYPTED_SECRETS=";
const KEYCHAIN_SERVICE = "com.codepawl.batten.secrets";
const KEYCHAIN_ACCOUNT = "master-key";
const SECRET_TOOL_SERVICE = "batten";
const SECRET_TOOL_ACCOUNT = "secrets-master-key";
const LOCAL_KEY_FILENAME = ".secrets.key";
const BACKEND_TIMEOUT_MS = 5_000;
const HEX_MASTER_KEY_PATTERN = /^[0-9a-f]{64}$/i;

const DPAPI_ENCRYPT_SCRIPT = [
  "Add-Type -AssemblyName System.Security",
  "$encoded = ([Console]::In.ReadToEnd()).Trim()",
  "$plainBytes = [Convert]::FromBase64String($encoded)",
  "$cipherBytes = [Security.Cryptography.ProtectedData]::Protect($plainBytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)",
  "[Convert]::ToBase64String($cipherBytes)",
].join("; ");

const DPAPI_DECRYPT_SCRIPT = [
  "Add-Type -AssemblyName System.Security",
  "$encoded = ([Console]::In.ReadToEnd()).Trim()",
  "$cipherBytes = [Convert]::FromBase64String($encoded)",
  "$plainBytes = [Security.Cryptography.ProtectedData]::Unprotect($cipherBytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)",
  "[Convert]::ToBase64String($plainBytes)",
].join("; ");

const decoder = new TextDecoder();

function parseRequestedBackend(): SecretStoreBackend | null {
  const raw = process.env["BATTEN_SECRETS_BACKEND"]?.trim().toLowerCase();
  if (
    raw === "dpapi" ||
    raw === "keychain" ||
    raw === "secret-tool" ||
    raw === "aes-gcm-local"
  ) {
    return raw;
  }
  return null;
}

function defaultBackendForPlatform(): SecretStoreBackend {
  if (process.platform === "win32") {
    return "dpapi";
  }
  if (process.platform === "darwin") {
    return "keychain";
  }
  return "secret-tool";
}

export function isEncryptedSecretsEnvelope(rawText: string): boolean {
  return rawText.trimStart().startsWith(ENCRYPTED_SECRETS_PREFIX);
}

function parseEnvelope(rawText: string): { backend: SecretStoreBackend; payloadBase64: string } {
  const lines = rawText
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const headerLine = lines[0] ?? "";
  if (!headerLine.startsWith(ENCRYPTED_SECRETS_PREFIX)) {
    throw new Error("Invalid encrypted secrets envelope header.");
  }
  const backendRaw = headerLine.slice(ENCRYPTED_SECRETS_PREFIX.length).trim();
  if (
    backendRaw !== "dpapi" &&
    backendRaw !== "keychain" &&
    backendRaw !== "secret-tool" &&
    backendRaw !== "aes-gcm-local"
  ) {
    throw new Error(`Unsupported encrypted secrets backend: ${backendRaw}`);
  }
  const dataLine = lines.find((line) => line.startsWith(ENVELOPE_VALUE_PREFIX));
  const payloadBase64 = dataLine ? dataLine.slice(ENVELOPE_VALUE_PREFIX.length).trim() : "";
  if (!payloadBase64) {
    throw new Error("Encrypted secrets envelope is missing ciphertext payload.");
  }
  return { backend: backendRaw, payloadBase64 };
}

function formatEnvelope(backend: SecretStoreBackend, payloadBase64: string): string {
  return `${ENCRYPTED_SECRETS_PREFIX}${backend}\n${ENVELOPE_VALUE_PREFIX}${payloadBase64}\n`;
}

function encryptAesGcm(plaintext: string, masterKey: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", masterKey, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([iv, authTag, ciphertext]).toString("base64");
}

function decryptAesGcm(payloadBase64: string, masterKey: Buffer): string {
  const combined = Buffer.from(payloadBase64, "base64");
  if (combined.length < 28) {
    throw new Error("Encrypted secrets payload is truncated.");
  }
  const iv = combined.subarray(0, 12);
  const authTag = combined.subarray(12, 28);
  const ciphertext = combined.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", masterKey, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

function runDpapi(script: string, inputBase64: string): string | null {
  try {
    const result = Bun.spawnSync(
      ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script],
      {
        stdin: Buffer.from(inputBase64, "utf8"),
        stdout: "pipe",
        stderr: "pipe",
        timeout: BACKEND_TIMEOUT_MS,
      },
    );
    if (result.exitCode !== 0) {
      return null;
    }
    const output = decoder.decode(result.stdout).trim();
    return output.length > 0 ? output : null;
  } catch {
    return null;
  }
}

function readKeychainMasterKey(): Buffer | null {
  if (!Bun.which("security")) {
    return null;
  }
  try {
    const lookup = Bun.spawnSync(
      [
        "security",
        "find-generic-password",
        "-s",
        KEYCHAIN_SERVICE,
        "-a",
        KEYCHAIN_ACCOUNT,
        "-w",
      ],
      { stdout: "pipe", stderr: "pipe", timeout: BACKEND_TIMEOUT_MS },
    );
    if (lookup.exitCode !== 0) {
      return null;
    }
    const hexKey = decoder.decode(lookup.stdout).trim();
    return HEX_MASTER_KEY_PATTERN.test(hexKey) ? Buffer.from(hexKey, "hex") : null;
  } catch {
    return null;
  }
}

function loadOrCreateKeychainMasterKey(): Buffer | null {
  const existing = readKeychainMasterKey();
  if (existing) {
    return existing;
  }
  if (!Bun.which("security")) {
    return null;
  }
  const generatedHex = randomBytes(32).toString("hex");
  const interactiveCommand = `add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${KEYCHAIN_ACCOUNT} -w ${generatedHex}\n`;
  try {
    const stored = Bun.spawnSync(["security", "-i"], {
      stdin: Buffer.from(interactiveCommand, "utf8"),
      stdout: "pipe",
      stderr: "pipe",
      timeout: BACKEND_TIMEOUT_MS,
    });
    if (stored.exitCode !== 0) {
      return null;
    }
    return readKeychainMasterKey();
  } catch {
    return null;
  }
}

function readSecretToolMasterKey(): Buffer | null {
  if (!Bun.which("secret-tool")) {
    return null;
  }
  try {
    const lookup = Bun.spawnSync(
      ["secret-tool", "lookup", "service", SECRET_TOOL_SERVICE, "account", SECRET_TOOL_ACCOUNT],
      { stdout: "pipe", stderr: "pipe", timeout: BACKEND_TIMEOUT_MS },
    );
    if (lookup.exitCode !== 0) {
      return null;
    }
    const hexKey = decoder.decode(lookup.stdout).trim();
    return HEX_MASTER_KEY_PATTERN.test(hexKey) ? Buffer.from(hexKey, "hex") : null;
  } catch {
    return null;
  }
}

function loadOrCreateSecretToolMasterKey(): Buffer | null {
  const existing = readSecretToolMasterKey();
  if (existing) {
    return existing;
  }
  if (!Bun.which("secret-tool")) {
    return null;
  }
  const generatedHex = randomBytes(32).toString("hex");
  try {
    const stored = Bun.spawnSync(
      [
        "secret-tool",
        "store",
        "--label=Batten Secrets",
        "service",
        SECRET_TOOL_SERVICE,
        "account",
        SECRET_TOOL_ACCOUNT,
      ],
      {
        stdin: Buffer.from(generatedHex, "utf8"),
        stdout: "pipe",
        stderr: "pipe",
        timeout: BACKEND_TIMEOUT_MS,
      },
    );
    if (stored.exitCode !== 0) {
      return null;
    }
    return readSecretToolMasterKey();
  } catch {
    return null;
  }
}

function localKeyPath(secretsPath: string): string {
  return join(dirname(secretsPath), LOCAL_KEY_FILENAME);
}

function readLocalMasterKey(secretsPath: string): Buffer {
  const keyFile = localKeyPath(secretsPath);
  if (!existsSync(keyFile)) {
    throw new Error(`Missing local secret encryption key: ${keyFile}`);
  }
  const hexKey = readFileSync(keyFile, "utf8").trim();
  if (!HEX_MASTER_KEY_PATTERN.test(hexKey)) {
    throw new Error(`Invalid local secret encryption key format: ${keyFile}`);
  }
  return Buffer.from(hexKey, "hex");
}

function loadOrCreateLocalMasterKey(secretsPath: string): Buffer {
  const keyFile = localKeyPath(secretsPath);
  if (existsSync(keyFile)) {
    return readLocalMasterKey(secretsPath);
  }
  mkdirSync(dirname(keyFile), { recursive: true });
  const generated = randomBytes(32);
  writeFileSync(keyFile, `${generated.toString("hex")}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  return generated;
}

export function encryptSecretsPayload(
  plaintext: string,
  secretsPath: string,
): { envelope: string; backend: SecretStoreBackend } {
  const requested = parseRequestedBackend();
  const preferred = requested ?? defaultBackendForPlatform();

  if (preferred === "dpapi") {
    const plainBase64 = Buffer.from(plaintext, "utf8").toString("base64");
    const cipherBase64 = runDpapi(DPAPI_ENCRYPT_SCRIPT, plainBase64);
    if (cipherBase64) {
      return {
        envelope: formatEnvelope("dpapi", cipherBase64),
        backend: "dpapi",
      };
    }
    if (requested === "dpapi") {
      throw new Error("Windows DPAPI encryption failed.");
    }
  } else if (preferred === "keychain") {
    const masterKey = loadOrCreateKeychainMasterKey();
    if (masterKey) {
      return {
        envelope: formatEnvelope("keychain", encryptAesGcm(plaintext, masterKey)),
        backend: "keychain",
      };
    }
    if (requested === "keychain") {
      throw new Error("macOS Keychain encryption failed.");
    }
  } else if (preferred === "secret-tool") {
    const masterKey = loadOrCreateSecretToolMasterKey();
    if (masterKey) {
      return {
        envelope: formatEnvelope("secret-tool", encryptAesGcm(plaintext, masterKey)),
        backend: "secret-tool",
      };
    }
    if (requested === "secret-tool") {
      throw new Error("Linux secret-tool encryption failed.");
    }
  }

  const localKey = loadOrCreateLocalMasterKey(secretsPath);
  return {
    envelope: formatEnvelope("aes-gcm-local", encryptAesGcm(plaintext, localKey)),
    backend: "aes-gcm-local",
  };
}

export function decryptSecretsPayload(rawText: string, secretsPath: string): string {
  const { backend, payloadBase64 } = parseEnvelope(rawText);

  if (backend === "dpapi") {
    const plainBase64 = runDpapi(DPAPI_DECRYPT_SCRIPT, payloadBase64);
    if (!plainBase64) {
      throw new Error("Windows DPAPI decryption failed.");
    }
    return Buffer.from(plainBase64, "base64").toString("utf8");
  }

  if (backend === "keychain") {
    const masterKey = readKeychainMasterKey();
    if (!masterKey) {
      throw new Error("Unable to read master key from macOS Keychain.");
    }
    return decryptAesGcm(payloadBase64, masterKey);
  }

  if (backend === "secret-tool") {
    const masterKey = readSecretToolMasterKey();
    if (!masterKey) {
      throw new Error("Unable to read master key from Linux secret-tool.");
    }
    return decryptAesGcm(payloadBase64, masterKey);
  }

  const localKey = readLocalMasterKey(secretsPath);
  return decryptAesGcm(payloadBase64, localKey);
}
