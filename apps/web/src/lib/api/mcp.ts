import type { McpDriftResponse, McpProbeResult } from "../types";
import { requestJson } from "./client";

export function fetchMcpDrift(): Promise<McpDriftResponse> {
  return requestJson<McpDriftResponse>("/api/mcp/drift");
}

export interface WebSearchStatusResponse {
  provider: string;
  searxngUrl: string | null;
  resolvedProvider: string;
  configuredKeys: Record<"TAVILY_API_KEY" | "EXA_API_KEY" | "PERPLEXITY_API_KEY" | "BRAVE_API_KEY", boolean>;
  desktopBridgeConnected?: boolean;
}

export function fetchWebSearchStatus(): Promise<WebSearchStatusResponse> {
  return requestJson<WebSearchStatusResponse>("/api/web-search/status");
}

export function syncMcp(dryRun: boolean, pruneExtra = false): Promise<{ results: unknown[] }> {
  return requestJson("/api/mcp/sync", {
    method: "POST",
    body: JSON.stringify({ dryRun, pruneExtra }),
  });
}

export function upsertMcpServer(input: {
  name: string;
  command?: string;
  args?: string[];
  url?: string;
  headers?: Record<string, string>;
  env?: Record<string, string>;
  enabled?: boolean;
}): Promise<{ report: McpDriftResponse["report"] }> {
  return requestJson("/api/mcp/servers", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function patchMcpServer(
  serverName: string,
  patch: {
    command?: string;
    args?: string[];
    url?: string;
    headers?: Record<string, string>;
    env?: Record<string, string>;
    enabled?: boolean;
  },
): Promise<{ report: McpDriftResponse["report"] }> {
  return requestJson(`/api/mcp/servers/${encodeURIComponent(serverName)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export function deleteMcpServer(
  serverName: string,
): Promise<{ removed: boolean; report: McpDriftResponse["report"] }> {
  return requestJson(`/api/mcp/servers/${encodeURIComponent(serverName)}`, {
    method: "DELETE",
  });
}

export interface McpUiResourceResponse {
  uri: string;
  mimeType: string;
  html: string;
  cspMeta?: {
    connectDomains?: string[];
    resourceDomains?: string[];
  };
}

export function fetchMcpUiResource(
  serverName: string,
  resourceUri: string,
): Promise<McpUiResourceResponse> {
  const params = new URLSearchParams({
    server: serverName,
    uri: resourceUri,
  });
  return requestJson<McpUiResourceResponse>(`/api/mcp/ui-resource?${params.toString()}`);
}

export function reloadMcpServers(input?: {
  serverName?: string;
  probe?: boolean;
}): Promise<{ ok: boolean; report: McpDriftResponse["report"]; probe: McpProbeResult | null }> {
  return requestJson("/api/mcp/reload", {
    method: "POST",
    body: JSON.stringify(input ?? {}),
  });
}

export function importExternalMcp(): Promise<{
  ok: boolean;
  imported?: number;
  skipped?: number;
  sources?: string[];
}> {
  return requestJson("/api/mcp/import", {
    method: "POST",
    body: JSON.stringify({}),
  });
}
