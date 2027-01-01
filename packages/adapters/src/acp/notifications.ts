import { randomUUID } from "node:crypto";
import { asRecord } from "../driver-utils";
import type { JsonRpcNotification } from "../json-rpc-stdio";
import {
  extractCommandAndPaths,
  extractMarkdownLinks,
  extractTextContent,
  parseUsageRecord,
  type AcpLastTurnMeta,
  type ActiveTurnState,
} from "./protocol";

export interface AcpNotificationContext {
  activeTurn: ActiveTurnState | null;
  lastTurnMeta: AcpLastTurnMeta | null;
  applyConfigOptions: (configOptions: Array<Record<string, unknown>> | undefined) => void;
}

export function dispatchAcpNotification(
  notification: JsonRpcNotification,
  context: AcpNotificationContext,
): void {
  if (notification.method !== "session/update") {
    return;
  }
  const params = asRecord(notification.params);
  const update = asRecord(params["update"]);
  const updateType =
    typeof update["sessionUpdate"] === "string" ? update["sessionUpdate"] : "";
  const timestamp = new Date().toISOString();

  if (updateType === "prompt_suggestions_update") {
    const target = context.activeTurn ?? context.lastTurnMeta;
    if (!target) {
      return;
    }
    const rawList = Array.isArray(update["suggestions"]) ? update["suggestions"] : [];
    let suggestionText = "";
    for (const entry of rawList) {
      const record = asRecord(entry);
      const promptBlocks = Array.isArray(record["prompt"]) ? record["prompt"] : [];
      const textBlock = promptBlocks
        .map((block) => asRecord(block))
        .find((block) => block["type"] === "text" && typeof block["text"] === "string");
      if (textBlock && typeof textBlock["text"] === "string") {
        suggestionText = textBlock["text"].trim();
        if (suggestionText.length > 0) {
          break;
        }
      }
    }
    target.onEvent({
      type: "prompt_suggestion",
      threadId: target.threadId,
      branchId: target.branchId,
      turnId: target.turnId,
      suggestion: suggestionText,
      timestamp,
    });
    return;
  }

  if (updateType === "config_option_update") {
    if (Array.isArray(update["configOptions"])) {
      context.applyConfigOptions(
        update["configOptions"] as Array<Record<string, unknown>>,
      );
    }
    return;
  }

  const turn = context.activeTurn;
  if (!turn) {
    return;
  }

  if (updateType === "agent_message_chunk") {
    const delta = extractTextContent(update["content"]);
    if (delta.length > 0) {
      turn.onEvent({
        type: "text_delta",
        threadId: turn.threadId,
        branchId: turn.branchId,
        turnId: turn.turnId,
        delta,
        timestamp,
      });
    }
    return;
  }

  if (updateType === "agent_thought_chunk") {
    const delta = extractTextContent(update["content"]);
    if (delta.length > 0) {
      turn.onEvent({
        type: "reasoning_delta",
        threadId: turn.threadId,
        branchId: turn.branchId,
        turnId: turn.turnId,
        delta,
        timestamp,
      });
    }
    return;
  }

  if (updateType === "usage_update") {
    const meta = asRecord(update["_meta"]);
    const antigravityMeta = asRecord(meta["antigravity"]);
    const parsedUsage = parseUsageRecord(antigravityMeta["turnUsage"]);
    if (parsedUsage) {
      turn.latestUsage = parsedUsage;
    }
    return;
  }

  if (updateType === "tool_call") {
    const callId =
      typeof update["toolCallId"] === "string" ? update["toolCallId"] : randomUUID();
    const { toolName, command, targetPaths, title } = extractCommandAndPaths(update);
    const normalizedArguments: Record<string, unknown> = {
      ...asRecord(update["args"]),
      ...asRecord(update["rawInput"]),
    };
    if (command.length > 0) {
      normalizedArguments["command"] = command;
    }
    if (targetPaths.length > 0) {
      normalizedArguments["paths"] = targetPaths;
    }
    if (title.length > 0) {
      normalizedArguments["title"] = title;
    }
    turn.toolNamesByCallId.set(callId, toolName);
    turn.onEvent({
      type: "tool_started",
      threadId: turn.threadId,
      branchId: turn.branchId,
      turnId: turn.turnId,
      callId,
      toolName,
      arguments: normalizedArguments,
      timestamp,
    });
    if (toolName === "invoke_subagent" || /subagent/i.test(toolName)) {
      const rawRole = normalizedArguments["Role"] ?? normalizedArguments["role"] ?? title;
      const role =
        typeof rawRole === "string" && rawRole.trim().length > 0 ? rawRole.trim() : "Subagent";
      const model =
        typeof normalizedArguments["Model"] === "string"
          ? normalizedArguments["Model"]
          : undefined;
      turn.subagents.set(callId, { role, model, startedAtMs: Date.now(), output: "" });
      turn.onEvent({
        type: "subagent_event",
        threadId: turn.threadId,
        branchId: turn.branchId,
        turnId: turn.turnId,
        subagentId: callId,
        role,
        model,
        status: "started",
        timestamp,
      });
    }
    return;
  }

  if (updateType === "tool_call_update") {
    const callId =
      typeof update["toolCallId"] === "string" ? update["toolCallId"] : "unknown";
    const outputText = extractTextContent(update["content"]);
    if (outputText.length > 0) {
      const trackedSubagent = turn.subagents.get(callId);
      if (trackedSubagent) {
        trackedSubagent.output = (trackedSubagent.output + outputText).slice(-16_384);
      }
      turn.onEvent({
        type: "tool_output",
        threadId: turn.threadId,
        branchId: turn.branchId,
        turnId: turn.turnId,
        callId,
        stream: "stdout",
        chunk: outputText,
        timestamp,
      });
    }
    const status = typeof update["status"] === "string" ? update["status"] : "";
    if (status === "completed" || status === "failed") {
      const knownToolName = turn.toolNamesByCallId.get(callId) ?? "";
      turn.toolNamesByCallId.delete(callId);
      const isWebSearch = /search_web|web_search/i.test(knownToolName);
      const sources = isWebSearch ? extractMarkdownLinks(outputText) : [];
      turn.onEvent({
        type: "tool_finished",
        threadId: turn.threadId,
        branchId: turn.branchId,
        turnId: turn.turnId,
        callId,
        status: status === "completed" ? "ok" : "error",
        summary: typeof update["title"] === "string" ? update["title"] : "",
        sources: sources.length > 0 ? sources : undefined,
        timestamp,
      });
      const trackedSubagent = turn.subagents.get(callId);
      if (trackedSubagent) {
        turn.subagents.delete(callId);
        turn.onEvent({
          type: "subagent_event",
          threadId: turn.threadId,
          branchId: turn.branchId,
          turnId: turn.turnId,
          subagentId: callId,
          role: trackedSubagent.role,
          model: trackedSubagent.model,
          status: status === "completed" ? "completed" : "failed",
          finalText: trackedSubagent.output || outputText || undefined,
          durationMs: Math.max(0, Date.now() - trackedSubagent.startedAtMs),
          timestamp,
        });
      }
    }
  }
}
