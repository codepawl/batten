import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import type { TraceBus } from "./trace-bus";

export const McpServerConfigSchema = z
  .object({
    command: z.string().min(1).optional(),
    args: z.array(z.string()).optional(),
    url: z.string().url().optional(),
    env: z.record(z.string()).optional(),
    enabled: z.boolean().optional(),
  })
  .passthrough();

export type McpServerConfig = z.infer<typeof McpServerConfigSchema>;

export interface McpTargetSpec {
  id: string;
  label?: string;
  filePath: string;
  readOnly?: boolean;
}

export interface McpUnifiedServerEntry {
  serverName: string;
  sources: string[];
  scope: "shared" | "single_harness" | "canonical_only";
  hasConflict: boolean;
  changedKeys: string[];
  commandPreview: string | null;
  inCanonical: boolean;
  enabled: boolean;
  transport: "stdio" | "http";
  command: string | null;
  args: string[];
  url: string | null;
  envKeys: string[];
}

export type McpServerDriftStatus =
  | "in_sync"
  | "missing_in_target"
  | "extra_in_target"
  | "config_mismatch";

export interface McpServerDriftEntry {
  serverName: string;
  status: McpServerDriftStatus;
  changedKeys: string[];
}

export interface McpTargetDriftReport {
  id: string;
  label?: string;
  filePath: string;
  exists: boolean;
  readOnly?: boolean;
  inSync: boolean;
  servers: McpServerDriftEntry[];
}

export interface McpDriftReport {
  canonicalPath: string;
  canonicalCount: number;
  allInSync: boolean;
  targets: McpTargetDriftReport[];
  unifiedServers: McpUnifiedServerEntry[];
}

export interface McpTargetSyncResult {
  id: string;
  filePath: string;
  applied: boolean;
  added: string[];
  updated: string[];
  pruned: string[];
  unchanged: string[];
}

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

function parseTomlServers(rawText: string): {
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

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
}

function normalizeServerForTargetDiff(
  server: McpServerConfig,
  isTomlTarget: boolean,
): Record<string, unknown> {
  if (!isTomlTarget) {
    return server;
  }
  const normalized: Record<string, unknown> = {};
  if (server.command) {
    normalized["command"] = server.command;
  }
  if (Array.isArray(server.args)) {
    normalized["args"] = server.args;
  }
  if (server.url) {
    normalized["url"] = server.url;
  }
  if (server.env && Object.keys(server.env).length > 0) {
    normalized["env"] = server.env;
  }
  const isDisabled = server.enabled === false || server["disabled"] === true;
  if (isDisabled) {
    normalized["enabled"] = false;
  }
  return normalized;
}

function diffServerKeys(
  canonical: McpServerConfig,
  target: McpServerConfig,
  isTomlTarget = false,
): string[] {
  const left = normalizeServerForTargetDiff(canonical, isTomlTarget);
  const right = normalizeServerForTargetDiff(target, isTomlTarget);
  const keys = new Set<string>([...Object.keys(left), ...Object.keys(right)]);
  const changed: string[] = [];
  for (const key of Array.from(keys).sort()) {
    if (stableJson(left[key]) !== stableJson(right[key])) {
      changed.push(key);
    }
  }
  return changed;
}

function formatServerCommandPreview(server: McpServerConfig): string | null {
  if (server.url) {
    return server.url.slice(0, 96);
  }
  if (server.command) {
    const joined = [server.command, ...(server.args ?? [])].join(" ").trim();
    return joined.length > 96 ? `${joined.slice(0, 93)}...` : joined;
  }
  return null;
}

function diffUnifiedEndpointKeys(left: McpServerConfig, right: McpServerConfig): string[] {
  const changed: string[] = [];
  if ((left.command ?? "") !== (right.command ?? "")) {
    changed.push("command");
  }
  if (stableJson(left.args ?? []) !== stableJson(right.args ?? [])) {
    changed.push("args");
  }
  if ((left.url ?? "") !== (right.url ?? "")) {
    changed.push("url");
  }
  return changed;
}

