import { JsonRpcStdioClient } from "./json-rpc-stdio";
import { McpHttpClient } from "./mcp-http-client";

export { McpHttpClient };

export interface McpToolDescriptor {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface McpServerLaunchSpec {
  name: string;
  transport?: "stdio" | "http";
  command?: string[];
  cwd?: string;
  env?: Record<string, string | undefined>;
  url?: string;
  headers?: Record<string, string>;
  source: "mcp_json" | "env_override" | "auto_detected";
}

export interface McpToolCallResult<T = Record<string, unknown>> {
  raw: unknown;
  data: T;
  isError: boolean;
}

export interface McpUiResourceCspMeta {
  connectDomains?: string[];
  resourceDomains?: string[];
}

export interface McpUiResourceResult {
  uri: string;
  mimeType: string;
  html: string;
  cspMeta?: McpUiResourceCspMeta;
}

export interface McpServerRuntimeState {
  running: boolean;
  tools: McpToolDescriptor[];
  lastUsedAt: number | null;
}

const DEFAULT_IDLE_TIMEOUT_MS = 10 * 60_000;
const MCP_PROTOCOL_VERSION = "2024-11-05";
const ALLOWED_UI_RESOURCE_BASE_MIMES = new Set([
  "text/html",
  "text/html+mcp",
  "image/svg+xml",
]);

function normalizeMimeBase(rawMime: string): string {
  return rawMime.split(";")[0]?.trim().toLowerCase() ?? "";
}

function extractUiCspMeta(
  firstContent: Record<string, unknown>,
  rawEnvelope: Record<string, unknown>,
): McpUiResourceCspMeta | undefined {
  const contentMeta =
    firstContent["_meta"] && typeof firstContent["_meta"] === "object"
      ? (firstContent["_meta"] as Record<string, unknown>)
      : undefined;
  const envelopeMeta =
    rawEnvelope["_meta"] && typeof rawEnvelope["_meta"] === "object"
      ? (rawEnvelope["_meta"] as Record<string, unknown>)
      : undefined;
  const uiMeta =
    (contentMeta?.["ui"] && typeof contentMeta["ui"] === "object"
      ? (contentMeta["ui"] as Record<string, unknown>)
      : undefined) ??
    (envelopeMeta?.["ui"] && typeof envelopeMeta["ui"] === "object"
      ? (envelopeMeta["ui"] as Record<string, unknown>)
      : undefined);
  const rawCsp =
    uiMeta?.["csp"] && typeof uiMeta["csp"] === "object"
      ? (uiMeta["csp"] as Record<string, unknown>)
      : undefined;
  if (!rawCsp) {
    return undefined;
  }
  const connectDomains = Array.isArray(rawCsp["connectDomains"])
    ? rawCsp["connectDomains"].filter((entry): entry is string => typeof entry === "string")
    : undefined;
  const resourceDomains = Array.isArray(rawCsp["resourceDomains"])
    ? rawCsp["resourceDomains"].filter((entry): entry is string => typeof entry === "string")
    : undefined;
  if (connectDomains === undefined && resourceDomains === undefined) {
    return undefined;
  }
  return {
    ...(connectDomains !== undefined ? { connectDomains } : {}),
    ...(resourceDomains !== undefined ? { resourceDomains } : {}),
  };
}

function parseJsonObjectSafe(rawText: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(rawText) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function extractToolPayload<T>(rawResult: unknown): { data: T; isError: boolean; errorText: string } {
  const envelope =
    rawResult && typeof rawResult === "object" && !Array.isArray(rawResult)
      ? (rawResult as Record<string, unknown>)
      : {};
  const isError = envelope["isError"] === true;

  const contentItems = Array.isArray(envelope["content"])
    ? (envelope["content"] as Array<Record<string, unknown>>)
    : [];
  const textBlocks: string[] = [];
  for (const item of contentItems) {
    if (item && item["type"] === "text" && typeof item["text"] === "string") {
      textBlocks.push(item["text"]);
    }
  }
  const joinedText = textBlocks.join("\n").trim();

  const structured = envelope["structuredContent"];
  if (structured && typeof structured === "object" && !Array.isArray(structured)) {
    return {
      data: structured as T,
      isError,
      errorText: joinedText || "MCP tool returned an error",
    };
  }

  for (const block of textBlocks) {
    const parsed = parseJsonObjectSafe(block);
    if (parsed) {
      return {
        data: parsed as T,
        isError,
        errorText: typeof parsed["error"] === "string" ? parsed["error"] : joinedText,
      };
    }
  }

  return {
    data: { text: joinedText } as T,
    isError,
    errorText: joinedText || "MCP tool returned an error",
  };
}

export class McpStdioClient {
  private readonly rpcClient: JsonRpcStdioClient;
  private disposed = false;

  constructor(spec: McpServerLaunchSpec, defaultTimeoutMs = 30_000) {
    if (!spec.command || spec.command.length === 0) {
      throw new Error(`MCP stdio server '${spec.name}' is missing command.`);
    }
    this.rpcClient = new JsonRpcStdioClient({
      command: spec.command,
      cwd: spec.cwd,
      env: spec.env,
      includeJsonRpcHeader: true,
      defaultTimeoutMs,
    });
  }

  async connect(timeoutMs = 20_000): Promise<void> {
    await this.rpcClient.request(
      "initialize",
      {
        protocolVersion: MCP_PROTOCOL_VERSION,
        clientInfo: { name: "batten", version: "0.1.0" },
        capabilities: {},
      },
      timeoutMs,
    );
    await this.rpcClient.notify("notifications/initialized", {});
  }

  async listTools(timeoutMs = 15_000): Promise<McpToolDescriptor[]> {
    const rawResult = (await this.rpcClient.request("tools/list", {}, timeoutMs)) as
      | { tools?: Array<Record<string, unknown>> }
      | null;
    const rawTools = Array.isArray(rawResult?.tools) ? rawResult.tools : [];
    const descriptors: McpToolDescriptor[] = [];
    for (const tool of rawTools) {
      if (tool && typeof tool["name"] === "string" && tool["name"].length > 0) {
        descriptors.push({
          name: tool["name"],
          description: typeof tool["description"] === "string" ? tool["description"] : undefined,
          inputSchema:
            tool["inputSchema"] && typeof tool["inputSchema"] === "object"
              ? (tool["inputSchema"] as Record<string, unknown>)
              : undefined,
        });
      }
    }
    return descriptors;
  }

  async callTool<T = Record<string, unknown>>(
    toolName: string,
    argumentsPayload: Record<string, unknown>,
    timeoutMs = 30_000,
  ): Promise<McpToolCallResult<T>> {
    const rawResult = await this.rpcClient.request(
      "tools/call",
      {
        name: toolName,
        arguments: argumentsPayload,
      },
      timeoutMs,
    );
    const extracted = extractToolPayload<T>(rawResult);
    if (extracted.isError) {
      throw new Error(extracted.errorText || `MCP tool failed: ${toolName}`);
    }
    return {
      raw: rawResult,
      data: extracted.data,
      isError: false,
    };
  }

  async readResource(uri: string, timeoutMs = 15_000): Promise<McpUiResourceResult> {
    if (!uri.startsWith("ui://")) {
      throw new Error(`Invalid MCP UI resource URI '${uri}': expected 'ui://' scheme.`);
    }
    const rawResult = await this.rpcClient.request(
      "resources/read",
      { uri },
      timeoutMs,
    );
    const envelope =
      rawResult && typeof rawResult === "object" && !Array.isArray(rawResult)
        ? (rawResult as Record<string, unknown>)
        : {};
    const contents = Array.isArray(envelope["contents"])
      ? (envelope["contents"] as Array<Record<string, unknown>>)
      : [];
    const firstContent = contents[0];
    if (!firstContent || typeof firstContent !== "object") {
      throw new Error(`MCP resource '${uri}' returned no contents.`);
    }
    const rawMime =
      typeof firstContent["mimeType"] === "string" && firstContent["mimeType"].trim().length > 0
        ? firstContent["mimeType"].trim()
        : "text/html";
    const baseMime = normalizeMimeBase(rawMime);
    if (!ALLOWED_UI_RESOURCE_BASE_MIMES.has(baseMime)) {
      throw new Error(`Unsupported MCP UI resource MIME type '${rawMime}' for '${uri}'.`);
    }
    let html: string | null = null;
    if (typeof firstContent["text"] === "string") {
      html = firstContent["text"];
    } else if (typeof firstContent["blob"] === "string") {
      html = Buffer.from(firstContent["blob"], "base64").toString("utf8");
    }
    if (html === null) {
      throw new Error(`MCP resource '${uri}' did not include text or blob content.`);
    }
    const cspMeta = extractUiCspMeta(firstContent, envelope);
    return {
      uri: typeof firstContent["uri"] === "string" ? firstContent["uri"] : uri,
      mimeType: rawMime,
      html,
      ...(cspMeta ? { cspMeta } : {}),
    };
  }

  async dispose(): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    await this.rpcClient.dispose();
  }
}

interface McpClientLike {
  connect(timeoutMs?: number): Promise<void>;
  listTools(timeoutMs?: number): Promise<McpToolDescriptor[]>;
  callTool<T = Record<string, unknown>>(
    toolName: string,
    argumentsPayload: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<McpToolCallResult<T>>;
  readResource(uri: string, timeoutMs?: number): Promise<McpUiResourceResult>;
  dispose(): Promise<void>;
}

function isHttpLaunchSpec(spec: McpServerLaunchSpec): boolean {
  return spec.transport === "http" || (Boolean(spec.url) && (!spec.command || spec.command.length === 0));
}

function isSameLaunchSpec(left: McpServerLaunchSpec, right: McpServerLaunchSpec): boolean {
  const leftHttp = isHttpLaunchSpec(left);
  const rightHttp = isHttpLaunchSpec(right);
  if (leftHttp !== rightHttp) {
    return false;
  }
  if (leftHttp) {
    if ((left.url ?? "") !== (right.url ?? "")) {
      return false;
    }
    const leftHeaders = Object.entries(left.headers ?? {}).sort(([a], [b]) => a.localeCompare(b));
    const rightHeaders = Object.entries(right.headers ?? {}).sort(([a], [b]) => a.localeCompare(b));
    return JSON.stringify(leftHeaders) === JSON.stringify(rightHeaders);
  }
  const leftCmd = left.command ?? [];
  const rightCmd = right.command ?? [];
  return (
    leftCmd.length === rightCmd.length &&
    leftCmd.every((part, position) => part === rightCmd[position])
  );
}

interface ManagedMcpEntry {
  spec: McpServerLaunchSpec;
  client: McpClientLike;
  tools: McpToolDescriptor[];
  lastUsedAt: number;
}

export class McpRuntimeManager {
  readonly idleTimeoutMs: number;
  private readonly entries = new Map<string, ManagedMcpEntry>();
  private readonly pendingLaunches = new Map<string, Promise<ManagedMcpEntry>>();
  private readonly sweepTimer: ReturnType<typeof setInterval>;

