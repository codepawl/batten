import { randomUUID } from "node:crypto";
import { isAbsolute, resolve } from "node:path";
import {
  scrubSecrets,
  type AutoApprovalEngine,
  type FrozenMemoryStore,
  type LspHub,
  type PromptCacheBoundaryRegistry,
} from "@batten/core";
import type {
  ApprovalDecision,
  RuntimeInstance,
  RuntimeProfile,
  StartTurnInput,
  ThreadEvent,
  TokenUsage,
} from "@batten/protocol";
import { requestUserApproval, resolvePendingApprovalsAsCancelled } from "./approval";
import { HttpSseNativeLlmTransport } from "./transport/openai-anthropic";
import {
  buildTurnPromptState,
  executeToolCallsBatch,
  markUnfinishedToolCalls,
  seedInitialHistory,
} from "./turn-loop";
import type {
  BackgroundBashJob,
  NativeLlmDriverOptions,
  NativeLlmTransport,
  NativeMcpToolCatalogEntry,
  NativeMessage,
  NativeToolCall,
  NativeToolDefinition,
  PendingApprovalWaiter,
  ToolExecutionContext,
} from "./types";
import {
  buildToolStepSignature,
  computeCacheHitPercent,
  DEFAULT_MASK_KEEP_RECENT,
  maskOldToolObservations,
} from "./utils/context";

const DEFAULT_MAX_TOOL_STEPS = Number.POSITIVE_INFINITY;
const DEFAULT_MASK_TRIGGER_CHARS = 32_000;
const DOOM_LOOP_NUDGE_THRESHOLD = 3;
const DOOM_LOOP_STOP_THRESHOLD = 6;