export function checkMcpDrift(input: {
  canonicalPath: string;
  targets: McpTargetSpec[];
  traceBus?: TraceBus | null;
}): McpDriftReport {
  const startedAt = performance.now();
  const canonicalLoaded = loadMcpConfigFile(input.canonicalPath);
  const canonicalNames = Object.keys(canonicalLoaded.servers).sort();
  const targets: McpTargetDriftReport[] = [];
  const unifiedByName = new Map<
    string,
    Array<{ sourceLabel: string; isCanonical: boolean; config: McpServerConfig }>
  >();

  const registerUnified = (
    serverName: string,
    sourceLabel: string,
    isCanonical: boolean,
    config: McpServerConfig,
  ): void => {
    const existing = unifiedByName.get(serverName);
    if (existing) {
      existing.push({ sourceLabel, isCanonical, config });
    } else {
      unifiedByName.set(serverName, [{ sourceLabel, isCanonical, config }]);
    }
  };

  for (const name of canonicalNames) {
    const config = canonicalLoaded.servers[name];
    if (config) {
      registerUnified(name, "batten", true, config);
    }
  }

  for (const target of input.targets) {
    const targetLoaded = loadMcpConfigFile(target.filePath);
    const sourceLabel = target.label ?? target.id;
    const isReadOnly = Boolean(target.readOnly);
    const allNames = Array.from(
      new Set([...canonicalNames, ...Object.keys(targetLoaded.servers)]),
    ).sort();
    const servers: McpServerDriftEntry[] = [];

    const isTomlTarget = target.filePath.toLowerCase().endsWith(".toml");
    for (const serverName of allNames) {
      const canonicalServer = canonicalLoaded.servers[serverName];
      const targetServer = targetLoaded.servers[serverName];
      if (targetServer) {
        registerUnified(serverName, sourceLabel, false, targetServer);
      }
      if (canonicalServer && !targetServer) {
        servers.push({ serverName, status: "missing_in_target", changedKeys: ["*"] });
      } else if (!canonicalServer && targetServer) {
        servers.push({ serverName, status: "extra_in_target", changedKeys: ["*"] });
      } else if (canonicalServer && targetServer) {
        const changedKeys = diffServerKeys(canonicalServer, targetServer, isTomlTarget);
        servers.push({
          serverName,
          status: changedKeys.length === 0 ? "in_sync" : "config_mismatch",
          changedKeys,
        });
      }
    }

    targets.push({
      id: target.id,
      label: sourceLabel,
      filePath: target.filePath,
      exists: targetLoaded.exists,
      readOnly: isReadOnly,
      inSync: servers.every((entry) => entry.status === "in_sync"),
      servers,
    });
  }

  const unifiedServers: McpUnifiedServerEntry[] = Array.from(unifiedByName.entries())
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([serverName, entries]) => {
      const sources = Array.from(new Set(entries.map((item) => item.sourceLabel)));
      const baseline = entries[0]!;
      const conflictKeys = new Set<string>();
      for (const candidate of entries.slice(1)) {
        for (const key of diffUnifiedEndpointKeys(baseline.config, candidate.config)) {
          conflictKeys.add(key);
        }
      }
      const canonicalConfig = canonicalLoaded.servers[serverName];
      const displayConfig = canonicalConfig ?? baseline.config;
      const inCanonical = Boolean(canonicalConfig);
      const hasOnlyCanonical = entries.every((item) => item.isCanonical);
      const scope: McpUnifiedServerEntry["scope"] = hasOnlyCanonical
        ? "canonical_only"
        : sources.length >= 2
          ? "shared"
          : "single_harness";
      return {
        serverName,
        sources,
        scope,
        hasConflict: conflictKeys.size > 0,
        changedKeys: Array.from(conflictKeys).sort(),
        commandPreview: formatServerCommandPreview(displayConfig),
        inCanonical,
        enabled: displayConfig.enabled !== false,
        transport: displayConfig.url ? "http" : "stdio",
        command: displayConfig.command ?? null,
        args: displayConfig.args ?? [],
        url: displayConfig.url ?? null,
        envKeys: Object.keys(displayConfig.env ?? {}).sort(),
      };
    });

  const allInSync = targets.every((target) => target.inSync);
  input.traceBus?.emit({
    kind: "mcp_sync",
    durationMs: Number((performance.now() - startedAt).toFixed(3)),
    outcome: allInSync ? "in_sync" : "drift",
    detail: `check targets=${targets.length} canonical=${canonicalNames.length} unified=${unifiedServers.length}`,
  });

  return {
    canonicalPath: input.canonicalPath,
    canonicalCount: canonicalNames.length,
    allInSync,
    targets,
    unifiedServers,
  };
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

