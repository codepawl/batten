import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import {
  buildAllowTaskKey,
  formatBridgePrompt,
  type AutoApprovalEngine,
} from "@batten/core";
import type {
  ApprovalDecision,
  ApprovalRequest,
  DriverKind,
  ExecutionMode,
  RuntimeDriver,
  RuntimeInstance,
  RuntimeProfile,
  StartTurnInput,
  ThreadEvent,
  TokenUsage,
} from "@batten/protocol";

export interface NativeToolDefinition {
  name: "read" | "write" | "edit" | "bash";
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface NativeToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export type NativeMessage =
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: NativeToolCall[] }
  | { role: "tool"; toolCallId: string; toolName: string; content: string; isError?: boolean };

export interface NativeTransportRequest {
  profile: RuntimeProfile;
  model: string;
  systemPrompt?: string;
  messages: NativeMessage[];
  tools: NativeToolDefinition[];
  effort?: string;
  signal: AbortSignal;
  onTextDelta: (delta: string) => void;
  onReasoningDelta: (delta: string) => void;
}

export interface NativeTransportResponse {
  text: string;
  reasoning: string;
  toolCalls: NativeToolCall[];
  usage: TokenUsage;
}

export interface NativeLlmTransport {
  complete(request: NativeTransportRequest): Promise<NativeTransportResponse>;
}

export interface NativeLlmDriverOptions {
  approvalEngine?: AutoApprovalEngine | null;
  guardBinaryPath?: string;
  onBeforeFileMutate?: (threadId: string, filePath: string) => void;
  maxToolSteps?: number;
  fetchImpl?: typeof fetch;
  transport?: NativeLlmTransport;
}

const MAX_READ_BYTES = 40_000;
const DEFAULT_MAX_TOOL_STEPS = 16;
const decoder = new TextDecoder();

const CORE_TOOLS: NativeToolDefinition[] = [
  {
    name: "read",
    description: "Read a UTF-8 text file relative to the workspace root (optional line range).",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path relative to workspace or absolute." },
        startLine: { type: "integer", description: "1-based start line (inclusive)." },
        endLine: { type: "integer", description: "1-based end line (inclusive)." },
      },
      required: ["path"],
    },
  },
  {
    name: "write",
    description: "Create or overwrite a UTF-8 file in the workspace.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Destination file path." },
        content: { type: "string", description: "Full file content." },
      },
      required: ["path", "content"],
    },
  },
  {
    name: "edit",
    description: "Replace an exact text snippet inside an existing file.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Target file path." },
        target: { type: "string", description: "Exact existing text to replace." },
        replacement: { type: "string", description: "Replacement text." },
      },
      required: ["path", "target", "replacement"],
    },
  },
  {
    name: "bash",
    description: "Execute a shell command inside the workspace directory.",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "Shell command to run." },
        timeoutMs: { type: "integer", description: "Timeout in milliseconds (default 60000)." },
      },
      required: ["command"],
    },
  },
];

function joinBaseUrl(baseUrl: string, suffix: string): string {
  return `${baseUrl.replace(/\/+$/, "")}${suffix}`;
}

function safeJsonParseObject(raw: string): Record<string, unknown> {
  if (!raw.trim()) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fall back to empty object on malformed partial tool arguments.
  }
  return {};
}

function computeSimpleDiff(before: string, after: string): {
  patch: string;
  additions: number;
  deletions: number;
} {
  const beforeLines = before.length === 0 ? [] : before.split(/\r?\n/);
  const afterLines = after.length === 0 ? [] : after.split(/\r?\n/);
  const beforeSet = new Set(beforeLines);
  const afterSet = new Set(afterLines);
  const removed = beforeLines.filter((line) => !afterSet.has(line));
  const added = afterLines.filter((line) => !beforeSet.has(line));
  const patchLines = [
    ...removed.slice(0, 60).map((line) => `-${line}`),
    ...added.slice(0, 60).map((line) => `+${line}`),
  ];
  return {
    patch: patchLines.join("\n"),
    additions: added.length,
    deletions: removed.length,
  };
}

