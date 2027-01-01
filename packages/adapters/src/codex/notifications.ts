import { randomUUID } from "node:crypto";
import { asRecord } from "../driver-utils";
import type { JsonRpcNotification } from "../json-rpc-stdio";
import {
  countPatchDiffStats,
  extractCodexMcpText,
  extractCodexWebSources,
  type ActiveCodexTurn,
} from "./protocol";

export interface CodexNotificationContext {
  vendorSessionId: string | null;
  activeTurn: ActiveCodexTurn | null;
  onCompletedTurnId: (turnId: string | null) => void;
}

export function dispatchCodexNotification(
  notification: JsonRpcNotification,
  context: CodexNotificationContext,
): void {
  const turn = context.activeTurn;
  if (!turn) {
    return;
  }
  const params = asRecord(notification.params);
  const incomingThreadId =
    typeof params["threadId"] === "string" ? params["threadId"] : "";
  if (
    context.vendorSessionId &&
    incomingThreadId.length > 0 &&
    incomingThreadId !== context.vendorSessionId
  ) {
    return;
  }
  const timestamp = new Date().toISOString();

  if (notification.method === "item/agentMessage/delta") {
    const delta = typeof params["delta"] === "string" ? params["delta"] : "";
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

  if (
    notification.method === "item/reasoning/summaryTextDelta" ||
    notification.method === "item/reasoning/textDelta"
  ) {
    const delta = typeof params["delta"] === "string" ? params["delta"] : "";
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

  if (notification.method === "thread/tokenUsage/updated") {
    const tokenUsage = asRecord(params["tokenUsage"]);
    const total = asRecord(tokenUsage["total"]);
    const last = asRecord(tokenUsage["last"]);
    const source =
      typeof total["inputTokens"] === "number" && Number.isFinite(total["inputTokens"])
        ? total
        : last;
    const inputTokens =
      typeof source["inputTokens"] === "number" && Number.isFinite(source["inputTokens"])
        ? Math.max(0, Math.round(source["inputTokens"]))
        : 0;
    const outputTokens =
      typeof source["outputTokens"] === "number" && Number.isFinite(source["outputTokens"])
        ? Math.max(0, Math.round(source["outputTokens"]))
        : 0;
    const cachedTokens =
      typeof source["cachedInputTokens"] === "number" && Number.isFinite(source["cachedInputTokens"])
        ? Math.max(0, Math.round(source["cachedInputTokens"]))
        : 0;
    if (inputTokens > 0 || outputTokens > 0 || cachedTokens > 0) {
      turn.latestUsage = { inputTokens, outputTokens, cachedTokens };
    }
    return;
  }

  if (notification.method === "item/mcpToolCall/progress") {
    const callId = typeof params["itemId"] === "string" ? params["itemId"] : "unknown";
    const message = typeof params["message"] === "string" ? params["message"] : "";
    if (message.length > 0) {
      turn.onEvent({
        type: "tool_output",
        threadId: turn.threadId,
        branchId: turn.branchId,
        turnId: turn.turnId,
        callId,
        stream: "stdout",
        chunk: `${message}\n`,
        timestamp,
      });
    }
    return;
  }

  if (notification.method === "item/commandExecution/outputDelta") {
    const delta = typeof params["delta"] === "string" ? params["delta"] : "";
    const callId =
      typeof params["itemId"] === "string" ? params["itemId"] : "unknown";
    if (delta.length > 0) {
      turn.onEvent({
        type: "tool_output",
        threadId: turn.threadId,
        branchId: turn.branchId,
        turnId: turn.turnId,
        callId,
        stream: "stdout",
        chunk: delta,
        timestamp,
      });
    }
    return;
  }

  if (notification.method === "item/started") {
    const item = asRecord(params["item"]);
    const itemType = typeof item["type"] === "string" ? item["type"] : "";
    const callId = typeof item["id"] === "string" ? item["id"] : randomUUID();
    if (itemType === "commandExecution") {
      turn.onEvent({
        type: "tool_started",
        threadId: turn.threadId,
        branchId: turn.branchId,
        turnId: turn.turnId,
        callId,
        toolName: "bash",
        arguments: {
          command: typeof item["command"] === "string" ? item["command"] : "",
        },
        timestamp,
      });
    } else if (itemType === "fileChange") {
      turn.onEvent({
        type: "tool_started",
        threadId: turn.threadId,
        branchId: turn.branchId,
        turnId: turn.turnId,
        callId,
        toolName: "file_change",
        arguments: {},
        timestamp,
      });
    } else if (itemType === "webSearch") {
      const action = asRecord(item["action"]);
      const query =
        typeof item["query"] === "string" && item["query"].trim().length > 0
          ? item["query"].trim()
          : typeof action["query"] === "string"
            ? action["query"].trim()
            : "";
      turn.onEvent({
        type: "tool_started",
        threadId: turn.threadId,
        branchId: turn.branchId,
        turnId: turn.turnId,
        callId,
        toolName: "web_search",
        arguments: query ? { query } : {},
        timestamp,
      });
    } else if (itemType === "mcpToolCall") {
      const serverName = typeof item["server"] === "string" ? item["server"] : "mcp";
      const toolName = typeof item["tool"] === "string" ? item["tool"] : "tool";
      turn.onEvent({
        type: "tool_started",
        threadId: turn.threadId,
        branchId: turn.branchId,
        turnId: turn.turnId,
        callId,
        toolName: `${serverName}.${toolName}`,
        arguments: asRecord(item["arguments"]),
        timestamp,
      });
    } else if (itemType === "collabAgentToolCall") {
      const role =
        typeof item["tool"] === "string" && item["tool"].length > 0
          ? item["tool"]
          : "Subagent";
      const model = typeof item["model"] === "string" ? item["model"] : undefined;
      const effort =
        typeof item["reasoningEffort"] === "string" ? item["reasoningEffort"] : undefined;
      turn.subagentStarts.set(callId, { role, model, effort, startedAtMs: Date.now() });
      turn.onEvent({
        type: "subagent_event",
        threadId: turn.threadId,
        branchId: turn.branchId,
        turnId: turn.turnId,
        subagentId: callId,
        role,
        model,
        effort,
        status: "started",
        timestamp,
      });
    }
    return;
  }

  if (notification.method === "item/completed") {
    const item = asRecord(params["item"]);
    const itemType = typeof item["type"] === "string" ? item["type"] : "";
    const callId = typeof item["id"] === "string" ? item["id"] : "unknown";
    if (itemType === "commandExecution") {
      const statusText =
        typeof item["status"] === "string" ? item["status"] : "completed";
      const exitCode =
        typeof item["exitCode"] === "number" ? item["exitCode"] : undefined;
      turn.onEvent({
        type: "tool_finished",
        threadId: turn.threadId,
        branchId: turn.branchId,
        turnId: turn.turnId,
        callId,
        status: statusText === "declined" ? "blocked" : statusText === "failed" ? "error" : "ok",
        exitCode,
        summary: typeof item["command"] === "string" ? item["command"] : "",
        timestamp,
      });
    } else if (itemType === "fileChange") {
      const changes = Array.isArray(item["changes"]) ? item["changes"] : [];
      for (const rawChange of changes) {
        const change = asRecord(rawChange);
        const filePath =
          typeof change["path"] === "string" ? change["path"] : "unknown";
        const patchText =
          typeof change["diff"] === "string" ? change["diff"] : "";
        const { additions, deletions } = countPatchDiffStats(patchText);
        turn.onEvent({
          type: "file_diff",
          threadId: turn.threadId,
          branchId: turn.branchId,
          turnId: turn.turnId,
          filePath,
          patch: patchText,
          additions,
          deletions,
          timestamp,
        });
      }
      const fileChangeStatus =
        typeof item["status"] === "string" ? item["status"] : "completed";
      turn.onEvent({
        type: "tool_finished",
        threadId: turn.threadId,
        branchId: turn.branchId,
        turnId: turn.turnId,
        callId,
        status:
          fileChangeStatus === "declined"
            ? "blocked"
            : fileChangeStatus === "failed"
              ? "error"
              : "ok",
        summary: `${changes.length} file(s)`,
        timestamp,
      });
    } else if (itemType === "webSearch") {
      const query = typeof item["query"] === "string" ? item["query"] : "";
      const sources = extractCodexWebSources(item["results"]);
      turn.onEvent({
        type: "tool_finished",
        threadId: turn.threadId,
        branchId: turn.branchId,
        turnId: turn.turnId,
        callId,
        status: "ok",
        summary: query,
        sources: sources.length > 0 ? sources : undefined,
        timestamp,
      });
    } else if (itemType === "mcpToolCall") {
      const statusText = typeof item["status"] === "string" ? item["status"] : "completed";
      const errorRecord = asRecord(item["error"]);
      const errorText = typeof errorRecord["message"] === "string" ? errorRecord["message"] : "";
      const resultText = extractCodexMcpText(asRecord(item["result"]));
      const outputText = errorText || resultText;
      const truncated = outputText.length > 16_384;
      const finalOutput = truncated ? outputText.slice(-16_384) : outputText;
      turn.onEvent({
        type: "tool_finished",
        threadId: turn.threadId,
        branchId: turn.branchId,
        turnId: turn.turnId,
        callId,
        status: statusText === "failed" || errorText.length > 0 ? "error" : "ok",
        summary: errorText || finalOutput.slice(0, 200),
        output: finalOutput || undefined,
        outputTruncated: truncated || undefined,
        timestamp,
      });
    } else if (itemType === "contextCompaction") {
      turn.onEvent({
        type: "context_compacted",
        threadId: turn.threadId,
        branchId: turn.branchId,
        turnId: turn.turnId,
        summary: "Context automatically compacted",
        timestamp,
      });
    } else if (itemType === "collabAgentToolCall") {
      const started = turn.subagentStarts.get(callId);
      turn.subagentStarts.delete(callId);
      const role =
        started?.role ??
        (typeof item["tool"] === "string" && item["tool"].length > 0 ? item["tool"] : "Subagent");
      const model = started?.model ?? (typeof item["model"] === "string" ? item["model"] : undefined);
      const effort =
        started?.effort ??
        (typeof item["reasoningEffort"] === "string" ? item["reasoningEffort"] : undefined);
      const statusText = typeof item["status"] === "string" ? item["status"] : "completed";
      const statesRecord = asRecord(item["agentsStates"]);
      const messages: string[] = [];
      for (const stateValue of Object.values(statesRecord)) {
        const stateRec = asRecord(stateValue);
        if (typeof stateRec["message"] === "string" && stateRec["message"].trim().length > 0) {
          messages.push(stateRec["message"].trim());
        }
      }
      const finalText = messages.join("\n\n") || (typeof item["prompt"] === "string" ? item["prompt"] : "");
      const durationMs = started ? Math.max(0, Date.now() - started.startedAtMs) : undefined;
      turn.onEvent({
        type: "subagent_event",
        threadId: turn.threadId,
        branchId: turn.branchId,
        turnId: turn.turnId,
        subagentId: callId,
        role,
        model,
        effort,
        status: statusText === "failed" || statusText === "interrupted" ? "failed" : "completed",
        finalText: finalText || undefined,
        durationMs,
        timestamp,
      });
    }
    return;
  }

  if (notification.method === "turn/completed") {
    const completedTurn = asRecord(params["turn"]);
    const completedTurnId =
      typeof completedTurn["id"] === "string" ? completedTurn["id"] : "";
    if (
      turn.codexTurnId &&
      completedTurnId.length > 0 &&
      completedTurnId !== turn.codexTurnId
    ) {
      return;
    }
    if (turn.completedEmitted) {
      return;
    }
    turn.completedEmitted = true;
    const statusText =
      typeof completedTurn["status"] === "string"
        ? completedTurn["status"]
        : "completed";
    const turnError = asRecord(completedTurn["error"]);
    const errorMessage =
      typeof turnError["message"] === "string"
        ? turnError["message"]
        : undefined;
    const resolvedStatus =
      statusText === "interrupted"
        ? "cancelled"
        : statusText === "failed"
          ? "failed"
          : "completed";
    if (resolvedStatus === "completed") {
      context.onCompletedTurnId(
        completedTurnId.length > 0 ? completedTurnId : turn.codexTurnId,
      );
    }
    turn.onEvent({
      type: "turn_completed",
      threadId: turn.threadId,
      branchId: turn.branchId,
      turnId: turn.turnId,
      status: resolvedStatus,
      usage: turn.latestUsage ?? undefined,
      errorMessage,
      timestamp,
    });
    turn.resolveDone();
  }
}