  constructor(options?: { idleTimeoutMs?: number }) {
    this.idleTimeoutMs = Math.max(50, options?.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS);
    const sweepInterval = Math.max(50, Math.min(30_000, Math.floor(this.idleTimeoutMs / 2)));
    this.sweepTimer = setInterval(() => {
      void this.sweepIdleServers();
    }, sweepInterval);
    this.sweepTimer.unref?.();
  }

  getServerRuntimeState(serverName: string): McpServerRuntimeState {
    const active = this.entries.get(serverName);
    if (!active) {
      return { running: false, tools: [], lastUsedAt: null };
    }
    return {
      running: true,
      tools: active.tools,
      lastUsedAt: active.lastUsedAt,
    };
  }

  private async ensureClient(spec: McpServerLaunchSpec): Promise<ManagedMcpEntry> {
    const existing = this.entries.get(spec.name);
    if (existing) {
      if (isSameLaunchSpec(existing.spec, spec)) {
        existing.lastUsedAt = Date.now();
        return existing;
      }
      this.entries.delete(spec.name);
      await existing.client.dispose().catch(() => {});
    }

    const pending = this.pendingLaunches.get(spec.name);
    if (pending) {
      return pending;
    }

    const launchPromise = (async () => {
      const client: McpClientLike = isHttpLaunchSpec(spec)
        ? new McpHttpClient(spec)
        : new McpStdioClient(spec);
      try {
        await client.connect();
        const tools = await client.listTools();
        const entry: ManagedMcpEntry = {
          spec,
          client,
          tools,
          lastUsedAt: Date.now(),
        };
        this.entries.set(spec.name, entry);
        return entry;
      } catch (launchError) {
        await client.dispose().catch(() => {});
        throw launchError;
      } finally {
        this.pendingLaunches.delete(spec.name);
      }
    })();

    this.pendingLaunches.set(spec.name, launchPromise);
    return launchPromise;
  }

