import {
  buildImmutableTier0Prompt,
  formatBridgePrompt,
  type FrozenMemoryStore,
  type LspHub,
} from "@batten/core";
import {
  isFrontierWidgetCapable,
  type RuntimeProfile,
  type StartTurnInput,
  type ThreadEvent,
} from "@batten/protocol";
import { getSortedCoreTools, PARALLEL_SAFE_TOOLS } from "./tool-catalog";
import { executeToolWithGate } from "./tools/registry";
import type {
  NativeLlmDriverOptions,
  NativeMcpToolCatalogEntry,
  NativeMessage,
  NativeToolCall,
  NativeToolDefinition,
  ToolExecutionContext,
  ToolExecutionResult,
} from "./types";
import { resolveTurnModel } from "./utils/context";

export function buildTurnPromptState(params: {
  profile: RuntimeProfile;
  input: StartTurnInput;
  frozenMemoryBlock: string;
  mcpToolCatalog: NativeMcpToolCatalogEntry[];
  options: NativeLlmDriverOptions;
  lspHub: LspHub | null;
  memoryStore: FrozenMemoryStore | null;
}): {
  chosenModel: string;
  effectivePrompt: string;
  immutableSystemPrompt: string;
  sortedTools: NativeToolDefinition[];
} {
  const { profile, input, frozenMemoryBlock, mcpToolCatalog, options, lspHub, memoryStore } = params;
  const chosenModel = resolveTurnModel(profile, input.model);
  const hasInitialHistory = Array.isArray(input.initialHistory) && input.initialHistory.length > 0;
  const basePrompt = input.bridgePacket
    ? `${formatBridgePrompt(input.bridgePacket, { compactWithHistory: hasInitialHistory })}\n\n${input.prompt}`
    : input.prompt;
  const effectivePrompt = input.systemPromptAppend
    ? `<batten-reminder>\n${input.systemPromptAppend.trim()}\n</batten-reminder>\n\n${basePrompt}`
    : basePrompt;
  const baseTier0 = input.systemPromptOverride ?? buildImmutableTier0Prompt();
  const immutableSystemPrompt =
    !input.systemPromptOverride && frozenMemoryBlock.length > 0
      ? `${baseTier0}\n\n${frozenMemoryBlock}`
      : baseTier0;
  const sortedTools = getSortedCoreTools({
    readOnly: input.readOnly,
    focus: input.focus,
    allowedTools: input.allowedTools,
    includeToolSearch:
      mcpToolCatalog.length > 0 || Boolean(options.hasMcpServers?.(input.workingDirectory)),
    enableTier3Widgets: isFrontierWidgetCapable(profile, chosenModel),
    enableCrossSession: Boolean(
      options.listSessions || options.readSession || options.messageSession || options.operateSession,
    ),
    enableLsp: Boolean(lspHub),
    enableMemory: Boolean(memoryStore),
    enableSessionSearch: Boolean(options.searchSessions),
    enableSkillManage: Boolean(options.manageSkill),
    enableAdvisor: Boolean(options.consultAdvisor && input.vendorOptions?.["enableAdvisor"] === true),
    enableSpawnReader: options.enableSpawnReader !== false,
  });
  return { chosenModel, effectivePrompt, immutableSystemPrompt, sortedTools };
}

export function seedInitialHistory(messages: NativeMessage[], input: StartTurnInput): void {
  if (
    messages.length !== 0 ||
    !Array.isArray(input.initialHistory) ||
    input.initialHistory.length === 0
  ) {
    return;
  }
  for (const entry of input.initialHistory) {
    const text = entry.content.trim();
    if (text.length === 0) {
      continue;
    }
    const previous = messages[messages.length - 1];
    if (previous && previous.role === entry.role) {
      previous.content = `${previous.content}\n\n${text}`;
    } else {
      messages.push({ role: entry.role, content: text });
    }
  }
}

