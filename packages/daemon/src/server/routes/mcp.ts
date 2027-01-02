import { McpHttpClient, McpStdioClient } from "@batten/adapters";
import {
  checkMcpDrift,
  deleteCanonicalMcpServer,
  importExternalMcpServers,
  loadMcpConfigFile,
  setCanonicalMcpServerEnabled,
  syncMcpTargets,
  upsertCanonicalMcpServer,
} from "@batten/core";
import { saveAppSettings } from "../helpers/settings-store";
import { parseJsonBody, parseOptionalJsonBody } from "../http-utils";
import { GenericRecordBodySchema, McpSyncBodySchema } from "../schemas";
import type { DaemonContext, RouteRequestContext } from "../types";

const lastDriftTraceByCtx = new WeakMap<DaemonContext, Map<string, string>>();

async function probeCanonicalMcpServer(
  canonicalPath: string,
  serverName: string,
): Promise<{
  serverName: string;
  ok: boolean;
  toolCount: number;
  tools: string[];
  error?: string;
}> {
  const loaded = loadMcpConfigFile(canonicalPath);
  const serverConfig = loaded.servers[serverName];
  if (!serverConfig) {
    return {
      serverName,
      ok: false,
      toolCount: 0,
      tools: [],
      error: "Server is not in canonical config yet",
    };
  }
  if (!serverConfig.command && !serverConfig.url) {
    return {
      serverName,
      ok: false,
      toolCount: 0,
      tools: [],
      error: "No command or HTTP URL configured",
    };
  }
  const client = serverConfig.command
    ? new McpStdioClient(
        {
          name: serverName,
          transport: "stdio",
          command: [serverConfig.command, ...(serverConfig.args ?? [])],
          env: serverConfig.env,
          source: "mcp_json",
        },
        8_000,
      )
    : new McpHttpClient(
        {
          name: serverName,
          transport: "http",
          url: serverConfig.url,
          headers: serverConfig.headers,
          source: "mcp_json",
        },
        8_000,
      );
  try {
    await client.connect(8_000);
    const tools = await client.listTools(8_000);
    return {
      serverName,
      ok: true,
      toolCount: tools.length,
      tools: tools.map((tool) => tool.name).slice(0, 20),
    };
  } catch (probeError) {
    return {
      serverName,
      ok: false,
      toolCount: 0,
      tools: [],
      error: probeError instanceof Error ? probeError.message : String(probeError),
    };
  } finally {
    await client.dispose().catch(() => {});
  }
}

