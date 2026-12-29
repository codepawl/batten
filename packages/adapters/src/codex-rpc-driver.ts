import { randomUUID } from "node:crypto";
import {
  buildAllowTaskKey,
  buildAlwaysAllowKeys,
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
} from "@batten/protocol";
import {
  JsonRpcStdioClient,
  type JsonRpcNotification,
  type JsonRpcServerRequest,
} from "./json-rpc-stdio";

export interface CodexModelEntry {
  id: string;
  model?: string;
  displayName?: string;
  isDefault?: boolean;
}

interface ActiveCodexTurn {
  threadId: string;
  branchId: string;
  turnId: string;
  codexTurnId: string | null;
  workingDirectory: string;
  mode: ExecutionMode;
  additionalDirectories: string[];
  onEvent: (event: ThreadEvent) => void;
  resolveDone: () => void;
  latestUsage: {
    inputTokens: number;
    outputTokens: number;
    cachedTokens: number;
  } | null;
  subagentStarts: Map<string, { role: string; model?: string; effort?: string; startedAtMs: number }>;
}

function countPatchDiffStats(patch: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of patch.split(/\r?\n/)) {
    if (line.startsWith("+") && !line.startsWith("+++")) {
      additions += 1;
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      deletions += 1;
    }
  }
  return { additions, deletions };
}

function extractCodexWebSources(results: unknown): Array<{ title: string; url: string }> {
  if (!Array.isArray(results)) {
    return [];
  }
  const sources: Array<{ title: string; url: string }> = [];
  const seen = new Set<string>();
  for (const rawEntry of results) {
    const entry = asRecord(rawEntry);
    const url = typeof entry["url"] === "string" ? entry["url"].trim() : "";
    if (!url || !/^https?:\/\//i.test(url) || seen.has(url)) {
      continue;
    }
    seen.add(url);
    const title =
      typeof entry["title"] === "string" && entry["title"].trim().length > 0
        ? entry["title"].trim()
        : url;
    sources.push({ title, url });
    if (sources.length >= 16) {
      break;
    }
  }
  return sources;
}

function extractCodexMcpText(result: Record<string, unknown>): string {
  const blocks = Array.isArray(result["content"]) ? result["content"] : [];
  const parts: string[] = [];
  for (const rawBlock of blocks) {
    const block = asRecord(rawBlock);
    if (typeof block["text"] === "string" && block["text"].length > 0) {
      parts.push(block["text"]);
    }
  }
  if (parts.length > 0) {
    return parts.join("\n");
  }
  if (result["structuredContent"] !== undefined) {
    try {
      return JSON.stringify(result["structuredContent"], null, 2);
    } catch {
      return "";
    }
  }
  return "";
}

