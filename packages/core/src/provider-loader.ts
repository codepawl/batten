import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, posix } from "node:path";
import {
  RuntimeProfileSchema,
  type RuntimeProfile,
} from "@batten/protocol";
import {
  decryptSecretsPayload,
  encryptSecretsPayload,
  isEncryptedSecretsEnvelope,
} from "./secret-store";

export interface ProviderLoadError {
  filePath: string;
  message: string;
}

export interface ProviderLoadResult {
  profiles: RuntimeProfile[];
  errors: ProviderLoadError[];
}

export interface ProviderStatus {
  profile: RuntimeProfile;
  source: "template" | "user";
  ready: boolean;
  missingEnvKey: string | null;
  binaryFound: boolean | null;
}

export interface ProviderCatalog {
  templates: RuntimeProfile[];
  profiles: RuntimeProfile[];
  statuses: ProviderStatus[];
  errors: ProviderLoadError[];
}

const LOCAL_NATIVE_EXECUTABLES: Record<string, string[]> = {
  "local-ollama": ["ollama"],
  "local-llamacpp": ["llama-server", "llama-cli"],
  "local-swage": ["swage"],
};

export function isWindowsStoreAliasStub(
  filePath: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform !== "win32") {
    return false;
  }
  if (!/[\\/]microsoft[\\/]windowsapps[\\/]/i.test(filePath)) {
    return false;
  }
  try {
    return statSync(filePath).size === 0;
  } catch {
    // Windows Store AppExecutionAlias reparse points throw EACCES on statSync.
    return true;
  }
}

function findOnPathExcludingStubs(
  commandName: string,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const rawPath = process.env["PATH"] ?? process.env["Path"] ?? "";
  if (!rawPath) {
    return null;
  }
  const pathSep = platform === "win32" ? ";" : delimiter;
  const exts =
    platform === "win32"
      ? (process.env["PATHEXT"] ?? ".EXE;.CMD;.BAT;.COM")
          .split(";")
          .map((ext) => ext.trim())
          .filter(Boolean)
      : [""];
  const hasExt = /\.[a-z0-9]+$/i.test(commandName);
  for (const dir of rawPath.split(pathSep)) {
    const trimmedDir = dir.trim();
    if (!trimmedDir) {
      continue;
    }
    const names =
      hasExt || platform !== "win32"
        ? [commandName]
        : exts.map((ext) => `${commandName}${ext}`);
    for (const candidateName of names) {
      const candidatePath = join(trimmedDir, candidateName);
      if (existsSync(candidatePath) && !isWindowsStoreAliasStub(candidatePath, platform)) {
        return candidatePath;
      }
    }
  }
  return null;
}

export function resolveExecutablePath(
  commandName: string,
  options?: { which?: (name: string) => string | null; platform?: NodeJS.Platform },
): string | null {
  const platform = options?.platform ?? process.platform;
  const whichFn = options?.which ?? Bun.which;
  const fromPath = whichFn(commandName);
  if (fromPath && !isWindowsStoreAliasStub(fromPath, platform)) {
    return fromPath;
  }
  if (fromPath && platform === "win32") {
    const nonStubFromPath = findOnPathExcludingStubs(commandName, platform);
    if (nonStubFromPath) {
      return nonStubFromPath;
    }
  }
  const home = homedir();
  const lowered = commandName.toLowerCase();
  const candidates: string[] = [];

  if (platform === "win32") {
    if (lowered === "agy") {
      candidates.push(join(home, ".local", "bin", "agy.exe"));
    } else if (lowered === "codex") {
      candidates.push(
        join(
          home,
          "AppData",
          "Local",
          "Programs",
          "OpenAI",
          "Codex",
          "bin",
          "codex.exe",
        ),
      );
    } else if (lowered === "claude") {
      candidates.push(join(home, ".local", "bin", "claude.exe"));
    } else if (lowered === "ollama") {
      candidates.push(
        join(home, "AppData", "Local", "Programs", "Ollama", "ollama.exe"),
      );
    } else {
      candidates.push(join(home, ".local", "bin", `${commandName}.exe`));
    }
  } else {
    const homebrewBin = posix.join("/", "opt", "homebrew", "bin", commandName);
    const localBin = posix.join("/", "usr", "local", "bin", commandName);
    candidates.push(join(home, ".local", "bin", commandName), homebrewBin, localBin);
    if (lowered === "codex") {
      candidates.push(
        posix.join("/", "Applications", "Codex.app", "Contents", "Resources", "codex"),
      );
    } else if (lowered === "ollama") {
      candidates.push(
        posix.join("/", "Applications", "Ollama.app", "Contents", "Resources", "ollama"),
      );
    }
  }

  for (const candidate of candidates) {
    if (existsSync(candidate) && !isWindowsStoreAliasStub(candidate, platform)) {
      return candidate;
    }
  }
  return null;
}

