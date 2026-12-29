import { randomUUID } from "node:crypto";
import {
  buildAllowTaskKey,
  buildAlwaysAllowKeys,
  formatBridgePrompt,
  type AutoApprovalEngine,
} from "@batten/core";
import {
  clampEffortToSupported,
  ReasoningEffortSchema,
  type ApprovalDecision,
  type ApprovalRequest,
  type DriverKind,
  type ExecutionMode,
  type ReasoningEffort,
  type RuntimeDriver,
  type RuntimeInstance,
  type RuntimeProfile,
  type StartTurnInput,
  type ThreadEvent,
} from "@batten/protocol";
import {
  JsonRpcStdioClient,
  type JsonRpcNotification,
  type JsonRpcServerRequest,
} from "./json-rpc-stdio";

export interface AcpModelEntry {
  modelId: string;
  name: string;
}

interface AcpPermissionOption {
  optionId: string;
  name?: string;
  kind?: string;
}

interface AcpNewSessionResult {
  sessionId: string;
  models?: {
    currentModelId?: string;
    availableModels?: AcpModelEntry[];
  };
  configOptions?: Array<Record<string, unknown>>;
  modes?: {
    currentModeId?: string;
    availableModes?: Array<Record<string, unknown>>;
  };
}

interface ActiveTurnState {
  threadId: string;
  branchId: string;
  turnId: string;
  workingDirectory: string;
  mode: ExecutionMode;
  additionalDirectories: string[];
  onEvent: (event: ThreadEvent) => void;
  latestUsage: {
    inputTokens: number;
    outputTokens: number;
    cachedTokens: number;
  } | null;
  subagents: Map<string, { role: string; model?: string; startedAtMs: number; output: string }>;
  toolNamesByCallId: Map<string, string>;
}

function extractMarkdownLinks(text: string): Array<{ title: string; url: string }> {
  const sources: Array<{ title: string; url: string }> = [];
  const seen = new Set<string>();
  const linkPattern = /\[([^\]]{1,120})\]\((https?:\/\/[^\s)]+)\)/g;
  let match: RegExpExecArray | null = linkPattern.exec(text);
  while (match !== null) {
    const title = (match[1] ?? "").trim();
    const url = (match[2] ?? "").trim();
    if (url && !seen.has(url)) {
      seen.add(url);
      sources.push({ title: title || url, url });
      if (sources.length >= 16) {
        break;
      }
    }
    match = linkPattern.exec(text);
  }
  return sources;
}

function mapExecutionModeToAcp(mode: ExecutionMode): string {
  if (mode === "ask") {
    return "default";
  }
  return mode;
}

function findConfigOptionValues(
  configOptions: Array<Record<string, unknown>>,
  configId: string,
): string[] {
  const entry = configOptions.find((option) => option["id"] === configId);
  if (!entry || !Array.isArray(entry["options"])) {
    return [];
  }
  return entry["options"]
    .map((item) => asRecord(item)["value"])
    .filter((value): value is string => typeof value === "string");
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function parseUsageRecord(
  value: unknown,
): { inputTokens: number; outputTokens: number; cachedTokens: number } | null {
  const record = asRecord(value);
  const inputTokens =
    typeof record["inputTokens"] === "number" ? Math.max(0, Math.trunc(record["inputTokens"])) : null;
  const outputTokens =
    typeof record["outputTokens"] === "number" ? Math.max(0, Math.trunc(record["outputTokens"])) : null;
  if (inputTokens === null && outputTokens === null) {
    return null;
  }
  const cachedTokensRaw =
    typeof record["cachedReadTokens"] === "number"
      ? record["cachedReadTokens"]
      : typeof record["cachedTokens"] === "number"
        ? record["cachedTokens"]
        : 0;
  return {
    inputTokens: inputTokens ?? 0,
    outputTokens: outputTokens ?? 0,
    cachedTokens: Math.max(0, Math.trunc(cachedTokensRaw)),
  };
}

function extractTextContent(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => extractTextContent(item))
      .filter((part) => part.length > 0)
      .join("");
  }
  const record = asRecord(value);
  if (typeof record["text"] === "string") {
    return record["text"];
  }
  if ("content" in record) {
    return extractTextContent(record["content"]);
  }
  return "";
}

