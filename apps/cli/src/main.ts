#!/usr/bin/env bun
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import {
  AcpDriver,
  CodexRpcDriver,
  DriverRegistry,
  getSortedCoreTools,
  NativeLlmDriver,
  StreamCliDriver,
} from "@batten/adapters";
import {
  AutoApprovalEngine,
  buildDryRunBenchReport,
  checkMcpDrift,
  DEFAULT_CRITIC_OPTIONS,
  detectDefaultMcpTargets,
  forkThreadWithBridge,
  loadProviderProfiles,
  renderHarnessBenchMarkdown,
  runCrossVendorCritic,
  runLiveHarnessBench,
  runVerifyGate,
  SqliteSessionStore,
  syncMcpTargets,
  TraceBus,
  type CriticExecutionAdapter,
  type McpTargetSpec,
  type TraceKind,
} from "@batten/core";
import { GuardClient, startBattenDaemon } from "@batten/daemon";
import {
  ExecutionModeSchema,
  ReasoningEffortSchema,
  type ExecutionMode,
  type ReasoningEffort,
} from "@batten/protocol";
import { runDoctor } from "./doctor";
import {
  formatDuration,
  formatThinkingChunk,
  formatToolDisplay,
  formatUsageSummary,
  parseApprovalChoice,
} from "./run-formatter";

function defaultDataDir(): string {
  return resolve(join(homedir(), ".batten"));
}

function hasHelpFlag(args: string[]): boolean {
  const stopIndex = args.indexOf("--");
  const slice = stopIndex >= 0 ? args.slice(0, stopIndex) : args;
  return slice.includes("--help") || slice.includes("-h");
}

function readCheckedFlag(
  args: string[],
  flagName: string,
): { ok: true; present: boolean; value?: string } | { ok: false; error: string } {
  const flagIndex = args.indexOf(flagName);
  if (flagIndex < 0) {
    return { ok: true, present: false };
  }
  const value = args[flagIndex + 1];
  if (value === undefined || value.startsWith("--") || value === "-h") {
    return { ok: false, error: `Flag '${flagName}' requires a value.` };
  }
  return { ok: true, present: true, value };
}

function readFlagValue(args: string[], flagName: string): string | undefined {
  const flagIndex = args.indexOf(flagName);
  if (flagIndex < 0) {
    return undefined;
  }
  return args[flagIndex + 1];
}

function readRepeatedFlagValues(args: string[], flagName: string): string[] {
  const values: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === flagName && args[index + 1]) {
      values.push(args[index + 1] as string);
      index += 1;
    }
  }
  return values;
}

function resolveDataDirFromArgs(args: string[]):
  | { ok: true; dataDirectory: string; isCustomDataDir: boolean; explicit: boolean }
  | { ok: false; error: string } {
  const flag = readCheckedFlag(args, "--data-dir");
  if (!flag.ok) {
    return flag;
  }
  const baseDefault = defaultDataDir();
  const dataDirectory = flag.present && flag.value ? resolve(flag.value) : baseDefault;
  return {
    ok: true,
    dataDirectory,
    isCustomDataDir: flag.present && dataDirectory !== baseDefault,
    explicit: flag.present,
  };
}

function resolveDatabaseFromArgs(
  args: string[],
  dataDirectory: string,
):
  | { ok: true; databasePath: string; explicitDb: boolean }
  | { ok: false; error: string } {
  const flag = readCheckedFlag(args, "--db");
  if (!flag.ok) {
    return flag;
  }
  return {
    ok: true,
    databasePath:
      flag.present && flag.value
        ? resolve(flag.value)
        : join(dataDirectory, "sessions.sqlite"),
    explicitDb: flag.present,
  };
}

function extractPositionalArgs(
  args: string[],
  valueFlags: ReadonlySet<string>,
  booleanFlags: ReadonlySet<string>,
): { ok: true; positionals: string[] } | { ok: false; error: string } {
  const positionals: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index] ?? "";
    if (token === "--") {
      positionals.push(...args.slice(index + 1));
      break;
    }
    if (valueFlags.has(token)) {
      const next = args[index + 1];
      if (next === undefined || next.startsWith("--") || next === "-h") {
        return { ok: false, error: `Flag '${token}' requires a value.` };
      }
      index += 1;
      continue;
    }
    if (booleanFlags.has(token)) {
      continue;
    }
    if (token.startsWith("-")) {
      return { ok: false, error: `Unknown flag '${token}'.` };
    }
    positionals.push(token);
  }
  return { ok: true, positionals };
}

