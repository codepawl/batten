import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { basename } from "node:path";
import { formatBridgePrompt } from "@batten/core";
import {
  clampEffortToSupported,
  resolveModelSupportedEfforts,
  type ApprovalDecision,
  type DriverKind,
  type RuntimeDriver,
  type RuntimeInstance,
  type RuntimeProfile,
  type StartTurnInput,
  type ThreadEvent,
  type TokenUsage,
} from "@batten/protocol";

export interface StreamCliDriverOptions {
  guardBinaryPath?: string;
}

const decoder = new TextDecoder();

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

export function normalizeStreamCliExecutableName(executable: string): string {
  return basename(executable.replace(/\\/g, "/"))
    .toLowerCase()
    .replace(/\.(?:exe|cmd|bat)$/i, "");
}

function buildWrappedCommand(
  baseCommand: string[],
  guardBinaryPath?: string,
): string[] {
  if (guardBinaryPath && existsSync(guardBinaryPath)) {
    return [guardBinaryPath, "run", "--parent-pid", String(process.pid), "--", ...baseCommand];
  }
  return baseCommand;
}

function extractUsage(raw: unknown): TokenUsage | undefined {
  const usage = asRecord(raw);
  const inputRaw = usage["input_tokens"];
  const outputRaw = usage["output_tokens"];
  if (typeof inputRaw !== "number" && typeof outputRaw !== "number") {
    return undefined;
  }
  const cacheReadRaw = usage["cache_read_input_tokens"];
  return {
    inputTokens: typeof inputRaw === "number" ? Math.max(0, Math.trunc(inputRaw)) : 0,
    outputTokens: typeof outputRaw === "number" ? Math.max(0, Math.trunc(outputRaw)) : 0,
    cachedTokens: typeof cacheReadRaw === "number" ? Math.max(0, Math.trunc(cacheReadRaw)) : 0,
  };
}

export class StreamCliInstance implements RuntimeInstance {
  readonly profile: RuntimeProfile;
  vendorSessionId: string | null;
  private readonly guardBinaryPath?: string;
  private activeSubprocess: Bun.Subprocess<"pipe", "pipe", "pipe"> | null = null;
  private cancelled = false;

  constructor(
    profile: RuntimeProfile,
    options: StreamCliDriverOptions,
    existingSessionId?: string,
  ) {
    this.profile = profile;
    this.guardBinaryPath = options.guardBinaryPath;
    this.vendorSessionId = existingSessionId ?? null;
  }

