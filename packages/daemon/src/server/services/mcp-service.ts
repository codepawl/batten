import { existsSync, mkdirSync, readdirSync, watch } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { McpServerLaunchSpec } from "@batten/adapters";
import { inspectProjectHooks, loadMcpConfigFile } from "@batten/core";
import type { DaemonContext, McpToolCatalogEntry } from "../types";

export function createMcpService(ctx: DaemonContext) {
  const hasAnyExtensionFiles = (workingDirectory?: string): boolean => {
    const { config } = ctx;
    const folders: string[] = [join(config.dataDirectory, "extensions")];
    if (workingDirectory) {
      const resolvedCwd = resolve(workingDirectory);
      if (inspectProjectHooks(resolvedCwd, { dataDirectory: config.dataDirectory }).projectTrusted) {
        folders.push(join(resolvedCwd, ".batten", "extensions"));
      }
    }
    for (const folderPath of folders) {
      if (!existsSync(folderPath)) {
        continue;
      }
      try {
        const entries = readdirSync(folderPath, { withFileTypes: true });
        if (
          entries.some(
            (entry) =>
              entry.isFile() &&
              /\.(ts|mts|js|mjs)$/i.test(entry.name) &&
              !entry.name.endsWith(".d.ts"),
          )
        ) {
          return true;
        }
      } catch {
        // Ignore unreadable extension directory.
      }
    }
    return false;
  };

  const broadcastMcpUpdated = (reason: string, serverName?: string): void => {
    ctx.state.mcpToolCatalogCache = null;
    ctx.ops.broadcast({
      type: "mcp_updated",
      reason,
      serverName: serverName ?? null,
    });
  };

  const listEnabledCanonicalMcpSpecs = (): McpServerLaunchSpec[] => {
    const { config, state } = ctx;
    const disabledSet = new Set(state.currentSettings.disabledMcpServers);
    let loadedServers: Record<
      string,
      {
        command?: string;
        args?: string[];
        url?: string;
        headers?: Record<string, string>;
        env?: Record<string, string>;
        enabled?: boolean;
      }
    > = {};
    try {
      loadedServers = loadMcpConfigFile(config.mcpCanonicalPath).servers;
    } catch {
      return [];
    }
    const specs: McpServerLaunchSpec[] = [];
    for (const [serverName, entry] of Object.entries(loadedServers)) {
      if (entry.enabled === false || disabledSet.has(serverName)) {
        continue;
      }
      if (entry.command) {
        specs.push({
          name: serverName,
          transport: "stdio",
          command: [entry.command, ...(entry.args ?? [])],
          env: entry.env,
          source: "mcp_json",
        });
      } else if (entry.url) {
        specs.push({
          name: serverName,
          transport: "http",
          url: entry.url,
          headers: entry.headers,
          source: "mcp_json",
        });
      }
    }
    return specs;
  };

  const loadMcpToolCatalog = async (): Promise<McpToolCatalogEntry[]> => {
    const { state, services } = ctx;
    if (state.mcpToolCatalogCache) {
      return state.mcpToolCatalogCache;
    }
    const specs = listEnabledCanonicalMcpSpecs();
    if (specs.length === 0) {
      state.mcpToolCatalogCache = [];
      return [];
    }
    const catalog: McpToolCatalogEntry[] = [];
    await Promise.all(
      specs.map(async (spec) => {
        try {
          const tools = await Promise.race([
            services.mcpRuntime.listTools(spec),
            new Promise<never>((_resolve, reject) =>
              setTimeout(() => reject(new Error("MCP tool listing timed out")), 5_000),
            ),
          ]);
          for (const tool of tools) {
            catalog.push({
              serverName: spec.name,
              toolName: tool.name,
              description: tool.description ?? "",
              inputSchema: tool.inputSchema,
            });
          }
        } catch {
          // Skip unavailable MCP servers without blocking turns.
        }
      }),
    );
    state.mcpToolCatalogCache = catalog;
    return catalog;
  };

  const startMcpWatcher = (): void => {
    const { config, state, services } = ctx;
    const mcpDir = dirname(config.mcpCanonicalPath);
    const mcpFileName = basename(config.mcpCanonicalPath).toLowerCase();
    try {
      mkdirSync(mcpDir, { recursive: true });
      state.mcpConfigWatcher = watch(mcpDir, (_eventType, changedName) => {
        if (changedName && changedName.toString().toLowerCase() !== mcpFileName) {
          return;
        }
        if (state.mcpWatchDebounceTimer) {
          clearTimeout(state.mcpWatchDebounceTimer);
        }
        state.mcpWatchDebounceTimer = setTimeout(() => {
          state.mcpWatchDebounceTimer = null;
          void services.mcpRuntime.resetAll().finally(() => {
            broadcastMcpUpdated("file_watch");
          });
        }, 300);
      });
      (
        state.mcpConfigWatcher as unknown as {
          on?: (event: string, listener: () => void) => void;
        }
      ).on?.("error", () => {
        // Ignore transient watcher errors on Windows/macOS filesystems.
      });
    } catch {
      state.mcpConfigWatcher = null;
    }
  };

  return {
    hasAnyExtensionFiles,
    broadcastMcpUpdated,
    listEnabledCanonicalMcpSpecs,
    loadMcpToolCatalog,
    startMcpWatcher,
  };
}