function normalizeReadCacheKey(filePath: string): string {
  const resolved = resolve(filePath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function extractStepErrorSignature(messages: NativeMessage[], startIndex: number): string {
  for (let index = startIndex; index < messages.length; index += 1) {
    const message = messages[index];
    if (!message || message.role !== "tool" || !message.isError) {
      continue;
    }
    const firstLine =
      message.content
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line.length > 0) ?? "error";
    const normalized = firstLine.replace(/\d+/g, "#").slice(0, 100);
    return `${message.toolName}:${normalized}`;
  }
  return "";
}

interface ReadCacheEntry {
  start: number;
  end: number;
  linesCount: number;
  fullFile: boolean;
  toolSeq: number;
}

export class NativeLlmInstance implements RuntimeInstance {
  readonly profile: RuntimeProfile;
  vendorSessionId: string | null;
  private readonly options: NativeLlmDriverOptions;
  private readonly transport: NativeLlmTransport;
  private readonly approvalEngine: AutoApprovalEngine | null;
  private readonly lspHub: LspHub | null;
  private readonly memoryStore: FrozenMemoryStore | null;
  private readonly cacheBoundaries: PromptCacheBoundaryRegistry | null;
  private readonly frozenMemoryBlock: string;
  private readonly maxToolSteps: number;
  private readonly mcpToolCatalog: NativeMcpToolCatalogEntry[];
  private readonly enablePostEditDiagnostics: boolean;
  private readonly maskKeepRecent: number;
  private readonly maskTriggerChars: number;
  private readonly messages: NativeMessage[] = [];
  private readonly readCache = new Map<string, { editEpoch: number; entries: ReadCacheEntry[] }>();
  private readonly editEpochs = new Map<string, number>();
  private readonly backgroundJobs = new Map<string, BackgroundBashJob>();
  private readonly pendingApprovals = new Map<string, PendingApprovalWaiter>();
  private activeAbortController: AbortController | null = null;
  private activeSubprocess: Bun.Subprocess<"ignore", "pipe", "pipe"> | null = null;
  private widgetGuideReadAtStep: number | null = null;
  private lastTurnCacheSnapshot: {
    model: string;
    systemPrompt: string;
    tools: NativeToolDefinition[];
    effort?: string;
  } | null = null;

  constructor(
    profile: RuntimeProfile,
    options: NativeLlmDriverOptions,
    existingSessionId?: string,
  ) {
    this.profile = profile;
    this.options = { ...options };
    this.vendorSessionId = existingSessionId ?? `native-${randomUUID()}`;
    this.transport = options.transport ?? new HttpSseNativeLlmTransport(options.fetchImpl);
    this.approvalEngine = options.approvalEngine ?? null;
    this.lspHub = options.lspHub ?? null;
    this.memoryStore = options.memoryStore ?? null;
    this.cacheBoundaries = options.cacheBoundaries ?? null;
    this.frozenMemoryBlock = this.memoryStore
      ? this.memoryStore.captureFrozenSnapshot().promptBlock
      : "";
    this.maxToolSteps =
      options.maxToolSteps === undefined
        ? DEFAULT_MAX_TOOL_STEPS
        : options.maxToolSteps <= 0
          ? Number.POSITIVE_INFINITY
          : Math.max(1, options.maxToolSteps);
    this.mcpToolCatalog = options.mcpToolCatalog ?? [];
    this.enablePostEditDiagnostics = options.enablePostEditDiagnostics ?? true;
    this.maskKeepRecent = Math.max(1, options.maskKeepRecent ?? DEFAULT_MASK_KEEP_RECENT);
    this.maskTriggerChars =
      options.maskTriggerChars ??
      (options.maskKeepRecent !== undefined ? 8_000 : DEFAULT_MASK_TRIGGER_CHARS);
  }

  private countToolMessages(): number {
    let count = 0;
    for (const message of this.messages) {
      if (message.role === "tool") {
        count += 1;
      }
    }
    return count;
  }

  private checkReadCache(
    resolvedPath: string,
    start: number,
    end: number,
    fullFile: boolean,
  ): { start: number; end: number; linesCount: number } | null {
    const key = normalizeReadCacheKey(resolvedPath);
    const bucket = this.readCache.get(key);
    const currentEpoch = this.editEpochs.get(key) ?? 0;
    if (!bucket || bucket.editEpoch !== currentEpoch) {
      return null;
    }
    const currentToolSeq = this.countToolMessages();
    for (let index = bucket.entries.length - 1; index >= 0; index -= 1) {
      const entry = bucket.entries[index]!;
      // Only dedup while the earlier tool message is still inside the unmasked active window.
      if (currentToolSeq - entry.toolSeq >= this.maskKeepRecent) {
        continue;
      }
      if (fullFile ? entry.fullFile : entry.start <= start && entry.end >= end) {
        return { start: entry.start, end: entry.end, linesCount: entry.linesCount };
      }
    }
    return null;
  }

  private recordReadCache(
    resolvedPath: string,
    start: number,
    end: number,
    linesCount: number,
    fullFile: boolean,
  ): void {
    const key = normalizeReadCacheKey(resolvedPath);
    const currentEpoch = this.editEpochs.get(key) ?? 0;
    let bucket = this.readCache.get(key);
    if (!bucket || bucket.editEpoch !== currentEpoch) {
      bucket = { editEpoch: currentEpoch, entries: [] };
      this.readCache.set(key, bucket);
    }
    bucket.entries.push({
      start,
      end,
      linesCount,
      fullFile,
      toolSeq: this.countToolMessages(),
    });
    if (bucket.entries.length > 8) {
      bucket.entries.splice(0, bucket.entries.length - 8);
    }
  }

  private bumpEditEpoch(resolvedPath: string): void {
    const key = normalizeReadCacheKey(resolvedPath);
    this.editEpochs.set(key, (this.editEpochs.get(key) ?? 0) + 1);
    this.readCache.delete(key);
  }

  private async resolveMcpToolCatalog(
    workingDirectory?: string,
  ): Promise<NativeMcpToolCatalogEntry[]> {
    if (this.options.getMcpToolCatalog) {
      const dynamicCatalog = await this.options.getMcpToolCatalog(workingDirectory);
      return this.mcpToolCatalog.length === 0
        ? dynamicCatalog
        : [...this.mcpToolCatalog, ...dynamicCatalog];
    }
    return this.mcpToolCatalog;
  }

  private scrubOutputText(text: string): string {
    if (!text) {
      return text;
    }
    return scrubSecrets(text, {
      exactSecrets: this.options.getSecretValues?.() ?? [],
    }).text;
  }

  private buildToolContext(
    call: NativeToolCall,
    input: StartTurnInput,
    turnId: string,
    signal: AbortSignal,
    onEvent: (event: ThreadEvent) => void,
    currentStep: number,
  ): ToolExecutionContext {
    const rawPath = typeof call.arguments["path"] === "string" ? call.arguments["path"] : "";
    const resolvedPath = rawPath
      ? isAbsolute(rawPath)
        ? resolve(rawPath)
        : resolve(input.workingDirectory, rawPath)
      : "";
    const commandText =
      call.name === "bash" && typeof call.arguments["command"] === "string"
        ? call.arguments["command"]
        : undefined;
    return {
      ...this.options,
      profile: this.profile,
      call,
      input,
      turnId,
      signal,
      onEvent,
      currentStep,
      rawPath,
      resolvedPath,
      commandText,
      approvalEngine: this.approvalEngine,
      lspHub: this.lspHub,
      memoryStore: this.memoryStore,
      enablePostEditDiagnostics: this.enablePostEditDiagnostics,
      resolveMcpToolCatalog: (dir) => this.resolveMcpToolCatalog(dir),
      backgroundJobs: this.backgroundJobs,
      setActiveSubprocess: (subprocess) => {
        this.activeSubprocess = subprocess;
      },
      getActiveSubprocess: () => this.activeSubprocess,
      getWidgetGuideReadAtStep: () => this.widgetGuideReadAtStep,
      setWidgetGuideReadAtStep: (step) => {
        this.widgetGuideReadAtStep = step;
      },
      checkReadCache: (path, start, end, fullFile) =>
        this.checkReadCache(path, start, end, fullFile),
      recordReadCache: (path, start, end, linesCount, fullFile) =>
        this.recordReadCache(path, start, end, linesCount, fullFile),
      bumpEditEpoch: (path) => this.bumpEditEpoch(path),
      clearReadCache: () => {
        this.readCache.clear();
      },
      enableSpawnReader: this.options.enableSpawnReader !== false,
      driverOptionsSnapshot: { ...this.options },
      scrubOutputText: (text) => this.scrubOutputText(text),
      requestUserApproval: (reqInput, toolName, cmd, paths, reason, rule, emit, reqSignal) =>
        requestUserApproval(
          this.pendingApprovals,
          reqInput,
          toolName,
          cmd,
          paths,
          reason,
          rule,
          emit,
          reqSignal,
        ),
    };
  }

  async startTurn(
    input: StartTurnInput,
    onEvent: (event: ThreadEvent) => void,
  ): Promise<void> {
    const turnId = `turn-${randomUUID()}`;
    this.widgetGuideReadAtStep = null;
    const abortController = new AbortController();
    this.activeAbortController = abortController;
    const timeoutTimer = input.timeoutMs
      ? setTimeout(() => abortController.abort(new Error("Turn timed out")), input.timeoutMs)
      : null;

    const { chosenModel, effectivePrompt, immutableSystemPrompt, sortedTools } =
      buildTurnPromptState({
        profile: this.profile,
        input,
        frozenMemoryBlock: this.frozenMemoryBlock,
        mcpToolCatalog: this.mcpToolCatalog,
        options: this.options,
        lspHub: this.lspHub,
        memoryStore: this.memoryStore,
      });

    seedInitialHistory(this.messages, input);
    this.messages.push({ role: "user", content: effectivePrompt });
    onEvent({
      type: "turn_started",
      threadId: input.threadId,
      branchId: input.branchId,
      turnId,
      profileId: this.profile.id,
      model: chosenModel,
      timestamp: new Date().toISOString(),
    });

    const totalUsage: TokenUsage = {
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      cacheHitPercent: 0,
    };
    let lastStepSignature = "";
    let consecutiveSameSteps = 0;
    let lastErrorSignature = "";
    let consecutiveSameErrors = 0;

    try {
      for (let step = 0; step < this.maxToolSteps; step += 1) {
        if (abortController.signal.aborted) {
          totalUsage.cacheHitPercent = computeCacheHitPercent(totalUsage);
          onEvent({
            type: "turn_completed",
            threadId: input.threadId,
            branchId: input.branchId,
            turnId,
            status: "cancelled",
            usage: totalUsage,
            timestamp: new Date().toISOString(),
          });
          return;
        }
        const result = await this.transport.complete({
          profile: this.profile,
          model: chosenModel,
          systemPrompt: immutableSystemPrompt,
          messages: maskOldToolObservations(this.messages, this.maskKeepRecent, {
            triggerChars: this.maskTriggerChars,
          }),
          tools: sortedTools,
          effort: input.reasoningEffort,
          cacheBoundaries: this.cacheBoundaries,
          signal: abortController.signal,
          onTextDelta: (delta) =>
            onEvent({
              type: "text_delta",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId,
              delta,
              timestamp: new Date().toISOString(),
            }),
          onReasoningDelta: (delta) =>
            onEvent({
              type: "reasoning_delta",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId,
              delta,
              timestamp: new Date().toISOString(),
            }),
        });

        totalUsage.inputTokens += result.usage.inputTokens;
        totalUsage.outputTokens += result.usage.outputTokens;
        totalUsage.cachedTokens += result.usage.cachedTokens;
        totalUsage.cacheHitPercent = computeCacheHitPercent(totalUsage);
        this.messages.push({
          role: "assistant",
          content: result.text,
          toolCalls: result.toolCalls.length > 0 ? result.toolCalls : undefined,
        });

        if (result.toolCalls.length === 0) {
          this.lastTurnCacheSnapshot = {
            model: chosenModel,
            systemPrompt: immutableSystemPrompt,
            tools: sortedTools,
            effort: input.reasoningEffort,
          };
          onEvent({
            type: "turn_completed",
            threadId: input.threadId,
            branchId: input.branchId,
            turnId,
            status: "completed",
            usage: totalUsage,
            timestamp: new Date().toISOString(),
          });
          return;
        }

        const messagesBeforeBatch = this.messages.length;
        await executeToolCallsBatch({
          toolCalls: result.toolCalls,
          messages: this.messages,
          input,
          turnId,
          signal: abortController.signal,
          onEvent,
          step,
          buildToolContext: (call, reqInput, reqTurnId, reqSignal, emit, reqStep) =>
            this.buildToolContext(call, reqInput, reqTurnId, reqSignal, emit, reqStep),
          scrubOutputText: (text) => this.scrubOutputText(text),
        });

        let nudgedThisStep = false;
        const stepSignature = buildToolStepSignature(result.toolCalls);
        if (stepSignature.length > 0 && stepSignature === lastStepSignature) {
          consecutiveSameSteps += 1;
        } else {
          lastStepSignature = stepSignature;
          consecutiveSameSteps = 1;
        }
        if (consecutiveSameSteps === DOOM_LOOP_NUDGE_THRESHOLD) {
          nudgedThisStep = true;
          this.messages.push({
            role: "user",
            content:
              "[System note: You have repeated the exact same tool call 3 times in a row. Stop repeating it, examine why it did not advance the task, and either try a different approach or report the blocker concisely.]",
          });
        } else if (consecutiveSameSteps >= DOOM_LOOP_STOP_THRESHOLD) {
          onEvent({
            type: "turn_completed",
            threadId: input.threadId,
            branchId: input.branchId,
            turnId,
            status: "failed",
            usage: totalUsage,
            errorMessage: "Stopped stuck tool loop after repeating the exact same tool call 6 times in a row.",
            timestamp: new Date().toISOString(),
          });
          return;
        }

        const errorSignature = extractStepErrorSignature(this.messages, messagesBeforeBatch);
        if (errorSignature.length > 0 && errorSignature === lastErrorSignature) {
          consecutiveSameErrors += 1;
        } else if (errorSignature.length > 0) {
          lastErrorSignature = errorSignature;
          consecutiveSameErrors = 1;
        } else {
          lastErrorSignature = "";
          consecutiveSameErrors = 0;
        }
        if (consecutiveSameErrors === DOOM_LOOP_NUDGE_THRESHOLD && !nudgedThisStep) {
          this.messages.push({
            role: "user",
            content: `[System note: The same tool error has recurred 3 steps in a row (${errorSignature}). Step back, diagnose the root cause instead of retrying variations, or consult the advisor if available.]`,
          });
        } else if (consecutiveSameErrors >= DOOM_LOOP_STOP_THRESHOLD) {
          onEvent({
            type: "turn_completed",
            threadId: input.threadId,
            branchId: input.branchId,
            turnId,
            status: "failed",
            usage: totalUsage,
            errorMessage: `Stopped oscillating loop after hitting the same error 6 steps in a row (${errorSignature}).`,
            timestamp: new Date().toISOString(),
          });
          return;
        }
      }
      onEvent({
        type: "turn_completed",
        threadId: input.threadId,
        branchId: input.branchId,
        turnId,
        status: "failed",
        usage: totalUsage,
        errorMessage: `Exceeded max tool steps (${this.maxToolSteps})`,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      const cancelled = abortController.signal.aborted;
      markUnfinishedToolCalls(this.messages, cancelled);
      onEvent({
        type: "turn_completed",
        threadId: input.threadId,
        branchId: input.branchId,
        turnId,
        status: cancelled ? "cancelled" : "failed",
        usage: totalUsage,
        errorMessage: cancelled ? undefined : error instanceof Error ? error.message : String(error),
        timestamp: new Date().toISOString(),
      });
    } finally {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
      }
      if (this.activeAbortController === abortController) {
        this.activeAbortController = null;
      }
    }
  }

  async cancel(): Promise<void> {
    this.activeAbortController?.abort(new Error("Turn cancelled"));
    resolvePendingApprovalsAsCancelled(this.pendingApprovals, "Turn cancelled");
    try {
      this.activeSubprocess?.kill();
    } catch {
      // Ignore already-exited subprocess.
    }
  }

  async resolveApproval(decision: ApprovalDecision): Promise<void> {
    const waiter = this.pendingApprovals.get(decision.approvalId);
    if (!waiter) {
      throw new Error(`No pending approval found for id '${decision.approvalId}'`);
    }
    this.pendingApprovals.delete(decision.approvalId);
    if (decision.action === "always_allow" && this.approvalEngine) {
      this.approvalEngine.allowAlwaysRules(waiter.alwaysAllowKeys);
    } else if (decision.action === "allow_task" && this.approvalEngine) {
      this.approvalEngine.allowTaskRule(waiter.threadId, waiter.branchId, waiter.taskKey);
    }
    waiter.resolve(decision);
  }

  async samplePromptSuggestion(input: {
    instruction: string;
    signal?: AbortSignal;
  }): Promise<string | null> {
    const snapshot = this.lastTurnCacheSnapshot;
    if (!snapshot || this.messages.length === 0 || input.signal?.aborted) {
      return null;
    }
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    input.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const response = await this.transport.complete({
        profile: this.profile,
        model: snapshot.model,
        systemPrompt: snapshot.systemPrompt,
        messages: [...this.messages, { role: "user", content: input.instruction }],
        tools: snapshot.tools,
        effort: snapshot.effort,
        maxTokens: 64,
        cacheBoundaries: this.cacheBoundaries,
        signal: controller.signal,
        onTextDelta: () => {},
        onReasoningDelta: () => {},
      });
      return controller.signal.aborted ? null : response.text.trim() || null;
    } catch {
      return null;
    } finally {
      input.signal?.removeEventListener("abort", onAbort);
    }
  }

  async dispose(): Promise<void> {
    await this.cancel();
    for (const [, job] of this.backgroundJobs) {
      try {
        job.subprocess.kill();
      } catch {
        // Ignore already exited background job.
      }
    }
    this.backgroundJobs.clear();
    resolvePendingApprovalsAsCancelled(this.pendingApprovals, "Driver disposed");
  }
}
