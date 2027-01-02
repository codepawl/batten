import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { SqliteSessionStore } from "@batten/core";
import {
  ExecutionModeSchema,
  ReasoningEffortSchema,
  type ExecutionMode,
  type ReasoningEffort,
} from "@batten/protocol";
import { directoryExists, hasHelpFlag, readFlagValue, readRepeatedFlagValues, resolveDatabaseFromArgs, resolveDataDirFromArgs } from "../cli/flags";
import { printSubcommandHelp, SUBCOMMAND_HELP } from "../cli/help";
import { createCliDriverContext } from "../cli/runtime";
import { formatDuration, formatThinkingChunk, formatToolDisplay, formatUsageSummary, parseApprovalChoice } from "../run-formatter";

export function extractPromptArg(args: string[]): string {
  const valueFlags = new Set([
    "--profile",
    "--cwd",
    "--model",
    "--effort",
    "--mode",
    "--system-append",
    "--add-dir",
    "--timeout",
    "--data-dir",
    "--db",
  ]);
  const positional: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index] ?? "";
    if (valueFlags.has(token)) {
      index += 1;
      continue;
    }
    if (token.startsWith("--")) {
      continue;
    }
    positional.push(token);
  }
  return positional.join(" ").trim();
}

export async function promptForApproval(reason: string): Promise<string> {
  const readlineInterface = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  try {
    return await readlineInterface.question(
      `[approval] ${reason}\n  [y] allow once / [a] allow for task / [n] deny & continue / [s] stop > `,
    );
  } finally {
    readlineInterface.close();
  }
}

