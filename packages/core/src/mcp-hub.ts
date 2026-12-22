import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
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
  filePath: string;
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
  filePath: string;
  exists: boolean;
  inSync: boolean;
  servers: McpServerDriftEntry[];
}

export interface McpDriftReport {
  canonicalPath: string;
  canonicalCount: number;
  allInSync: boolean;
  targets: McpTargetDriftReport[];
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

export function loadMcpConfigFile(filePath: string): {
  exists: boolean;
  root: Record<string, unknown>;
  servers: Record<string, McpServerConfig>;
} {
  if (!existsSync(filePath)) {
    return { exists: false, root: {}, servers: {} };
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

function diffServerKeys(canonical: McpServerConfig, target: McpServerConfig): string[] {
  const keys = new Set<string>([...Object.keys(canonical), ...Object.keys(target)]);
  const changed: string[] = [];
  for (const key of Array.from(keys).sort()) {
    if (stableJson(canonical[key]) !== stableJson(target[key])) {
      changed.push(key);
    }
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

  for (const target of input.targets) {
    const targetLoaded = loadMcpConfigFile(target.filePath);
    const allNames = Array.from(
      new Set([...canonicalNames, ...Object.keys(targetLoaded.servers)]),
    ).sort();
    const servers: McpServerDriftEntry[] = [];

    for (const serverName of allNames) {
      const canonicalServer = canonicalLoaded.servers[serverName];
      const targetServer = targetLoaded.servers[serverName];
      if (canonicalServer && !targetServer) {
        servers.push({ serverName, status: "missing_in_target", changedKeys: ["*"] });
      } else if (!canonicalServer && targetServer) {
        servers.push({ serverName, status: "extra_in_target", changedKeys: ["*"] });
      } else if (canonicalServer && targetServer) {
        const changedKeys = diffServerKeys(canonicalServer, targetServer);
        servers.push({
          serverName,
          status: changedKeys.length === 0 ? "in_sync" : "config_mismatch",
          changedKeys,
        });
      }
    }

    targets.push({
      id: target.id,
      filePath: target.filePath,
      exists: targetLoaded.exists,
      inSync: servers.every((entry) => entry.status === "in_sync"),
      servers,
    });
  }

  const allInSync = targets.every((target) => target.inSync);
  input.traceBus?.emit({
    kind: "mcp_sync",
    durationMs: Number((performance.now() - startedAt).toFixed(3)),
    outcome: allInSync ? "in_sync" : "drift",
    detail: `check targets=${targets.length} canonical=${canonicalNames.length}`,
  });

  return {
    canonicalPath: input.canonicalPath,
    canonicalCount: canonicalNames.length,
    allInSync,
    targets,
  };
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
    const targetLoaded = loadMcpConfigFile(target.filePath);
    const nextServers: Record<string, McpServerConfig> = { ...targetLoaded.servers };
    const added: string[] = [];
    const updated: string[] = [];
    const pruned: string[] = [];
    const unchanged: string[] = [];

    for (const [name, canonicalServer] of Object.entries(canonicalLoaded.servers)) {
      const existing = targetLoaded.servers[name];
      if (!existing) {
        added.push(name);
        nextServers[name] = canonicalServer;
      } else if (diffServerKeys(canonicalServer, existing).length > 0) {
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
      mkdirSync(dirname(target.filePath), { recursive: true });
      const mergedRoot: Record<string, unknown> = {
        ...targetLoaded.root,
        mcpServers: nextServers,
      };
      writeFileSync(target.filePath, `${JSON.stringify(mergedRoot, null, 2)}\n`, "utf8");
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