function extractCommandAndPaths(toolCall: Record<string, unknown>): {
  toolName: string;
  toolKind: string;
  mcpToolName: string;
  command: string;
  targetPaths: string[];
  title: string;
} {
  const rawInput = asRecord(toolCall["rawInput"]);
  const rawArgs = asRecord(toolCall["args"]);
  const mergedInput: Record<string, unknown> = { ...rawArgs, ...rawInput };
  const loweredEntries = Object.entries(mergedInput).map(
    ([key, value]) => [key.toLowerCase(), value] as const,
  );

  const explicitName = typeof toolCall["name"] === "string" ? toolCall["name"] : "";
  const kind = typeof toolCall["kind"] === "string" ? toolCall["kind"] : "";
  const title = typeof toolCall["title"] === "string" ? toolCall["title"] : "";

  let mcpToolName = "";
  for (const [lowerKey, entryValue] of loweredEntries) {
    if (lowerKey === "toolname" && typeof entryValue === "string" && entryValue.length > 0) {
      mcpToolName = entryValue;
      break;
    }
  }

  let commandValue = "";
  const commandKeys = new Set(["command", "cmd", "commandline"]);
  for (const [lowerKey, entryValue] of loweredEntries) {
    if (commandKeys.has(lowerKey) && typeof entryValue === "string" && entryValue.length > 0) {
      commandValue = entryValue;
      break;
    }
  }

  const targetPaths: string[] = [];
  if (Array.isArray(toolCall["locations"])) {
    for (const entry of toolCall["locations"]) {
      const locationRecord = asRecord(entry);
      if (typeof locationRecord["path"] === "string" && locationRecord["path"].length > 0) {
        if (!targetPaths.includes(locationRecord["path"])) {
          targetPaths.push(locationRecord["path"]);
        }
      }
    }
  }

  const pathKeys = new Set([
    "path",
    "filepath",
    "file_path",
    "targetpath",
    "targetfile",
    "searchpath",
    "directorypath",
  ]);
  for (const [lowerKey, entryValue] of loweredEntries) {
    if (pathKeys.has(lowerKey) && typeof entryValue === "string" && entryValue.length > 0) {
      if (!targetPaths.includes(entryValue)) {
        targetPaths.push(entryValue);
      }
    }
  }

  let toolName = explicitName || kind || title || "tool";
  if (commandValue.length > 0 && toolName === "execute") {
    toolName = "bash";
  }

  return { toolName, toolKind: kind, mcpToolName, command: commandValue, targetPaths, title };
}

function pickOptionId(
  options: AcpPermissionOption[],
  preferredPrefix: "allow" | "reject",
  exactPreferred: string,
): string | null {
  const exactMatch = options.find((option) => option.kind === exactPreferred);
  if (exactMatch) {
    return exactMatch.optionId;
  }
  const prefixMatch = options.find((option) =>
    (option.kind ?? "").toLowerCase().startsWith(preferredPrefix),
  );
  if (prefixMatch) {
    return prefixMatch.optionId;
  }
  return null;
}

export class AcpInstance implements RuntimeInstance {
  readonly profile: RuntimeProfile;
  vendorSessionId: string | null = null;
  availableModels: AcpModelEntry[] = [];
  configOptions: Array<Record<string, unknown>> = [];
  modes: Record<string, unknown> | null = null;

  private readonly client: JsonRpcStdioClient;
  private readonly approvalEngine: AutoApprovalEngine | null;
  private readonly pendingApprovals = new Map<
    string,
    {
      request: ApprovalRequest;
      resolve: (decision: ApprovalDecision) => void;
    }
  >();
  private activeTurn: ActiveTurnState | null = null;
  private lastTurnMeta: {
    threadId: string;
    branchId: string;
    turnId: string;
    onEvent: (event: ThreadEvent) => void;
  } | null = null;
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
      this.handleNotification(notification);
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