function buildShellCommand(command: string, guardBinaryPath?: string): string[] {
  const baseShell =
    process.platform === "win32"
      ? ["powershell.exe", "-NoProfile", "-Command", command]
      : ["sh", "-c", command];
  if (guardBinaryPath && existsSync(guardBinaryPath)) {
    return [guardBinaryPath, "run", "--parent-pid", String(process.pid), "--", ...baseShell];
  }
  return baseShell;
}

async function consumeSseStream(
  body: ReadableStream<Uint8Array>,
  onEvent: (eventName: string | null, data: string) => void,
): Promise<void> {
  const reader = body.getReader();
  let remainder = "";
  let currentEvent: string | null = null;
  let dataLines: string[] = [];

  const flush = () => {
    if (dataLines.length > 0) {
      onEvent(currentEvent, dataLines.join("\n"));
      dataLines = [];
      currentEvent = null;
    }
  };

  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) {
        break;
      }
      remainder += decoder.decode(chunk.value, { stream: true });
      let newlineIndex = remainder.indexOf("\n");
      while (newlineIndex >= 0) {
        const line = remainder.slice(0, newlineIndex).replace(/\r$/, "");
        remainder = remainder.slice(newlineIndex + 1);
        if (line === "") {
          flush();
        } else if (line.startsWith("event:")) {
          currentEvent = line.slice(6).trim();
        } else if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).trimStart());
        }
        newlineIndex = remainder.indexOf("\n");
      }
    }
    flush();
  } finally {
    reader.releaseLock();
  }
}

function formatOpenAiMessages(
  messages: NativeMessage[],
  systemPrompt?: string,
): Array<Record<string, unknown>> {
  const formatted: Array<Record<string, unknown>> = [];
  if (systemPrompt && systemPrompt.trim().length > 0) {
    formatted.push({ role: "system", content: systemPrompt });
  }
  for (const message of messages) {
    if (message.role === "user") {
      formatted.push({ role: "user", content: message.content });
    } else if (message.role === "assistant") {
      const entry: Record<string, unknown> = {
        role: "assistant",
        content: message.content || null,
      };
      if (message.toolCalls && message.toolCalls.length > 0) {
        entry["tool_calls"] = message.toolCalls.map((call) => ({
          id: call.id,
          type: "function",
          function: {
            name: call.name,
            arguments: JSON.stringify(call.arguments),
          },
        }));
      }
      formatted.push(entry);
    } else {
      formatted.push({
        role: "tool",
        tool_call_id: message.toolCallId,
        content: message.content,
      });
    }
  }
  return formatted;
}

function formatAnthropicMessages(messages: NativeMessage[]): Array<Record<string, unknown>> {
  const formatted: Array<Record<string, unknown>> = [];
  for (const message of messages) {
    if (message.role === "user") {
      formatted.push({ role: "user", content: message.content });
    } else if (message.role === "assistant") {
      const blocks: Array<Record<string, unknown>> = [];
      if (message.content) {
        blocks.push({ type: "text", text: message.content });
      }
      for (const call of message.toolCalls ?? []) {
        blocks.push({
          type: "tool_use",
          id: call.id,
          name: call.name,
          input: call.arguments,
        });
      }
      formatted.push({ role: "assistant", content: blocks });
    } else {
      const resultBlock = {
        type: "tool_result",
        tool_use_id: message.toolCallId,
        content: message.content,
        is_error: Boolean(message.isError),
      };
      const previous = formatted[formatted.length - 1];
      if (previous && previous["role"] === "user" && Array.isArray(previous["content"])) {
        (previous["content"] as Array<Record<string, unknown>>).push(resultBlock);
      } else {
        formatted.push({ role: "user", content: [resultBlock] });
      }
    }
  }
  return formatted;
}

export class HttpSseNativeLlmTransport implements NativeLlmTransport {
  private readonly fetchImpl: typeof fetch;

  constructor(fetchImpl: typeof fetch = fetch) {
    this.fetchImpl = fetchImpl;
  }

  async complete(request: NativeTransportRequest): Promise<NativeTransportResponse> {
    const apiFormat = request.profile.apiFormat ?? "openai";
    if (apiFormat === "anthropic") {
      return this.completeAnthropic(request);
    }
    return this.completeOpenAi(request);
  }