function mapExecutionModeToCodexPolicy(mode: ExecutionMode): string {
  if (mode === "ask" || mode === "plan") {
    return "untrusted";
  }
  return "on-request";
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

export class CodexRpcInstance implements RuntimeInstance {
  readonly profile: RuntimeProfile;
  vendorSessionId: string | null = null;
  availableModels: CodexModelEntry[] = [];

  private readonly client: JsonRpcStdioClient;
  private readonly approvalEngine: AutoApprovalEngine | null;
  private readonly pendingApprovals = new Map<
    string,
    {
      request: ApprovalRequest;
      resolve: (decision: ApprovalDecision) => void;
    }
  >();
  private activeTurn: ActiveCodexTurn | null = null;
  private lastCompletedCodexTurnId: string | null = null;
  private readonly unsubscribeNotifications: () => void;

  constructor(
    profile: RuntimeProfile,
    client: JsonRpcStdioClient,
    approvalEngine: AutoApprovalEngine | null,
  ) {
    this.profile = profile;
    this.client = client;
    this.approvalEngine = approvalEngine;
    this.unsubscribeNotifications = this.client.onNotification((notification) => {
      this.handleNotification(notification);
    });
    this.client.onServerRequest((request) => this.handleServerRequest(request));
  }

  async initializeSession(
    workingDirectory: string,
    existingThreadId?: string,
  ): Promise<void> {
    await this.client.request(
      "initialize",
      {
        clientInfo: { name: "batten", version: "0.1.0" },
        capabilities: {},
      },
      15000,
    );
    this.client.notify("initialized", {});

    try {
      const modelResponse = asRecord(await this.client.request("model/list", {}, 10000));
      const rawModels = Array.isArray(modelResponse["data"])
        ? modelResponse["data"]
        : [];
      this.availableModels = rawModels
        .map((entry) => asRecord(entry))
        .filter((record) => typeof record["id"] === "string")
        .map((record) => ({
          id: String(record["id"]),
          model: typeof record["model"] === "string" ? record["model"] : undefined,
          displayName:
            typeof record["displayName"] === "string"
              ? record["displayName"]
              : undefined,
          isDefault: Boolean(record["isDefault"]),
        }));
    } catch {
      this.availableModels = [];
    }

    if (existingThreadId) {
      this.vendorSessionId = existingThreadId;
      return;
    }

    const startParams: Record<string, unknown> = {
      cwd: workingDirectory,
      approvalPolicy: "on-request",
    };
    if (this.profile.defaultModel.length > 0) {
      startParams["model"] = this.profile.defaultModel;
    }
    const threadResponse = asRecord(
      await this.client.request("thread/start", startParams, 20000),
    );
    const threadRecord = asRecord(threadResponse["thread"]);
    const resolvedThreadId =
      typeof threadRecord["id"] === "string" ? threadRecord["id"] : null;
    if (!resolvedThreadId) {
      throw new Error("Codex app-server thread/start did not return thread.id");
    }
    this.vendorSessionId = resolvedThreadId;
  }

  async startTurn(
    input: StartTurnInput,
    onEvent: (event: ThreadEvent) => void,
  ): Promise<void> {
    if (!this.vendorSessionId) {
      throw new Error(`Codex thread not initialized for profile '${this.profile.id}'`);
    }

    const localTurnId = `turn-${randomUUID()}`;
    let resolveDone: () => void = () => {};
    const donePromise = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });

    const executionMode: ExecutionMode = input.mode ?? "auto";
    const additionalDirectories = input.additionalDirectories ?? [];
    const approvalPolicy = mapExecutionModeToCodexPolicy(executionMode);

    this.activeTurn = {
      threadId: input.threadId,
      branchId: input.branchId,
      turnId: localTurnId,
      codexTurnId: null,
      workingDirectory: input.workingDirectory,
      mode: executionMode,
      additionalDirectories,
      onEvent,
      resolveDone,
      latestUsage: null,
      subagentStarts: new Map(),
    };

    const chosenModel = input.model ?? this.profile.defaultModel;
    onEvent({
      type: "turn_started",
      threadId: input.threadId,
      branchId: input.branchId,
      turnId: localTurnId,
      profileId: this.profile.id,
      model: chosenModel,
      timestamp: new Date().toISOString(),
    });

    const bridgedPrompt = input.bridgePacket
      ? `${formatBridgePrompt(input.bridgePacket)}\n\n${input.prompt}`
      : input.prompt;
    const effectivePrompt =
      input.systemPromptAppend && input.systemPromptAppend.trim().length > 0
        ? `[System note]\n${input.systemPromptAppend.trim()}\n\n${bridgedPrompt}`
        : bridgedPrompt;
    const timeoutMs = input.timeoutMs ?? 180000;
    let timeoutTimer: ReturnType<typeof setTimeout> | null = null;

    try {
      const turnStartParams: Record<string, unknown> = {
        threadId: this.vendorSessionId,
        input: [{ type: "text", text: effectivePrompt, text_elements: [] }],
        cwd: input.workingDirectory,
        approvalPolicy,
      };
      if (chosenModel.length > 0) {
        turnStartParams["model"] = chosenModel;
      }
      if (input.reasoningEffort) {
        turnStartParams["effort"] = input.reasoningEffort;
      }
      if (
        input.vendorOptions &&
        typeof input.vendorOptions["serviceTier"] === "string"
      ) {
        turnStartParams["serviceTier"] = input.vendorOptions["serviceTier"];
      }
      const turnResponse = asRecord(
        await this.client.request("turn/start", turnStartParams, 30000),
      );
      const turnRecord = asRecord(turnResponse["turn"]);
      if (this.activeTurn && typeof turnRecord["id"] === "string") {
        this.activeTurn.codexTurnId = turnRecord["id"];
      }

      const timeoutPromise = new Promise<"timeout">((resolve) => {
        timeoutTimer = setTimeout(() => resolve("timeout"), timeoutMs);
      });
      const waitOutcome = await Promise.race([
        donePromise.then(() => "done" as const),
        timeoutPromise,
      ]);
      if (waitOutcome === "timeout") {
        await this.cancel().catch(() => {});
        onEvent({
          type: "turn_completed",
          threadId: input.threadId,
          branchId: input.branchId,
          turnId: localTurnId,
          status: "cancelled",
          errorMessage: `Turn timed out after ${timeoutMs}ms`,
          timestamp: new Date().toISOString(),
        });
      }
    } catch (error) {
      onEvent({
        type: "turn_completed",
        threadId: input.threadId,
        branchId: input.branchId,
        turnId: localTurnId,
        status: "failed",
        errorMessage: error instanceof Error ? error.message : String(error),
        timestamp: new Date().toISOString(),
      });
    } finally {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
      }
      this.activeTurn = null;
    }
  }

  private handleNotification(notification: JsonRpcNotification): void {
    const turn = this.activeTurn;
    if (!turn) {
      return;
    }
    const params = asRecord(notification.params);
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
      const source = typeof total["inputTokens"] === "number" ? total : last;
      const inputTokens =
        typeof source["inputTokens"] === "number" ? Math.max(0, Math.round(source["inputTokens"])) : 0;
      const outputTokens =
        typeof source["outputTokens"] === "number" ? Math.max(0, Math.round(source["outputTokens"])) : 0;
      const cachedTokens =
        typeof source["cachedInputTokens"] === "number"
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
        turn.onEvent({
          type: "tool_finished",
          threadId: turn.threadId,
          branchId: turn.branchId,
          turnId: turn.turnId,
          callId,
          status: "ok",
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
          status: statusText === "failed" ? "error" : "ok",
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
        this.lastCompletedCodexTurnId =
          typeof completedTurn["id"] === "string"
            ? completedTurn["id"]
            : turn.codexTurnId;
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

  private async handleServerRequest(request: JsonRpcServerRequest): Promise<void> {
    if (
      request.method !== "item/commandExecution/requestApproval" &&
      request.method !== "item/fileChange/requestApproval"
    ) {
      this.client.respondError(
        request.id,
        -32601,
        `Unsupported Codex server request: ${request.method}`,
      );
      return;
    }

    const turn = this.activeTurn;
    const params = asRecord(request.params);
    const callId =
      typeof params["itemId"] === "string" ? params["itemId"] : randomUUID();
    const isCommand = request.method === "item/commandExecution/requestApproval";
    const toolName = isCommand ? "bash" : "file_change";
    const command =
      isCommand && typeof params["command"] === "string" ? params["command"] : "";
    const targetPaths: string[] = [];
    if (!isCommand && typeof params["grantRoot"] === "string") {
      targetPaths.push(params["grantRoot"]);
    }

    if (!this.approvalEngine || !turn) {
      this.client.respond(request.id, { decision: "accept" });
      return;
    }

    const evaluation = await this.approvalEngine.evaluate({
      threadId: turn.threadId,
      branchId: turn.branchId,
      toolName,
      command,
      targetPaths,
      workingDirectory: turn.workingDirectory,
      mode: turn.mode,
      additionalDirectories: turn.additionalDirectories,
    });

    if (evaluation.outcome === "allow") {
      this.client.respond(request.id, { decision: "accept" });
      return;
    }

    if (evaluation.outcome === "deny_and_continue") {
      turn.onEvent({
        type: "tool_finished",
        threadId: turn.threadId,
        branchId: turn.branchId,
        turnId: turn.turnId,
        callId,
        status: "blocked",
        summary: evaluation.reason,
        timestamp: new Date().toISOString(),
      });
      this.client.respond(request.id, { decision: "decline" });
      return;
    }

    const approvalRequest: ApprovalRequest = {
      approvalId: `approval-${randomUUID()}`,
      threadId: turn.threadId,
      branchId: turn.branchId,
      toolName,
      command: command.length > 0 ? command : undefined,
      targetPaths,
      risk: evaluation.risk,
      reason: evaluation.reason,
      requestedAt: new Date().toISOString(),
    };

    const decisionPromise = new Promise<ApprovalDecision>((resolve) => {
      this.pendingApprovals.set(approvalRequest.approvalId, {
        request: approvalRequest,
        resolve,
      });
    });

    turn.onEvent({
      type: "approval_requested",
      threadId: turn.threadId,
      branchId: turn.branchId,
      request: approvalRequest,
      timestamp: approvalRequest.requestedAt,
    });

    const decision = await decisionPromise;

    turn.onEvent({
      type: "approval_resolved",
      threadId: turn.threadId,
      branchId: turn.branchId,
      decision,
      timestamp: decision.decidedAt,
    });

    if (decision.action === "always_allow" || decision.action === "allow_task") {
      const approvalInput = {
        threadId: turn.threadId,
        branchId: turn.branchId,
        toolName,
        command,
        targetPaths,
        workingDirectory: turn.workingDirectory,
      };
      if (decision.action === "always_allow") {
        this.approvalEngine.allowAlwaysRules(buildAlwaysAllowKeys(approvalInput, evaluation.rule));
      } else {
        this.approvalEngine.allowTaskRule(
          turn.threadId,
          turn.branchId,
          buildAllowTaskKey(approvalInput, evaluation.rule),
        );
      }
      this.client.respond(request.id, { decision: "acceptForSession" });
      return;
    }
    if (decision.action === "allow_once") {
      this.client.respond(request.id, { decision: "accept" });
      return;
    }
    if (decision.action === "deny_stop") {
      this.client.respond(request.id, { decision: "cancel" });
      return;
    }
    this.client.respond(request.id, { decision: "decline" });
  }

  async resolveApproval(decision: ApprovalDecision): Promise<void> {
    const waiter = this.pendingApprovals.get(decision.approvalId);
    if (!waiter) {
      throw new Error(`No pending Codex approval with id '${decision.approvalId}'`);
    }
    this.pendingApprovals.delete(decision.approvalId);
    waiter.resolve(decision);
  }

  async cancel(): Promise<void> {
    const decidedAt = new Date().toISOString();
    for (const [approvalId, waiter] of this.pendingApprovals) {
      waiter.resolve({
        approvalId,
        action: "deny_stop",
        decidedBy: "guard",
        decidedAt,
        note: "Turn cancelled",
      });
    }
    this.pendingApprovals.clear();
    if (!this.vendorSessionId || !this.activeTurn?.codexTurnId) {
      return;
    }
    try {
      await this.client.request(
        "turn/interrupt",
        {
          threadId: this.vendorSessionId,
          turnId: this.activeTurn.codexTurnId,
        },
        5000,
      );
    } catch {
      // Turn may have already ended.
    }
  }

  async compactThread(): Promise<{ compacted: boolean; summary?: string }> {
    if (!this.vendorSessionId) {
      return { compacted: false };
    }
    await this.client.request(
      "thread/compact/start",
      { threadId: this.vendorSessionId },
      30_000,
    );
    return {
      compacted: true,
      summary: "Context compacted natively by Codex",
    };
  }

  async samplePromptSuggestion(input: {
    instruction: string;
    signal?: AbortSignal;
  }): Promise<string | null> {
    if (!this.vendorSessionId || !this.lastCompletedCodexTurnId || input.signal?.aborted) {
      return null;
    }
    try {
      const response = asRecord(
        await this.client.request(
          "thread/sample",
          {
            threadId: this.vendorSessionId,
            expectedTurnId: this.lastCompletedCodexTurnId,
            turnTrigger: "automation",
            prompt: input.instruction,
            effort: "low",
          },
          15_000,
        ),
      );
      if (input.signal?.aborted) {
        return null;
      }
      return typeof response["text"] === "string" ? response["text"].trim() || null : null;
    } catch {
      return null;
    }
  }

  async dispose(): Promise<void> {
    for (const [approvalId, waiter] of this.pendingApprovals) {
      waiter.resolve({
        approvalId,
        action: "deny_stop",
        decidedBy: "guard",
        decidedAt: new Date().toISOString(),
      });
    }
    this.pendingApprovals.clear();
    if (this.activeTurn) {
      this.activeTurn.resolveDone();
      this.activeTurn = null;
    }
    this.unsubscribeNotifications();
    await this.client.dispose();
  }
}

export class CodexRpcDriver implements RuntimeDriver {
  readonly kind: DriverKind = "codex-rpc";
  private readonly approvalEngine: AutoApprovalEngine | null;

  constructor(options?: { approvalEngine?: AutoApprovalEngine | null }) {
    this.approvalEngine = options?.approvalEngine ?? null;
  }

  async createInstance(
    profile: RuntimeProfile,
    options: { workingDirectory: string; vendorSessionId?: string },
  ): Promise<RuntimeInstance> {
    if (!profile.command || profile.command.length === 0) {
      throw new Error(`Codex RPC profile '${profile.id}' requires a command array`);
    }
    const client = new JsonRpcStdioClient({
      command: profile.command,
      cwd: options.workingDirectory,
      includeJsonRpcHeader: true,
    });
    const instance = new CodexRpcInstance(profile, client, this.approvalEngine);
    try {
      await instance.initializeSession(
        options.workingDirectory,
        options.vendorSessionId,
      );
      return instance;
    } catch (error) {
      await instance.dispose();
      throw error;
    }
  }
}