export function markUnfinishedToolCalls(messages: NativeMessage[], cancelled: boolean): void {
  const recordedToolCallIds = new Set<string>();
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message || message.role === "user") {
      break;
    }
    if (message.role === "tool") {
      recordedToolCallIds.add(message.toolCallId);
      continue;
    }
    if (message.role === "assistant" && message.toolCalls && message.toolCalls.length > 0) {
      for (const call of message.toolCalls) {
        if (!recordedToolCallIds.has(call.id)) {
          messages.push({
            role: "tool",
            toolCallId: call.id,
            toolName: call.name,
            content: cancelled
              ? "Interrupted because the user stopped or redirected the turn."
              : "Tool call did not finish before the turn ended.",
            isError: true,
          });
        }
      }
      break;
    }
  }
}

function recordToolResult(params: {
  messages: NativeMessage[];
  call: NativeToolCall;
  rawToolResult: ToolExecutionResult;
  input: StartTurnInput;
  turnId: string;
  onEvent: (event: ThreadEvent) => void;
  scrubOutputText: (text: string) => string;
}): void {
  const { messages, call, rawToolResult, input, turnId, onEvent, scrubOutputText } = params;
  const scrubbedContent = scrubOutputText(rawToolResult.content);
  const scrubbedSummary = scrubOutputText(rawToolResult.summary);
  onEvent({
    type: "tool_finished",
    threadId: input.threadId,
    branchId: input.branchId,
    turnId,
    callId: call.id,
    status: rawToolResult.status,
    exitCode: rawToolResult.exitCode,
    summary: scrubbedSummary,
    sources: rawToolResult.sources,
    suggestedCapabilities: rawToolResult.suggestedCapabilities,
    ...(rawToolResult.widget ? { widget: rawToolResult.widget } : {}),
    timestamp: new Date().toISOString(),
  });
  messages.push({
    role: "tool",
    toolCallId: call.id,
    toolName: call.name,
    content: scrubbedContent,
    isError: rawToolResult.status !== "ok",
  });
}

export async function executeToolCallsBatch(params: {
  toolCalls: NativeToolCall[];
  messages: NativeMessage[];
  input: StartTurnInput;
  turnId: string;
  signal: AbortSignal;
  onEvent: (event: ThreadEvent) => void;
  step: number;
  buildToolContext: (
    call: NativeToolCall,
    input: StartTurnInput,
    turnId: string,
    signal: AbortSignal,
    onEvent: (event: ThreadEvent) => void,
    step: number,
  ) => ToolExecutionContext;
  scrubOutputText: (text: string) => string;
}): Promise<void> {
  const { toolCalls, messages, input, turnId, signal, onEvent, step, buildToolContext, scrubOutputText } = params;
  let cursor = 0;
  while (cursor < toolCalls.length) {
    const firstCall = toolCalls[cursor]!;
    if (PARALLEL_SAFE_TOOLS.has(firstCall.name)) {
      const batch: NativeToolCall[] = [firstCall];
      cursor += 1;
      while (cursor < toolCalls.length && PARALLEL_SAFE_TOOLS.has(toolCalls[cursor]!.name)) {
        batch.push(toolCalls[cursor]!);
        cursor += 1;
      }
      for (const call of batch) {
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
      }
      const batchResults = await Promise.all(
        batch.map((call) =>
          executeToolWithGate(buildToolContext(call, input, turnId, signal, onEvent, step)),
        ),
      );
      for (let batchIndex = 0; batchIndex < batch.length; batchIndex += 1) {
        recordToolResult({
          messages,
          call: batch[batchIndex]!,
          rawToolResult: batchResults[batchIndex]!,
          input,
          turnId,
          onEvent,
          scrubOutputText,
        });
      }
    } else {
      cursor += 1;
      onEvent({
        type: "tool_started",
        threadId: input.threadId,
        branchId: input.branchId,
        turnId,
        callId: firstCall.id,
        toolName: firstCall.name,
        arguments: firstCall.arguments,
        timestamp: new Date().toISOString(),
      });
      const rawToolResult = await executeToolWithGate(
        buildToolContext(firstCall, input, turnId, signal, onEvent, step),
      );
      recordToolResult({ messages, call: firstCall, rawToolResult, input, turnId, onEvent, scrubOutputText });
    }
  }
}