export async function runPromptCommand(args: string[]): Promise<void> {
  if (hasHelpFlag(args)) {
    printSubcommandHelp("run");
    return;
  }

  const dataDirRes = resolveDataDirFromArgs(args);
  if (!dataDirRes.ok) {
    console.error(dataDirRes.error);
    process.exitCode = 2;
    return;
  }
  const dbRes = resolveDatabaseFromArgs(args, dataDirRes.dataDirectory);
  if (!dbRes.ok) {
    console.error(dbRes.error);
    process.exitCode = 2;
    return;
  }

  const profileId = readFlagValue(args, "--profile");
  const workingDirectory = resolve(readFlagValue(args, "--cwd") ?? process.cwd());
  const requestedModel = readFlagValue(args, "--model");
  const rawEffort = readFlagValue(args, "--effort");
  const rawMode = readFlagValue(args, "--mode");
  const systemPromptAppend = readFlagValue(args, "--system-append");
  const additionalDirectories = readRepeatedFlagValues(args, "--add-dir").map(
    (entry) => resolve(entry),
  );
  const rawTimeout = readFlagValue(args, "--timeout");
  const databasePath = dbRes.databasePath;
  const disablePersistence = args.includes("--no-save");
  const showThinking = args.includes("--thinking");
  const showEvents = args.includes("--events");
  const nonInteractive = args.includes("--non-interactive");
  const prompt = extractPromptArg(args);

  if (!profileId || prompt.length === 0) {
    console.error(SUBCOMMAND_HELP["run"]);
    process.exitCode = 2;
    return;
  }

  if (!directoryExists(workingDirectory)) {
    console.error(`Directory not found: ${workingDirectory}`);
    process.exitCode = 1;
    return;
  }

  let reasoningEffort: ReasoningEffort | undefined;
  if (rawEffort !== undefined) {
    const parsedEffort = ReasoningEffortSchema.safeParse(rawEffort.trim().toLowerCase());
    if (!parsedEffort.success) {
      console.error(
        `Invalid --effort '${rawEffort}'. Allowed values: low, medium, high, xhigh, max, ultra, persistent.`,
      );
      process.exitCode = 2;
      return;
    }
    reasoningEffort = parsedEffort.data;
  }

  let executionMode: ExecutionMode | undefined;
  if (rawMode !== undefined) {
    const parsedMode = ExecutionModeSchema.safeParse(rawMode.trim().toLowerCase());
    if (!parsedMode.success) {
      console.error(
        `Invalid --mode '${rawMode}'. Allowed values: auto, plan, ask, accept-edits.`,
      );
      process.exitCode = 2;
      return;
    }
    executionMode = parsedMode.data;
  }

  let timeoutMs: number | undefined;
  if (rawTimeout !== undefined) {
    const seconds = Number(rawTimeout);
    if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 3600) {
      console.error(`Invalid --timeout '${rawTimeout}'. Expected seconds in (0, 3600].`);
      process.exitCode = 2;
      return;
    }
    timeoutMs = Math.round(seconds * 1000);
  }

  const context = createCliDriverContext({
    dataDirectory: dataDirRes.dataDirectory,
    profileId,
    disablePersistence,
    traceApprovals: true,
  });
  if (!context.ok) {
    console.error(
      `${context.error} Available: ${context.availableProfiles.join(", ")}`,
    );
    process.exitCode = 1;
    return;
  }

  const { profile, traceBus, guardClient, registry } = context;

  const store = disablePersistence ? null : new SqliteSessionStore(databasePath);
  const threadRecord = store
    ? store.createThread({
        title: prompt.slice(0, 72),
        workingDirectory,
      })
    : null;
  const activeThreadId = threadRecord?.id ?? "cli-thread";
  const activeBranchId = threadRecord?.activeBranchId ?? "main";
  if (store && threadRecord) {
    store.appendNode({
      threadId: activeThreadId,
      branchId: activeBranchId,
      kind: "user_message",
      profileId: profile.id,
      model: requestedModel ?? profile.defaultModel,
      payload: { text: prompt },
    });
  }

  const turnStartedAt = performance.now();
  const activeTools = new Map<
    string,
    { startedAt: number; name: string; target: string }
  >();
  let wroteTextWithoutTrailingNewline = false;
  let inThinkingBlock = false;
  let thinkingAtLineStart = true;
  let assistantText = "";
  let reasoningText = "";
  let activeModel = requestedModel ?? profile.defaultModel;
  const useStderrAnsi = Boolean(process.stderr.isTTY);
  const allowInteractivePrompt =
    !nonInteractive &&
    (Boolean(process.stdin.isTTY) || process.env["BATTEN_INTERACTIVE_APPROVAL"] === "1");

  const closeThinkingBlock = (): void => {
    if (!inThinkingBlock) {
      return;
    }
    process.stderr.write(`${thinkingAtLineStart ? "" : "\n"}[/thinking]\n`);
    inThinkingBlock = false;
    thinkingAtLineStart = true;
  };

  const ensureStderrBreak = (): void => {
    if (wroteTextWithoutTrailingNewline) {
      process.stdout.write("\n");
      wroteTextWithoutTrailingNewline = false;
    }
  };

  const instance = await registry.createInstance(profile, { workingDirectory });
  const sessionShortId = instance.vendorSessionId
    ? instance.vendorSessionId.slice(0, 8)
    : "none";

  try {
    await instance.startTurn(
      {
        threadId: activeThreadId,
        branchId: activeBranchId,
        prompt,
        model: requestedModel,
        reasoningEffort,
        mode: executionMode,
        systemPromptAppend,
        additionalDirectories:
          additionalDirectories.length > 0 ? additionalDirectories : undefined,
        timeoutMs,
        workingDirectory,
      },
      (event) => {
        if (showEvents) {
          closeThinkingBlock();
          ensureStderrBreak();
          console.error(`[event] ${JSON.stringify(event)}`);
        }

        if (event.type === "turn_started") {
          if (event.model.length > 0) {
            activeModel = event.model;
          }
          return;
        }

        if (event.type === "reasoning_delta") {
          reasoningText += event.delta;
          if (showThinking) {
            ensureStderrBreak();
            if (!inThinkingBlock) {
              process.stderr.write("[thinking]\n");
              inThinkingBlock = true;
              thinkingAtLineStart = true;
            }
            const formatted = formatThinkingChunk(
              event.delta,
              thinkingAtLineStart,
              useStderrAnsi,
            );
            process.stderr.write(formatted.text);
            thinkingAtLineStart = formatted.endsAtLineStart;
          }
          return;
        }

        if (event.type === "text_delta") {
          closeThinkingBlock();
          assistantText += event.delta;
          process.stdout.write(event.delta);
          wroteTextWithoutTrailingNewline = !event.delta.endsWith("\n");
          return;
        }

        if (event.type === "tool_started") {
          const display = formatToolDisplay(
            event.toolName,
            event.arguments,
            workingDirectory,
          );
          activeTools.set(event.callId, {
            startedAt: performance.now(),
            name: display.name,
            target: display.target,
          });
          if (store) {
            store.appendNode({
              threadId: activeThreadId,
              branchId: activeBranchId,
              kind: "tool_call",
              profileId: profile.id,
              model: activeModel || null,
              searchText: event.toolName,
              payload: {
                turnId: event.turnId,
                callId: event.callId,
                toolName: event.toolName,
                arguments: event.arguments,
              },
            });
          }
          return;
        }

        if (event.type === "tool_finished") {
          closeThinkingBlock();
          ensureStderrBreak();
          const tracked = activeTools.get(event.callId);
          activeTools.delete(event.callId);
          const durationText = tracked
            ? formatDuration(performance.now() - tracked.startedAt)
            : "";
          const nameLabel = tracked?.name ?? "tool";
          const targetLabel = tracked?.target ? ` ${tracked.target}` : "";
          const timingSuffix = durationText ? `, ${durationText}` : "";

          if (store) {
            store.appendNode({
              threadId: activeThreadId,
              branchId: activeBranchId,
              kind: "tool_result",
              profileId: profile.id,
              model: activeModel || null,
              searchText: event.summary,
              payload: {
                turnId: event.turnId,
                callId: event.callId,
                status: event.status,
                exitCode: event.exitCode,
                summary: event.summary,
              },
            });
          }

          if (event.status === "blocked") {
            console.error(
              `[blocked] ${nameLabel}${targetLabel}: ${event.summary || "policy guard"}`,
            );
          } else {
            console.error(
              `[tool] ${nameLabel}${targetLabel} -> ${event.status}${timingSuffix}`,
            );
          }
          return;
        }

        if (event.type === "file_diff") {
          if (store) {
            store.appendNode({
              threadId: activeThreadId,
              branchId: activeBranchId,
              kind: "file_diff",
              profileId: profile.id,
              model: activeModel || null,
              searchText: event.filePath,
              payload: {
                turnId: event.turnId,
                filePath: event.filePath,
                patch: event.patch,
                additions: event.additions,
                deletions: event.deletions,
              },
            });
          }
          return;
        }

        if (event.type === "approval_resolved") {
          if (store) {
            store.appendNode({
              threadId: activeThreadId,
              branchId: activeBranchId,
              kind: "approval",
              profileId: profile.id,
              model: activeModel || null,
              searchText: event.decision.action,
              payload: {
                approvalId: event.decision.approvalId,
                action: event.decision.action,
                decidedBy: event.decision.decidedBy,
                note: event.decision.note,
              },
            });
          }
          return;
        }

        if (event.type === "approval_requested") {
          closeThinkingBlock();
          ensureStderrBreak();
          if (allowInteractivePrompt) {
            void promptForApproval(event.request.reason)
              .then((answer) => {
                const action = parseApprovalChoice(answer);
                return instance.resolveApproval({
                  approvalId: event.request.approvalId,
                  action,
                  decidedBy: "user",
                  decidedAt: new Date().toISOString(),
                });
              })
              .catch(() => {
                return instance.resolveApproval({
                  approvalId: event.request.approvalId,
                  action: "deny_stop",
                  decidedBy: "user",
                  decidedAt: new Date().toISOString(),
                });
              });
          } else {
            const isPlanModeBlock =
              executionMode === "plan" ||
              event.request.reason.toLowerCase().includes("plan mode");
            const fallbackAction = isPlanModeBlock ? "deny_and_continue" : "deny_stop";
            console.error(
              `[approval required] ${event.request.reason} (${isPlanModeBlock ? "plan mode deny & continue" : "non-interactive stop"})`,
            );
            void instance.resolveApproval({
              approvalId: event.request.approvalId,
              action: fallbackAction,
              decidedBy: "guard",
              decidedAt: new Date().toISOString(),
            });
          }
          return;
        }

        if (event.type === "turn_completed") {
          closeThinkingBlock();
          ensureStderrBreak();
          traceBus.emit({
            kind: "driver_turn",
            threadId: activeThreadId,
            branchId: activeBranchId,
            durationMs: Number((performance.now() - turnStartedAt).toFixed(3)),
            outcome: event.status,
            detail: `${profile.id}${activeModel ? `/${activeModel}` : ""}`,
            error: event.errorMessage,
          });
          if (store && (assistantText.length > 0 || reasoningText.length > 0 || event.errorMessage)) {
            const payload: Record<string, unknown> = {
              text: assistantText,
              status: event.status,
            };
            if (reasoningText.length > 0) {
              payload["reasoning"] = reasoningText;
            }
            if (event.usage) {
              payload["usage"] = event.usage;
            }
            if (event.errorMessage) {
              payload["errorMessage"] = event.errorMessage;
            }
            store.appendNode({
              threadId: activeThreadId,
              branchId: activeBranchId,
              kind: "assistant_message",
              profileId: profile.id,
              model: activeModel || null,
              searchText: assistantText,
              payload,
            });
          }
          const elapsedText = formatDuration(performance.now() - turnStartedAt);
          const summaryParts = [
            `status=${event.status}`,
            activeModel ? `model=${activeModel}` : "",
            reasoningEffort ? `effort=${reasoningEffort}` : "",
            executionMode && executionMode !== "auto" ? `mode=${executionMode}` : "",
            `time=${elapsedText}`,
            `session=${sessionShortId}`,
            store ? `thread=${activeThreadId}` : "",
            event.usage ? `tokens=${formatUsageSummary(event.usage)}` : "",
            event.errorMessage ? `error=${event.errorMessage}` : "",
          ].filter((part) => part.length > 0);
          console.error(`[done] ${summaryParts.join(" ")}`);
          if (event.status === "failed") {
            process.exitCode = 1;
          } else if (event.status === "cancelled") {
            const isTimeout = Boolean(
              event.errorMessage?.toLowerCase().includes("timed out"),
            );
            process.exitCode = isTimeout ? 124 : 1;
          }
        }
      },
    );
  } finally {
    closeThinkingBlock();
    await instance.dispose();
    await guardClient.dispose();
    if (store) {
      store.checkpoint();
      store.close();
    }
  }
}