export function inspectProviderStatus(
  profile: RuntimeProfile,
  source: "template" | "user",
): ProviderStatus {
  let missingEnvKey: string | null = null;
  if (profile.apiKeyEnv) {
    const rawValue = process.env[profile.apiKeyEnv];
    if (!rawValue || rawValue.trim().length === 0) {
      missingEnvKey = profile.apiKeyEnv;
    }
  } else {
    for (const keyName of profile.envKeys) {
      const rawValue = process.env[keyName];
      if (!rawValue || rawValue.trim().length === 0) {
        missingEnvKey = keyName;
        break;
      }
    }
  }

  let binaryFound: boolean | null = null;
  if (profile.driver !== "native-llm") {
    const executable = profile.command?.[0];
    binaryFound = executable ? resolveExecutablePath(executable) !== null : false;
  } else if (source === "template") {
    const localCommands = LOCAL_NATIVE_EXECUTABLES[profile.id];
    if (localCommands) {
      binaryFound = localCommands.some(
        (commandName) => resolveExecutablePath(commandName) !== null,
      );
    }
  }

  const ready =
    profile.enabled &&
    missingEnvKey === null &&
    (binaryFound === null || binaryFound === true);

  return {
    profile,
    source,
    ready,
    missingEnvKey,
    binaryFound,
  };
}

export function isTemplateDetected(status: ProviderStatus): boolean {
  if (status.source === "user") {
    return true;
  }
  if (!status.profile.enabled) {
    return false;
  }
  if (status.profile.driver !== "native-llm") {
    return status.binaryFound === true;
  }
  if (status.profile.apiKeyEnv || status.profile.envKeys.length > 0) {
    return status.missingEnvKey === null;
  }
  if (LOCAL_NATIVE_EXECUTABLES[status.profile.id]) {
    return status.binaryFound === true;
  }
  return false;
}

