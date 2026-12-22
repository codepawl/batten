import { randomUUID } from "node:crypto";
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
          turn.onEvent({
            type: "file_diff",
            threadId: turn.threadId,
            branchId: turn.branchId,
            turnId: turn.turnId,
            filePath,
            patch: patchText,
            additions: 0,
            deletions: 0,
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
      turn.onEvent({
        type: "turn_completed",
        threadId: turn.threadId,
        branchId: turn.branchId,
        turnId: turn.turnId,
        status:
          statusText === "interrupted"
            ? "cancelled"
            : statusText === "failed"
              ? "failed"
              : "completed",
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

    if (decision.action === "allow_task") {
      const ruleKey = buildAllowTaskKey(
        {
          threadId: turn.threadId,
          branchId: turn.branchId,
          toolName,
          command,
          targetPaths,
          workingDirectory: turn.workingDirectory,
        },
        evaluation.rule,
      );
      this.approvalEngine.allowTaskRule(turn.threadId, turn.branchId, ruleKey);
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