  async startTurn(
    input: StartTurnInput,
    onEvent: (event: ThreadEvent) => void,
  ): Promise<void> {
    if (!this.profile.command || this.profile.command.length === 0) {
      throw new Error(`stream-cli profile '${this.profile.id}' has no command`);
    }

    const turnId = `turn-${randomUUID()}`;
    const chosenModel = input.model ?? this.profile.defaultModel;
    this.cancelled = false;

    const argv = [...this.profile.command];
    if (chosenModel && !argv.includes("--model")) {
      argv.push("--model", chosenModel);
    }
    if (
      input.reasoningEffort &&
      this.profile.capabilities.reasoningEffort &&
      !argv.includes("--effort")
    ) {
      const supportedEfforts = resolveModelSupportedEfforts(this.profile, chosenModel);
      const effectiveEffort = clampEffortToSupported(
        input.reasoningEffort,
        supportedEfforts.filter(
          (level) => level === "low" || level === "medium" || level === "high" || level === "max",
        ),
      );
      if (effectiveEffort) {
        argv.push("--effort", effectiveEffort);
      }
    }
    if (this.vendorSessionId && !argv.includes("--resume")) {
      argv.push("--resume", this.vendorSessionId);
    }

    const exeBase = normalizeStreamCliExecutableName(argv[0] ?? "");
    if (exeBase === "claude") {
      if ((input.readOnly || input.mode === "plan") && !argv.includes("--permission-mode")) {
        argv.push("--permission-mode", "plan");
      }
      if (
        input.readOnly &&
        !argv.includes("--disallowedTools") &&
        !argv.includes("--disallowed-tools")
      ) {
        argv.push("--disallowedTools", "Edit,Write,MultiEdit,NotebookEdit,Bash");
      }
    }

    const bridgedPrompt = input.bridgePacket
      ? `${formatBridgePrompt(input.bridgePacket)}\n\n${input.prompt}`
      : input.prompt;
    const effectivePrompt =
      input.systemPromptAppend && input.systemPromptAppend.trim().length > 0
        ? `[System note]\n${input.systemPromptAppend.trim()}\n\n${bridgedPrompt}`
        : bridgedPrompt;

    const wrappedArgv = buildWrappedCommand(argv, this.guardBinaryPath);
    const spawnEnv = input.readOnly
      ? { ...process.env, BATTEN_READ_ONLY: "1" }
      : undefined;
    const subprocess = Bun.spawn(wrappedArgv, {
      cwd: input.workingDirectory,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      ...(spawnEnv ? { env: spawnEnv } : {}),
    });
    this.activeSubprocess = subprocess;

    onEvent({
      type: "turn_started",
      threadId: input.threadId,
      branchId: input.branchId,
      turnId,
      profileId: this.profile.id,
      model: chosenModel,
      timestamp: new Date().toISOString(),
    });

    const timeoutTimer = input.timeoutMs
      ? setTimeout(() => {
          this.cancelled = true;
          subprocess.kill();
        }, input.timeoutMs)
      : null;

    let emittedStreamingText = false;
    let finalUsage: TokenUsage | undefined;
    let finalStatus: "completed" | "cancelled" | "failed" = "completed";
    let finalError: string | undefined;

    const processLine = (line: string): void => {
      const trimmed = line.trim();
      if (!trimmed) {
        return;
      }
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = String(message["type"] ?? "");
      if (type === "prompt_suggestion" && typeof message["suggestion"] === "string") {
        onEvent({
          type: "prompt_suggestion",
          threadId: input.threadId,
          branchId: input.branchId,
          turnId,
          suggestion: message["suggestion"],
          timestamp: new Date().toISOString(),
        });
        return;
      }
      if (type === "system") {
        if (typeof message["session_id"] === "string" && message["session_id"].length > 0) {
          this.vendorSessionId = message["session_id"];
        }
        if (message["subtype"] === "compact_boundary") {
          const compactMetadata = asRecord(message["compact_metadata"]);
          onEvent({
            type: "context_compacted",
            threadId: input.threadId,
            branchId: input.branchId,
            turnId,
            summary: "Context automatically compacted",
            tokensBefore:
              typeof compactMetadata["pre_tokens"] === "number"
                ? Math.max(0, Math.round(compactMetadata["pre_tokens"]))
                : undefined,
            timestamp: new Date().toISOString(),
          });
        }
        return;
      }

      if (type === "stream_event") {
        const event = asRecord(message["event"]);
        const delta = asRecord(event["delta"]);
        if (delta["type"] === "text_delta" && typeof delta["text"] === "string") {
          emittedStreamingText = true;
          onEvent({
            type: "text_delta",
            threadId: input.threadId,
            branchId: input.branchId,
            turnId,
            delta: delta["text"],
            timestamp: new Date().toISOString(),
          });
        } else if (delta["type"] === "thinking_delta" && typeof delta["thinking"] === "string") {
          onEvent({
            type: "reasoning_delta",
            threadId: input.threadId,
            branchId: input.branchId,
            turnId,
            delta: delta["thinking"],
            timestamp: new Date().toISOString(),
          });
        }
        return;
      }

      if (type === "assistant") {
        const assistantMessage = asRecord(message["message"]);
        const blocks = Array.isArray(assistantMessage["content"])
          ? assistantMessage["content"]
          : [];
        for (const rawBlock of blocks) {
          const block = asRecord(rawBlock);
          if (block["type"] === "text" && typeof block["text"] === "string" && !emittedStreamingText) {
            onEvent({
              type: "text_delta",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId,
              delta: block["text"],
              timestamp: new Date().toISOString(),
            });
          } else if (block["type"] === "thinking" && typeof block["thinking"] === "string") {
            onEvent({
              type: "reasoning_delta",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId,
              delta: block["thinking"],
              timestamp: new Date().toISOString(),
            });
          } else if (block["type"] === "tool_use") {
            const callId = typeof block["id"] === "string" ? block["id"] : `call-${randomUUID()}`;
            const toolName = typeof block["name"] === "string" ? block["name"] : "tool";
            onEvent({
              type: "tool_started",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId,
              callId,
              toolName,
              arguments: asRecord(block["input"]),
              timestamp: new Date().toISOString(),
            });
          }
        }
        return;
      }

      if (type === "user") {
        const userMessage = asRecord(message["message"]);
        const blocks = Array.isArray(userMessage["content"]) ? userMessage["content"] : [];
        for (const rawBlock of blocks) {
          const block = asRecord(rawBlock);
          if (block["type"] === "tool_result") {
            const callId = typeof block["tool_use_id"] === "string" ? block["tool_use_id"] : "unknown";
            const isError = block["is_error"] === true;
            const contentText =
              typeof block["content"] === "string"
                ? block["content"]
                : JSON.stringify(block["content"] ?? "");
            const truncated = contentText.length > 16_384;
            const boundedOutput = truncated ? contentText.slice(-16_384) : contentText;
            if (boundedOutput.length > 0) {
              onEvent({
                type: "tool_output",
                threadId: input.threadId,
                branchId: input.branchId,
                turnId,
                callId,
                stream: isError ? "stderr" : "stdout",
                chunk: boundedOutput,
                timestamp: new Date().toISOString(),
              });
            }
            onEvent({
              type: "tool_finished",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId,
              callId,
              status: isError ? "error" : "ok",
              summary: contentText.slice(0, 240),
              output: boundedOutput || undefined,
              outputTruncated: truncated || undefined,
              timestamp: new Date().toISOString(),
            });
          }
        }
        return;
      }

      if (type === "result") {
        if (typeof message["session_id"] === "string" && message["session_id"].length > 0) {
          this.vendorSessionId = message["session_id"];
        }
        finalUsage = extractUsage(message["usage"]) ?? finalUsage;
        if (message["is_error"] === true || message["subtype"] === "error") {
          finalStatus = "failed";
          finalError =
            typeof message["result"] === "string" ? message["result"] : "stream-cli reported error";
        }
      }
    };

    try {
      subprocess.stdin.write(effectivePrompt);
      subprocess.stdin.end();

      const reader = subprocess.stdout.getReader();
      let remainder = "";
      try {
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) {
            break;
          }
          remainder += decoder.decode(chunk.value, { stream: true });
          let newlineIndex = remainder.indexOf("\n");
          while (newlineIndex >= 0) {
            processLine(remainder.slice(0, newlineIndex));
            remainder = remainder.slice(newlineIndex + 1);
            newlineIndex = remainder.indexOf("\n");
          }
        }
        if (remainder.trim().length > 0) {
          processLine(remainder);
        }
      } finally {
        reader.releaseLock();
      }

