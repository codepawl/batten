import type {
  McpServerLaunchSpec,
  McpToolCallResult,
  McpToolDescriptor,
  McpUiResourceCspMeta,
  McpUiResourceResult,
} from "./mcp-runtime";

const MCP_PROTOCOL_VERSION = "2024-11-05";
const ALLOWED_UI_RESOURCE_BASE_MIMES = new Set([
  "text/html",
  "text/html+mcp",
  "image/svg+xml",
]);

function normalizeMimeBase(rawMime: string): string {
  return rawMime.split(";")[0]?.trim().toLowerCase() ?? "";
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

function parseSseJsonRpcResponse(
  rawBody: string,
  expectedId: number,
): Record<string, unknown> | null {
  const events = rawBody.split(/\r?\n\r?\n/);
  let fallback: Record<string, unknown> | null = null;
  for (const chunk of events) {
    const dataLines: string[] = [];
    for (const line of chunk.split(/\r?\n/)) {
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) {
      continue;
    }
    const payloadText = dataLines.join("\n").trim();
    if (!payloadText || payloadText === "[DONE]") {
      continue;
    }
    const parsed = parseJsonObjectSafe(payloadText);
    if (!parsed) {
      continue;
    }
    if (parsed["id"] === expectedId) {
      return parsed;
    }
    if (!fallback && ("result" in parsed || "error" in parsed)) {
      fallback = parsed;
    }
  }
  return fallback;
}

export class McpHttpClient {
  private readonly url: string;
  private readonly baseHeaders: Record<string, string>;
  private readonly defaultTimeoutMs: number;
  private sessionId: string | null = null;
  private nextId = 1;
  private disposed = false;

  constructor(spec: McpServerLaunchSpec, defaultTimeoutMs = 30_000) {
    if (!spec.url) {
      throw new Error(`MCP HTTP server '${spec.name}' is missing url.`);
    }
    const parsed = new URL(spec.url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(`Unsupported MCP URL protocol '${parsed.protocol}' for '${spec.name}'.`);
    }
    this.url = parsed.toString();
    this.baseHeaders = { ...(spec.headers ?? {}) };
    this.defaultTimeoutMs = defaultTimeoutMs;
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      ...this.baseHeaders,
    };
    if (this.sessionId) {
      headers["mcp-session-id"] = this.sessionId;
    }
    return headers;
  }

  private async postJsonRpc(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
    isNotification = false,
  ): Promise<unknown> {
    if (this.disposed) {
      throw new Error("MCP HTTP client is disposed.");
    }
    const id = isNotification ? undefined : this.nextId++;
    const body = isNotification
      ? { jsonrpc: "2.0", method, params }
      : { jsonrpc: "2.0", id, method, params };
    const response = await fetch(this.url, {
      method: "POST",
      headers: this.buildHeaders(),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });

    const returnedSessionId = response.headers.get("mcp-session-id");
    if (returnedSessionId && returnedSessionId.trim().length > 0) {
      this.sessionId = returnedSessionId.trim();
    }

    if (isNotification) {
      return undefined;
    }

    const rawText = await response.text();
    if (!response.ok) {
      const parsedError = parseJsonObjectSafe(rawText);
      const errObj =
        parsedError?.["error"] && typeof parsedError["error"] === "object"
          ? (parsedError["error"] as Record<string, unknown>)
          : null;
      const errMessage =
        (typeof errObj?.["message"] === "string" && errObj["message"]) ||
        (typeof parsedError?.["error"] === "string" && parsedError["error"]) ||
        rawText.trim().slice(0, 200) ||
        `HTTP ${response.status} ${response.statusText}`;
      throw new Error(`MCP HTTP ${response.status}: ${errMessage}`);
    }

    const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
    const message = contentType.includes("text/event-stream")
      ? parseSseJsonRpcResponse(rawText, id!)
      : parseJsonObjectSafe(rawText);

    if (!message) {
      throw new Error(`MCP HTTP endpoint returned unparseable JSON-RPC payload for ${method}.`);
    }
    if (message["error"] && typeof message["error"] === "object") {
      const rpcErr = message["error"] as Record<string, unknown>;
      const msg =
        typeof rpcErr["message"] === "string"
          ? rpcErr["message"]
          : `MCP JSON-RPC error on ${method}`;
      throw new Error(msg);
    }
    return message["result"];
  }

  async connect(timeoutMs = this.defaultTimeoutMs): Promise<void> {
    await this.postJsonRpc(
      "initialize",
      {
        protocolVersion: MCP_PROTOCOL_VERSION,
        clientInfo: { name: "batten", version: "0.1.0" },
        capabilities: {},
      },
      timeoutMs,
    );
    await this.postJsonRpc("notifications/initialized", {}, Math.min(timeoutMs, 5_000), true).catch(
      () => {},
    );
  }

  async listTools(timeoutMs = this.defaultTimeoutMs): Promise<McpToolDescriptor[]> {
    const rawResult = (await this.postJsonRpc("tools/list", {}, timeoutMs)) as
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
    timeoutMs = this.defaultTimeoutMs,
  ): Promise<McpToolCallResult<T>> {
    const rawResult = await this.postJsonRpc(
      "tools/call",
      { name: toolName, arguments: argumentsPayload },
      timeoutMs,
    );
    const extracted = extractToolPayload<T>(rawResult);
    if (extracted.isError) {
      throw new Error(extracted.errorText || `MCP tool failed: ${toolName}`);
    }
    return { raw: rawResult, data: extracted.data, isError: false };
  }

  async readResource(uri: string, timeoutMs = 15_000): Promise<McpUiResourceResult> {
    if (!uri.startsWith("ui://")) {
      throw new Error(`Invalid MCP UI resource URI '${uri}': expected 'ui://' scheme.`);
    }
    const rawResult = await this.postJsonRpc("resources/read", { uri }, timeoutMs);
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
    if (this.sessionId) {
      const headers = this.buildHeaders();
      this.sessionId = null;
      await fetch(this.url, {
        method: "DELETE",
        headers,
        signal: AbortSignal.timeout(2_000),
      }).catch(() => {});
    }
  }
}
