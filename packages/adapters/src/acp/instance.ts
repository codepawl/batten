import { randomUUID } from "node:crypto";
import { AutoApprovalEngine, formatBridgePrompt } from "@batten/core";
import {
  clampEffortToSupported,
  ReasoningEffortSchema,
  type ApprovalDecision,
  type ExecutionMode,
  type ReasoningEffort,
  type RuntimeInstance,
  type RuntimeProfile,
  type StartTurnInput,
  type ThreadEvent,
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
import { dispatchAcpNotification } from "./notifications";
import {
  extractCommandAndPaths,
  findConfigOptionValues,
  mapExecutionModeToAcp,
  parseUsageRecord,
  pickOptionId,
  type AcpLastTurnMeta,
  type AcpModelEntry,
  type AcpNewSessionResult,
  type AcpPermissionOption,
  type ActiveTurnState,
} from "./protocol";

type AcpActiveTurn = ActiveTurnState & { readOnly: boolean };

export class AcpInstance implements RuntimeInstance {
  readonly profile: RuntimeProfile;
  vendorSessionId: string | null = null;
  availableModels: AcpModelEntry[] = [];
  configOptions: Array<Record<string, unknown>> = [];
  modes: Record<string, unknown> | null = null;

  private readonly client: JsonRpcStdioClient;
  private readonly approvalEngine: AutoApprovalEngine | null;
  private readonly pendingApprovals = new Map<string, PendingApprovalWaiter>();
  private activeTurn: AcpActiveTurn | null = null;
  private lastTurnMeta: AcpLastTurnMeta | null = null;
  private currentModelId: string | null = null;
  private lastSystemPromptAppend = "";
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
      dispatchAcpNotification(notification, {
        activeTurn: this.activeTurn,
        lastTurnMeta: this.lastTurnMeta,
        applyConfigOptions: (configOptions) => this.applyConfigOptions(configOptions),
      });
    });
    this.client.onServerRequest((request) => this.handleServerRequest(request));
  }

  async initializeSession(
    workingDirectory: string,
    existingSessionId?: string,
  ): Promise<void> {
    await this.client.request(
      "initialize",
      {
        protocolVersion: 1,
        clientInfo: { name: "batten", version: "0.1.0" },
        clientCapabilities: { session: { promptSuggestions: true } },
      },
      15000,
    );

    if (existingSessionId) {
      try {
        const resumed = (await this.client.request(
          "session/resume",
          { sessionId: existingSessionId, cwd: workingDirectory, mcpServers: [] },
          15000,
        )) as Partial<AcpNewSessionResult>;
        this.applySessionResult({
          sessionId: resumed.sessionId ?? existingSessionId,
          models: resumed.models,
          configOptions: resumed.configOptions,
          modes: resumed.modes,
        });
        return;
      } catch {
        // Fall through to creating a fresh ACP session.
      }
    }

    const created = (await this.client.request(
      "session/new",
      { cwd: workingDirectory, mcpServers: [] },
      25000,
    )) as AcpNewSessionResult;
    this.applySessionResult(created);
  }

  private applySessionResult(result: AcpNewSessionResult): void {
    if (result.sessionId !== this.vendorSessionId) {
      this.lastSystemPromptAppend = "";
    }
    this.vendorSessionId = result.sessionId;
    this.availableModels = result.models?.availableModels ?? [];
    this.currentModelId = result.models?.currentModelId ?? null;
    this.configOptions = result.configOptions ?? [];
    this.modes = (result.modes as Record<string, unknown> | undefined) ?? null;
  }

  private applyConfigOptions(
    configOptions: Array<Record<string, unknown>> | undefined,
  ): void {
    if (!configOptions) {
      return;
    }
    this.configOptions = configOptions;
    const modelOption = configOptions.find((option) => option["id"] === "model");
    if (modelOption && typeof modelOption["currentValue"] === "string") {
      this.currentModelId = modelOption["currentValue"];
    }
  }

  private async setConfigOption(configId: string, value: string): Promise<boolean> {
    if (!this.vendorSessionId) {
      return false;
    }
    const response = asRecord(
      await this.client.request(
        "session/set_config_option",
        { sessionId: this.vendorSessionId, configId, value },
        10000,
      ),
    );
    if (Array.isArray(response["configOptions"])) {
      this.applyConfigOptions(
        response["configOptions"] as Array<Record<string, unknown>>,
      );
      return true;
    }
    return false;
  }

  private async applyTurnSettings(
    input: StartTurnInput,
    requestedModel: string | undefined,
  ): Promise<void> {
    if (!this.vendorSessionId) {
      return;
    }
    if (requestedModel && requestedModel !== this.currentModelId) {
      const hasFullModel = this.availableModels.some(
        (entry) => entry.modelId === requestedModel,
      );
      const hasBaseModel = findConfigOptionValues(this.configOptions, "model").includes(
        requestedModel,
      );
      if (hasBaseModel && !hasFullModel) {
        try {
          if (!(await this.setConfigOption("model", requestedModel))) {
            this.currentModelId = requestedModel;
          }
        } catch {
          // Ignore runtimes rejecting base model config option.
        }
      } else {
        try {
          await this.client.request(
            "session/set_model",
            { sessionId: this.vendorSessionId, modelId: requestedModel },
            10000,
          );
          this.currentModelId = requestedModel;
        } catch {
          // Fallback to base model config option when set_model is unavailable.
          try {
            if (!(await this.setConfigOption("model", requestedModel))) {
              this.currentModelId = requestedModel;
            }
          } catch {
            // Some ACP runtimes do not support dynamic model switching.
          }
        }
      }
    }

    if (input.reasoningEffort) {
      const typedRuntimeEfforts = findConfigOptionValues(
        this.configOptions,
        "thought_level",
      )
        .map((value) => ReasoningEffortSchema.safeParse(value))
        .filter((parsed): parsed is { success: true; data: ReasoningEffort } => parsed.success)
        .map((parsed) => parsed.data);
      const effectiveEffort =
        typedRuntimeEfforts.length > 0
          ? (clampEffortToSupported(input.reasoningEffort, typedRuntimeEfforts) ??
            input.reasoningEffort)
          : input.reasoningEffort;
      try {
        await this.setConfigOption("thought_level", effectiveEffort);
      } catch {
        // Some ACP runtimes do not support thought_level config options.
      }
    }

    const effectiveMode = input.readOnly ? "plan" : input.mode;
    if (effectiveMode) {
      try {
        await this.setConfigOption("mode", mapExecutionModeToAcp(effectiveMode));
      } catch {
        // Mode is still enforced locally by AutoApprovalEngine.
      }
    }
  }

  async startTurn(
    input: StartTurnInput,
    onEvent: (event: ThreadEvent) => void,
  ): Promise<void> {
    if (!this.vendorSessionId) {
      throw new Error(`ACP session not initialized for profile '${this.profile.id}'`);
    }
    if (this.activeTurn) {
      throw new Error(`ACP turn already in progress for profile '${this.profile.id}'`);
    }

    const turnId = `turn-${randomUUID()}`;
    const executionMode: ExecutionMode = input.readOnly ? "plan" : (input.mode ?? "auto");
    const additionalDirectories = input.additionalDirectories ?? [];
    this.lastTurnMeta = {
      threadId: input.threadId,
      branchId: input.branchId,
      turnId,
      onEvent,
    };
    this.activeTurn = {
      threadId: input.threadId,
      branchId: input.branchId,
      turnId,
      workingDirectory: input.workingDirectory,
      mode: executionMode,
      readOnly: Boolean(input.readOnly),
      additionalDirectories,
      onEvent,
      latestUsage: null,
      subagents: new Map(),
      toolNamesByCallId: new Map(),
    };

    try {
      const requestedModel = input.model ?? this.profile.defaultModel;
      await this.applyTurnSettings(input, requestedModel);

      onEvent({
        type: "turn_started",
        threadId: input.threadId,
        branchId: input.branchId,
        turnId,
        profileId: this.profile.id,
        model: this.currentModelId || requestedModel || "",
        timestamp: new Date().toISOString(),
      });

      const timeoutMs = input.timeoutMs ?? 180000;
      const bridgedPrompt = input.bridgePacket
        ? `${formatBridgePrompt(input.bridgePacket)}\n\n${input.prompt}`
        : input.prompt;
      const normalizedAppend = input.systemPromptAppend?.trim() ?? "";
      const shouldPrependNote =
        normalizedAppend.length > 0 && normalizedAppend !== this.lastSystemPromptAppend;
      const effectivePrompt = shouldPrependNote
        ? `[System note]\n${normalizedAppend}\n\n${bridgedPrompt}`
        : bridgedPrompt;
      const promptParams: Record<string, unknown> = {
        sessionId: this.vendorSessionId,
        prompt: [{ type: "text", text: effectivePrompt }],
      };
      if (normalizedAppend.length > 0) {
        promptParams["_meta"] = {
          antigravity: {
            systemPrompt: {
              append: input.systemPromptAppend,
            },
          },
        };
      }

      try {
        const promptResult = asRecord(
          await this.client.request("session/prompt", promptParams, timeoutMs),
        );
        if (shouldPrependNote) {
          this.lastSystemPromptAppend = normalizedAppend;
        }
        const stopReason =
          typeof promptResult["stopReason"] === "string"
            ? promptResult["stopReason"]
            : "end_turn";
        const finalUsage =
          parseUsageRecord(promptResult["usage"]) ?? this.activeTurn?.latestUsage ?? undefined;
        onEvent({
          type: "turn_completed",
          threadId: input.threadId,
          branchId: input.branchId,
          turnId,
          status: stopReason === "cancelled" ? "cancelled" : "completed",
          usage: finalUsage,
          timestamp: new Date().toISOString(),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const isTimeout = message.toLowerCase().includes("timed out");
        if (isTimeout) {
          await this.cancel().catch(() => {});
        }
        onEvent({
          type: "turn_completed",
          threadId: input.threadId,
          branchId: input.branchId,
          turnId,
          status: isTimeout ? "cancelled" : "failed",
          errorMessage: message,
          timestamp: new Date().toISOString(),
        });
      }
    } finally {
      cancelPendingApprovals(this.pendingApprovals, "Turn ended");
      if (this.activeTurn?.turnId === turnId) {
        this.activeTurn = null;
      }
    }
  }

  private async handleServerRequest(request: JsonRpcServerRequest): Promise<void> {
    if (request.method !== "session/request_permission") {
      this.client.respondError(
        request.id,
        -32601,
        `Unsupported ACP server request: ${request.method}`,
      );
      return;
    }

    const turn = this.activeTurn;
    const params = asRecord(request.params);
    const toolCall = asRecord(params["toolCall"]);
    const rawOptions = Array.isArray(params["options"]) ? params["options"] : [];
    const options: AcpPermissionOption[] = rawOptions
      .map((entry) => asRecord(entry))
      .filter((record) => typeof record["optionId"] === "string")
      .map((record) => ({
        optionId: String(record["optionId"]),
        name: typeof record["name"] === "string" ? record["name"] : undefined,
        kind: typeof record["kind"] === "string" ? record["kind"] : undefined,
      }));

    const callId =
      typeof toolCall["toolCallId"] === "string" ? toolCall["toolCallId"] : randomUUID();
    const { toolName, toolKind, mcpToolName, command, targetPaths } =
      extractCommandAndPaths(toolCall);

    const respondSelected = (optionId: string | null): void => {
      if (optionId) {
        this.client.respond(request.id, {
          outcome: { outcome: "selected", optionId },
        });
      } else {
        this.client.respond(request.id, {
          outcome: { outcome: "cancelled" },
        });
      }
    };

    if (!turn) {
      respondSelected(pickOptionId(options, "reject", "reject_once"));
      return;
    }
    const effectiveEngine =
      this.approvalEngine ?? (turn.readOnly ? new AutoApprovalEngine() : null);
    if (!effectiveEngine) {
      respondSelected(pickOptionId(options, "allow", "allow_once"));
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
        toolName,
        toolKind,
        mcpToolName,
        command,
        targetPaths,
        workingDirectory: turn.workingDirectory,
        mode: turn.mode,
        readOnly: turn.readOnly,
        additionalDirectories: turn.additionalDirectories,
        onEvent: turn.onEvent,
      });

      if (outcome.status === "allow") {
        respondSelected(pickOptionId(options, "allow", "allow_once"));
        return;
      }
      if (outcome.status === "deny_and_continue") {
        respondSelected(pickOptionId(options, "reject", "reject_once"));
        return;
      }
      if (outcome.decision.action === "always_allow" || outcome.decision.action === "allow_task") {
        respondSelected(pickOptionId(options, "allow", "allow_always"));
        return;
      }
      if (outcome.decision.action === "allow_once") {
        respondSelected(pickOptionId(options, "allow", "allow_once"));
        return;
      }
      respondSelected(pickOptionId(options, "reject", "reject_once"));
    } catch {
      respondSelected(pickOptionId(options, "reject", "reject_once"));
    }
  }

  async resolveApproval(decision: ApprovalDecision): Promise<void> {
    const waiter = this.pendingApprovals.get(decision.approvalId);
    if (!waiter) {
      throw new Error(`No pending ACP approval with id '${decision.approvalId}'`);
    }
    this.pendingApprovals.delete(decision.approvalId);
    waiter.resolve(decision);
  }

  async cancel(): Promise<void> {
    cancelPendingApprovals(this.pendingApprovals, "Turn cancelled");
    if (!this.vendorSessionId) {
      return;
    }
    this.client.notify("session/cancel", { sessionId: this.vendorSessionId });
  }

  async dispose(): Promise<void> {
    cancelPendingApprovals(this.pendingApprovals);
    this.unsubscribeNotifications();
    await this.client.dispose();
  }
}
