import { randomUUID } from "node:crypto";
import type { FetchLike, PromptCacheBoundaryRegistry } from "@batten/core";
import {
  clampEffortToSupported,
  ReasoningEffortSchema,
  resolveModelSupportedEfforts,
  type ReasoningEffort,
  type TokenUsage,
} from "@batten/protocol";
import type {
  NativeLlmTransport,
  NativeMessage,
  NativeToolCall,
  NativeTransportRequest,
  NativeTransportResponse,
} from "../types";
import { joinBaseUrl, safeJsonParseObject } from "../utils/context";
import {
  consumeSseStream,
  formatHttpErrorDetail,
  parseRetryAfterMs,
  sleepWithAbort,
} from "./sse";
import { createThinkTagStreamSplitter } from "./think-tag-splitter";

export { createThinkTagStreamSplitter };

const TRANSIENT_HTTP_STATUSES = new Set([408, 429, 502, 503, 504, 520, 522, 524]);
const DEFAULT_RETRY_DELAYS_MS = [1500, 3500] as const;

export function formatOpenAiMessages(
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

export function formatAnthropicMessages(
  messages: NativeMessage[],
  cacheBoundaries?: PromptCacheBoundaryRegistry | null,
): Array<Record<string, unknown>> {
  const formatted: Array<Record<string, unknown>> = [];
  for (const message of messages) {
    if (message.role === "user") {
      const splitBlocks = cacheBoundaries?.splitAnthropicCacheBlocks(message.content) ?? null;
      formatted.push({
        role: "user",
        content: splitBlocks ?? message.content,
      });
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
  private readonly fetchImpl: FetchLike;
  private readonly retryDelaysMs: readonly number[];

  constructor(
    fetchImpl: FetchLike = fetch,
    options?: { retryDelaysMs?: readonly number[] },
  ) {
    this.fetchImpl = fetchImpl;
    this.retryDelaysMs = options?.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  }

  private async fetchWithTransientRetry(endpoint: string, init: RequestInit): Promise<Response> {
    const maxAttempts = this.retryDelaysMs.length + 1;
    let lastResponse: Response | null = null;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      let response: Response;
      try {
        response = await this.fetchImpl(endpoint, init);
      } catch (error) {
        const isAbortError =
          Boolean(init.signal?.aborted) ||
          (error instanceof Error && error.name === "AbortError");
        if (isAbortError || attempt >= this.retryDelaysMs.length) {
          throw error;
        }
        const delayMs = this.retryDelaysMs[attempt] ?? 1500;
        await sleepWithAbort(delayMs, init.signal);
        continue;
      }
      if (
        response.ok ||
        !TRANSIENT_HTTP_STATUSES.has(response.status) ||
        attempt >= this.retryDelaysMs.length
      ) {
        return response;
      }
      lastResponse = response;
      const retryAfterMs = parseRetryAfterMs(response.headers?.get?.("retry-after") ?? null);
      const delayMs = retryAfterMs ?? this.retryDelaysMs[attempt] ?? 1500;
      void response.body?.cancel?.().catch(() => {});
      await sleepWithAbort(delayMs, init.signal);
    }
    return lastResponse as Response;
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
    if (typeof request.maxTokens === "number" && request.maxTokens > 0) {
      body["max_tokens"] = Math.max(16, Math.trunc(request.maxTokens));
    }
    const supportedEfforts = resolveModelSupportedEfforts(request.profile, request.model);
    const parsedEffort = request.effort
      ? ReasoningEffortSchema.safeParse(request.effort)
      : null;
    const effectiveEffort =
      parsedEffort?.success
        ? clampEffortToSupported(parsedEffort.data, supportedEfforts)
        : null;
    const sentReasoningEffort = Boolean(effectiveEffort);
    if (effectiveEffort) {
      body["reasoning_effort"] = effectiveEffort;
    }

    const endpoint = joinBaseUrl(baseUrl, "/chat/completions");
    let response = await this.fetchWithTransientRetry(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: request.signal,
    });
    if (!response.ok && response.status === 400 && sentReasoningEffort) {
      const errorText = await response.text().catch(() => "");
      if (errorText.toLowerCase().includes("reasoning_effort")) {
        delete body["reasoning_effort"];
        response = await this.fetchWithTransientRetry(endpoint, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal: request.signal,
        });
      } else {
        throw new Error(
          `OpenAI-compatible request failed (${response.status}): ${formatHttpErrorDetail(response.status, errorText)}`,
        );
      }
    }
    if (!response.ok || !response.body) {
      const errorText = await response.text().catch(() => "");
      throw new Error(
        `OpenAI-compatible request failed (${response.status}): ${formatHttpErrorDetail(response.status, errorText)}`,
      );
    }

    let text = "";
    let reasoning = "";
    const toolBuilders = new Map<number, { id: string; name: string; argsRaw: string }>();
    const usage: TokenUsage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };
    const thinkSplitter = createThinkTagStreamSplitter(
      (chunk) => {
        text += chunk;
        request.onTextDelta(chunk);
      },
      (chunk) => {
        reasoning += chunk;
        request.onReasoningDelta(chunk);
      },
    );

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
        thinkSplitter.push(delta["content"]);
      }
      if (typeof delta["reasoning_content"] === "string" && delta["reasoning_content"].length > 0) {
        reasoning += delta["reasoning_content"];
        request.onReasoningDelta(delta["reasoning_content"]);
      } else if (typeof delta["reasoning"] === "string" && delta["reasoning"].length > 0) {
        reasoning += delta["reasoning"];
        request.onReasoningDelta(delta["reasoning"]);
      } else if (Array.isArray(delta["reasoning_details"])) {
        for (const item of delta["reasoning_details"]) {
          if (item && typeof item === "object" && typeof (item as Record<string, unknown>)["text"] === "string") {
            const detailText = (item as Record<string, unknown>)["text"] as string;
            if (detailText.length > 0) {
              reasoning += detailText;
              request.onReasoningDelta(detailText);
            }
          }
        }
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

    thinkSplitter.flush();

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

    const baseMaxTokens =
      typeof request.maxTokens === "number" && request.maxTokens > 0
        ? Math.max(16, Math.trunc(request.maxTokens))
        : 4096;
    const body: Record<string, unknown> = {
      model: request.model,
      max_tokens: baseMaxTokens,
      stream: true,
      messages: formatAnthropicMessages(request.messages, request.cacheBoundaries),
      tools: request.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.inputSchema,
      })),
    };
    if (request.systemPrompt && request.systemPrompt.trim().length > 0) {
      body["system"] = [
        {
          type: "text",
          text: request.systemPrompt,
          cache_control: { type: "ephemeral" },
        },
      ];
    }

    const supportedEfforts = resolveModelSupportedEfforts(request.profile, request.model);
    const parsedEffort =
      request.effort && request.profile.capabilities.reasoningEffort
        ? ReasoningEffortSchema.safeParse(request.effort)
        : null;
    const effectiveEffort =
      parsedEffort?.success
        ? clampEffortToSupported(parsedEffort.data, supportedEfforts)
        : null;
    const budgetByEffort: Record<ReasoningEffort, number> = {
      low: 2048,
      medium: 8192,
      high: 16384,
      xhigh: 24576,
      max: 32768,
      ultra: 32768,
      persistent: 32768,
    };
    let sentThinking = false;
    if (effectiveEffort) {
      const budgetTokens = budgetByEffort[effectiveEffort];
      body["thinking"] = { type: "enabled", budget_tokens: budgetTokens };
      body["max_tokens"] =
        typeof request.maxTokens === "number" && request.maxTokens > 0
          ? budgetTokens + Math.max(64, Math.trunc(request.maxTokens))
          : Math.max(4096, budgetTokens + 4096);
      sentThinking = true;
    }

    const endpoint = joinBaseUrl(baseUrl, "/messages");
    let response = await this.fetchWithTransientRetry(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: request.signal,
    });
    if (!response.ok && response.status === 400 && sentThinking) {
      const errorText = await response.text().catch(() => "");
      if (errorText.toLowerCase().includes("thinking")) {
        delete body["thinking"];
        body["max_tokens"] = 4096;
        response = await this.fetchWithTransientRetry(endpoint, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal: request.signal,
        });
      } else {
        throw new Error(
          `Anthropic request failed (${response.status}): ${formatHttpErrorDetail(response.status, errorText)}`,
        );
      }
    }
    if (!response.ok || !response.body) {
      const errorText = await response.text().catch(() => "");
      throw new Error(
        `Anthropic request failed (${response.status}): ${formatHttpErrorDetail(response.status, errorText)}`,
      );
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
