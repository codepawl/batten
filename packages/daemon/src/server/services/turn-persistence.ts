import type { SqliteSessionStore, TurnReceiptCollector } from "@batten/core";
import type { ThreadEvent, TokenUsage } from "@batten/protocol";
import { sanitizeToolArgsForStorage, spillEmbeddedImageBlobs } from "./blob-spill";

export interface TurnEventAccumulatorState {
  assistantText: string;
  reasoningText: string;
  toolCallCount: number;
  mutatedFilesInTurn: boolean;
  finalStatus: "completed" | "cancelled" | "failed";
  finalUsage: TokenUsage | undefined;
  finalErrorMessage: string | undefined;
  toolOutputs: Map<string, { text: string; truncated: boolean }>;
}

export interface PersistTurnEventOptions {
  store: SqliteSessionStore;
  receiptCollector: TurnReceiptCollector;
  state: TurnEventAccumulatorState;
  threadId: string;
  branchId: string;
  profileId: string;
  model: string | null | undefined;
  maxToolOutputChars: number;
  blobDirectory?: string;
  onToolStarted?: (event: Extract<ThreadEvent, { type: "tool_started" }>) => void;
  onToolFinished?: (event: Extract<ThreadEvent, { type: "tool_finished" }>) => void;
  onFileDiff?: (event: Extract<ThreadEvent, { type: "file_diff" }>) => void;
  onTextDelta?: (event: Extract<ThreadEvent, { type: "text_delta" }>) => void;
  onReasoningDelta?: (event: Extract<ThreadEvent, { type: "reasoning_delta" }>) => void;
  onTurnCompleted?: (event: Extract<ThreadEvent, { type: "turn_completed" }>) => void;
}

export function createTurnAccumulatorState(): TurnEventAccumulatorState {
  return {
    assistantText: "",
    reasoningText: "",
    toolCallCount: 0,
    mutatedFilesInTurn: false,
    finalStatus: "completed",
    finalUsage: undefined,
    finalErrorMessage: undefined,
    toolOutputs: new Map<string, { text: string; truncated: boolean }>(),
  };
}

export function appendBufferedToolOutput(
  toolOutputs: Map<string, { text: string; truncated: boolean }>,
  callId: string,
  chunk: string,
  maxToolOutputChars: number,
): void {
  const previous = toolOutputs.get(callId) ?? { text: "", truncated: false };
  const combined = previous.text + chunk;
  if (combined.length > maxToolOutputChars) {
    toolOutputs.set(callId, {
      text: combined.slice(-maxToolOutputChars),
      truncated: true,
    });
  } else {
    toolOutputs.set(callId, {
      text: combined,
      truncated: previous.truncated,
    });
  }
}

export function persistTurnEvent(
  event: ThreadEvent,
  options: PersistTurnEventOptions,
): void {
  const {
    store,
    receiptCollector,
    state,
    threadId,
    branchId,
    profileId,
    model,
    maxToolOutputChars,
    blobDirectory,
  } = options;

  if (event.type === "text_delta") {
    state.assistantText += event.delta;
    options.onTextDelta?.(event);
    return;
  }
  if (event.type === "reasoning_delta") {
    state.reasoningText += event.delta;
    options.onReasoningDelta?.(event);
    return;
  }
  if (event.type === "tool_started") {
    state.toolCallCount += 1;
    receiptCollector.recordToolStarted(event.callId, event.toolName, event.arguments);
    store.appendNode({
      threadId,
      branchId,
      kind: "tool_call",
      profileId,
      model: model ?? null,
      searchText: event.toolName,
      payload: {
        turnId: event.turnId,
        callId: event.callId,
        toolName: event.toolName,
        arguments: sanitizeToolArgsForStorage(event.arguments, blobDirectory),
      },
    });
    options.onToolStarted?.(event);
    return;
  }
  if (event.type === "tool_output") {
    appendBufferedToolOutput(state.toolOutputs, event.callId, event.chunk, maxToolOutputChars);
    return;
  }
  if (event.type === "tool_finished") {
    const buffered = state.toolOutputs.get(event.callId);
    state.toolOutputs.delete(event.callId);
    const rawOutput = event.output ?? buffered?.text;
    let resolvedOutput = rawOutput
      ? spillEmbeddedImageBlobs(rawOutput, blobDirectory).text
      : undefined;
    let resolvedTruncated = event.outputTruncated ?? buffered?.truncated ?? false;
    if (resolvedOutput && resolvedOutput.length > maxToolOutputChars) {
      resolvedOutput = resolvedOutput.slice(-maxToolOutputChars);
      resolvedTruncated = true;
    }
    const safeSummary = spillEmbeddedImageBlobs(event.summary, blobDirectory).text;
    receiptCollector.recordToolFinished(
      event.callId,
      event.status === "ok" ? "ok" : "error",
      event.exitCode,
    );
    const resultPayload: Record<string, unknown> = {
      turnId: event.turnId,
      callId: event.callId,
      status: event.status,
      exitCode: event.exitCode,
      summary: safeSummary,
    };
    if (resolvedOutput && resolvedOutput.length > 0) {
      resultPayload["output"] = resolvedOutput;
    }
    if (resolvedTruncated) {
      resultPayload["outputTruncated"] = true;
    }
    if (event.sources && event.sources.length > 0) {
      resultPayload["sources"] = event.sources;
    }
    store.appendNode({
      threadId,
      branchId,
      kind: "tool_result",
      profileId,
      model: model ?? null,
      searchText: safeSummary,
      payload: resultPayload,
    });
    options.onToolFinished?.(event);
    return;
  }
  if (event.type === "file_diff") {
    state.mutatedFilesInTurn = true;
    receiptCollector.recordFileDiff(event.filePath, event.additions, event.deletions);
    store.appendNode({
      threadId,
      branchId,
      kind: "file_diff",
      profileId,
      model: model ?? null,
      searchText: event.filePath,
      payload: {
        turnId: event.turnId,
        filePath: event.filePath,
        patch: event.patch,
        additions: event.additions,
        deletions: event.deletions,
      },
    });
    options.onFileDiff?.(event);
    return;
  }
  if (event.type === "turn_completed") {
    state.finalStatus = event.status;
    state.finalUsage = event.usage;
    state.finalErrorMessage = event.errorMessage;
    options.onTurnCompleted?.(event);
  }
}