  private async completeOpenAi(request: NativeTransportRequest): Promise<NativeTransportResponse> {
    const baseUrl = request.profile.baseUrl;
    if (!baseUrl) {
      throw new Error(`Profile '${request.profile.id}' is missing baseUrl`);
    }
    const apiKey = request.profile.apiKeyEnv ? process.env[request.profile.apiKeyEnv] : undefined;
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (apiKey) {
      headers["authorization"] = `Bearer ${apiKey}`;
    }

    const body: Record<string, unknown> = {
      model: request.model,
      stream: true,
      stream_options: { include_usage: true },
      messages: formatOpenAiMessages(request.messages, request.systemPrompt),
      tools: request.tools.map((tool) => ({
        type: "function",
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.inputSchema,
        },
      })),
    };
    const sentReasoningEffort = Boolean(request.effort && request.profile.capabilities.reasoningEffort);
    if (sentReasoningEffort) {
      body["reasoning_effort"] = request.effort;
    }

    const endpoint = joinBaseUrl(baseUrl, "/chat/completions");
    let response = await this.fetchImpl(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: request.signal,
    });
    if (!response.ok && response.status === 400 && sentReasoningEffort) {
      const errorText = await response.text().catch(() => "");
      if (errorText.toLowerCase().includes("reasoning_effort")) {
        delete body["reasoning_effort"];
        response = await this.fetchImpl(endpoint, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal: request.signal,
        });
      } else {
        throw new Error(`OpenAI-compatible request failed (${response.status}): ${errorText.slice(0, 300)}`);
      }
    }
    if (!response.ok || !response.body) {
      const errorText = await response.text().catch(() => "");
      throw new Error(`OpenAI-compatible request failed (${response.status}): ${errorText.slice(0, 300)}`);
    }

    let text = "";
    let reasoning = "";
    const toolBuilders = new Map<number, { id: string; name: string; argsRaw: string }>();
    const usage: TokenUsage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };

    await consumeSseStream(response.body, (_eventName, data) => {
      if (data === "[DONE]") {
        return;
      }
      let chunk: Record<string, unknown>;
      try {
        chunk = JSON.parse(data) as Record<string, unknown>;
      } catch {
        return;
      }
      const chunkUsage = chunk["usage"] as Record<string, unknown> | undefined;
      if (chunkUsage) {
        usage.inputTokens = Math.trunc(Number(chunkUsage["prompt_tokens"] ?? usage.inputTokens));
        usage.outputTokens = Math.trunc(Number(chunkUsage["completion_tokens"] ?? usage.outputTokens));
        const promptDetails = chunkUsage["prompt_tokens_details"] as Record<string, unknown> | undefined;
        usage.cachedTokens = Math.trunc(Number(promptDetails?.["cached_tokens"] ?? usage.cachedTokens));
      }
      const choices = chunk["choices"] as Array<Record<string, unknown>> | undefined;
      const delta = choices?.[0]?.["delta"] as Record<string, unknown> | undefined;
      if (!delta) {
        return;
      }
      if (typeof delta["content"] === "string" && delta["content"].length > 0) {
        text += delta["content"];
        request.onTextDelta(delta["content"]);
      }
      if (typeof delta["reasoning_content"] === "string" && delta["reasoning_content"].length > 0) {
        reasoning += delta["reasoning_content"];
        request.onReasoningDelta(delta["reasoning_content"]);
      } else if (typeof delta["reasoning"] === "string" && delta["reasoning"].length > 0) {
        reasoning += delta["reasoning"];
        request.onReasoningDelta(delta["reasoning"]);
      }
      const toolDeltas = delta["tool_calls"] as Array<Record<string, unknown>> | undefined;
      if (toolDeltas) {
        for (const item of toolDeltas) {
          const index = typeof item["index"] === "number" ? item["index"] : 0;
          const builder = toolBuilders.get(index) ?? {
            id: `call-${randomUUID()}`,
            name: "",
            argsRaw: "",
          };
          if (typeof item["id"] === "string" && item["id"].length > 0) {
            builder.id = item["id"];
          }
          const toolFunction = item["function"] as Record<string, unknown> | undefined;
          if (typeof toolFunction?.["name"] === "string") {
            builder.name += toolFunction["name"];
          }
          if (typeof toolFunction?.["arguments"] === "string") {
            builder.argsRaw += toolFunction["arguments"];
          }
          toolBuilders.set(index, builder);
        }
      }
    });

    const toolCalls: NativeToolCall[] = Array.from(toolBuilders.entries())
      .sort(([left], [right]) => left - right)
      .map(([, builder]) => ({
        id: builder.id,
        name: builder.name,
        arguments: safeJsonParseObject(builder.argsRaw),
      }))
      .filter((call) => call.name.length > 0);

    return { text, reasoning, toolCalls, usage };
  }

  private async completeAnthropic(request: NativeTransportRequest): Promise<NativeTransportResponse> {
    const baseUrl = request.profile.baseUrl;
    if (!baseUrl) {
      throw new Error(`Profile '${request.profile.id}' is missing baseUrl`);
    }
    const apiKey = request.profile.apiKeyEnv ? process.env[request.profile.apiKeyEnv] : undefined;
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "anthropic-version": "2023-06-01",
    };
    if (apiKey) {
      headers["x-api-key"] = apiKey;
    }

    const body: Record<string, unknown> = {
      model: request.model,
      max_tokens: 4096,
      stream: true,
      messages: formatAnthropicMessages(request.messages),
      tools: request.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.inputSchema,
      })),
    };
    if (request.systemPrompt && request.systemPrompt.trim().length > 0) {
      body["system"] = request.systemPrompt;
    }

    const response = await this.fetchImpl(joinBaseUrl(baseUrl, "/messages"), {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: request.signal,
    });
    if (!response.ok || !response.body) {
      const errorText = await response.text().catch(() => "");
      throw new Error(`Anthropic request failed (${response.status}): ${errorText.slice(0, 300)}`);
    }

    let text = "";
    let reasoning = "";
    const toolBuilders = new Map<number, { id: string; name: string; argsRaw: string }>();
    const usage: TokenUsage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };

    await consumeSseStream(response.body, (eventName, data) => {
      let chunk: Record<string, unknown>;
      try {
        chunk = JSON.parse(data) as Record<string, unknown>;
      } catch {
        return;
      }
      const type = eventName ?? String(chunk["type"] ?? "");
      if (type === "message_start") {
        const messageUsage = (chunk["message"] as Record<string, unknown> | undefined)?.["usage"] as
          | Record<string, unknown>
          | undefined;
        if (messageUsage) {
          usage.inputTokens = Math.trunc(Number(messageUsage["input_tokens"] ?? usage.inputTokens));
          usage.cachedTokens = Math.trunc(Number(messageUsage["cache_read_input_tokens"] ?? usage.cachedTokens));
        }
      } else if (type === "message_delta") {
        const deltaUsage = chunk["usage"] as Record<string, unknown> | undefined;
        if (deltaUsage) {
          usage.outputTokens = Math.trunc(Number(deltaUsage["output_tokens"] ?? usage.outputTokens));
        }
      } else if (type === "content_block_start") {
        const index = typeof chunk["index"] === "number" ? chunk["index"] : 0;
        const block = chunk["content_block"] as Record<string, unknown> | undefined;
        if (block?.["type"] === "tool_use") {
          toolBuilders.set(index, {
            id: typeof block["id"] === "string" ? block["id"] : `call-${randomUUID()}`,
            name: typeof block["name"] === "string" ? block["name"] : "",
            argsRaw: "",
          });
        }
      } else if (type === "content_block_delta") {
        const index = typeof chunk["index"] === "number" ? chunk["index"] : 0;
        const delta = chunk["delta"] as Record<string, unknown> | undefined;
        if (delta?.["type"] === "text_delta" && typeof delta["text"] === "string") {
          text += delta["text"];
          request.onTextDelta(delta["text"]);
        } else if (delta?.["type"] === "thinking_delta" && typeof delta["thinking"] === "string") {
          reasoning += delta["thinking"];
          request.onReasoningDelta(delta["thinking"]);
        } else if (delta?.["type"] === "input_json_delta" && typeof delta["partial_json"] === "string") {
          const builder = toolBuilders.get(index);
          if (builder) {
            builder.argsRaw += delta["partial_json"];
          }
        }
      }
    });

    const toolCalls: NativeToolCall[] = Array.from(toolBuilders.entries())
      .sort(([left], [right]) => left - right)
      .map(([, builder]) => ({
        id: builder.id,
        name: builder.name,
        arguments: safeJsonParseObject(builder.argsRaw),
      }))
      .filter((call) => call.name.length > 0);

    return { text, reasoning, toolCalls, usage };
  }
}

