import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { JsonRpcStdioClient } from "./json-rpc-stdio";

export interface McpToolDescriptor {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface McpServerLaunchSpec {
  name: string;
  command: string[];
  cwd?: string;
  env?: Record<string, string | undefined>;
  source: "mcp_json" | "env_override" | "auto_detected";
}

export interface McpToolCallResult<T = Record<string, unknown>> {
  raw: unknown;
  data: T;
  isError: boolean;
}

export interface McpServerRuntimeState {
  running: boolean;
  tools: McpToolDescriptor[];
  lastUsedAt: number | null;
}

const DEFAULT_IDLE_TIMEOUT_MS = 10 * 60_000;
const MCP_PROTOCOL_VERSION = "2024-11-05";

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

function parseCommandOverride(rawValue: string): string[] | null {
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed) && parsed.length > 0 && parsed.every((item) => typeof item === "string" && item.trim().length > 0)) {
        return parsed.map((item) => item.trim());
      }
    } catch {
      return null;
    }
  }
  const parts = trimmed.split(/\s+/).filter((segment) => segment.length > 0);
  return parts.length > 0 ? parts : null;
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

  async dispose(): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    await this.rpcClient.dispose();
  }
}

export function resolvePlanishLaunchSpec(options: {
  mcpCanonicalPath?: string;
  disabledServers?: string[];
  homeDirectory?: string;
  explicitSpec?: McpServerLaunchSpec | null;
}): McpServerLaunchSpec | null {
  if (options.explicitSpec !== undefined) {
    return options.explicitSpec;
  }

  const disabledSet = new Set(
    (options.disabledServers ?? []).map((entry) => entry.trim().toLowerCase()),
  );

  const envOverride = process.env["BATTEN_PLANISH_COMMAND"];
  if (envOverride) {
    const command = parseCommandOverride(envOverride);
    if (command) {
      return {
        name: "planish",
        command,
        source: "env_override",
      };
    }
  }

  if (options.mcpCanonicalPath && existsSync(options.mcpCanonicalPath)) {
    try {
      const parsed = JSON.parse(readFileSync(options.mcpCanonicalPath, "utf8")) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const rawServers = (parsed as Record<string, unknown>)["mcpServers"];
        if (rawServers && typeof rawServers === "object" && !Array.isArray(rawServers)) {
          const serversMap = rawServers as Record<string, unknown>;
          for (const candidateName of ["planish", "planish-mcp"]) {
            if (disabledSet.has(candidateName)) {
              return null;
            }
            const entry = serversMap[candidateName];
            if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
              continue;
            }
            const record = entry as Record<string, unknown>;
            if (record["enabled"] === false) {
              return null;
            }
            if (typeof record["command"] === "string" && record["command"].trim().length > 0) {
              const args = Array.isArray(record["args"])
                ? record["args"].filter((value): value is string => typeof value === "string")
                : [];
              const env =
                record["env"] && typeof record["env"] === "object" && !Array.isArray(record["env"])
                  ? (record["env"] as Record<string, string>)
                  : undefined;
              return {
                name: candidateName,
                command: [record["command"].trim(), ...args],
                cwd: typeof record["cwd"] === "string" ? record["cwd"] : undefined,
                env,
                source: "mcp_json",
              };
            }
          }
        }
      }
    } catch {
      // Ignore malformed mcp.json here and let drift reporting surface it.
    }
  }

  if (disabledSet.has("planish") || disabledSet.has("planish-mcp")) {
    return null;
  }

  const baseHome = options.homeDirectory ?? homedir();
  const loupeCandidate = join(baseHome, "Documents", "loupe", "bin", "loupe.mjs");
  const defaultEnv: Record<string, string> | undefined =
    !process.env["LOUPE_BIN"] && existsSync(loupeCandidate)
      ? { LOUPE_BIN: loupeCandidate }
      : undefined;

  const standaloneProject = join(baseHome, "Documents", "planish");
  if (existsSync(join(standaloneProject, "pyproject.toml"))) {
    return {
      name: "planish",
      command: ["uv", "run", "--project", standaloneProject, "planish", "mcp"],
      cwd: standaloneProject,
      env: defaultEnv,
      source: "auto_detected",
    };
  }

  const researchScript = join(baseHome, "Documents", "research", "planish", "src", "mcp_server.py");
  if (existsSync(researchScript)) {
    return {
      name: "planish",
      command: ["uv", "run", "--no-project", "python", researchScript],
      cwd: join(baseHome, "Documents", "research", "planish"),
      env: defaultEnv,
      source: "auto_detected",
    };
  }

  return null;
}

interface ManagedMcpEntry {
  spec: McpServerLaunchSpec;
  client: McpStdioClient;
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
      const sameCommand =
        existing.spec.command.length === spec.command.length &&
        existing.spec.command.every((part, position) => part === spec.command[position]);
      if (sameCommand) {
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
      const client = new McpStdioClient(spec);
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
