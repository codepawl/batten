import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { McpServerConfigSchema, type McpServerConfig } from "./types";

export function parseTomlServers(rawText: string): {
  root: Record<string, unknown>;
  servers: Record<string, McpServerConfig>;
} {
  const parsed = Bun.TOML.parse(rawText) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { root: {}, servers: {} };
  }
  const root = parsed as Record<string, unknown>;
  const rawServers = root["mcp_servers"];
  const servers: Record<string, McpServerConfig> = {};
  if (rawServers && typeof rawServers === "object" && !Array.isArray(rawServers)) {
    for (const [name, rawEntry] of Object.entries(rawServers as Record<string, unknown>)) {
      if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) {
        continue;
      }
      const record = rawEntry as Record<string, unknown>;
      const candidate: Record<string, unknown> = {};
      if (typeof record["command"] === "string" && record["command"].length > 0) {
        candidate["command"] = record["command"];
      }
      if (Array.isArray(record["args"]) && record["args"].every((item) => typeof item === "string")) {
        candidate["args"] = record["args"];
      }
      if (typeof record["url"] === "string" && record["url"].length > 0) {
        candidate["url"] = record["url"];
      }
      if (record["env"] && typeof record["env"] === "object" && !Array.isArray(record["env"])) {
        const stringEnv: Record<string, string> = {};
        for (const [envKey, envValue] of Object.entries(record["env"] as Record<string, unknown>)) {
          if (typeof envValue === "string") {
            stringEnv[envKey] = envValue;
          }
        }
        candidate["env"] = stringEnv;
      }
      if (typeof record["enabled"] === "boolean") {
        candidate["enabled"] = record["enabled"];
      }
      const parsedEntry = McpServerConfigSchema.safeParse(candidate);
      if (parsedEntry.success) {
        servers[name] = parsedEntry.data;
      }
    }
  }
  return { root, servers };
}

function formatTomlKey(key: string): string {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key);
}

function unquoteTomlKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (typeof parsed === "string") {
        return parsed;
      }
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function extractAffectedMcpServerFromTomlHeader(header: string): string | null {
  const trimmed = header.trim();
  if (!trimmed.startsWith("mcp_servers.")) {
    return null;
  }
  const remainder = trimmed.slice("mcp_servers.".length);
  if (!remainder) {
    return null;
  }
  if (remainder.startsWith('"')) {
    let escaped = false;
    for (let index = 1; index < remainder.length; index += 1) {
      const character = remainder[index]!;
      if (escaped) {
        escaped = false;
        continue;
      }
      if (character === "\\") {
        escaped = true;
        continue;
      }
      if (character === '"') {
        const keyToken = remainder.slice(0, index + 1);
        const tail = remainder.slice(index + 1).trim();
        if (tail === "" || tail === ".env") {
          return unquoteTomlKey(keyToken);
        }
        return null;
      }
    }
    return null;
  }
  if (remainder.startsWith("'")) {
    const closeIndex = remainder.indexOf("'", 1);
    if (closeIndex < 0) {
      return null;
    }
    const keyToken = remainder.slice(0, closeIndex + 1);
    const tail = remainder.slice(closeIndex + 1).trim();
    if (tail === "" || tail === ".env") {
      return unquoteTomlKey(keyToken);
    }
    return null;
  }
  const dotIndex = remainder.indexOf(".");
  if (dotIndex < 0) {
    return unquoteTomlKey(remainder);
  }
  const tail = remainder.slice(dotIndex).trim();
  if (tail === ".env") {
    return unquoteTomlKey(remainder.slice(0, dotIndex));
  }
  return null;
}

function serializeTomlMcpServer(name: string, config: McpServerConfig): string {
  const key = formatTomlKey(name);
  const lines: string[] = [`[mcp_servers.${key}]`];
  if (config.command) {
    lines.push(`command = ${JSON.stringify(config.command)}`);
  }
  if (Array.isArray(config.args)) {
    lines.push(`args = [${config.args.map((arg) => JSON.stringify(arg)).join(", ")}]`);
  }
  if (config.url) {
    lines.push(`url = ${JSON.stringify(config.url)}`);
  }
  if (config.enabled === false || config["disabled"] === true) {
    lines.push("enabled = false");
  }
  if (config.env && Object.keys(config.env).length > 0) {
    lines.push("");
    lines.push(`[mcp_servers.${key}.env]`);
    for (const envKey of Object.keys(config.env).sort()) {
      const envValue = config.env[envKey];
      if (typeof envValue === "string") {
        lines.push(`${formatTomlKey(envKey)} = ${JSON.stringify(envValue)}`);
      }
    }
  }
  return lines.join("\n");
}

export function writeTomlMcpServers(
  filePath: string,
  nextServers: Record<string, McpServerConfig>,
  affectedServerNames: Set<string>,
): void {
  const existingText = existsSync(filePath) ? readFileSync(filePath, "utf8") : "";
  const newline = existingText.includes("\r\n") ? "\r\n" : "\n";
  const rawLines = existingText.length > 0 ? existingText.split(/\r?\n/) : [];
  const keptLines: string[] = [];
  let skippingAffectedTable = false;

  for (const line of rawLines) {
    const headerMatch = /^\s*\[([^[\]]+)\]\s*(?:#.*)?$/.exec(line);
    if (headerMatch?.[1]) {
      const serverName = extractAffectedMcpServerFromTomlHeader(headerMatch[1]);
      skippingAffectedTable = Boolean(serverName && affectedServerNames.has(serverName));
      if (skippingAffectedTable) {
        continue;
      }
    }
    if (!skippingAffectedTable) {
      keptLines.push(line);
    }
  }

  while (keptLines.length > 0 && keptLines[keptLines.length - 1] === "") {
    keptLines.pop();
  }

  const blocksToAppend: string[] = [];
  for (const serverName of Array.from(affectedServerNames).sort()) {
    const config = nextServers[serverName];
    if (config) {
      blocksToAppend.push(serializeTomlMcpServer(serverName, config));
    }
  }

  const baseText = keptLines.join(newline);
  const appendedText = blocksToAppend.join(`${newline}${newline}`).replace(/\n/g, newline);
  const nextContent =
    baseText && appendedText
      ? `${baseText}${newline}${newline}${appendedText}${newline}`
      : baseText
        ? `${baseText}${newline}`
        : appendedText
          ? `${appendedText}${newline}`
          : "";

  // Validate TOML before writing so an unexpected format never corrupts config.toml.
  Bun.TOML.parse(nextContent);
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, nextContent, "utf8");
}