  async startTurn(
    input: StartTurnInput,
    onEvent: (event: ThreadEvent) => void,
  ): Promise<void> {
    if (!this.vendorSessionId) {
      throw new Error(`ACP session not initialized for profile '${this.profile.id}'`);
    }

    const turnId = `turn-${randomUUID()}`;
    const executionMode: ExecutionMode = input.mode ?? "auto";
    const additionalDirectories = input.additionalDirectories ?? [];
    const currentTurnMeta = {
      threadId: input.threadId,
      branchId: input.branchId,
      turnId,
      onEvent,
    };
    this.lastTurnMeta = currentTurnMeta;
    this.activeTurn = {
      threadId: input.threadId,
      branchId: input.branchId,
      turnId,
      workingDirectory: input.workingDirectory,
      mode: executionMode,
      additionalDirectories,
      onEvent,
      latestUsage: null,
      subagents: new Map(),
      toolNamesByCallId: new Map(),
    };

    const requestedModel = input.model ?? this.profile.defaultModel;
    if (requestedModel && requestedModel !== this.currentModelId) {
      const hasFullModel = this.availableModels.some(
        (entry) => entry.modelId === requestedModel,
      );
      const baseModelValues = findConfigOptionValues(this.configOptions, "model");
      const hasBaseModel = baseModelValues.includes(requestedModel);

      if (hasBaseModel && !hasFullModel) {
        try {
          const response = asRecord(
            await this.client.request(
              "session/set_config_option",
              {
                sessionId: this.vendorSessionId,
                configId: "model",
                value: requestedModel,
              },
              10000,
            ),
          );
          if (Array.isArray(response["configOptions"])) {
            this.applyConfigOptions(
              response["configOptions"] as Array<Record<string, unknown>>,
            );
          } else {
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
            const response = asRecord(
              await this.client.request(
                "session/set_config_option",
                {
                  sessionId: this.vendorSessionId,
                  configId: "model",
                  value: requestedModel,
                },
                10000,
              ),
            );
            if (Array.isArray(response["configOptions"])) {
              this.applyConfigOptions(
                response["configOptions"] as Array<Record<string, unknown>>,
              );
            } else {
              this.currentModelId = requestedModel;
            }
          } catch {
            // Some ACP runtimes do not support dynamic model switching.
          }
        }
      }
    }

    if (input.reasoningEffort) {
      const runtimeThoughtValues = findConfigOptionValues(
        this.configOptions,
        "thought_level",
      );
      const typedRuntimeEfforts = runtimeThoughtValues
        .map((value) => ReasoningEffortSchema.safeParse(value))
        .filter((parsed): parsed is { success: true; data: ReasoningEffort } => parsed.success)
        .map((parsed) => parsed.data);
      const effectiveEffort =
        typedRuntimeEfforts.length > 0
          ? (clampEffortToSupported(input.reasoningEffort, typedRuntimeEfforts) ??
            input.reasoningEffort)
          : input.reasoningEffort;
      try {
        const response = asRecord(
          await this.client.request(
            "session/set_config_option",
            {
              sessionId: this.vendorSessionId,
              configId: "thought_level",
              value: effectiveEffort,
            },
            10000,
          ),
        );
        if (Array.isArray(response["configOptions"])) {
          this.applyConfigOptions(
            response["configOptions"] as Array<Record<string, unknown>>,
          );
        }
      } catch {
        // Some ACP runtimes do not support thought_level config options.
      }
    }

    if (input.mode) {
      try {
        const response = asRecord(
          await this.client.request(
            "session/set_config_option",
            {
              sessionId: this.vendorSessionId,
              configId: "mode",
              value: mapExecutionModeToAcp(input.mode),
            },
            10000,
          ),
        );
        if (Array.isArray(response["configOptions"])) {
          this.applyConfigOptions(
            response["configOptions"] as Array<Record<string, unknown>>,
          );
        }
      } catch {
        // Mode is still enforced locally by AutoApprovalEngine.
      }
    }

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
    if (shouldPrependNote) {
      this.lastSystemPromptAppend = normalizedAppend;
    }
    const promptParams: Record<string, unknown> = {
      sessionId: this.vendorSessionId,
      prompt: [{ type: "text", text: effectivePrompt }],
    };
    if (input.systemPromptAppend && input.systemPromptAppend.trim().length > 0) {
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
    } finally {
      this.activeTurn = null;
    }
  }

  private handleNotification(notification: JsonRpcNotification): void {
    if (notification.method !== "session/update") {
      return;
    }
    const params = asRecord(notification.params);
    const update = asRecord(params["update"]);
    const updateType =
      typeof update["sessionUpdate"] === "string" ? update["sessionUpdate"] : "";
    const timestamp = new Date().toISOString();

    if (updateType === "prompt_suggestions_update") {
      const target = this.activeTurn ?? this.lastTurnMeta;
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

    const turn = this.activeTurn;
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

    if (updateType === "config_option_update") {
      if (Array.isArray(update["configOptions"])) {
        this.applyConfigOptions(
          update["configOptions"] as Array<Record<string, unknown>>,
        );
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

    if (!this.approvalEngine || !turn) {
      respondSelected(pickOptionId(options, "allow", "allow_once"));
      return;
    }

    const evaluation = await this.approvalEngine.evaluate({
      threadId: turn.threadId,
      branchId: turn.branchId,
      toolName,
      toolKind,
      mcpToolName,
      command,
      targetPaths,
      workingDirectory: turn.workingDirectory,
      mode: turn.mode,
      additionalDirectories: turn.additionalDirectories,
    });

    if (evaluation.outcome === "allow") {
      respondSelected(pickOptionId(options, "allow", "allow_once"));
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
      respondSelected(pickOptionId(options, "reject", "reject_once"));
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
      respondSelected(pickOptionId(options, "allow", "allow_always"));
      return;
    }
    if (decision.action === "allow_once") {
      respondSelected(pickOptionId(options, "allow", "allow_once"));
      return;
    }
    respondSelected(pickOptionId(options, "reject", "reject_once"));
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
    if (!this.vendorSessionId) {
      return;
    }
    this.client.notify("session/cancel", { sessionId: this.vendorSessionId });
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
    this.unsubscribeNotifications();
    await this.client.dispose();
  }
}

export class AcpDriver implements RuntimeDriver {
  readonly kind: DriverKind = "acp";
  private readonly approvalEngine: AutoApprovalEngine | null;

  constructor(options?: { approvalEngine?: AutoApprovalEngine | null }) {
    this.approvalEngine = options?.approvalEngine ?? null;
  }

  async createInstance(
    profile: RuntimeProfile,
    options: { workingDirectory: string; vendorSessionId?: string },
  ): Promise<RuntimeInstance> {
    if (!profile.command || profile.command.length === 0) {
      throw new Error(`ACP profile '${profile.id}' requires a command array`);
    }
    const client = new JsonRpcStdioClient({
      command: profile.command,
      cwd: options.workingDirectory,
      includeJsonRpcHeader: true,
    });
    const instance = new AcpInstance(profile, client, this.approvalEngine);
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