      const [exitCode, stderrBytes] = await Promise.all([
        subprocess.exited,
        new Response(subprocess.stderr).arrayBuffer(),
      ]);
      const stderrText = decoder.decode(stderrBytes).trim();

      if (this.cancelled) {
        finalStatus = "cancelled";
      } else if (exitCode !== 0 && finalStatus === "completed") {
        finalStatus = "failed";
        finalError = stderrText || `stream-cli exited with code ${exitCode}`;
      }

      onEvent({
        type: "turn_completed",
        threadId: input.threadId,
        branchId: input.branchId,
        turnId,
        status: finalStatus,
        usage: finalUsage,
        errorMessage: finalError,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      onEvent({
        type: "turn_completed",
        threadId: input.threadId,
        branchId: input.branchId,
        turnId,
        status: this.cancelled ? "cancelled" : "failed",
        usage: finalUsage,
        errorMessage: this.cancelled ? undefined : error instanceof Error ? error.message : String(error),
        timestamp: new Date().toISOString(),
      });
    } finally {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
      }
      if (this.activeSubprocess === subprocess) {
        this.activeSubprocess = null;
      }
    }
  }

  async cancel(): Promise<void> {
    this.cancelled = true;
    try {
      this.activeSubprocess?.kill();
    } catch {
      // Ignore already-exited subprocess.
    }
  }

  async resolveApproval(_decision: ApprovalDecision): Promise<void> {
    // stream-cli approval is handled via CLI flags/hooks outside stdio JSON-RPC.
  }

  async dispose(): Promise<void> {
    await this.cancel();
  }
}

export class StreamCliDriver implements RuntimeDriver {
  readonly kind: DriverKind = "stream-cli";
  private readonly options: StreamCliDriverOptions;

  constructor(options: StreamCliDriverOptions = {}) {
    this.options = options;
  }

  async createInstance(
    profile: RuntimeProfile,
    options: { workingDirectory: string; vendorSessionId?: string },
  ): Promise<RuntimeInstance> {
    return new StreamCliInstance(profile, this.options, options.vendorSessionId);
  }
}