function directoryExists(dirPath: string): boolean {
  try {
    return existsSync(dirPath) && statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function defaultGuardBinaryPath(): string {
  const executableName =
    process.platform === "win32" ? "batten-exec.exe" : "batten-exec";
  return join(
    import.meta.dir,
    "../../../native/batten-exec/target/release",
    executableName,
  );
}

const SUBCOMMAND_HELP: Record<string, string> = {
  doctor: `Usage: batten doctor [--data-dir <dir>] [--db <path>] [--json]

Inspect local Bun, Git, guard binary, provider profiles, database, and CLI tools.`,
  up: `Usage: batten up [--port 4710] [--bind 127.0.0.1] [--lan] [--data-dir ~/.batten] [--static-dir <dir>] [--no-open]

Start the authenticated batten daemon and web UI.`,
  daemon: `Usage: batten daemon start [--port 4710] [--bind 127.0.0.1] [--data-dir ~/.batten]

Start the headless batten HTTP/WebSocket daemon.`,
  "daemon start": `Usage: batten daemon start [--port 4710] [--bind 127.0.0.1] [--data-dir ~/.batten]

Start the headless batten HTTP/WebSocket daemon.`,
  run: `Usage: batten run --profile <id> [--cwd <dir>] [--model <id>] [--effort <low|medium|high|xhigh|max|ultra|persistent>] [--mode <auto|plan|ask|accept-edits>] [--system-append <text>] [--add-dir <path>] [--timeout <seconds>] [--data-dir <dir>] [--db <path>] [--no-save] [--thinking] [--events] [--non-interactive] "<prompt>"

Run a single prompt turn against a configured provider profile.`,
  threads: `Usage: batten threads [--data-dir <dir>] [--db <path>] [--json]

List saved conversation threads from the session SQLite database.`,
  export: `Usage: batten export <thread-id> [--format jsonl|md] [--data-dir <dir>] [--db <path>] [--branch <branch-id>]

Export a saved thread branch as JSONL or Markdown.`,
  fork: `Usage: batten fork <thread-id> --to-profile <id> [--from-node <id>] [--label <name>] [--goal <text>] [--data-dir <dir>] [--db <path>] [--json]

Fork a thread branch onto a different provider profile with a ContextBridge checkpoint.`,
  verify: `Usage: batten verify [--cwd <dir>] [--data-dir <dir>] [--json]

Run repository verification checks configured in .batten/verify.toml.`,
  critic: `Usage: batten critic [--cwd <dir>] [--profile <id>] [--model <id>] [--effort <level>] [--goal <text>] [--data-dir <dir>] [--json]

Run a cross-vendor AI review over uncommitted workspace changes.`,
  mcp: `Usage: batten mcp <drift|sync> [--data-dir <dir>] [--canonical <path>] [--target <id>=<path>] [--apply] [--prune] [--json]

Check MCP configuration drift or sync canonical MCP servers to target clients.`,
  "mcp drift": `Usage: batten mcp drift [--data-dir <dir>] [--canonical <path>] [--target <id>=<path>] [--json]

Compare canonical <data-dir>/mcp.json against target MCP configs.`,
  "mcp sync": `Usage: batten mcp sync [--data-dir <dir>] [--canonical <path>] [--target <id>=<path>] [--apply] [--prune] [--json]

Preview or apply canonical <data-dir>/mcp.json entries to target MCP configs.`,
  trace: `Usage: batten trace [--kind <kind>] [--thread <id>] [--limit <n>] [--data-dir <dir>] [--file <path>] [--json]

Read structured trace events from <data-dir>/logs/trace.jsonl.`,
  bench: `Usage: batten bench [--suite harness|critic] [--layers <a,b>] [--out <path>] [--json] [--dry-run]

Run paired A/B harness evaluations with exact/chi-square McNemar statistics and export Markdown or JSON.`,
  session: `Usage: batten session <list|read|message|operate> [...]

Cross-session bridge for external CLI drivers and scripts:
  batten session list [--query <q>] [--project <p>] [--limit <n>] [--data-dir <dir>] [--json]
  batten session read <threadId> [--include messages|diffs|tasks|all] [--limit <n>] [--before <idx>] [--search <q>] [--branch <id>] [--data-dir <dir>] [--json]
  batten session message <threadId> <message> [--from <threadId>] [--mode send|interrupt|note] [--wait] [--notify] [--timeout <sec>] [--data-dir <dir>] [--json]
  batten session operate <threadId> <status|cancel|fork|sync_context|copy_tasks> [--from <threadId>] [--label <l>] [--direction pull|push] [--data-dir <dir>] [--json]`,
};

function printSubcommandHelp(subcommand: string): void {
  const usage = SUBCOMMAND_HELP[subcommand];
  if (usage) {
    console.log(usage);
    return;
  }
  printHelp();
}

function printHelp(): void {
  console.log(`batten CLI

Usage:
  batten doctor [--data-dir <dir>] [--db <path>] [--json]
  batten up [--port 4710] [--bind 127.0.0.1] [--lan] [--data-dir ~/.batten] [--static-dir <dir>] [--no-open]
  batten daemon start [--port 4710] [--bind 127.0.0.1] [--data-dir ~/.batten]
  batten run --profile <id> [--cwd <dir>] [--model <id>] [--effort <low|medium|high|xhigh|max|ultra|persistent>] [--mode <auto|plan|ask|accept-edits>] [--system-append <text>] [--add-dir <path>] [--timeout <seconds>] [--data-dir <dir>] [--db <path>] [--no-save] [--thinking] [--events] [--non-interactive] "<prompt>"
  batten threads [--data-dir <dir>] [--db <path>] [--json]
  batten session <list|read|message|operate> [...] [--data-dir <dir>] [--json]
  batten export <thread-id> [--format jsonl|md] [--data-dir <dir>] [--db <path>] [--branch <branch-id>]
  batten fork <thread-id> --to-profile <id> [--from-node <id>] [--label <name>] [--goal <text>] [--data-dir <dir>] [--db <path>] [--json]
  batten verify [--cwd <dir>] [--data-dir <dir>] [--json]
  batten bench [--suite harness|critic] [--layers <a,b>] [--out <path>] [--json] [--dry-run]
  batten critic [--cwd <dir>] [--profile <id>] [--model <id>] [--effort <level>] [--goal <text>] [--data-dir <dir>] [--json]
  batten mcp <drift|sync> [--data-dir <dir>] [--canonical <path>] [--target <id>=<path>] [--apply] [--prune] [--json]
  batten trace [--kind <kind>] [--thread <id>] [--limit <n>] [--data-dir <dir>] [--file <path>] [--json]
`);
}

function extractPromptArg(args: string[]): string {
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

async function promptForApproval(reason: string): Promise<string> {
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

async function runPromptCommand(args: string[]): Promise<void> {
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

  const providerDirectories = [
    join(import.meta.dir, "../../../templates/providers"),
    join(dataDirRes.dataDirectory, "providers"),
  ];
  const loaded = loadProviderProfiles(providerDirectories);
  const profile = loaded.profiles.find((entry) => entry.id === profileId);
  if (!profile) {
    console.error(
      `Profile '${profileId}' not found. Available: ${loaded.profiles.map((entry) => entry.id).join(", ")}`,
    );
    process.exitCode = 1;
    return;
  }

  const traceBus = disablePersistence
    ? new TraceBus()
    : new TraceBus({
        filePath: join(dataDirRes.dataDirectory, "logs", "trace.jsonl"),
      });
  const guardClient = new GuardClient(defaultGuardBinaryPath(), { traceBus });
  const approvalEngine = new AutoApprovalEngine({
    guardEvaluator: guardClient,
    onDecision: ({ input, outcome, durationMs }) => {
      traceBus.emit({
        kind: "approval_decision",
        threadId: input.threadId,
        branchId: input.branchId,
        durationMs,
        outcome: outcome.outcome,
        rule: outcome.rule,
        detail: `${input.toolName} (L${outcome.layer}/${outcome.decidedBy})`,
      });
    },
  });
  const registry = new DriverRegistry();
  registry.register(new AcpDriver({ approvalEngine }));
  registry.register(new CodexRpcDriver({ approvalEngine }));
  registry.register(new StreamCliDriver({ guardBinaryPath: defaultGuardBinaryPath() }));
  registry.register(
    new NativeLlmDriver({
      approvalEngine,
      guardBinaryPath: defaultGuardBinaryPath(),
    }),
  );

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

function resolveDaemonConnection(
  dataDirectory: string,
): { ok: true; url: string; token: string } | { ok: false; error: string } {
  const tokenPath = join(dataDirectory, "daemon.token");
  if (!existsSync(tokenPath)) {
    return {
      ok: false,
      error: `Daemon token not found at ${tokenPath}. Start batten daemon first.`,
    };
  }
  const token = readFileSync(tokenPath, "utf8").trim();
  if (!token) {
    return { ok: false, error: `Daemon token file is empty: ${tokenPath}.` };
  }
  let baseUrl = process.env["BATTEN_DAEMON_URL"]?.trim() ?? "";
  if (!baseUrl) {
    const infoPath = join(dataDirectory, "daemon.info.json");
    if (existsSync(infoPath)) {
      try {
        const parsedInfo = JSON.parse(readFileSync(infoPath, "utf8")) as { url?: string };
        if (typeof parsedInfo.url === "string" && parsedInfo.url.trim().length > 0) {
          baseUrl = parsedInfo.url.trim();
        }
      } catch {
        // Fall back to default loopback URL.
      }
    }
  }
  if (!baseUrl) {
    baseUrl = "http://127.0.0.1:4710";
  }
  return { ok: true, url: baseUrl.replace(/\/+$/, ""), token };
}

export async function runCli(
  args: string[] = process.argv.slice(2),
): Promise<void> {
  const command = args[0];

  if (!command || command === "--help" || command === "-h") {
    printHelp();
    return;
  }

  if (command === "doctor") {
    if (hasHelpFlag(args.slice(1))) {
      printSubcommandHelp("doctor");
      return;
    }
    const subArgs = args.slice(1);
    const dataDirRes = resolveDataDirFromArgs(subArgs);
    if (!dataDirRes.ok) {
      console.error(dataDirRes.error);
      process.exitCode = 2;
      return;
    }
    const dbRes = resolveDatabaseFromArgs(subArgs, dataDirRes.dataDirectory);
    if (!dbRes.ok) {
      console.error(dbRes.error);
      process.exitCode = 2;
      return;
    }
    const asJson = subArgs.includes("--json");
    const report = await runDoctor({
      dataDirectory: dataDirRes.dataDirectory,
      databasePath: dbRes.explicitDb ? dbRes.databasePath : undefined,
    });
    if (asJson) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`batten doctor (${report.platform})`);
      for (const probe of report.probes) {
        const marker = probe.ok ? "OK" : probe.optional ? "SKIP" : "FAIL";
        console.log(`  [${marker}] ${probe.name}: ${probe.detail}`);
      }
    }
    const hasRequiredFailure = report.probes.some(
      (probe) => !probe.ok && !probe.optional,
    );
    if (hasRequiredFailure) {
      process.exitCode = 1;
    }
    return;
  }

  if (command === "run") {
    await runPromptCommand(args.slice(1));
    return;
  }

  if (command === "bench") {
    const benchArgs = args.slice(1);
    if (hasHelpFlag(benchArgs)) {
      printSubcommandHelp("bench");
      return;
    }
    const asJson = benchArgs.includes("--json");
    const dryRun = benchArgs.includes("--dry-run");
    const suiteFlag = readFlagValue(benchArgs, "--suite") ?? "harness";
    if (suiteFlag !== "harness" && suiteFlag !== "critic") {
      console.error(`Invalid --suite '${suiteFlag}'. Use harness or critic.`);
      process.exitCode = 1;
      return;
    }
    const rawLayers = readFlagValue(benchArgs, "--layers");
    const layers = rawLayers
      ? rawLayers.split(",").map((entry) => entry.trim()).filter(Boolean)
      : dryRun
        ? ["hashline", "lsp", "verifyGate", "compaction"]
        : ["learning", "compaction", "focusProfile"];
    const outPath = readFlagValue(benchArgs, "--out");
    const report = dryRun
      ? buildDryRunBenchReport(suiteFlag, layers)
      : (() => {
          const fullTools = getSortedCoreTools();
          const focusTools = getSortedCoreTools({ focus: true });
          return runLiveHarnessBench({
            suite: suiteFlag,
            layers,
            focusToolCount: focusTools.length,
            fullToolCount: fullTools.length,
            focusSchemaChars: JSON.stringify(focusTools).length,
            fullSchemaChars: JSON.stringify(fullTools).length,
          });
        })();
    const outputText = asJson
      ? `${JSON.stringify(report, null, 2)}\n`
      : renderHarnessBenchMarkdown(report);
    if (outPath) {
      const resolvedOut = resolve(outPath);
      mkdirSync(dirname(resolvedOut), { recursive: true });
      writeFileSync(resolvedOut, outputText, "utf8");
    }
    process.stdout.write(outputText);
    return;
  }

  if (command === "session") {
    const subArgs = args.slice(1);
    const subcommand = subArgs[0];
    if (!subcommand || hasHelpFlag(subArgs)) {
      printSubcommandHelp("session");
      return;
    }
    const actionArgs = subArgs.slice(1);
    const asJson = actionArgs.includes("--json");
    const dataDirResult = resolveDataDirFromArgs(actionArgs);
    if (!dataDirResult.ok) {
      console.error(asJson ? JSON.stringify({ error: dataDirResult.error }) : dataDirResult.error);
      process.exitCode = 2;
      return;
    }
    const connection = resolveDaemonConnection(dataDirResult.dataDirectory);
    if (!connection.ok) {
      console.error(asJson ? JSON.stringify({ error: connection.error }) : connection.error);
      process.exitCode = 1;
      return;
    }
    const authHeaders = {
      authorization: `Bearer ${connection.token}`,
      "content-type": "application/json",
    };

    if (subcommand === "list") {
      const query = (readFlagValue(actionArgs, "--query") ?? "").trim().toLowerCase();
      const project = (readFlagValue(actionArgs, "--project") ?? "").trim().toLowerCase();
      const rawLimit = Number(readFlagValue(actionArgs, "--limit") ?? "20");
      const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(100, Math.trunc(rawLimit))) : 20;
      const response = await fetch(`${connection.url}/api/threads`, { headers: authHeaders });
      const payload = (await response.json()) as {
        threads?: Array<{ id: string; title: string; workingDirectory: string; updatedAt: string; archived?: boolean }>;
        error?: string;
      };
      if (!response.ok) {
        console.error(asJson ? JSON.stringify(payload) : payload.error ?? "Failed to list sessions.");
        process.exitCode = 1;
        return;
      }
      const filtered = (payload.threads ?? [])
        .filter((thread) => !thread.archived)
        .filter((thread) => !query || thread.title.toLowerCase().includes(query))
        .filter((thread) => !project || thread.workingDirectory.toLowerCase().includes(project))
        .slice(0, limit);
      if (asJson) {
        console.log(JSON.stringify({ count: filtered.length, threads: filtered }, null, 2));
      } else if (filtered.length === 0) {
        console.log("No matching sessions.");
      } else {
        for (const thread of filtered) {
          console.log(`${thread.id}  ${thread.updatedAt.slice(0, 19)}  ${thread.title}  (${thread.workingDirectory})`);
        }
      }
      return;
    }

    if (subcommand === "read") {
      const positionalsResult = extractPositionalArgs(
        actionArgs,
        new Set(["--include", "--limit", "--before", "--search", "--branch", "--data-dir"]),
        new Set(["--json"]),
      );
      if (!positionalsResult.ok || !positionalsResult.positionals[0]) {
        const errorText = positionalsResult.ok
          ? "Usage: batten session read <threadId>"
          : positionalsResult.error;
        console.error(asJson ? JSON.stringify({ error: errorText }) : errorText);
        process.exitCode = 2;
        return;
      }
      const targetThreadId = positionalsResult.positionals[0];
      const searchParams = new URLSearchParams();
      const include = readFlagValue(actionArgs, "--include");
      const limit = readFlagValue(actionArgs, "--limit");
      const before = readFlagValue(actionArgs, "--before");
      const search = readFlagValue(actionArgs, "--search");
      const branch = readFlagValue(actionArgs, "--branch");
      if (include) searchParams.set("include", include);
      if (limit) searchParams.set("limit", limit);
      if (before) searchParams.set("beforeIndex", before);
      if (search) searchParams.set("search", search);
      if (branch) searchParams.set("branchId", branch);
      const querySuffix = searchParams.toString() ? `?${searchParams.toString()}` : "";
      const response = await fetch(
        `${connection.url}/api/threads/${encodeURIComponent(targetThreadId)}/snapshot${querySuffix}`,
        { headers: authHeaders },
      );
      const payload = (await response.json()) as { text?: string; error?: string };
      if (!response.ok) {
        console.error(asJson ? JSON.stringify(payload) : payload.error ?? "Failed to read session.");
        process.exitCode = 1;
        return;
      }
      console.log(asJson ? JSON.stringify(payload, null, 2) : payload.text ?? "");
      return;
    }

    if (subcommand === "message") {
      const positionalsResult = extractPositionalArgs(
        actionArgs,
        new Set(["--from", "--mode", "--timeout", "--data-dir"]),
        new Set(["--wait", "--notify", "--json"]),
      );
      if (!positionalsResult.ok || positionalsResult.positionals.length < 2) {
        const errorText = positionalsResult.ok
          ? "Usage: batten session message <threadId> <message>"
          : positionalsResult.error;
        console.error(asJson ? JSON.stringify({ error: errorText }) : errorText);
        process.exitCode = 2;
        return;
      }
      const targetThreadId = positionalsResult.positionals[0]!;
      const messageText = positionalsResult.positionals.slice(1).join(" ");
      const fromThreadId = readFlagValue(actionArgs, "--from");
      const mode = readFlagValue(actionArgs, "--mode") ?? "send";
      const rawTimeout = Number(readFlagValue(actionArgs, "--timeout") ?? "120");
      const timeoutSeconds = Number.isFinite(rawTimeout)
        ? Math.max(5, Math.min(300, Math.trunc(rawTimeout)))
        : 120;
      const response = await fetch(
        `${connection.url}/api/threads/${encodeURIComponent(targetThreadId)}/cross-message`,
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            ...(fromThreadId ? { fromThreadId } : {}),
            message: messageText,
            mode,
            waitForReply: actionArgs.includes("--wait"),
            notifyOnComplete: actionArgs.includes("--notify"),
            timeoutSeconds,
          }),
        },
      );
      const payload = (await response.json()) as { content?: string; error?: string };
      if (!response.ok) {
        console.error(asJson ? JSON.stringify(payload) : payload.content ?? payload.error ?? "Failed to message session.");
        process.exitCode = 1;
        return;
      }
      console.log(asJson ? JSON.stringify(payload, null, 2) : payload.content ?? "");
      return;
    }

    if (subcommand === "operate") {
      const positionalsResult = extractPositionalArgs(
        actionArgs,
        new Set(["--from", "--label", "--direction", "--data-dir"]),
        new Set(["--json"]),
      );
      if (!positionalsResult.ok || positionalsResult.positionals.length < 2) {
        const errorText = positionalsResult.ok
          ? "Usage: batten session operate <threadId> <status|cancel|fork|sync_context|copy_tasks>"
          : positionalsResult.error;
        console.error(asJson ? JSON.stringify({ error: errorText }) : errorText);
        process.exitCode = 2;
        return;
      }
      const targetThreadId = positionalsResult.positionals[0]!;
      const operationAction = positionalsResult.positionals[1]!;
      const fromThreadId = readFlagValue(actionArgs, "--from");
      const label = readFlagValue(actionArgs, "--label");
      const direction = readFlagValue(actionArgs, "--direction") ?? "pull";
      const response = await fetch(
        `${connection.url}/api/threads/${encodeURIComponent(targetThreadId)}/cross-operate`,
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            ...(fromThreadId ? { fromThreadId } : {}),
            action: operationAction,
            ...(label ? { label } : {}),
            direction,
          }),
        },
      );
      const payload = (await response.json()) as { content?: string; error?: string };
      if (!response.ok) {
        console.error(asJson ? JSON.stringify(payload) : payload.content ?? payload.error ?? "Failed to operate session.");
        process.exitCode = 1;
        return;
      }
      console.log(asJson ? JSON.stringify(payload, null, 2) : payload.content ?? "");
      return;
    }

    printSubcommandHelp("session");
    process.exitCode = 2;
    return;
  }

  if (command === "threads") {
    const subArgs = args.slice(1);
    if (hasHelpFlag(subArgs)) {
      printSubcommandHelp("threads");
      return;
    }
    const asJson = subArgs.includes("--json");
    const dataDirRes = resolveDataDirFromArgs(subArgs);
    if (!dataDirRes.ok) {
      console.error(asJson ? JSON.stringify({ error: dataDirRes.error }) : dataDirRes.error);
      process.exitCode = 2;
      return;
    }
    const dbRes = resolveDatabaseFromArgs(subArgs, dataDirRes.dataDirectory);
    if (!dbRes.ok) {
      console.error(asJson ? JSON.stringify({ error: dbRes.error }) : dbRes.error);
      process.exitCode = 2;
      return;
    }

    if (!existsSync(dbRes.databasePath)) {
      if (dbRes.explicitDb || dataDirRes.explicit) {
        const errorMessage = `Database file not found: ${dbRes.databasePath}`;
        console.error(asJson ? JSON.stringify({ error: errorMessage }) : errorMessage);
        process.exitCode = 1;
        return;
      }
      if (asJson) {
        console.log(
          JSON.stringify(
            { databasePath: dbRes.databasePath, count: 0, threads: [] },
            null,
            2,
          ),
        );
      } else {
        console.log("No saved threads.");
      }
      return;
    }

    const store = new SqliteSessionStore(dbRes.databasePath);
    try {
      const threads = store.listThreads();
      if (asJson) {
        console.log(
          JSON.stringify(
            { databasePath: dbRes.databasePath, count: threads.length, threads },
            null,
            2,
          ),
        );
      } else if (threads.length === 0) {
        console.log("No saved threads.");
      } else {
        for (const thread of threads) {
          console.log(
            `${thread.id}  ${thread.updatedAt.slice(0, 19)}  ${thread.title}`,
          );
        }
      }
    } finally {
      store.close();
    }
    return;
  }

  if (command === "up") {
    const subArgs = args.slice(1);
    if (hasHelpFlag(subArgs)) {
      printSubcommandHelp("up");
      return;
    }
    const port = Number(readFlagValue(subArgs, "--port") ?? "4710");
    const lanMode = subArgs.includes("--lan");
    const bindHost =
      readFlagValue(subArgs, "--bind") ?? (lanMode ? "0.0.0.0" : "127.0.0.1");
    const dataDirRes = resolveDataDirFromArgs(subArgs);
    if (!dataDirRes.ok) {
      console.error(dataDirRes.error);
      process.exitCode = 2;
      return;
    }
    const dataDirectory = dataDirRes.dataDirectory;
    const noOpen = subArgs.includes("--no-open");
    const explicitStaticDir = readFlagValue(subArgs, "--static-dir");
    const webDistDir = explicitStaticDir
      ? resolve(explicitStaticDir)
      : join(import.meta.dir, "../../web/dist");
    const daemon = startBattenDaemon({
      port: Number.isFinite(port) && port > 0 ? port : 4710,
      hostname: bindHost,
      allowLanOrigins: lanMode,
      dataDirectory,
      staticDir: webDistDir,
    });
    const displayHost = bindHost === "0.0.0.0" ? "127.0.0.1" : bindHost;
    const bootstrapUrl = `http://${displayHost}:${daemon.port}/#token=${daemon.token}`;
    console.log(`batten web UI: ${bootstrapUrl}`);
    console.log(`batten daemon: ${daemon.url}`);
    if (lanMode) {
      console.log(
        "LAN/Tailscale pairing enabled. Open Settings > Remote access to generate a 2-minute QR pairing code.",
      );
    }
    if (!noOpen) {
      if (process.platform === "win32") {
        Bun.spawn(["cmd.exe", "/c", "start", "", bootstrapUrl], {
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
        }).unref();
      } else if (process.platform === "darwin") {
        Bun.spawn(["open", bootstrapUrl], {
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
        }).unref();
      } else {
        Bun.spawn(["xdg-open", bootstrapUrl], {
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
        }).unref();
      }
    }
    const shutdown = async () => {
      await daemon.close();
      process.exit(0);
    };
    process.on("SIGINT", () => void shutdown());
    process.on("SIGTERM", () => void shutdown());
    await new Promise(() => {});
  }

  if (command === "daemon") {
    const subcommand = args[1];
    if (subcommand === "start") {
      const startArgs = args.slice(2);
      if (hasHelpFlag(startArgs)) {
        printSubcommandHelp("daemon start");
        return;
      }
      const portText = readFlagValue(startArgs, "--port");
      const port = portText ? Number(portText) : 4710;
      const hostname = readFlagValue(startArgs, "--bind") ?? "127.0.0.1";
      const dataDirRes = resolveDataDirFromArgs(startArgs);
      if (!dataDirRes.ok) {
        console.error(dataDirRes.error);
        process.exitCode = 2;
        return;
      }
      const dataDirectory = dataDirRes.dataDirectory;

      const daemon = startBattenDaemon({
        port,
        hostname,
        dataDirectory,
      });
      console.log(`batten daemon listening on ${daemon.url}`);
      console.log(`token file: ${join(dataDirectory, "daemon.token")}`);

      const shutdown = async (): Promise<void> => {
        await daemon.close();
        process.exit(0);
      };
      process.on("SIGINT", shutdown);
      process.on("SIGTERM", shutdown);
      return;
    }
    if (hasHelpFlag(args.slice(1))) {
      printSubcommandHelp("daemon");
      return;
    }
    console.error(SUBCOMMAND_HELP["daemon start"]);
    process.exitCode = 2;
    return;
  }

  if (command === "export") {
    const subArgs = args.slice(1);
    if (hasHelpFlag(subArgs)) {
      printSubcommandHelp("export");
      return;
    }
    const parsedArgs = extractPositionalArgs(
      subArgs,
      new Set(["--format", "--db", "--data-dir", "--branch"]),
      new Set(["--help", "-h"]),
    );
    if (!parsedArgs.ok) {
      console.error(parsedArgs.error);
      console.error(SUBCOMMAND_HELP["export"]);
      process.exitCode = 2;
      return;
    }
    const threadId = parsedArgs.positionals[0];
    if (!threadId || threadId.startsWith("-") || parsedArgs.positionals.length > 1) {
      console.error(
        parsedArgs.positionals.length > 1
          ? `Unexpected positional arguments: ${parsedArgs.positionals.slice(1).join(" ")}`
          : "Missing <thread-id>.",
      );
      console.error(SUBCOMMAND_HELP["export"]);
      process.exitCode = 2;
      return;
    }

    const format = (readFlagValue(subArgs, "--format") ?? "jsonl").toLowerCase();
    if (format !== "md" && format !== "markdown" && format !== "jsonl") {
      console.error(`Unsupported export format: ${format}. Use jsonl or md.`);
      process.exitCode = 2;
      return;
    }

    const dataDirRes = resolveDataDirFromArgs(subArgs);
    if (!dataDirRes.ok) {
      console.error(dataDirRes.error);
      process.exitCode = 2;
      return;
    }
    const dbRes = resolveDatabaseFromArgs(subArgs, dataDirRes.dataDirectory);
    if (!dbRes.ok) {
      console.error(dbRes.error);
      process.exitCode = 2;
      return;
    }
    if (!existsSync(dbRes.databasePath)) {
      console.error(`Database file not found: ${dbRes.databasePath}`);
      process.exitCode = 1;
      return;
    }
    const branchId = readFlagValue(subArgs, "--branch");

    const store = new SqliteSessionStore(dbRes.databasePath);
    try {
      const thread = store.getThread(threadId);
      if (!thread) {
        console.error(`Thread '${threadId}' not found.`);
        process.exitCode = 1;
        return;
      }
      if (format === "md" || format === "markdown") {
        console.log(store.exportMarkdown(threadId, branchId));
      } else {
        console.log(store.exportJsonl(threadId, branchId));
      }
    } finally {
      store.close();
    }
    return;
  }

  if (command === "fork") {
    const subArgs = args.slice(1);
    if (hasHelpFlag(subArgs)) {
      printSubcommandHelp("fork");
      return;
    }
    const parsedArgs = extractPositionalArgs(
      subArgs,
      new Set([
        "--to-profile",
        "--from-node",
        "--label",
        "--goal",
        "--db",
        "--data-dir",
      ]),
      new Set(["--json", "--help", "-h"]),
    );
    if (!parsedArgs.ok) {
      console.error(parsedArgs.error);
      console.error(SUBCOMMAND_HELP["fork"]);
      process.exitCode = 2;
      return;
    }
    const threadId = parsedArgs.positionals[0];
    const targetProfileId = readFlagValue(subArgs, "--to-profile");
    if (!threadId || !targetProfileId) {
      console.error(SUBCOMMAND_HELP["fork"]);
      process.exitCode = 2;
      return;
    }
    const dataDirRes = resolveDataDirFromArgs(subArgs);
    if (!dataDirRes.ok) {
      console.error(dataDirRes.error);
      process.exitCode = 2;
      return;
    }
    const dbRes = resolveDatabaseFromArgs(subArgs, dataDirRes.dataDirectory);
    if (!dbRes.ok) {
      console.error(dbRes.error);
      process.exitCode = 2;
      return;
    }
    if (!existsSync(dbRes.databasePath)) {
      console.error(`Database file not found: ${dbRes.databasePath}`);
      process.exitCode = 1;
      return;
    }
    const explicitFromNodeId = readFlagValue(subArgs, "--from-node");
    const explicitLabel = readFlagValue(subArgs, "--label");
    const explicitGoal = readFlagValue(subArgs, "--goal");
    const asJson = subArgs.includes("--json");

    const store = new SqliteSessionStore(dbRes.databasePath);
    try {
      const thread = store.getThread(threadId);
      if (!thread) {
        console.error(`Thread '${threadId}' not found.`);
        process.exitCode = 1;
        return;
      }
      const nodes = store.getBranchNodes(threadId, thread.activeBranchId);
      const sourceNode = explicitFromNodeId
        ? nodes.find((node) => node.id === explicitFromNodeId)
        : nodes[nodes.length - 1];
      if (!sourceNode) {
        console.error(`No source node found on thread '${threadId}'.`);
        process.exitCode = 1;
        return;
      }
      const result = forkThreadWithBridge({
        store,
        threadId,
        fromNodeId: sourceNode.id,
        label: explicitLabel ?? `fork-${targetProfileId}`,
        sourceBranchId: thread.activeBranchId,
        sourceProfileId: sourceNode.profileId ?? "unknown",
        targetProfileId,
        workingDirectory: thread.workingDirectory,
        goal: explicitGoal,
        switchToNewBranch: true,
      });
      if (asJson) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        console.log(
          `Forked ${threadId} -> branch=${result.branch.id} checkpoint=${result.checkpointNode.id} (${result.bridgePacket.changedFiles.length} changed files)`,
        );
      }
    } finally {
      store.checkpoint();
      store.close();
    }
    return;
  }

  if (command === "verify") {
    const subArgs = args.slice(1);
    if (hasHelpFlag(subArgs)) {
      printSubcommandHelp("verify");
      return;
    }
    const dataDirRes = resolveDataDirFromArgs(subArgs);
    if (!dataDirRes.ok) {
      console.error(dataDirRes.error);
      process.exitCode = 2;
      return;
    }
    const cwdFlag = readCheckedFlag(subArgs, "--cwd");
    if (!cwdFlag.ok) {
      console.error(cwdFlag.error);
      process.exitCode = 2;
      return;
    }
    const workingDirectory = resolve(cwdFlag.value ?? process.cwd());
    const asJson = subArgs.includes("--json");
    const traceBus = new TraceBus({
      filePath: join(dataDirRes.dataDirectory, "logs", "trace.jsonl"),
    });
    const report = await runVerifyGate({ workingDirectory, traceBus });
    if (asJson) {
      console.log(JSON.stringify(report, null, 2));
    } else if (report.error) {
      console.error(report.error);
    } else if (!report.configFound) {
      console.log(`No verify config found at ${report.configPath}.`);
    } else {
      for (const check of report.results) {
        const marker = check.passed ? "PASS" : check.required ? "FAIL" : "WARN";
        console.log(`  [${marker}] ${check.name} (${check.durationMs}ms)`);
      }
      console.log(
        `verify: ${report.passed ? "PASSED" : "FAILED"} (${report.totalDurationMs}ms)`,
      );
    }
    if (!report.passed) {
      process.exitCode = 1;
    }
    return;
  }

  if (command === "critic") {
    const subArgs = args.slice(1);
    if (hasHelpFlag(subArgs)) {
      printSubcommandHelp("critic");
      return;
    }
    const dataDirRes = resolveDataDirFromArgs(subArgs);
    if (!dataDirRes.ok) {
      console.error(dataDirRes.error);
      process.exitCode = 2;
      return;
    }
    const cwdFlag = readCheckedFlag(subArgs, "--cwd");
    if (!cwdFlag.ok) {
      console.error(cwdFlag.error);
      process.exitCode = 2;
      return;
    }
    const workingDirectory = resolve(cwdFlag.value ?? process.cwd());
    const asJson = subArgs.includes("--json");
    if (!directoryExists(workingDirectory)) {
      const errorMessage = `Directory not found: ${workingDirectory}`;
      if (asJson) {
        console.log(
          JSON.stringify(
            { verdict: "error", summary: errorMessage, findings: [], durationMs: 0 },
            null,
            2,
          ),
        );
      } else {
        console.error(errorMessage);
      }
      process.exitCode = 1;
      return;
    }

    const profileId =
      readFlagValue(subArgs, "--profile") ?? DEFAULT_CRITIC_OPTIONS.profileId;
    const model = readFlagValue(subArgs, "--model") ?? DEFAULT_CRITIC_OPTIONS.model;
    const rawEffort = readFlagValue(subArgs, "--effort");
    const goal =
      readFlagValue(subArgs, "--goal") ?? "Review uncommitted changes for real bugs.";

    let effort: ReasoningEffort = DEFAULT_CRITIC_OPTIONS.effort;
    if (rawEffort !== undefined) {
      const parsedEffort = ReasoningEffortSchema.safeParse(rawEffort.trim().toLowerCase());
      if (!parsedEffort.success) {
        console.error(`Invalid --effort '${rawEffort}'.`);
        process.exitCode = 2;
        return;
      }
      effort = parsedEffort.data;
    }

    const providerDirectories = [
      join(import.meta.dir, "../../../templates/providers"),
      join(dataDirRes.dataDirectory, "providers"),
    ];
    const loaded = loadProviderProfiles(providerDirectories);
    const profile = loaded.profiles.find((entry) => entry.id === profileId);
    if (!profile) {
      console.error(`Profile '${profileId}' not found.`);
      process.exitCode = 1;
      return;
    }

    const traceBus = new TraceBus({
      filePath: join(dataDirRes.dataDirectory, "logs", "trace.jsonl"),
    });
    const guardClient = new GuardClient(defaultGuardBinaryPath(), { traceBus });
    const approvalEngine = new AutoApprovalEngine({ guardEvaluator: guardClient });
    const registry = new DriverRegistry();
    registry.register(new AcpDriver({ approvalEngine }));
    registry.register(new CodexRpcDriver({ approvalEngine }));
    registry.register(new StreamCliDriver({ guardBinaryPath: defaultGuardBinaryPath() }));
    registry.register(
      new NativeLlmDriver({
        approvalEngine,
        guardBinaryPath: defaultGuardBinaryPath(),
      }),
    );

    const criticAdapter: CriticExecutionAdapter = {
      async runReview(prompt, criticOptions) {
        const instance = await registry.createInstance(profile, {
          workingDirectory: criticOptions.workingDirectory,
        });
        let textOutput = "";
        try {
          await instance.startTurn(
            {
              threadId: "cli-critic",
              branchId: "review",
              prompt,
              model: criticOptions.model,
              reasoningEffort: criticOptions.effort,
              mode: "plan",
              timeoutMs: criticOptions.timeoutMs,
              workingDirectory: criticOptions.workingDirectory,
            },
            (event) => {
              if (event.type === "text_delta") {
                textOutput += event.delta;
              } else if (event.type === "approval_requested") {
                void instance.resolveApproval({
                  approvalId: event.request.approvalId,
                  action: "deny_and_continue",
                  decidedBy: "guard",
                  decidedAt: new Date().toISOString(),
                });
              }
            },
          );
          return textOutput;
        } finally {
          await instance.dispose().catch(() => {});
        }
      },
    };

    try {
      const review = await runCrossVendorCritic({
        workingDirectory,
        goal,
        adapter: criticAdapter,
        profileId,
        model,
        effort,
        traceBus,
      });
      if (asJson) {
        console.log(JSON.stringify(review, null, 2));
      } else {
        console.log(
          `[critic] verdict=${review.verdict} (${review.durationMs}ms): ${review.summary}`,
        );
        for (const finding of review.findings) {
          console.log(
            `  - [${finding.severity}] ${finding.file ?? "diff"}${finding.line ? `:${finding.line}` : ""}: ${finding.summary}`,
          );
        }
      }
      if (review.verdict === "error") {
        process.exitCode = 1;
      }
    } finally {
      await guardClient.dispose();
    }
    return;
  }

  if (command === "mcp") {
    const subcommand = args[1];
    if (subcommand === "--help" || subcommand === "-h") {
      printSubcommandHelp("mcp");
      return;
    }
    if (subcommand !== "drift" && subcommand !== "sync") {
      if (hasHelpFlag(args.slice(1))) {
        printSubcommandHelp("mcp");
        return;
      }
      console.error(SUBCOMMAND_HELP["mcp"]);
      process.exitCode = 2;
      return;
    }
    const subArgs = args.slice(2);
    if (hasHelpFlag(subArgs)) {
      printSubcommandHelp(`mcp ${subcommand}`);
      return;
    }
    const dataDirRes = resolveDataDirFromArgs(subArgs);
    if (!dataDirRes.ok) {
      console.error(dataDirRes.error);
      process.exitCode = 2;
      return;
    }
    const canonicalFlag = readCheckedFlag(subArgs, "--canonical");
    if (!canonicalFlag.ok) {
      console.error(canonicalFlag.error);
      process.exitCode = 2;
      return;
    }
    const canonicalPath = resolve(
      canonicalFlag.value ?? join(dataDirRes.dataDirectory, "mcp.json"),
    );
    const rawTargets = readRepeatedFlagValues(subArgs, "--target");
    const explicitTargets: McpTargetSpec[] = [];
    for (const rawEntry of rawTargets) {
      const separator = rawEntry.indexOf("=");
      if (separator <= 0 || separator === rawEntry.length - 1) {
        console.error(`Invalid --target '${rawEntry}'. Expected <id>=<path>.`);
        process.exitCode = 2;
        return;
      }
      explicitTargets.push({
        id: rawEntry.slice(0, separator).trim(),
        filePath: resolve(rawEntry.slice(separator + 1).trim()),
      });
    }
    let targets = explicitTargets;
    if (targets.length === 0 && !dataDirRes.isCustomDataDir) {
      targets = detectDefaultMcpTargets(canonicalPath);
    }

    const asJson = subArgs.includes("--json");
    const apply = subArgs.includes("--apply");
    const pruneExtra = subArgs.includes("--prune");
    const traceBus = new TraceBus({
      filePath: join(dataDirRes.dataDirectory, "logs", "trace.jsonl"),
    });

    if (subcommand === "drift") {
      const report = checkMcpDrift({ canonicalPath, targets, traceBus });
      const targetsChecked = report.targets.length;
      const note =
        targetsChecked === 0
          ? dataDirRes.isCustomDataDir
            ? "No targets configured under custom --data-dir; pass --target <id>=<path> to check external targets."
            : "No external MCP targets detected."
          : undefined;
      if (asJson) {
        console.log(
          JSON.stringify(
            { ...report, targetsChecked, ...(note ? { note } : {}) },
            null,
            2,
          ),
        );
      } else if (targetsChecked === 0) {
        console.log(
          `mcp drift: NO_TARGETS (targetsChecked=0, canonical=${report.canonicalCount})`,
        );
        if (note) {
          console.log(`  ${note}`);
        }
      } else {
        console.log(
          `mcp drift: ${report.allInSync ? "IN_SYNC" : "DRIFT"} (targetsChecked=${targetsChecked}, canonical=${report.canonicalCount})`,
        );
        for (const target of report.targets) {
          console.log(
            `  - ${target.id} (${target.filePath}): ${target.inSync ? "in_sync" : "drift"}`,
          );
        }
      }
      if (!report.allInSync) {
        process.exitCode = 1;
      }
      return;
    }

    const results = syncMcpTargets({
      canonicalPath,
      targets,
      dryRun: !apply,
      pruneExtra,
      traceBus,
    });
    const syncNote =
      targets.length === 0 && dataDirRes.isCustomDataDir
        ? "No targets configured under custom --data-dir; pass --target <id>=<path> to sync external targets."
        : undefined;
    if (asJson) {
      console.log(
        JSON.stringify(
          {
            dryRun: !apply,
            targetsChecked: targets.length,
            results,
            ...(syncNote ? { note: syncNote } : {}),
          },
          null,
          2,
        ),
      );
    } else if (results.length === 0) {
      console.log(syncNote ?? "No external MCP targets detected.");
    } else {
      for (const result of results) {
        console.log(
          `  [${result.applied ? "APPLIED" : "DRY-RUN"}] ${result.id}: +${result.added.length} ~${result.updated.length} -${result.pruned.length}`,
        );
      }
    }
    return;
  }

  if (command === "trace") {
    const subArgs = args.slice(1);
    if (hasHelpFlag(subArgs)) {
      printSubcommandHelp("trace");
      return;
    }
    const dataDirRes = resolveDataDirFromArgs(subArgs);
    if (!dataDirRes.ok) {
      console.error(dataDirRes.error);
      process.exitCode = 2;
      return;
    }
    const fileFlag = readCheckedFlag(subArgs, "--file");
    if (!fileFlag.ok) {
      console.error(fileFlag.error);
      process.exitCode = 2;
      return;
    }
    const filePath = resolve(
      fileFlag.value ?? join(dataDirRes.dataDirectory, "logs", "trace.jsonl"),
    );
    const kind = readFlagValue(subArgs, "--kind") as TraceKind | undefined;
    const threadId = readFlagValue(subArgs, "--thread");

    const limitIndex = subArgs.indexOf("--limit");
    let limit = 50;
    if (limitIndex >= 0) {
      const rawLimit = subArgs[limitIndex + 1];
      const trimmed = rawLimit?.trim() ?? "";
      const parsedLimit = Number(trimmed);
      if (
        rawLimit === undefined ||
        !/^\d+$/.test(trimmed) ||
        !Number.isSafeInteger(parsedLimit) ||
        parsedLimit <= 0
      ) {
        console.error(
          `Invalid --limit '${rawLimit ?? ""}'. Expected a positive integer.`,
        );
        process.exitCode = 2;
        return;
      }
      limit = parsedLimit;
    }

    const asJson = subArgs.includes("--json");
    const traces = TraceBus.readFromFile(filePath, { kind, threadId, limit });
    if (asJson) {
      console.log(JSON.stringify({ filePath, count: traces.length, traces }, null, 2));
    } else if (traces.length === 0) {
      console.log(`No trace events found in ${filePath}.`);
    } else {
      for (const entry of traces) {
        const timing = entry.durationMs !== undefined ? ` ${entry.durationMs}ms` : "";
        const rulePart = entry.rule ? ` rule=${entry.rule}` : "";
        const outcomePart = entry.outcome ? ` -> ${entry.outcome}` : "";
        const errorPart = entry.error ? ` err=${entry.error}` : "";
        const detailPart = entry.detail ? ` ${entry.detail}` : "";
        console.log(
          `${entry.timestamp.slice(0, 19)} [${entry.kind}]${detailPart}${outcomePart}${rulePart}${timing}${errorPart}`,
        );
      }
    }
    return;
  }

  console.error(`Unknown command: ${args.join(" ")}`);
  printHelp();
  process.exitCode = 2;
}

if (import.meta.main) {
  await runCli();
}