export class NativeLlmInstance implements RuntimeInstance {
  readonly profile: RuntimeProfile;
  vendorSessionId: string | null;
  private readonly transport: NativeLlmTransport;
  private readonly approvalEngine: AutoApprovalEngine | null;
  private readonly guardBinaryPath?: string;
  private readonly onBeforeFileMutate?: (threadId: string, filePath: string) => void;
  private readonly maxToolSteps: number;
  private readonly messages: NativeMessage[] = [];
  private readonly pendingApprovals = new Map<
    string,
    {
      resolve: (decision: ApprovalDecision) => void;
      taskKey: string;
      threadId: string;
      branchId: string;
    }
  >();
  private activeAbortController: AbortController | null = null;
  private activeSubprocess: Bun.Subprocess<"ignore", "pipe", "pipe"> | null = null;

  constructor(
    profile: RuntimeProfile,
    options: NativeLlmDriverOptions,
    existingSessionId?: string,
  ) {
    this.profile = profile;
    this.vendorSessionId = existingSessionId ?? `native-${randomUUID()}`;
    this.transport = options.transport ?? new HttpSseNativeLlmTransport(options.fetchImpl);
    this.approvalEngine = options.approvalEngine ?? null;
    this.guardBinaryPath = options.guardBinaryPath;
    this.onBeforeFileMutate = options.onBeforeFileMutate;
    this.maxToolSteps = Math.max(1, options.maxToolSteps ?? DEFAULT_MAX_TOOL_STEPS);
  }

