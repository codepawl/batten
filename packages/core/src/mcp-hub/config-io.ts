import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseTomlServers } from "./toml-codec";
import { McpServerConfigSchema, type McpServerConfig, type McpTargetSpec } from "./types";

function readJsonObjectSafe(filePath: string): Record<string, unknown> {
  if (!existsSync(filePath)) {
    return {};
  }
  const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`MCP config file must be a JSON object: ${filePath}`);
  }
  return parsed as Record<string, unknown>;
}

export function loadMcpConfigFile(filePath: string): {
  exists: boolean;
  root: Record<string, unknown>;
  servers: Record<string, McpServerConfig>;
} {
  if (!existsSync(filePath)) {
    return { exists: false, root: {}, servers: {} };
  }
  if (filePath.toLowerCase().endsWith(".toml")) {
    try {
      const rawText = readFileSync(filePath, "utf8");
      const parsedToml = parseTomlServers(rawText);
      return { exists: true, root: parsedToml.root, servers: parsedToml.servers };
    } catch {
      return { exists: true, root: {}, servers: {} };
    }
  }
  const root = readJsonObjectSafe(filePath);
  const rawServers = root["mcpServers"];
  const servers: Record<string, McpServerConfig> = {};
  if (rawServers && typeof rawServers === "object" && !Array.isArray(rawServers)) {
    for (const [name, value] of Object.entries(rawServers as Record<string, unknown>)) {
      servers[name] = McpServerConfigSchema.parse(value);
    }
  }
  return { exists: true, root, servers };
}

function writeCanonicalServers(
  canonicalPath: string,
  root: Record<string, unknown>,
  servers: Record<string, McpServerConfig>,
): void {
  mkdirSync(dirname(canonicalPath), { recursive: true });
  const nextRoot: Record<string, unknown> = {
    ...root,
    mcpServers: servers,
  };
  writeFileSync(canonicalPath, `${JSON.stringify(nextRoot, null, 2)}\n`, "utf8");
}

export function upsertCanonicalMcpServer(
  canonicalPath: string,
  serverName: string,
  config: McpServerConfig,
): { canonicalPath: string; serverName: string; config: McpServerConfig } {
  const trimmedName = serverName.trim();
  if (!trimmedName) {
    throw new Error("Server name is required");
  }
  const parsedConfig = McpServerConfigSchema.parse(config);
  if (!parsedConfig.command && !parsedConfig.url) {
    throw new Error("MCP server requires either a command or an HTTP URL");
  }
  const canonicalLoaded = loadMcpConfigFile(canonicalPath);
  const nextServers: Record<string, McpServerConfig> = {
    ...canonicalLoaded.servers,
    [trimmedName]: parsedConfig,
  };
  writeCanonicalServers(canonicalPath, canonicalLoaded.root, nextServers);
  return { canonicalPath, serverName: trimmedName, config: parsedConfig };
}

export function deleteCanonicalMcpServer(
  canonicalPath: string,
  serverName: string,
): { canonicalPath: string; serverName: string; removed: boolean } {
  const trimmedName = serverName.trim();
  const canonicalLoaded = loadMcpConfigFile(canonicalPath);
  if (!(trimmedName in canonicalLoaded.servers)) {
    return { canonicalPath, serverName: trimmedName, removed: false };
  }
  const nextServers: Record<string, McpServerConfig> = { ...canonicalLoaded.servers };
  delete nextServers[trimmedName];
  writeCanonicalServers(canonicalPath, canonicalLoaded.root, nextServers);
  return { canonicalPath, serverName: trimmedName, removed: true };
}

export function detectDefaultMcpTargets(
  canonicalPath: string,
  homeDirectory: string = homedir(),
): McpTargetSpec[] {
  const resolvedCanonical = resolve(canonicalPath);
  const candidates: McpTargetSpec[] = [
    {
      id: "antigravity",
      label: "Antigravity",
      filePath: join(homeDirectory, ".gemini", "config", "mcp_config.json"),
    },
    {
      id: "antigravity-legacy",
      label: "Antigravity (Legacy)",
      filePath: join(homeDirectory, ".gemini", "antigravity", "mcp_config.json"),
    },
    {
      id: "codex",
      label: "Codex",
      filePath: join(homeDirectory, ".codex", "config.toml"),
    },
    {
      id: "claude-code",
      label: "Claude Code",
      filePath: join(homeDirectory, ".claude.json"),
    },
  ];
  const detected: McpTargetSpec[] = [];
  const seen = new Set<string>([resolvedCanonical.toLowerCase()]);
  for (const candidate of candidates) {
    const resolvedTarget = resolve(candidate.filePath);
    const key = resolvedTarget.toLowerCase();
    if (seen.has(key) || !existsSync(resolvedTarget)) {
      continue;
    }
    seen.add(key);
    detected.push({ ...candidate, filePath: resolvedTarget });
  }
  return detected;
}

export function setCanonicalMcpServerEnabled(
  canonicalPath: string,
  serverName: string,
  enabled: boolean,
): { canonicalPath: string; serverName: string; enabled: boolean } {
  const trimmedName = serverName.trim();
  const canonicalLoaded = loadMcpConfigFile(canonicalPath);
  const existing = canonicalLoaded.servers[trimmedName];
  if (!existing) {
    throw new Error(`MCP server not found in canonical config: ${trimmedName}`);
  }
  const nextServers: Record<string, McpServerConfig> = {
    ...canonicalLoaded.servers,
    [trimmedName]: { ...existing, enabled },
  };
  writeCanonicalServers(canonicalPath, canonicalLoaded.root, nextServers);
  return { canonicalPath, serverName: trimmedName, enabled };
}