function writeTomlMcpServers(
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

export function syncMcpTargets(input: {
  canonicalPath: string;
  targets: McpTargetSpec[];
  dryRun?: boolean;
  pruneExtra?: boolean;
  traceBus?: TraceBus | null;
}): McpTargetSyncResult[] {
  const startedAt = performance.now();
  const dryRun = input.dryRun ?? true;
  const pruneExtra = input.pruneExtra ?? false;
  const canonicalLoaded = loadMcpConfigFile(input.canonicalPath);
  const results: McpTargetSyncResult[] = [];

  for (const target of input.targets) {
    const isReadOnly = Boolean(target.readOnly);
    if (isReadOnly) {
      results.push({
        id: target.id,
        filePath: target.filePath,
        applied: false,
        added: [],
        updated: [],
        pruned: [],
        unchanged: [],
      });
      continue;
    }
    const targetLoaded = loadMcpConfigFile(target.filePath);
    const nextServers: Record<string, McpServerConfig> = { ...targetLoaded.servers };
    const added: string[] = [];
    const updated: string[] = [];
    const pruned: string[] = [];
    const unchanged: string[] = [];

    const isTomlTarget = target.filePath.toLowerCase().endsWith(".toml");
    for (const [name, canonicalServer] of Object.entries(canonicalLoaded.servers)) {
      const existing = targetLoaded.servers[name];
      if (!existing) {
        added.push(name);
        nextServers[name] = canonicalServer;
      } else if (diffServerKeys(canonicalServer, existing, isTomlTarget).length > 0) {
        updated.push(name);
        nextServers[name] = canonicalServer;
      } else {
        unchanged.push(name);
      }
    }

    if (pruneExtra) {
      for (const existingName of Object.keys(targetLoaded.servers)) {
        if (!(existingName in canonicalLoaded.servers)) {
          pruned.push(existingName);
          delete nextServers[existingName];
        }
      }
    }

    const hasChanges = added.length > 0 || updated.length > 0 || pruned.length > 0;
    const applied = hasChanges && !dryRun;
    if (applied) {
      if (target.filePath.toLowerCase().endsWith(".toml")) {
        writeTomlMcpServers(
          target.filePath,
          nextServers,
          new Set([...added, ...updated, ...pruned]),
        );
      } else {
        mkdirSync(dirname(target.filePath), { recursive: true });
        const mergedRoot: Record<string, unknown> = {
          ...targetLoaded.root,
          mcpServers: nextServers,
        };
        writeFileSync(target.filePath, `${JSON.stringify(mergedRoot, null, 2)}\n`, "utf8");
      }
    }

    results.push({
      id: target.id,
      filePath: target.filePath,
      applied,
      added,
      updated,
      pruned,
      unchanged,
    });
  }

  input.traceBus?.emit({
    kind: "mcp_sync",
    durationMs: Number((performance.now() - startedAt).toFixed(3)),
    outcome: dryRun ? "dry_run" : "synced",
    detail: `sync targets=${results.length} prune=${pruneExtra}`,
  });

  return results;
}

export interface McpImportResult {
  canonicalPath: string;
  imported: Array<{ serverName: string; sourceId: string }>;
  skippedExisting: string[];
  totalCanonical: number;
}

// Explicit 1-way import into ~/.batten/mcp.json without writing back to external harnesses.
export function importExternalMcpServers(input: {
  canonicalPath: string;
  sources: McpTargetSpec[];
  overwriteExisting?: boolean;
  traceBus?: TraceBus | null;
}): McpImportResult {
  const startedAt = performance.now();
  const canonicalLoaded = loadMcpConfigFile(input.canonicalPath);
  const nextServers: Record<string, McpServerConfig> = { ...canonicalLoaded.servers };
  const imported: Array<{ serverName: string; sourceId: string }> = [];
  const skippedExisting: string[] = [];

  for (const source of input.sources) {
    const loaded = loadMcpConfigFile(source.filePath);
    if (!loaded.exists) {
      continue;
    }
    for (const [serverName, config] of Object.entries(loaded.servers)) {
      if (serverName in nextServers && !input.overwriteExisting) {
        if (!skippedExisting.includes(serverName)) {
          skippedExisting.push(serverName);
        }
        continue;
      }
      nextServers[serverName] = config;
      imported.push({ serverName, sourceId: source.id });
    }
  }

  if (imported.length > 0) {
    mkdirSync(dirname(input.canonicalPath), { recursive: true });
    const nextRoot: Record<string, unknown> = {
      ...canonicalLoaded.root,
      mcpServers: nextServers,
    };
    writeFileSync(input.canonicalPath, `${JSON.stringify(nextRoot, null, 2)}\n`, "utf8");
  }

  input.traceBus?.emit({
    kind: "mcp_sync",
    durationMs: Number((performance.now() - startedAt).toFixed(3)),
    outcome: imported.length > 0 ? "imported" : "unchanged",
    detail: `import_1way sources=${input.sources.length} imported=${imported.length}`,
  });

  return {
    canonicalPath: input.canonicalPath,
    imported,
    skippedExisting,
    totalCanonical: Object.keys(nextServers).length,
  };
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