export async function handleMcpRoutes(
  ctx: DaemonContext,
  req: RouteRequestContext,
): Promise<Response | undefined> {
  const { config, state, services, ops } = ctx;
  const { request, requestUrl, pathname, reply } = req;

  if (pathname === "/api/mcp/drift" && request.method === "GET") {
    try {
      const startedAt = performance.now();
      const report = checkMcpDrift({
        canonicalPath: config.mcpCanonicalPath,
        targets: config.mcpTargets,
      });
      const signature = `${report.allInSync}:${report.canonicalCount}:${report.targets.length}:${report.unifiedServers.length}`;
      let byPath = lastDriftTraceByCtx.get(ctx);
      if (!byPath) {
        byPath = new Map<string, string>();
        lastDriftTraceByCtx.set(ctx, byPath);
      }
      if (byPath.get(config.mcpCanonicalPath) !== signature) {
        byPath.set(config.mcpCanonicalPath, signature);
        services.traceBus.emit({
          kind: "mcp_sync",
          durationMs: Number((performance.now() - startedAt).toFixed(3)),
          outcome: report.allInSync ? "in_sync" : "drift",
          detail: `check targets=${report.targets.length} canonical=${report.canonicalCount} unified=${report.unifiedServers.length}`,
        });
      }
      return reply({ report });
    } catch (mcpError) {
      return reply(
        { error: mcpError instanceof Error ? mcpError.message : String(mcpError) },
        400,
      );
    }
  }

  if (pathname === "/api/mcp/sync" && request.method === "POST") {
    const bodyResult = await parseJsonBody(request, McpSyncBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    try {
      const results = syncMcpTargets({
        canonicalPath: config.mcpCanonicalPath,
        targets: config.mcpTargets,
        dryRun: bodyResult.data.dryRun ?? true,
        pruneExtra: bodyResult.data.pruneExtra ?? false,
        traceBus: services.traceBus,
      });
      return reply({ results });
    } catch (mcpError) {
      return reply(
        { error: mcpError instanceof Error ? mcpError.message : String(mcpError) },
        400,
      );
    }
  }

  if (pathname === "/api/mcp/import" && request.method === "POST") {
    try {
      const result = importExternalMcpServers({
        canonicalPath: config.mcpCanonicalPath,
        sources: config.mcpTargets,
        overwriteExisting: false,
        traceBus: services.traceBus,
      });
      ops.broadcastMcpUpdated("import");
      return reply({ result });
    } catch (mcpError) {
      return reply(
        { error: mcpError instanceof Error ? mcpError.message : String(mcpError) },
        400,
      );
    }
  }

  if (pathname === "/api/mcp/servers" && request.method === "POST") {
    const bodyResult = await parseJsonBody(request, GenericRecordBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    const body = bodyResult.data;
    if (typeof body["name"] !== "string" || body["name"].trim().length === 0) {
      return reply({ error: "Server name is required" }, 400);
    }
    const serverName = body["name"].trim();
    const rawCommand = typeof body["command"] === "string" ? body["command"].trim() : "";
    const rawUrl = typeof body["url"] === "string" ? body["url"].trim() : "";
    const rawArgs = Array.isArray(body["args"])
      ? body["args"].filter((item): item is string => typeof item === "string" && item.length > 0)
      : [];
    const rawEnv =
      body["env"] && typeof body["env"] === "object" && !Array.isArray(body["env"])
        ? Object.fromEntries(
            Object.entries(body["env"] as Record<string, unknown>).filter(
              (entry): entry is [string, string] => typeof entry[1] === "string",
            ),
          )
        : undefined;
    const rawHeaders =
      body["headers"] && typeof body["headers"] === "object" && !Array.isArray(body["headers"])
        ? Object.fromEntries(
            Object.entries(body["headers"] as Record<string, unknown>).filter(
              (entry): entry is [string, string] => typeof entry[1] === "string",
            ),
          )
        : undefined;
    const enabled = typeof body["enabled"] === "boolean" ? body["enabled"] : true;
    if (!rawCommand && !rawUrl) {
      return reply({ error: "Provide either a command or an HTTP URL" }, 400);
    }
    try {
      const saved = upsertCanonicalMcpServer(config.mcpCanonicalPath, serverName, {
        ...(rawCommand ? { command: rawCommand } : {}),
        ...(rawArgs.length > 0 ? { args: rawArgs } : {}),
        ...(rawUrl ? { url: rawUrl } : {}),
        ...(rawHeaders && Object.keys(rawHeaders).length > 0 ? { headers: rawHeaders } : {}),
        ...(rawEnv && Object.keys(rawEnv).length > 0 ? { env: rawEnv } : {}),
        enabled,
      });
      await services.mcpRuntime.disposeServer(serverName);
      const report = checkMcpDrift({
        canonicalPath: config.mcpCanonicalPath,
        targets: config.mcpTargets,
        traceBus: services.traceBus,
      });
      ops.broadcastMcpUpdated("upsert", serverName);
      return reply({ server: saved, report });
    } catch (mcpError) {
      return reply(
        { error: mcpError instanceof Error ? mcpError.message : String(mcpError) },
        400,
      );
    }
  }

  if (pathname.startsWith("/api/mcp/servers/") && request.method === "PATCH") {
    const serverName = decodeURIComponent(pathname.slice("/api/mcp/servers/".length)).trim();
    if (!serverName) {
      return reply({ error: "Server name is required" }, 400);
    }
    const bodyResult = await parseJsonBody(request, GenericRecordBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    const body = bodyResult.data;
    try {
      const loaded = loadMcpConfigFile(config.mcpCanonicalPath);
      const existing = loaded.servers[serverName];
      const hasConfigFields =
        "command" in body || "args" in body || "url" in body || "headers" in body || "env" in body;
      if (!hasConfigFields && typeof body["enabled"] === "boolean") {
        if (existing) {
          setCanonicalMcpServerEnabled(config.mcpCanonicalPath, serverName, body["enabled"]);
        } else {
          const disabledSet = new Set(state.currentSettings.disabledMcpServers);
          if (body["enabled"]) {
            disabledSet.delete(serverName);
          } else {
            disabledSet.add(serverName);
          }
          const nextSettings = {
            ...state.currentSettings,
            disabledMcpServers: Array.from(disabledSet),
          };
          saveAppSettings(config.settingsPath, nextSettings);
          state.currentSettings = nextSettings;
        }
      } else {
        const nextCommand =
          typeof body["command"] === "string" ? body["command"].trim() : (existing?.command ?? "");
        const nextUrl =
          typeof body["url"] === "string" ? body["url"].trim() : (existing?.url ?? "");
        const nextArgs = Array.isArray(body["args"])
          ? body["args"].filter((item): item is string => typeof item === "string")
          : (existing?.args ?? []);
        const nextEnv =
          body["env"] && typeof body["env"] === "object" && !Array.isArray(body["env"])
            ? Object.fromEntries(
                Object.entries(body["env"] as Record<string, unknown>).filter(
                  (entry): entry is [string, string] => typeof entry[1] === "string",
                ),
              )
            : existing?.env;
        const nextHeaders =
          body["headers"] && typeof body["headers"] === "object" && !Array.isArray(body["headers"])
            ? Object.fromEntries(
                Object.entries(body["headers"] as Record<string, unknown>).filter(
                  (entry): entry is [string, string] => typeof entry[1] === "string",
                ),
              )
            : existing?.headers;
        const nextEnabled =
          typeof body["enabled"] === "boolean" ? body["enabled"] : (existing?.enabled ?? true);
        upsertCanonicalMcpServer(config.mcpCanonicalPath, serverName, {
          ...(nextCommand ? { command: nextCommand } : {}),
          ...(nextArgs.length > 0 ? { args: nextArgs } : {}),
          ...(nextUrl ? { url: nextUrl } : {}),
          ...(nextHeaders && Object.keys(nextHeaders).length > 0 ? { headers: nextHeaders } : {}),
          ...(nextEnv && Object.keys(nextEnv).length > 0 ? { env: nextEnv } : {}),
          enabled: nextEnabled,
        });
      }
      await services.mcpRuntime.disposeServer(serverName);
      const report = checkMcpDrift({
        canonicalPath: config.mcpCanonicalPath,
        targets: config.mcpTargets,
        traceBus: services.traceBus,
      });
      ops.broadcastMcpUpdated("update", serverName);
      return reply({ report });
    } catch (mcpError) {
      return reply(
        { error: mcpError instanceof Error ? mcpError.message : String(mcpError) },
        400,
      );
    }
  }

  if (pathname.startsWith("/api/mcp/servers/") && request.method === "DELETE") {
    const serverName = decodeURIComponent(pathname.slice("/api/mcp/servers/".length)).trim();
    if (!serverName) {
      return reply({ error: "Server name is required" }, 400);
    }
    try {
      const result = deleteCanonicalMcpServer(config.mcpCanonicalPath, serverName);
      await services.mcpRuntime.disposeServer(serverName);
      const report = checkMcpDrift({
        canonicalPath: config.mcpCanonicalPath,
        targets: config.mcpTargets,
        traceBus: services.traceBus,
      });
      ops.broadcastMcpUpdated("delete", serverName);
      return reply({ removed: result.removed, report });
    } catch (mcpError) {
      return reply(
        { error: mcpError instanceof Error ? mcpError.message : String(mcpError) },
        400,
      );
    }
  }

  if (pathname === "/api/mcp/reload" && request.method === "POST") {
    const bodyResult = await parseOptionalJsonBody(request, GenericRecordBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    const body = bodyResult.data;
    const targetServer =
      body && typeof body["serverName"] === "string" && body["serverName"].trim().length > 0
        ? body["serverName"].trim()
        : undefined;
    const shouldProbe = Boolean(body && body["probe"] === true);
    try {
      if (targetServer) {
        await services.mcpRuntime.disposeServer(targetServer);
      } else {
        await services.mcpRuntime.resetAll();
      }
      const probe =
        shouldProbe && targetServer
          ? await probeCanonicalMcpServer(config.mcpCanonicalPath, targetServer)
          : null;
      const report = checkMcpDrift({
        canonicalPath: config.mcpCanonicalPath,
        targets: config.mcpTargets,
        traceBus: services.traceBus,
      });
      ops.broadcastMcpUpdated("reload", targetServer);
      return reply({ ok: true, report, probe });
    } catch (mcpError) {
      return reply(
        { error: mcpError instanceof Error ? mcpError.message : String(mcpError) },
        400,
      );
    }
  }

  if (pathname === "/api/mcp/ui-resource" && request.method === "GET") {
    const serverName = requestUrl.searchParams.get("server")?.trim() ?? "";
    const resourceUri = requestUrl.searchParams.get("uri")?.trim() ?? "";
    if (!serverName || !resourceUri || !resourceUri.startsWith("ui://")) {
      return reply(
        { error: "Expected non-empty 'server' and 'ui://' 'uri' query parameters." },
        400,
      );
    }
    const spec = ops.listEnabledCanonicalMcpSpecs().find((entry) => entry.name === serverName);
    if (!spec) {
      return reply({ error: "mcp_server_not_found" }, 404);
    }
    try {
      const resource = await services.mcpRuntime.readResource(spec, resourceUri);
      return reply(resource);
    } catch (resourceError) {
      return reply(
        { error: resourceError instanceof Error ? resourceError.message : String(resourceError) },
        400,
      );
    }
  }

  return undefined;
}