  private async requestUserApproval(
    input: StartTurnInput,
    toolName: string,
    command: string | undefined,
    targetPaths: string[],
    reason: string,
    rule: string | null,
    onEvent: (event: ThreadEvent) => void,
  ): Promise<ApprovalDecision> {
    const approvalId = `apr-${randomUUID()}`;
    const request: ApprovalRequest = {
      approvalId,
      threadId: input.threadId,
      branchId: input.branchId,
      toolName,
      command,
      targetPaths,
      risk: "one_way",
      reason,
      requestedAt: new Date().toISOString(),
    };
    const taskKey = buildAllowTaskKey(
      {
        threadId: input.threadId,
        branchId: input.branchId,
        toolName,
        command,
        targetPaths,
        workingDirectory: input.workingDirectory,
      },
      rule,
    );

    const decisionPromise = new Promise<ApprovalDecision>((resolveDecision) => {
      this.pendingApprovals.set(approvalId, {
        resolve: resolveDecision,
        taskKey,
        threadId: input.threadId,
        branchId: input.branchId,
      });
    });

    onEvent({
      type: "approval_requested",
      threadId: input.threadId,
      branchId: input.branchId,
      request,
      timestamp: new Date().toISOString(),
    });

    const decision = await decisionPromise;
    onEvent({
      type: "approval_resolved",
      threadId: input.threadId,
      branchId: input.branchId,
      decision,
      timestamp: new Date().toISOString(),
    });
    return decision;
  }