  async listTools(spec: McpServerLaunchSpec): Promise<McpToolDescriptor[]> {
    const entry = await this.ensureClient(spec);
    entry.lastUsedAt = Date.now();
    return entry.tools;
  }

  async callTool<T = Record<string, unknown>>(
    spec: McpServerLaunchSpec,
    toolName: string,
    argumentsPayload: Record<string, unknown>,
    timeoutMs = 30_000,
  ): Promise<McpToolCallResult<T>> {
    const entry = await this.ensureClient(spec);
    entry.lastUsedAt = Date.now();
    try {
      const result = await entry.client.callTool<T>(toolName, argumentsPayload, timeoutMs);
      entry.lastUsedAt = Date.now();
      return result;
    } catch (callError) {
      const message = callError instanceof Error ? callError.message : String(callError);
      const isTransportFailure =
        /closed|exited|disposed|EPIPE|broken pipe|timed out/i.test(message);
      if (isTransportFailure && this.entries.get(spec.name) === entry) {
        this.entries.delete(spec.name);
        await entry.client.dispose().catch(() => {});
      }
      throw callError;
    }
  }

  async readResource(
    spec: McpServerLaunchSpec,
    uri: string,
    timeoutMs = 15_000,
  ): Promise<McpUiResourceResult> {
    const entry = await this.ensureClient(spec);
    entry.lastUsedAt = Date.now();
    try {
      const resource = await entry.client.readResource(uri, timeoutMs);
      entry.lastUsedAt = Date.now();
      return resource;
    } catch (readError) {
      const message = readError instanceof Error ? readError.message : String(readError);
      const isTransportFailure =
        /closed|exited|disposed|EPIPE|broken pipe|timed out/i.test(message);
      if (isTransportFailure && this.entries.get(spec.name) === entry) {
        this.entries.delete(spec.name);
        await entry.client.dispose().catch(() => {});
      }
      throw readError;
    }
  }

  private async sweepIdleServers(): Promise<void> {
    const now = Date.now();
    const expired: ManagedMcpEntry[] = [];
    for (const [serverName, entry] of this.entries.entries()) {
      if (now - entry.lastUsedAt >= this.idleTimeoutMs) {
        this.entries.delete(serverName);
        expired.push(entry);
      }
    }
    await Promise.all(expired.map((entry) => entry.client.dispose().catch(() => {})));
  }

  async disposeServer(serverName: string): Promise<void> {
    const active = this.entries.get(serverName);
    this.entries.delete(serverName);
    this.pendingLaunches.delete(serverName);
    if (active) {
      await active.client.dispose().catch(() => {});
    }
  }

  async resetAll(): Promise<void> {
    const activeEntries = Array.from(this.entries.values());
    this.entries.clear();
    this.pendingLaunches.clear();
    await Promise.all(activeEntries.map((entry) => entry.client.dispose().catch(() => {})));
  }

  async shutdownAll(): Promise<void> {
    clearInterval(this.sweepTimer);
    await this.resetAll();
  }
}
