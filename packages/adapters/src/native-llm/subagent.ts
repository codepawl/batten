import { randomUUID } from "node:crypto";
import type {
  DriverKind,
  RuntimeDriver,
  RuntimeInstance,
  RuntimeProfile,
  TokenUsage,
} from "@batten/protocol";
import { NativeLlmInstance } from "./instance";
import type {
  IsolatedNativeSubagentResult,
  NativeLlmDriverOptions,
  RunIsolatedNativeSubagentInput,
} from "./types";

export class NativeLlmDriver implements RuntimeDriver {
  readonly kind: DriverKind = "native-llm";
  private readonly options: NativeLlmDriverOptions;

  constructor(options: NativeLlmDriverOptions = {}) {
    this.options = options;
  }

  async createInstance(
    profile: RuntimeProfile,
    options: { workingDirectory: string; vendorSessionId?: string },
  ): Promise<RuntimeInstance> {
    return new NativeLlmInstance(profile, this.options, options.vendorSessionId);
  }
}

export async function runIsolatedNativeSubagent(
  input: RunIsolatedNativeSubagentInput,
): Promise<IsolatedNativeSubagentResult> {
  const startedAt = performance.now();
  const instance = new NativeLlmInstance(input.profile, {
    ...input.driverOptions,
    enableSpawnReader: false,
    maxToolSteps: input.maxToolSteps ?? 8,
  });
  let text = "";
  let toolCallsCount = 0;
  let usage: TokenUsage = {
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    cacheHitPercent: 0,
  };
  let status: IsolatedNativeSubagentResult["status"] = "completed";
  let errorMessage: string | undefined;

  const subagentThreadId = `subagent-${randomUUID()}`;
  const slot = input.driverOptions?.acquireSubagentSlot
    ? await input.driverOptions.acquireSubagentSlot({
        id: subagentThreadId,
        label: input.prompt.slice(0, 60),
        threadId: subagentThreadId,
        branchId: "isolated",
      })
    : null;

  try {
    const allowedTools = input.allowBash
      ? ["bash", "glob", "grep", "read", "repo_inventory"]
      : ["glob", "grep", "read", "repo_inventory"];
    await instance.startTurn(
      {
        threadId: subagentThreadId,
        branchId: "isolated",
        prompt: input.prompt,
        workingDirectory: input.workingDirectory,
        model: input.model?.trim() || undefined,
        readOnly: !input.allowBash,
        allowedTools,
        systemPromptOverride: input.systemPrompt,
        timeoutMs: input.timeoutMs ?? 90_000,
      },
      (event) => {
        if (event.type === "text_delta") {
          text += event.delta;
        } else if (event.type === "tool_started") {
          toolCallsCount += 1;
        } else if (event.type === "turn_completed") {
          status = event.status;
          if (event.usage) {
            usage = event.usage;
          }
          errorMessage = event.errorMessage;
        }
      },
    );
  } finally {
    slot?.release(
      status === "completed" ? "completed" : status === "cancelled" ? "killed" : "failed",
      errorMessage,
    );
    await instance.dispose();
  }

  return {
    text,
    usage,
    durationMs: Math.round(performance.now() - startedAt),
    toolCallsCount,
    status,
    errorMessage,
  };
}