  private async runCoreTool(
    call: NativeToolCall,
    input: StartTurnInput,
    turnId: string,
    signal: AbortSignal,
    onEvent: (event: ThreadEvent) => void,
  ): Promise<{ content: string; status: "ok" | "error" | "blocked"; exitCode?: number; summary: string }> {
    const executionMode: ExecutionMode = input.mode ?? "auto";
    const rawPath = typeof call.arguments["path"] === "string" ? call.arguments["path"] : "";
    const resolvedPath = rawPath
      ? isAbsolute(rawPath)
        ? resolve(rawPath)
        : resolve(input.workingDirectory, rawPath)
      : "";
    const commandText =
      call.name === "bash" && typeof call.arguments["command"] === "string"
        ? call.arguments["command"]
        : undefined;
    const targetPaths = resolvedPath ? [resolvedPath] : [];

    if (this.approvalEngine) {
      const evaluated = await this.approvalEngine.evaluate({
        threadId: input.threadId,
        branchId: input.branchId,
        toolName: call.name,
        command: commandText,
        targetPaths,
        workingDirectory: input.workingDirectory,
        mode: executionMode,
        additionalDirectories: input.additionalDirectories,
      });

      if (evaluated.outcome === "deny_and_continue") {
        return {
          status: "blocked",
          content: `Blocked by policy (${evaluated.rule ?? "guard"}): ${evaluated.reason}`,
          summary: evaluated.reason,
        };
      }

      if (evaluated.outcome === "ask_user") {
        const decision = await this.requestUserApproval(
          input,
          call.name,
          commandText,
          targetPaths,
          evaluated.reason,
          evaluated.rule,
          onEvent,
        );
        if (decision.action === "deny_stop") {
          throw new Error(`Approval denied by user: ${evaluated.reason}`);
        }
        if (decision.action === "deny_and_continue") {
          return {
            status: "blocked",
            content: `Denied by user: ${decision.note ?? evaluated.reason}`,
            summary: decision.note ?? evaluated.reason,
          };
        }
      }
    }

    if (call.name === "read") {
      if (!resolvedPath || !existsSync(resolvedPath)) {
        return { status: "error", content: `File not found: ${rawPath}`, summary: "file_not_found" };
      }
      const rawText = readFileSync(resolvedPath, "utf8");
      const lines = rawText.split(/\r?\n/);
      const start =
        typeof call.arguments["startLine"] === "number"
          ? Math.max(1, Math.trunc(call.arguments["startLine"]))
          : 1;
      const end =
        typeof call.arguments["endLine"] === "number"
          ? Math.min(lines.length, Math.trunc(call.arguments["endLine"]))
          : lines.length;
      const slice = lines.slice(start - 1, end).join("\n");
      const capped =
        slice.length > MAX_READ_BYTES ? `${slice.slice(0, MAX_READ_BYTES)}\n... [truncated]` : slice;
      return { status: "ok", content: capped, summary: `read ${rawPath}` };
    }

    if (call.name === "write") {
      if (!resolvedPath || typeof call.arguments["content"] !== "string") {
        return { status: "error", content: "Missing path or content", summary: "invalid_args" };
      }
      const before = existsSync(resolvedPath) ? readFileSync(resolvedPath, "utf8") : "";
      this.onBeforeFileMutate?.(input.threadId, resolvedPath);
      mkdirSync(dirname(resolvedPath), { recursive: true });
      const content = call.arguments["content"];
      writeFileSync(resolvedPath, content, "utf8");
      const diff = computeSimpleDiff(before, content);
      onEvent({
        type: "file_diff",
        threadId: input.threadId,
        branchId: input.branchId,
        turnId,
        filePath: rawPath,
        patch: diff.patch,
        additions: diff.additions,
        deletions: diff.deletions,
        timestamp: new Date().toISOString(),
      });
      return {
        status: "ok",
        content: `Wrote ${rawPath} (+${diff.additions}/-${diff.deletions})`,
        summary: `wrote ${rawPath}`,
      };
    }

    if (call.name === "edit") {
      const target = typeof call.arguments["target"] === "string" ? call.arguments["target"] : "";
      const replacement =
        typeof call.arguments["replacement"] === "string" ? call.arguments["replacement"] : "";
      if (!resolvedPath || !existsSync(resolvedPath) || target.length === 0) {
        return { status: "error", content: "Invalid path or empty target", summary: "invalid_args" };
      }
      const before = readFileSync(resolvedPath, "utf8");
      if (!before.includes(target)) {
        return { status: "error", content: `Target text not found in ${rawPath}`, summary: "target_not_found" };
      }
      this.onBeforeFileMutate?.(input.threadId, resolvedPath);
      const after = before.replace(target, replacement);
      writeFileSync(resolvedPath, after, "utf8");
      const diff = computeSimpleDiff(before, after);
      onEvent({
        type: "file_diff",
        threadId: input.threadId,
        branchId: input.branchId,
        turnId,
        filePath: rawPath,
        patch: diff.patch,
        additions: diff.additions,
        deletions: diff.deletions,
        timestamp: new Date().toISOString(),
      });
      return {
        status: "ok",
        content: `Edited ${rawPath} (+${diff.additions}/-${diff.deletions})`,
        summary: `edited ${rawPath}`,
      };
    }

    if (call.name === "bash") {
      if (!commandText || commandText.trim().length === 0) {
        return { status: "error", content: "Missing shell command", summary: "invalid_args" };
      }
      const timeoutMs =
        typeof call.arguments["timeoutMs"] === "number" && call.arguments["timeoutMs"] > 0
          ? Math.min(300_000, Math.trunc(call.arguments["timeoutMs"]))
          : 60_000;
      const argv = buildShellCommand(commandText, this.guardBinaryPath);
      const subprocess = Bun.spawn(argv, {
        cwd: input.workingDirectory,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      this.activeSubprocess = subprocess;
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        subprocess.kill();
      }, timeoutMs);
      const abortListener = () => subprocess.kill();
      signal.addEventListener("abort", abortListener, { once: true });

      try {
        const [exitCode, stdoutBytes, stderrBytes] = await Promise.all([
          subprocess.exited,
          new Response(subprocess.stdout).arrayBuffer(),
          new Response(subprocess.stderr).arrayBuffer(),
        ]);
        const stdoutText = decoder.decode(stdoutBytes);
        const stderrText = decoder.decode(stderrBytes);
        if (stdoutText.length > 0) {
          onEvent({
            type: "tool_output",
            threadId: input.threadId,
            branchId: input.branchId,
            turnId,
            callId: call.id,
            stream: "stdout",
            chunk: stdoutText.slice(0, 16_000),
            timestamp: new Date().toISOString(),
          });
        }
        if (stderrText.length > 0) {
          onEvent({
            type: "tool_output",
            threadId: input.threadId,
            branchId: input.branchId,
            turnId,
            callId: call.id,
            stream: "stderr",
            chunk: stderrText.slice(0, 16_000),
            timestamp: new Date().toISOString(),
          });
        }
        const combined = [stdoutText, stderrText].filter(Boolean).join("\n").slice(0, 24_000);
        if (timedOut) {
          return {
            status: "error",
            content: `Command timed out after ${timeoutMs}ms\n${combined}`,
            summary: `timeout after ${timeoutMs}ms`,
          };
        }
        return {
          status: exitCode === 0 ? "ok" : "error",
          exitCode,
          content: combined || `(exit ${exitCode})`,
          summary: `exit ${exitCode}`,
        };
      } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", abortListener);
        if (this.activeSubprocess === subprocess) {
          this.activeSubprocess = null;
        }
      }
    }