function readDirectoryProfiles(directory: string): {
  profiles: RuntimeProfile[];
  errors: ProviderLoadError[];
} {
  const profiles: RuntimeProfile[] = [];
  const errors: ProviderLoadError[] = [];
  if (!existsSync(directory)) {
    return { profiles, errors };
  }
  const entries = readdirSync(directory)
    .filter((fileName) => fileName.toLowerCase().endsWith(".toml"))
    .sort();

  for (const fileName of entries) {
    const filePath = join(directory, fileName);
    try {
      const rawToml = readFileSync(filePath, "utf8");
      const parsedToml = Bun.TOML.parse(rawToml);
      profiles.push(RuntimeProfileSchema.parse(parsedToml));
    } catch (error) {
      errors.push({
        filePath,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return { profiles, errors };
}

export function loadProviderProfiles(directories: string[]): ProviderLoadResult {
  const byId = new Map<string, RuntimeProfile>();
  const errors: ProviderLoadError[] = [];

  for (const directory of directories) {
    const loaded = readDirectoryProfiles(directory);
    for (const profile of loaded.profiles) {
      byId.set(profile.id, profile);
    }
    errors.push(...loaded.errors);
  }

  return {
    profiles: Array.from(byId.values()),
    errors,
  };
}

export function loadProviderCatalog(
  templateDirectory: string,
  userDirectory: string,
  options: { isolated?: boolean } = {},
): ProviderCatalog {
  const templateResult = readDirectoryProfiles(templateDirectory);
  const userResult = readDirectoryProfiles(userDirectory);

  const byId = new Map<string, { profile: RuntimeProfile; source: "template" | "user" }>();
  if (!options.isolated) {
    for (const profile of templateResult.profiles) {
      byId.set(profile.id, { profile, source: "template" });
    }
  }
  for (const profile of userResult.profiles) {
    byId.set(profile.id, { profile, source: "user" });
  }

  const combinedEntries = Array.from(byId.values());
  const statuses = combinedEntries
    .map((entry) => inspectProviderStatus(entry.profile, entry.source))
    .filter((status) => status.source === "user" || isTemplateDetected(status));
  const profiles = statuses.map((status) => status.profile);

  return {
    templates: templateResult.profiles,
    profiles,
    statuses,
    errors: [...templateResult.errors, ...userResult.errors],
  };
}

const SAFE_PROFILE_ID_PATTERN = /^[a-z0-9][a-z0-9-_]*$/i;

function formatTomlString(value: string): string {
  return JSON.stringify(value);
}

function formatTomlStringArray(values: string[]): string {
  return `[${values.map((entry) => formatTomlString(entry)).join(", ")}]`;
}

export function serializeProviderProfileToml(profile: RuntimeProfile): string {
  const validated = RuntimeProfileSchema.parse(profile);
  const lines: string[] = [
    `id = ${formatTomlString(validated.id)}`,
    `label = ${formatTomlString(validated.label)}`,
    `driver = ${formatTomlString(validated.driver)}`,
  ];
  if (validated.command && validated.command.length > 0) {
    lines.push(`command = ${formatTomlStringArray(validated.command)}`);
  }
  if (validated.apiFormat) {
    lines.push(`apiFormat = ${formatTomlString(validated.apiFormat)}`);
  }
  if (validated.baseUrl) {
    lines.push(`baseUrl = ${formatTomlString(validated.baseUrl)}`);
  }
  if (validated.apiKeyEnv) {
    lines.push(`apiKeyEnv = ${formatTomlString(validated.apiKeyEnv)}`);
  }
  lines.push(`envKeys = ${formatTomlStringArray(validated.envKeys)}`);
  lines.push(`defaultModel = ${formatTomlString(validated.defaultModel)}`);
  if (validated.models.length > 0) {
    lines.push(`models = ${formatTomlStringArray(validated.models)}`);
  }
  if (validated.supportedEfforts.length > 0) {
    lines.push(`supportedEfforts = ${formatTomlStringArray(validated.supportedEfforts)}`);
  }
  if (validated.defaultEffort) {
    lines.push(`defaultEffort = ${formatTomlString(validated.defaultEffort)}`);
  }
  lines.push(`defaultMode = ${formatTomlString(validated.defaultMode)}`);
  lines.push(`enabled = ${validated.enabled ? "true" : "false"}`);
  lines.push("");
  lines.push("[capabilities]");
  lines.push(`streaming = ${validated.capabilities.streaming ? "true" : "false"}`);
  lines.push(`fork = ${validated.capabilities.fork ? "true" : "false"}`);
  lines.push(`hooks = ${validated.capabilities.hooks ? "true" : "false"}`);
  lines.push(`mcpHttp = ${validated.capabilities.mcpHttp ? "true" : "false"}`);
  lines.push(`images = ${validated.capabilities.images ? "true" : "false"}`);
  lines.push(`reasoningEffort = ${validated.capabilities.reasoningEffort ? "true" : "false"}`);
  lines.push(`resume = ${validated.capabilities.resume ? "true" : "false"}`);
  return `${lines.join("\n")}\n`;
}

export function saveUserProviderProfile(
  userProvidersDirectory: string,
  rawProfile: unknown,
): { profile: RuntimeProfile; filePath: string } {
  const profile = RuntimeProfileSchema.parse(rawProfile);
  mkdirSync(userProvidersDirectory, { recursive: true });
  const filePath = join(userProvidersDirectory, `${profile.id}.toml`);
  writeFileSync(filePath, serializeProviderProfileToml(profile), "utf8");
  return { profile, filePath };
}

export function deleteUserProviderProfile(
  userProvidersDirectory: string,
  profileId: string,
): boolean {
  if (!SAFE_PROFILE_ID_PATTERN.test(profileId)) {
    throw new Error(`Invalid provider id: ${profileId}`);
  }
  const filePath = join(userProvidersDirectory, `${profileId}.toml`);
  if (!existsSync(filePath)) {
    return false;
  }
  unlinkSync(filePath);
  return true;
}

export const SAFE_ENV_KEY_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;

function parseSecretEnvContent(rawText: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of rawText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const separatorIndex = line.indexOf("=");
    if (separatorIndex <= 0) {
      continue;
    }
    const key = line.slice(0, separatorIndex).trim();
    if (!SAFE_ENV_KEY_PATTERN.test(key)) {
      continue;
    }
    let value = line.slice(separatorIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

export function formatSecretEnvLines(entries: Record<string, string>): string {
  const lines = Object.keys(entries)
    .sort()
    .map((key) => `${key}=${JSON.stringify(entries[key] ?? "")}`);
  return lines.length > 0 ? `${lines.join("\n")}\n` : "";
}

function writeSecretsFileAtomically(secretsPath: string, content: string): void {
  mkdirSync(dirname(secretsPath), { recursive: true });
  const tempPath = `${secretsPath}.tmp`;
  writeFileSync(tempPath, content, { encoding: "utf8", mode: 0o600 });
  try {
    renameSync(tempPath, secretsPath);
  } catch {
    writeFileSync(secretsPath, content, { encoding: "utf8", mode: 0o600 });
    try {
      if (existsSync(tempPath)) {
        unlinkSync(tempPath);
      }
    } catch {
      // Ignore cleanup errors for temporary secrets file.
    }
  }
}

export function loadSecretEnvFile(secretsPath: string): Record<string, string> {
  if (!existsSync(secretsPath)) {
    return {};
  }
  let rawText = "";
  try {
    rawText = readFileSync(secretsPath, "utf8");
  } catch {
    return {};
  }

  let parsed: Record<string, string>;
  if (isEncryptedSecretsEnvelope(rawText)) {
    try {
      const plaintext = decryptSecretsPayload(rawText, secretsPath);
      parsed = parseSecretEnvContent(plaintext);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[batten] Failed to decrypt ${secretsPath}: ${message}`);
      return {};
    }
  } else {
    parsed = parseSecretEnvContent(rawText);
    if (Object.keys(parsed).length > 0) {
      try {
        const encrypted = encryptSecretsPayload(formatSecretEnvLines(parsed), secretsPath);
        writeSecretsFileAtomically(secretsPath, encrypted.envelope);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.warn(`[batten] Failed to migrate plaintext ${secretsPath}: ${message}`);
      }
    }
  }

  for (const [key, value] of Object.entries(parsed)) {
    if (!process.env[key] || process.env[key]?.trim().length === 0) {
      process.env[key] = value;
    }
  }
  return parsed;
}

export function saveSecretEnvKey(
  secretsPath: string,
  keyName: string,
  secretValue: string,
): void {
  const cleanKey = keyName.trim();
  if (!SAFE_ENV_KEY_PATTERN.test(cleanKey)) {
    throw new Error(`Invalid environment variable name: ${keyName}`);
  }
  let existing: Record<string, string> = {};
  if (existsSync(secretsPath)) {
    const rawText = readFileSync(secretsPath, "utf8");
    if (isEncryptedSecretsEnvelope(rawText)) {
      const plaintext = decryptSecretsPayload(rawText, secretsPath);
      existing = parseSecretEnvContent(plaintext);
    } else {
      existing = parseSecretEnvContent(rawText);
    }
  }
  const trimmedValue = secretValue.trim();
  if (trimmedValue.length === 0) {
    delete existing[cleanKey];
    delete process.env[cleanKey];
  } else {
    existing[cleanKey] = trimmedValue;
    process.env[cleanKey] = trimmedValue;
  }
  if (Object.keys(existing).length === 0) {
    writeSecretsFileAtomically(secretsPath, "");
    return;
  }
  const encrypted = encryptSecretsPayload(formatSecretEnvLines(existing), secretsPath);
  writeSecretsFileAtomically(secretsPath, encrypted.envelope);
}

export interface DiscoveredModelsResult {
  ok: boolean;
  status: number;
  models: string[];
  message: string;
}

export async function discoverOpenAiModels(
  baseUrl: string,
  apiKey?: string,
  options: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<DiscoveredModelsResult> {
  const timeoutMs = options.timeoutMs ?? 5_000;
  const fetchImpl = options.fetchImpl ?? fetch;
  const targetUrl = `${baseUrl.replace(/\/+$/, "")}/models`;
  const headers: Record<string, string> = {};
  if (apiKey && apiKey.trim().length > 0) {
    headers["authorization"] = `Bearer ${apiKey.trim()}`;
  }

  const abortController = new AbortController();
  const timeoutHandle = setTimeout(() => abortController.abort(), timeoutMs);
  try {
    const response = await fetchImpl(targetUrl, {
      method: "GET",
      headers,
      signal: abortController.signal,
    });
    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        status: response.status,
        models: [],
        message: `Authentication failed (HTTP ${response.status}). Check your API key.`,
      };
    }
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        models: [],
        message: `Endpoint returned HTTP ${response.status}.`,
      };
    }
    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      return {
        ok: true,
        status: response.status,
        models: [],
        message: `Endpoint responded with HTTP ${response.status}.`,
      };
    }
    const record =
      payload && typeof payload === "object" && !Array.isArray(payload)
        ? (payload as Record<string, unknown>)
        : {};
    const rawList = Array.isArray(record["data"])
      ? record["data"]
      : Array.isArray(record["models"])
        ? record["models"]
        : [];
    const seen = new Set<string>();
    const models: string[] = [];
    for (const item of rawList) {
      if (!item || typeof item !== "object") {
        continue;
      }
      const entry = item as Record<string, unknown>;
      const rawId =
        typeof entry["id"] === "string"
          ? entry["id"]
          : typeof entry["name"] === "string"
            ? entry["name"]
            : "";
      const cleanId = rawId.trim();
      if (cleanId && !seen.has(cleanId)) {
        seen.add(cleanId);
        models.push(cleanId);
      }
    }
    return {
      ok: true,
      status: response.status,
      models,
      message:
        models.length > 0
          ? `Connected. Discovered ${models.length} models.`
          : `Endpoint responded with HTTP ${response.status}.`,
    };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      models: [],
      message: error instanceof Error ? error.message : String(error),
    };
  } finally {
    clearTimeout(timeoutHandle);
  }
}
