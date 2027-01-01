import { randomUUID } from "node:crypto";
import { AutoApprovalEngine, formatBridgePrompt } from "@batten/core";
import type {
  ApprovalDecision,
  ExecutionMode,
  RuntimeInstance,
  RuntimeProfile,
  StartTurnInput,
  ThreadEvent,
} from "@batten/protocol";
import {
  asRecord,
  cancelPendingApprovals,
  evaluateAndAwaitApproval,
  type PendingApprovalWaiter,
} from "../driver-utils";
import {
  JsonRpcStdioClient,
  type JsonRpcServerRequest,
} from "../json-rpc-stdio";
import { dispatchCodexNotification } from "./notifications";
import {
  extractCodexApprovalContext,
  mapExecutionModeToCodexPolicy,
  type ActiveCodexTurn,
  type CodexModelEntry,
} from "./protocol";

type CodexActiveTurn = ActiveCodexTurn & { readOnly: boolean };

export class CodexRpcInstance implements RuntimeInstance {
  readonly profile: RuntimeProfile;
  vendorSessionId: string | null = null;
  availableModels: CodexModelEntry[] = [];

  private readonly client: JsonRpcStdioClient;
  private readonly approvalEngine: AutoApprovalEngine | null;
  private readonly pendingApprovals = new Map<string, PendingApprovalWaiter>();
  private activeTurn: CodexActiveTurn | null = null;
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
      dispatchCodexNotification(notification, {
        vendorSessionId: this.vendorSessionId,
        activeTurn: this.activeTurn,
        onCompletedTurnId: (turnId) => {
          this.lastCompletedCodexTurnId = turnId;
        },
      });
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
    if (this.activeTurn) {
      throw new Error(`Codex turn already in progress for profile '${this.profile.id}'`);
    }

    const localTurnId = `turn-${randomUUID()}`;
    let resolveDone: () => void = () => {};
    const donePromise = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });

    const executionMode: ExecutionMode = input.readOnly ? "plan" : (input.mode ?? "auto");
    const additionalDirectories = input.additionalDirectories ?? [];
    const approvalPolicy = mapExecutionModeToCodexPolicy(executionMode);

    this.activeTurn = {
      threadId: input.threadId,
      branchId: input.branchId,
      turnId: localTurnId,
      codexTurnId: null,
      workingDirectory: input.workingDirectory,
      mode: executionMode,
      readOnly: Boolean(input.readOnly),
      additionalDirectories,
      onEvent,
      resolveDone,
      completedEmitted: false,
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
        if (this.activeTurn && !this.activeTurn.completedEmitted) {
          this.activeTurn.completedEmitted = true;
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
      }
    } catch (error) {
      if (this.activeTurn && !this.activeTurn.completedEmitted) {
        this.activeTurn.completedEmitted = true;
        onEvent({
          type: "turn_completed",
          threadId: input.threadId,
          branchId: input.branchId,
          turnId: localTurnId,
          status: "failed",
          errorMessage: error instanceof Error ? error.message : String(error),
          timestamp: new Date().toISOString(),
        });
      }
    } finally {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
      }
      cancelPendingApprovals(this.pendingApprovals, "Turn ended");
      if (this.activeTurn?.turnId === localTurnId) {
        this.activeTurn = null;
      }
    }
  }

  private async handleServerRequest(request: JsonRpcServerRequest): Promise<void> {
    const isElicitation = request.method === "mcpServer/elicitation/request";
    if (
      request.method !== "item/commandExecution/requestApproval" &&
      request.method !== "item/fileChange/requestApproval" &&
      !isElicitation
    ) {
      this.client.respondError(
        request.id,
        -32601,
        `Unsupported Codex server request: ${request.method}`,
      );
      return;
    }

    const respondApproval = (
      decision: "accept" | "acceptForSession" | "decline" | "cancel",
    ): void => {
      if (isElicitation) {
        const action =
          decision === "accept" || decision === "acceptForSession"
            ? "accept"
            : decision === "cancel"
              ? "cancel"
              : "decline";
        this.client.respond(
          request.id,
          action === "accept" ? { action, content: {} } : { action, content: null },
        );
        return;
      }
      this.client.respond(request.id, { decision });
    };

    const turn = this.activeTurn;
    const params = asRecord(request.params);
    const incomingThreadId =
      typeof params["threadId"] === "string" ? params["threadId"] : "";
    const incomingTurnId =
      typeof params["turnId"] === "string" ? params["turnId"] : "";
    if (
      !turn ||
      (this.vendorSessionId &&
        incomingThreadId.length > 0 &&
        incomingThreadId !== this.vendorSessionId) ||
      (turn.codexTurnId &&
        incomingTurnId.length > 0 &&
        incomingTurnId !== turn.codexTurnId)
    ) {
      respondApproval("decline");
      return;
    }

    const callId =
      typeof params["itemId"] === "string" ? params["itemId"] : randomUUID();
    const approvalCtx = extractCodexApprovalContext(request.method, params);
    const effectiveEngine =
      this.approvalEngine ?? (turn.readOnly ? new AutoApprovalEngine() : null);
    if (!effectiveEngine) {
      respondApproval("accept");
      return;
    }

    try {
      const outcome = await evaluateAndAwaitApproval({
        approvalEngine: effectiveEngine,
        pendingApprovals: this.pendingApprovals,
        threadId: turn.threadId,
        branchId: turn.branchId,
        turnId: turn.turnId,
        callId,
        toolName: isElicitation ? "mcp_call" : approvalCtx.toolName,
        mcpToolName: approvalCtx.mcpToolName || undefined,
        command: approvalCtx.command,
        targetPaths: approvalCtx.targetPaths,
        workingDirectory: approvalCtx.cwd ?? turn.workingDirectory,
        mode: turn.mode,
        readOnly: turn.readOnly,
        additionalDirectories: turn.additionalDirectories,
        onEvent: turn.onEvent,
      });

      if (outcome.status === "allow") {
        respondApproval("accept");
        return;
      }
      if (outcome.status === "deny_and_continue") {
        respondApproval("decline");
        return;
      }
      if (outcome.decision.action === "always_allow") {
        respondApproval("acceptForSession");
        return;
      }
      if (
        outcome.decision.action === "allow_once" ||
        outcome.decision.action === "allow_task"
      ) {
        respondApproval("accept");
        return;
      }
      if (outcome.decision.action === "deny_stop") {
        respondApproval("cancel");
        return;
      }
      respondApproval("decline");
    } catch {
      respondApproval("decline");
    }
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
    cancelPendingApprovals(this.pendingApprovals, "Turn cancelled");
    const activeTurn = this.activeTurn;
    if (this.vendorSessionId && activeTurn?.codexTurnId) {
      try {
        await this.client.request(
          "turn/interrupt",
          {
            threadId: this.vendorSessionId,
            turnId: activeTurn.codexTurnId,
          },
          5000,
        );
      } catch {
        // Turn may have already ended.
      }
    }
    activeTurn?.resolveDone();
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
    cancelPendingApprovals(this.pendingApprovals);
    if (this.activeTurn) {
      this.activeTurn.resolveDone();
      this.activeTurn = null;
    }
    this.unsubscribeNotifications();
    await this.client.dispose();
  }
}