    return { status: "error", content: `Unknown tool: ${call.name}`, summary: "unknown_tool" };
  }

  async startTurn(
    input: StartTurnInput,
    onEvent: (event: ThreadEvent) => void,
  ): Promise<void> {
    const turnId = `turn-${randomUUID()}`;
    const chosenModel = input.model ?? this.profile.defaultModel;
    const abortController = new AbortController();
    this.activeAbortController = abortController;

    const timeoutTimer = input.timeoutMs
      ? setTimeout(() => abortController.abort(new Error("Turn timed out")), input.timeoutMs)
      : null;

    const effectivePrompt = input.bridgePacket
      ? `${formatBridgePrompt(input.bridgePacket)}\n\n${input.prompt}`
      : input.prompt;
    this.messages.push({ role: "user", content: effectivePrompt });

    onEvent({
      type: "turn_started",
      threadId: input.threadId,
      branchId: input.branchId,
      turnId,
      profileId: this.profile.id,
      model: chosenModel,
      timestamp: new Date().toISOString(),
    });

    const totalUsage: TokenUsage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };

    try {
      for (let step = 0; step < this.maxToolSteps; step += 1) {
        if (abortController.signal.aborted) {
          onEvent({
            type: "turn_completed",
            threadId: input.threadId,
            branchId: input.branchId,
            turnId,
            status: "cancelled",
            usage: totalUsage,
            timestamp: new Date().toISOString(),
          });
          return;
        }

        const result = await this.transport.complete({
          profile: this.profile,
          model: chosenModel,
          systemPrompt: input.systemPromptAppend,
          messages: this.messages,
          tools: CORE_TOOLS,
          effort: input.reasoningEffort,
          signal: abortController.signal,
          onTextDelta: (delta) => {
            onEvent({
              type: "text_delta",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId,
              delta,
              timestamp: new Date().toISOString(),
            });
          },
          onReasoningDelta: (delta) => {
            onEvent({
              type: "reasoning_delta",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId,
              delta,
              timestamp: new Date().toISOString(),
            });
          },
        });

        totalUsage.inputTokens += result.usage.inputTokens;
        totalUsage.outputTokens += result.usage.outputTokens;
        totalUsage.cachedTokens += result.usage.cachedTokens;

        this.messages.push({
          role: "assistant",
          content: result.text,
          toolCalls: result.toolCalls.length > 0 ? result.toolCalls : undefined,
        });

        if (result.toolCalls.length === 0) {
          onEvent({
            type: "turn_completed",
            threadId: input.threadId,
            branchId: input.branchId,
            turnId,
            status: "completed",
            usage: totalUsage,
            timestamp: new Date().toISOString(),
          });
          return;
        }

        for (const call of result.toolCalls) {
          onEvent({
            type: "tool_started",
            threadId: input.threadId,
            branchId: input.branchId,
            turnId,
            callId: call.id,
            toolName: call.name,
            arguments: call.arguments,
            timestamp: new Date().toISOString(),
          });

          const toolResult = await this.runCoreTool(
            call,
            input,
            turnId,
            abortController.signal,
            onEvent,
          );

          onEvent({
            type: "tool_finished",
            threadId: input.threadId,
            branchId: input.branchId,
            turnId,
            callId: call.id,
            status: toolResult.status,
            exitCode: toolResult.exitCode,
            summary: toolResult.summary,
            timestamp: new Date().toISOString(),
          });

          this.messages.push({
            role: "tool",
            toolCallId: call.id,
            toolName: call.name,
            content: toolResult.content,
            isError: toolResult.status !== "ok",
          });
        }
      }

      onEvent({
        type: "turn_completed",
        threadId: input.threadId,
        branchId: input.branchId,
        turnId,
        status: "failed",
        usage: totalUsage,
        errorMessage: `Exceeded max tool steps (${this.maxToolSteps})`,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      const cancelled = abortController.signal.aborted;
      onEvent({
        type: "turn_completed",
        threadId: input.threadId,
        branchId: input.branchId,
        turnId,
        status: cancelled ? "cancelled" : "failed",
        usage: totalUsage,
        errorMessage: cancelled ? undefined : error instanceof Error ? error.message : String(error),
        timestamp: new Date().toISOString(),
      });
    } finally {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
      }
      if (this.activeAbortController === abortController) {
        this.activeAbortController = null;
      }
    }
  }

  async cancel(): Promise<void> {
    this.activeAbortController?.abort(new Error("Turn cancelled"));
    try {
      this.activeSubprocess?.kill();
    } catch {
      // Ignore already-exited subprocess.
    }
  }

  async resolveApproval(decision: ApprovalDecision): Promise<void> {
    const waiter = this.pendingApprovals.get(decision.approvalId);
    if (!waiter) {
      throw new Error(`No pending approval found for id '${decision.approvalId}'`);
    }
    this.pendingApprovals.delete(decision.approvalId);
    if (decision.action === "always_allow" && this.approvalEngine) {
      this.approvalEngine.allowAlwaysRule(waiter.taskKey);
    } else if (decision.action === "allow_task" && this.approvalEngine) {
      this.approvalEngine.allowTaskRule(waiter.threadId, waiter.branchId, waiter.taskKey);
    }
    waiter.resolve(decision);
  }

  async dispose(): Promise<void> {
    await this.cancel();
    for (const [, waiter] of this.pendingApprovals) {
      waiter.resolve({
        approvalId: "disposed",
        action: "deny_stop",
        decidedBy: "guard",
        decidedAt: new Date().toISOString(),
      });
    }
    this.pendingApprovals.clear();
  }
}

export class NativeLlmDriver implements RuntimeDriver {
  readonly kind: DriverKind = "native-llm";
  private readonly options: NativeLlmDriverOptions;

  constructor(options: NativeLlmDriverOptions = {}) {
    this.options = options;
  }

  async createInstance(
    profile: RuntimeProfile,
    options: { workingDirectory: string; vendorSessionId?: string },
  ): Promise<RuntimeInstance> {
    return new NativeLlmInstance(profile, this.options, options.vendorSessionId);
  }
}
