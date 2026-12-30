import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import {
  buildAllowTaskKey,
  buildAlwaysAllowKeys,
  buildImmutableTier0Prompt,
  executeWebFetch,
  executeWebSearch,
  formatBridgePrompt,
  getWidgetGuide,
  runBrowserCheck,
  scrubSecrets,
  type AutoApprovalEngine,
  type FetchLike,
  type FrozenMemoryStore,
  type LspHub,
  type PromptCacheBoundaryRegistry,
  type SecretEntry,
} from "@batten/core";
import {
  AskUserInputSchema,
  clampEffortToSupported,
  isFrontierWidgetCapable,
  ReasoningEffortSchema,
  resolveEffectiveEditFormat,
  resolveModelSupportedEfforts,
  ShowNativeWidgetInputSchema,
  ShowWidgetInputSchema,
  Tier1PrimitiveSchema,
  UpdateTasksInputSchema,
  type ApprovalDecision,
  type ApprovalRequest,
  type ChatWidgetPayload,
  type DriverKind,
  type EffectiveSandboxMode,
  type ExecutionMode,
  type ReasoningEffort,
  type RuntimeDriver,
  type RuntimeInstance,
  type RuntimeProfile,
  type StartTurnInput,
  type ThreadEvent,
  type ThreadTask,
  type ThreadTaskStatus,
  type Tier1Primitive,
  type TokenUsage,
  type WebSearchProvider,
} from "@batten/protocol";

export type NativeToolName =
  | "ask_user"
  | "bash"
  | "bash_kill"
  | "bash_output"
  | "browser_check"
  | "edit"
  | "glob"
  | "grep"
  | "list_sessions"
  | "lsp_definition"
  | "lsp_diagnostics"
  | "lsp_references"
  | "lsp_symbols"
  | "manage_task"
  | "mcp_call"
  | "memory"
  | "message_session"
  | "operate_session"
  | "read"
  | "read_session"
  | "read_widget_guide"
  | "schedule"
  | "session_search"
  | "show_native_widget"
  | "show_widget"
  | "skill_manage"
  | "tool_search"
  | "update_tasks"
  | "web_fetch"
  | "web_search"
  | "write";

export interface AskUserQuestionItem {
  id: string;
  question: string;
  options: string[];
  allowFreeText: true;
  multiSelect: boolean;
}

export interface AskUserRequest {
  questionId: string;
  threadId: string;
  branchId: string;
  question: string;
  options: string[];
  allowFreeText: true;
  multiSelect: boolean;
  questions: AskUserQuestionItem[];
}

export interface NativeToolDefinition {
  name: NativeToolName;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface NativeMcpToolCatalogEntry {
  serverName: string;
  toolName: string;
  description: string;
  inputSchema?: Record<string, unknown>;
}

export interface NativeToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export type NativeMessage =
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: NativeToolCall[] }
  | { role: "tool"; toolCallId: string; toolName: string; content: string; isError?: boolean };

export interface NativeTransportRequest {
  profile: RuntimeProfile;
  model: string;
  systemPrompt?: string;
  messages: NativeMessage[];
  tools: NativeToolDefinition[];
  effort?: string;
  maxTokens?: number;
  cacheBoundaries?: PromptCacheBoundaryRegistry | null;
  signal: AbortSignal;
  onTextDelta: (delta: string) => void;
  onReasoningDelta: (delta: string) => void;
}

export interface NativeTransportResponse {
  text: string;
  reasoning: string;
  toolCalls: NativeToolCall[];
  usage: TokenUsage;
}

export interface NativeLlmTransport {
  complete(request: NativeTransportRequest): Promise<NativeTransportResponse>;
}

export interface NativeLlmDriverOptions {
  approvalEngine?: AutoApprovalEngine | null;
  guardBinaryPath?: string;
  getGuardBinaryPath?: () => string | undefined;
  nativeSearch?: {
    glob: (input: {
      root: string;
      pattern: string;
      limit?: number;
    }) => Promise<{ available: boolean; files: string[]; truncated: boolean }>;
    grep: (input: {
      root: string;
      path?: string;
      pattern: string;
      caseSensitive?: boolean;
      limit?: number;
    }) => Promise<{ available: boolean; matches: string[]; truncated: boolean }>;
  };
  lspHub?: LspHub | null;
  memoryStore?: FrozenMemoryStore | null;
  cacheBoundaries?: PromptCacheBoundaryRegistry | null;
  getSandboxMode?: () => EffectiveSandboxMode;
  getShellPrefix?: () => string[];
  getEnv?: () => Record<string, string>;
  getSecretValues?: () => SecretEntry[];
  onBeforeFileMutate?: (threadId: string, filePath: string) => void;
  onBeforeToolHook?: (
    workingDirectory: string,
    toolName: string,
    args: Record<string, unknown>,
  ) => Promise<{ allowed: boolean; denyMessage?: string; extraContext?: string[] }>;
  onPostEditHook?: (
    workingDirectory: string,
    filePath: string,
  ) => Promise<{ extraContext?: string[] }>;
  maxToolSteps?: number;
  fetchImpl?: FetchLike;
  transport?: NativeLlmTransport;
  mcpToolCatalog?: NativeMcpToolCatalogEntry[];
  hasMcpServers?: (workingDirectory?: string) => boolean;
  getMcpToolCatalog?: (
    workingDirectory?: string,
  ) => Promise<NativeMcpToolCatalogEntry[]> | NativeMcpToolCatalogEntry[];
  callMcpTool?: (
    serverName: string,
    toolName: string,
    argumentsPayload: Record<string, unknown>,
    signal: AbortSignal,
    workingDirectory?: string,
  ) => Promise<{
    content: string;
    isError?: boolean;
    uiResourceUri?: string;
    structuredContent?: Record<string, unknown>;
  }>;
  getWebSearchConfig?: () => { provider: WebSearchProvider; searxngUrl?: string | null };
  getWebFetchImpl?: () => FetchLike | undefined;
  renderSpaHtml?: (url: string) => Promise<string | null>;
  askUser?: (request: AskUserRequest, signal: AbortSignal) => Promise<string>;
  updateTasks?: (request: {
    threadId: string;
    tasks: Array<{ title: string; status: ThreadTaskStatus; note?: string | null }>;
  }) => Promise<ThreadTask[]>;
  startBackgroundCommand?: (input: {
    threadId: string;
    branchId: string;
    command: string;
    workingDirectory: string;
    isDaemon?: boolean;
    waitMsBeforeAsync?: number;
    notificationTimeoutSeconds?: number;
    watchPattern?: string;
    watchCooldownSeconds?: number;
  }) => Promise<{
    finished: boolean;
    output?: string;
    exitCode?: number | null;
    taskId?: string;
    status?: string;
    logPath?: string | null;
  }>;
  acquireSubagentSlot?: (input: {
    id: string;
    label: string;
    threadId: string;
    branchId: string;
  }) => Promise<{
    taskId: string;
    release: (status: "completed" | "failed" | "killed", error?: string) => void;
  }>;
  manageTask?: (input: {
    threadId: string;
    action: "list" | "status" | "send_input" | "kill";
    taskId?: string;
    input?: string;
  }) => Promise<string>;
  scheduleAction?: (input: {
    threadId: string;
    branchId: string;
    durationSeconds?: number;
    cronExpression?: string;
    prompt: string;
    timerCondition?: string;
    exactTiming?: boolean;
    isDaemon?: boolean;
    maxIterations?: number;
    executionMode?: "in_thread" | "isolated";
    model?: string;
    expiresInHours?: number;
  }) => Promise<string>;
  enablePostEditDiagnostics?: boolean;
  listSessions?: (input: {
    currentThreadId: string;
    query?: string;
    project?: string;
    limit?: number;
  }) => Promise<string>;
  searchSessions?: (input: {
    query: string;
    threadId?: string;
    workingDirectory?: string;
    limit?: number;
  }) => Promise<Array<{ threadId: string; branchId: string; kind: string; createdAt: string; snippet: string }>>;
  manageSkill?: (input: {
    slug: string;
    scope: "project" | "global";
    action: "create" | "patch";
    projectDirectory?: string;
    content?: string;
    oldText?: string;
    text?: string;
  }) => Promise<{
    ok: boolean;
    filePath?: string;
    humanModified?: boolean;
    proposedContent?: string;
    ledgerId?: string;
    reason?: string;
  }>;
  readSession?: (input: {
    currentThreadId: string;
    threadId: string;
    branchId?: string;
    include?: "messages" | "diffs" | "tasks" | "all";
    limit?: number;
    beforeIndex?: number;
    search?: string;
  }) => Promise<{ ok: boolean; content: string; title?: string }>;
  messageSession?: (
    input: {
      sourceThreadId: string;
      sourceBranchId: string;
      targetThreadId: string;
      message: string;
      mode?: "send" | "interrupt" | "note";
      waitForReply?: boolean;
      notifyOnComplete?: boolean;
      timeoutSeconds?: number;
    },
    signal: AbortSignal,
  ) => Promise<{ ok: boolean; content: string; targetTitle?: string }>;
  operateSession?: (input: {
    sourceThreadId: string;
    sourceBranchId: string;
    targetThreadId: string;
    action: "status" | "cancel" | "fork" | "sync_context" | "copy_tasks";
    label?: string;
    direction?: "pull" | "push";
  }) => Promise<{ ok: boolean; content: string; targetTitle?: string }>;
  getSessionApprovalContext?: (
    sourceThreadId: string,
    targetThreadId: string,
  ) => { targetWorkingDirectory?: string; mentionedThreadIds?: string[] } | undefined;
  spillDirectory?: string;
  maskKeepRecent?: number;
}

interface BackgroundBashJob {
  jobId: string;
  command: string;
  subprocess: Bun.Subprocess<"ignore", "pipe", "pipe">;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  done: boolean;
  startedAtMs: number;
}

import { applyHashlineEdit, formatWithHashlines } from "./hashline-edit";

const MAX_READ_BYTES = 50 * 1024;
const MAX_READ_LINES = 2_000;
const BASH_SPILL_THRESHOLD_BYTES = 30 * 1024;
const BASH_SPILL_HEAD_BYTES = 2_048;
const BASH_SPILL_TAIL_BYTES = 1_024;
const POST_EDIT_DIAGNOSTIC_TIMEOUT_MS = 4_000;
const POST_EDIT_DIAGNOSTIC_MAX_LINES = 15;
const MAX_BACKGROUND_OUTPUT_BYTES = 256 * 1024;
const MASK_MIN_CHARS = 1_200;
const MASK_TOTAL_TRIGGER_CHARS = 8_000;
const DEFAULT_MASK_KEEP_RECENT = 4;
const DEFAULT_MAX_TOOL_STEPS = Number.POSITIVE_INFINITY;
const DOOM_LOOP_NUDGE_THRESHOLD = 3;
const DOOM_LOOP_STOP_THRESHOLD = 6;

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const sortedKeys = Object.keys(record).sort();
  return `{${sortedKeys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(",")}}`;
}

function buildToolStepSignature(toolCalls: readonly NativeToolCall[]): string {
  return toolCalls.map((call) => `${call.name}:${stableStringify(call.arguments ?? {})}`).join("|");
}
const PARALLEL_SAFE_TOOLS = new Set([
  "bash_output",
  "browser_check",
  "list_sessions",
  "lsp_definition",
  "lsp_diagnostics",
  "lsp_references",
  "lsp_symbols",
  "read",
  "read_session",
  "read_widget_guide",
  "session_search",
  "glob",
  "grep",
  "web_search",
  "web_fetch",
  "tool_search",
]);
const SKIP_SCAN_DIRS = new Set([".git", "node_modules", ".next", "dist", "target"]);
const decoder = new TextDecoder();

// Deterministically sorted alphabetically for stable KV prefix caching across turns.
const CORE_TOOLS: NativeToolDefinition[] = [
  {
    name: "ask_user",
    description:
      "Ask the user a clarifying question (always allows a custom typed answer) and wait indefinitely for their response. Always use this tool when asking the user to choose between options or decide what to do next instead of listing options in plain text or inventing a countdown/auto-select. Prefer asking 1 question at a time when follow-up questions depend on the user's answer (for example, goal before stack, stack before scope) so you can adapt the next question and its options to what they picked. Only batch 2 to 4 questions in 'questions' when they are genuinely independent. When offering multiple choices, put the best option first prefixed with '(Recommended) '.",
    inputSchema: {
      type: "object",
      properties: {
        question: { type: "string", description: "Clear, concise question for the user (single-question mode)." },
        options: {
          type: "array",
          items: { type: "string" },
          description: "Optional suggested choices (up to 6 concise labels; prefix your recommended choice with '(Recommended) ').",
        },
        allowFreeText: { type: "boolean", description: "Custom typed answer is always enabled." },
        multiSelect: { type: "boolean", description: "Allow selecting multiple options (default false)." },
        questions: {
          type: "array",
          minItems: 1,
          maxItems: 4,
          description: "Optional batch of 2 to 4 genuinely independent questions. Omit and use 'question' when a later question depends on the previous answer.",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              question: { type: "string" },
              options: {
                type: "array",
                items: { type: "string" },
                description: "Concise choice labels; prefix the recommended option with '(Recommended) '.",
              },
              multiSelect: { type: "boolean" },
              allowFreeText: { type: "boolean" },
            },
            required: ["question"],
          },
        },
      },
    },
  },
  {
    name: "bash",
    description: "Execute a shell command inside the workspace directory.",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "Shell command to run." },
        timeoutMs: { type: "integer", description: "Timeout in milliseconds (default 60000)." },
        run_in_background: {
          type: "boolean",
          description: "Run detached in background and return a jobId immediately.",
        },
        waitMsBeforeAsync: {
          type: "integer",
          description: "Wait up to this many ms before moving the command into the background queue.",
        },
        notificationTimeoutSeconds: {
          type: "integer",
          description: "Emit a reactive progress notification if still running after this many seconds.",
        },
        isDaemon: {
          type: "boolean",
          description: "Mark as a long-running daemon process (dev server/watcher).",
        },
        watchPattern: {
          type: "string",
          description: "Optional regex pattern to monitor output lines and wake only on matches.",
        },
        watchCooldownSeconds: {
          type: "integer",
          description: "Minimum seconds between watchPattern wakeup notifications (default 5).",
        },
      },
      required: ["command"],
    },
  },
  {
    name: "bash_kill",
    description: "Terminate a background bash job started with run_in_background.",
    inputSchema: {
      type: "object",
      properties: {
        jobId: { type: "string", description: "Background job ID returned by bash." },
      },
      required: ["jobId"],
    },
  },
  {
    name: "bash_output",
    description: "Read status and output of a background bash job started with run_in_background.",
    inputSchema: {
      type: "object",
      properties: {
        jobId: { type: "string", description: "Background job ID returned by bash." },
        offset: { type: "integer", description: "Character offset (default 0)." },
        limit: { type: "integer", description: "Max characters to return (default 8000)." },
      },
      required: ["jobId"],
    },
  },
  {
    name: "browser_check",
    description:
      "Inspect a loopback URL (localhost, 127.0.0.1, ::1) in headless Chrome/Edge via CDP. Reports page title, console errors, page errors, and desktop/mobile horizontal overflow.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Loopback HTTP/HTTPS URL to inspect." },
        mobileCheck: { type: "boolean", description: "Also measure overflow at 390x844 mobile viewport (default true)." },
        width: { type: "integer", description: "Desktop viewport width in pixels (default 1280)." },
        height: { type: "integer", description: "Desktop viewport height in pixels (default 800)." },
        timeoutMs: { type: "integer", description: "Timeout in milliseconds (default 12000)." },
      },
      required: ["url"],
    },
  },
  {
    name: "edit",
    description:
      "Replace text in an existing file. Pass target/replacement for search-replace, or startHash/endHash/replacement (with optional operation replace|insert_after|delete) in hashline mode.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Target file path." },
        target: { type: "string", description: "Exact existing text to replace (search-replace mode)." },
        replacement: { type: "string", description: "Replacement text." },
        startHash: { type: "string", description: "Line hash anchor such as '12#a9f1' (hashline mode)." },
        endHash: { type: "string", description: "Optional inclusive ending line hash anchor (hashline mode)." },
        operation: { type: "string", enum: ["replace", "insert_after", "delete"], description: "Hashline edit operation (default replace)." },
      },
      required: ["path"],
    },
  },
  {
    name: "glob",
    description: "Find files matching a glob pattern inside the workspace (skips .git and node_modules).",
    inputSchema: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Glob pattern (for example **/*.ts)." },
        cwd: { type: "string", description: "Optional subdirectory relative to workspace." },
        limit: { type: "integer", description: "Max files to return (default 200, max 2000)." },
      },
      required: ["pattern"],
    },
  },
  {
    name: "grep",
    description: "Search UTF-8 text files inside the workspace for a literal or regex pattern.",
    inputSchema: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Regex or literal string to search for." },
        path: { type: "string", description: "Optional file or subdirectory relative to workspace." },
        caseSensitive: { type: "boolean", description: "Case-sensitive match (default false)." },
        limit: { type: "integer", description: "Max matches to return (default 200, max 2000)." },
      },
      required: ["pattern"],
    },
  },
  {
    name: "list_sessions",
    description:
      "List batten sessions (threads) so you can discover IDs, titles, projects, and active status.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Optional title/keyword filter." },
        project: { type: "string", description: "Optional project directory or folder name filter." },
        limit: { type: "integer", description: "Maximum sessions to return (default 15, max 40)." },
      },
    },
  },
  {
    name: "lsp_definition",
    description:
      "Go to the symbol definition using the workspace language server (1-based line and character).",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path relative to workspace or absolute." },
        line: { type: "integer", description: "1-based line number of the symbol." },
        character: { type: "integer", description: "1-based column character of the symbol." },
      },
      required: ["path", "line", "character"],
    },
  },
  {
    name: "lsp_diagnostics",
    description:
      "Fetch type and compiler diagnostics for a file using the workspace language server (falls back to fast CLI checks when no LSP is installed).",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path relative to workspace or absolute." },
      },
      required: ["path"],
    },
  },
  {
    name: "lsp_references",
    description:
      "Find all references to a symbol using the workspace language server (1-based line and character).",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path relative to workspace or absolute." },
        line: { type: "integer", description: "1-based line number of the symbol." },
        character: { type: "integer", description: "1-based column character of the symbol." },
        includeDeclaration: { type: "boolean", description: "Include declaration site (default true)." },
        limit: { type: "integer", description: "Max locations to return (default 40)." },
      },
      required: ["path", "line", "character"],
    },
  },
  {
    name: "lsp_symbols",
    description:
      "List document symbols for a file or search workspace symbols when path is omitted.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Optional file path for document symbols." },
        query: { type: "string", description: "Optional workspace symbol query string." },
        limit: { type: "integer", description: "Max symbols to return (default 60)." },
      },
    },
  },
  {
    name: "manage_task",
    description:
      "Inspect, send input to, or kill background tasks managed by the batten daemon (queued or running).",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list", "status", "send_input", "kill"],
          description: "Operation to perform.",
        },
        taskId: { type: "string", description: "Target task ID for status, send_input, or kill." },
        input: { type: "string", description: "Text sent to stdin when action is send_input." },
      },
      required: ["action"],
    },
  },
  {
    name: "mcp_call",
    description: "Invoke an MCP server tool discovered via tool_search.",
    inputSchema: {
      type: "object",
      properties: {
        server: { type: "string", description: "MCP server name returned by tool_search." },
        tool: { type: "string", description: "MCP tool name returned by tool_search." },
        arguments: { type: "object", description: "Arguments object for the MCP tool." },
      },
      required: ["server", "tool"],
    },
  },
  {
    name: "memory",
    description:
      "Persist durable notes to MEMORY.md (environment facts and conventions) or USER.md (user preferences). Writes take effect on the next session to preserve KV prefix caching.",
    inputSchema: {
      type: "object",
      properties: {
        target: { type: "string", enum: ["memory", "user"], description: "Target file: memory (MEMORY.md) or user (USER.md)." },
        action: { type: "string", enum: ["add", "patch", "remove"], description: "Operation to perform." },
        text: { type: "string", description: "Text to add or replacement text for patch." },
        oldText: { type: "string", description: "Exact existing snippet to match for patch or remove." },
      },
      required: ["target", "action"],
    },
  },
  {
    name: "message_session",
    description:
      "Send a message, instruction, or note to another batten session. Use waitForReply=true when you need the target session's answer back in this turn; use waitForReply=false with notifyOnComplete=true for delegated background work.",
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string", description: "Target session (thread) ID." },
        message: { type: "string", description: "Message or instruction to deliver." },
        mode: {
          type: "string",
          enum: ["send", "interrupt", "note"],
          description: "send (default), interrupt running turn then run, or note (passive context only).",
        },
        waitForReply: {
          type: "boolean",
          description: "Wait for the target session's reply before returning (default false).",
        },
        notifyOnComplete: {
          type: "boolean",
          description: "When async, wake this session back up with the target's result when it finishes.",
        },
        timeoutSeconds: {
          type: "integer",
          description: "Max seconds to wait when waitForReply=true (default 120, max 300).",
        },
      },
      required: ["threadId", "message"],
    },
  },
  {
    name: "operate_session",
    description:
      "Inspect or operate on another batten session: check live status, cancel an active turn, fork a branch, pull a context bridge packet, or copy tasks.",
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string", description: "Target session (thread) ID." },
        action: {
          type: "string",
          enum: ["status", "cancel", "fork", "sync_context", "copy_tasks"],
          description: "Operation to perform on the target session.",
        },
        label: { type: "string", description: "Optional branch label when action is fork." },
        direction: {
          type: "string",
          enum: ["pull", "push"],
          description: "For copy_tasks: pull from target into current session (default) or push current tasks to target.",
        },
      },
      required: ["threadId", "action"],
    },
  },
  {
    name: "read",
    description: "Read a UTF-8 text file relative to the workspace root (optional line range, capped at 2000 lines / 50 KiB).",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path relative to workspace or absolute." },
        startLine: { type: "integer", description: "1-based start line (inclusive)." },
        endLine: { type: "integer", description: "1-based end line (inclusive)." },
      },
      required: ["path"],
    },
  },
  {
    name: "read_session",
    description:
      "Read transcript messages, recent diffs, and tasks from another batten session with optional pagination or keyword search.",
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string", description: "Target session (thread) ID." },
        branchId: { type: "string", description: "Optional branch ID (defaults to active branch)." },
        include: {
          type: "string",
          enum: ["messages", "diffs", "tasks", "all"],
          description: "Section to include (default all).",
        },
        limit: { type: "integer", description: "Max messages to return (default 20, max 60)." },
        beforeIndex: { type: "integer", description: "Pagination cursor for older messages." },
        search: { type: "string", description: "Optional keyword filter across messages." },
      },
      required: ["threadId"],
    },
  },
  {
    name: "read_widget_guide",
    description:
      "Load widget theme tokens, CSP, canvas theme sync, and layout budget rules before calling show_widget.",
    inputSchema: {
      type: "object",
      properties: {
        topic: {
          type: "string",
          enum: ["all", "layout", "svg", "canvas", "tokens", "csp"],
          description: "Widget rule section to load (default 'all').",
        },
      },
    },
  },
  {
    name: "schedule",
    description:
      "Schedule a reactive one-shot timer (durationSeconds) or recurring 5-field cron job (cronExpression) that wakes this thread without polling.",
    inputSchema: {
      type: "object",
      properties: {
        durationSeconds: {
          type: "number",
          description: "Seconds to wait for a one-shot timer (mutually exclusive with cronExpression).",
        },
        cronExpression: {
          type: "string",
          description: "Standard 5-field cron expression (mutually exclusive with durationSeconds).",
        },
        prompt: { type: "string", description: "Message delivered when the timer or cron fires." },
        timerCondition: {
          type: "string",
          description: "For timers: 'never' (default), 'any', or a task ID that cancels the timer early.",
        },
        exactTiming: { type: "boolean", description: "Disable default cron jitter when true." },
        isDaemon: { type: "boolean", description: "Mark recurring schedule as a standing job." },
        maxIterations: { type: "integer", description: "Optional max trigger count for cron." },
        executionMode: {
          type: "string",
          enum: ["in_thread", "isolated"],
          description: "Run in main thread context (in_thread) or detached background check (isolated).",
        },
        model: {
          type: "string",
          description: "Optional model override (useful for cheap isolated cron checks).",
        },
        expiresInHours: {
          type: "number",
          description: "Optional TTL in hours after which the schedule expires automatically.",
        },
      },
      required: ["prompt"],
    },
  },
  {
    name: "session_search",
    description:
      "Search past conversation turns using local SQLite FTS5 BM25 ranking (zero LLM cost). Use to recall earlier decisions, commands, or fixes from this thread or workspace.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keywords or phrase to search." },
        scope: {
          type: "string",
          enum: ["workspace", "thread", "all"],
          description: "Search scope (default 'workspace').",
        },
        limit: {
          type: "integer",
          description: "Maximum hits to return (1 to 20, default 8).",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "show_native_widget",
    description:
      "Render a structured flat-JSON Tier 1 native widget (kpi_strip, comparison_table, decision_matrix, bar_line_chart, or checklist_card) in chat.",
    inputSchema: {
      type: "object",
      properties: {
        kind: {
          type: "string",
          enum: [
            "kpi_strip",
            "comparison_table",
            "decision_matrix",
            "bar_line_chart",
            "checklist_card",
          ],
          description: "Tier 1 native widget primitive kind.",
        },
        title: { type: "string", description: "Short widget heading." },
        summary: { type: "string", description: "Concise non-duplicated caption." },
        icon: { type: "string", description: "Semantic icon name." },
        hasTabsOrFilters: { type: "boolean" },
        actions: {
          type: "array",
          maxItems: 2,
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              label: { type: "string" },
              prompt: { type: "string" },
              variant: { type: "string", enum: ["primary", "secondary"] },
            },
            required: ["id", "label"],
          },
        },
        items: { type: "array", items: { type: "object" } },
        columns: { type: "array", items: { type: "string" } },
        rows: { type: "array", items: { type: "array" } },
        highlightColumn: { type: "integer" },
        options: { type: "array", items: { type: "string" } },
        criteria: { type: "array", items: { type: "object" } },
        recommendedOptionIndex: { type: "integer" },
        chartType: { type: "string", enum: ["bar", "line"] },
        labels: { type: "array", items: { type: "string" } },
        series: { type: "array", items: { type: "object" } },
        unit: { type: "string" },
        interactive: { type: "boolean" },
      },
      required: ["kind"],
    },
  },
  {
    name: "show_widget",
    description:
      "Render a sandboxed Tier 3 HTML, SVG, or MCP App (ui://) widget. Call read_widget_guide in an earlier step before emitting HTML or SVG.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Widget title." },
        summary: { type: "string", description: "Concise non-duplicated caption." },
        icon: { type: "string", description: "Semantic icon name." },
        kind: { type: "string", enum: ["html", "svg", "mcp_app"] },
        html: { type: "string", description: "Self-contained HTML or SVG markup." },
        resourceUri: { type: "string", description: "MCP App ui:// resource URI." },
        serverName: { type: "string", description: "MCP server name hosting the ui:// resource." },
        initialData: { type: "object", description: "Initial structured data for MCP App tool-input." },
        allowedConnectOrigins: { type: "array", items: { type: "string" } },
        widthHint: { type: "string", enum: ["inline", "wide"] },
        hasTabsOrFilters: { type: "boolean" },
        actions: {
          type: "array",
          maxItems: 2,
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              label: { type: "string" },
              prompt: { type: "string" },
              variant: { type: "string", enum: ["primary", "secondary"] },
            },
            required: ["id", "label"],
          },
        },
      },
      required: ["title", "kind"],
    },
  },
  {
    name: "skill_manage",
    description:
      "Create or patch a reusable SKILL.md playbook in the current trusted workspace (.batten/skills/<slug>/SKILL.md) with automatic rollback ledger and SHA-256 human-edit protection. Global writes require explicit user approval via Settings or API.",
    inputSchema: {
      type: "object",
      properties: {
        slug: {
          type: "string",
          description: "Kebab-case skill identifier (2-64 chars, e.g. 'deploy-check').",
        },
        scope: {
          type: "string",
          enum: ["project", "global"],
          description: "Target scope (default 'project').",
        },
        action: {
          type: "string",
          enum: ["create", "patch"],
          description: "Create a new SKILL.md or patch an existing one.",
        },
        content: {
          type: "string",
          description: "Full SKILL.md markdown content (required when action is 'create').",
        },
        oldText: {
          type: "string",
          description: "Exact existing snippet to replace (required when action is 'patch').",
        },
        text: {
          type: "string",
          description: "Replacement snippet (required when action is 'patch').",
        },
      },
      required: ["slug", "action"],
    },
  },
  {
    name: "tool_search",
    description: "Search deferred MCP tool metadata by keyword without loading all MCP schemas into the prefix.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keyword to search in registered MCP tool names and descriptions." },
      },
      required: ["query"],
    },
  },
  {
    name: "update_tasks",
    description:
      "Update the live task checklist shown in the user's Tasks panel for multi-step work (3 to 12 steps). Send the full ordered list on each call; mark the active step in_progress and completed steps passed.",
    inputSchema: {
      type: "object",
      properties: {
        tasks: {
          type: "array",
          minItems: 1,
          maxItems: 12,
          items: {
            type: "object",
            properties: {
              title: { type: "string" },
              status: { type: "string", enum: ["pending", "in_progress", "passed", "failed"] },
              note: { type: "string" },
            },
            required: ["title", "status"],
            additionalProperties: false,
          },
        },
      },
      required: ["tasks"],
      additionalProperties: false,
    },
  },
  {
    name: "web_fetch",
    description: "Fetch a public HTTP(S) webpage and convert it to clean Markdown (blocks private/local IPs, 40 KB cap with offset pagination).",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Public http:// or https:// URL to fetch." },
        offset: { type: "integer", description: "Character offset for paginated reads (default 0)." },
        maxChars: { type: "integer", description: "Max characters to return (default 40000, max 40000)." },
      },
      required: ["url"],
    },
  },
  {
    name: "web_search",
    description: "Search the public web for up-to-date facts, docs, releases, or citations.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query string." },
        maxResults: { type: "integer", description: "Max results to return (default 5, max 10)." },
        allowedDomains: {
          type: "array",
          items: { type: "string" },
          description: "Optional allowlist of hostnames or domains.",
        },
        blockedDomains: {
          type: "array",
          items: { type: "string" },
          description: "Optional blocklist of hostnames or domains.",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "write",
    description: "Create or overwrite a UTF-8 file in the workspace.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Destination file path." },
        content: { type: "string", description: "Full file content." },
      },
      required: ["path", "content"],
    },
  },
];

export function getSortedCoreTools(options?: {
  readOnly?: boolean;
  focus?: boolean;
  allowedTools?: string[];
  includeToolSearch?: boolean;
  enableTier3Widgets?: boolean;
  enableCrossSession?: boolean;
  enableLsp?: boolean;
  enableMemory?: boolean;
  enableSessionSearch?: boolean;
  enableSkillManage?: boolean;
}): NativeToolDefinition[] {
  let pool = CORE_TOOLS;
  if (options?.focus === true && !(options.allowedTools && options.allowedTools.length > 0)) {
    return pool
      .filter((tool) => tool.name === "glob" || tool.name === "grep" || tool.name === "read")
      .sort((left, right) => left.name.localeCompare(right.name));
  }
  if (options?.includeToolSearch === false) {
    pool = pool.filter((tool) => tool.name !== "tool_search" && tool.name !== "mcp_call");
  }
  if (options?.enableTier3Widgets === false) {
    pool = pool.filter((tool) => tool.name !== "read_widget_guide" && tool.name !== "show_widget");
  }
  if (options?.enableCrossSession === false) {
    pool = pool.filter(
      (tool) =>
        tool.name !== "list_sessions" &&
        tool.name !== "read_session" &&
        tool.name !== "message_session" &&
        tool.name !== "operate_session",
    );
  }
  if (options?.enableLsp === false) {
    pool = pool.filter(
      (tool) =>
        tool.name !== "lsp_definition" &&
        tool.name !== "lsp_diagnostics" &&
        tool.name !== "lsp_references" &&
        tool.name !== "lsp_symbols",
    );
  }
  if (options?.enableMemory === false) {
    pool = pool.filter((tool) => tool.name !== "memory");
  }
  if (options?.enableSessionSearch === false) {
    pool = pool.filter((tool) => tool.name !== "session_search");
  }
  if (options?.enableSkillManage === false) {
    pool = pool.filter((tool) => tool.name !== "skill_manage");
  }
  if (options?.allowedTools && options.allowedTools.length > 0) {
    const allowedSet = new Set(options.allowedTools.map((name) => name.trim().toLowerCase()));
    pool = pool.filter((tool) => allowedSet.has(tool.name));
  } else if (options?.readOnly) {
    pool = pool.filter(
      (tool) =>
        tool.name === "browser_check" ||
        tool.name === "glob" ||
        tool.name === "grep" ||
        tool.name === "read" ||
        tool.name === "web_fetch" ||
        tool.name === "web_search" ||
        (options.enableLsp !== false &&
          (tool.name === "lsp_definition" ||
            tool.name === "lsp_diagnostics" ||
            tool.name === "lsp_references" ||
            tool.name === "lsp_symbols")) ||
        (options.enableCrossSession !== false &&
          (tool.name === "list_sessions" || tool.name === "read_session")) ||
        (options.enableSessionSearch !== false && tool.name === "session_search") ||
        (options.includeToolSearch !== false && tool.name === "tool_search"),
    );
  }
  return [...pool].sort((left, right) => left.name.localeCompare(right.name));
}

function defaultTitleForTier1Primitive(primitive: Tier1Primitive): string {
  switch (primitive.kind) {
    case "kpi_strip":
      return "Key Metrics";
    case "comparison_table":
      return "Comparison";
    case "decision_matrix":
      return "Decision Matrix";
    case "bar_line_chart":
      return "Chart";
    case "checklist_card":
      return "Checklist";
  }
}

function resolveTurnModel(profile: RuntimeProfile, requestedModel?: string | null): string {
  const trimmed = typeof requestedModel === "string" ? requestedModel.trim() : "";
  return trimmed.length > 0 ? trimmed : profile.defaultModel;
}

function capLinesAndBytes(text: string, maxLines = MAX_READ_LINES, maxBytes = MAX_READ_BYTES): string {
  const lines = text.split(/\r?\n/);
  const lineCapped = lines.length > maxLines;
  const joined = lineCapped ? lines.slice(0, maxLines).join("\n") : text;
  if (Buffer.byteLength(joined, "utf8") > maxBytes) {
    return `${joined.slice(0, maxBytes)}\n... [truncated at 50 KiB]`;
  }
  if (lineCapped) {
    return `${joined}\n... [truncated at ${maxLines} lines]`;
  }
  return joined;
}

function computeCacheHitPercent(usage: TokenUsage): number {
  if (usage.inputTokens <= 0) {
    return 0;
  }
  return Math.round((usage.cachedTokens / usage.inputTokens) * 1000) / 10;
}

export function maskOldToolObservations(
  messages: NativeMessage[],
  keepRecent = DEFAULT_MASK_KEEP_RECENT,
): NativeMessage[] {
  const toolIndices: number[] = [];
  let totalToolChars = 0;
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (message && message.role === "tool") {
      toolIndices.push(index);
      totalToolChars += message.content.length;
    }
  }
  if (toolIndices.length <= keepRecent || totalToolChars < MASK_TOTAL_TRIGGER_CHARS) {
    return messages;
  }
  const maskCutoff = toolIndices.length - keepRecent;
  const indicesToMask = new Set(toolIndices.slice(0, maskCutoff));
  return messages.map((message, index) => {
    if (!indicesToMask.has(index) || message.role !== "tool") {
      return message;
    }
    if (message.content.length <= MASK_MIN_CHARS) {
      return message;
    }
    const lineCount = message.content.split(/\r?\n/).length;
    return {
      ...message,
      content: `[masked tool output: ${message.toolName} (${message.content.length} chars, ${lineCount} lines), re-read if needed]`,
    };
  });
}

function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.replace(/\\/g, "/");
  let source = "^";
  for (let index = 0; index < normalized.length; index += 1) {
    const char = normalized[index]!;
    const next = normalized[index + 1];
    if (char === "*" && next === "*") {
      if (normalized[index + 2] === "/") {
        source += "(?:.*/)?";
        index += 2;
      } else {
        source += ".*";
        index += 1;
      }
    } else if (char === "*") {
      source += "[^/]*";
    } else if (char === "?") {
      source += "[^/]";
    } else if (/[.+^${}()|[\]\\]/.test(char)) {
      source += `\\${char}`;
    } else {
      source += char;
    }
  }
  source += "$";
  return new RegExp(source, "i");
}

function walkWorkspaceFiles(rootDir: string, currentDir: string, output: string[], limit: number): void {
  if (output.length >= limit) {
    return;
  }
  let entries;
  try {
    entries = readdirSync(currentDir, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    if (output.length >= limit) {
      return;
    }
    if (entry.isDirectory()) {
      if (SKIP_SCAN_DIRS.has(entry.name)) {
        continue;
      }
      walkWorkspaceFiles(rootDir, resolve(currentDir, entry.name), output, limit);
    } else if (entry.isFile()) {
      output.push(relative(rootDir, resolve(currentDir, entry.name)).replace(/\\/g, "/"));
    }
  }
}

function joinBaseUrl(baseUrl: string, suffix: string): string {
  return `${baseUrl.replace(/\/+$/, "")}${suffix}`;
}

function safeJsonParseObject(raw: string): Record<string, unknown> {
  if (!raw.trim()) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fall back to empty object on malformed partial tool arguments.
  }
  return {};
}

function computeSimpleDiff(before: string, after: string): {
  patch: string;
  additions: number;
  deletions: number;
} {
  const beforeLines = before.length === 0 ? [] : before.split(/\r?\n/);
  const afterLines = after.length === 0 ? [] : after.split(/\r?\n/);
  const beforeSet = new Set(beforeLines);
  const afterSet = new Set(afterLines);
  const removed = beforeLines.filter((line) => !afterSet.has(line));
  const added = afterLines.filter((line) => !beforeSet.has(line));
  const patchLines = [
    ...removed.slice(0, 60).map((line) => `-${line}`),
    ...added.slice(0, 60).map((line) => `+${line}`),
  ];
  const header =
    patchLines.length > 0
      ? `@@ -${removed.length > 0 ? 1 : 0},${removed.length} +${added.length > 0 ? 1 : 0},${added.length} @@`
      : "";
  return {
    patch: header ? [header, ...patchLines].join("\n") : "",
    additions: added.length,
    deletions: removed.length,
  };
}

function buildShellCommand(
  command: string,
  guardBinaryPath?: string,
  shellPrefix?: string[],
  sandbox?: {
    mode: EffectiveSandboxMode;
    workspace: string;
    additionalDirectories?: string[];
  },
): string[] {
  const baseShell =
    shellPrefix && shellPrefix.length > 0
      ? [...shellPrefix, command]
      : process.platform === "win32"
        ? ["powershell.exe", "-NoProfile", "-Command", command]
        : ["sh", "-c", command];
  if (guardBinaryPath && existsSync(guardBinaryPath)) {
    const wrapped = [guardBinaryPath, "run", "--parent-pid", String(process.pid)];
    if (sandbox && sandbox.mode !== "off") {
      wrapped.push("--sandbox", sandbox.mode, "--workspace", sandbox.workspace);
      for (const extraDirectory of sandbox.additionalDirectories ?? []) {
        wrapped.push("--allow-dir", extraDirectory);
      }
    }
    wrapped.push("--", ...baseShell);
    return wrapped;
  }
  return baseShell;
}

async function consumeSseStream(
  body: ReadableStream<Uint8Array>,
  onEvent: (eventName: string | null, data: string) => void,
): Promise<void> {
  const reader = body.getReader();
  let remainder = "";
  let currentEvent: string | null = null;
  let dataLines: string[] = [];

  const flush = () => {
    if (dataLines.length > 0) {
      onEvent(currentEvent, dataLines.join("\n"));
      dataLines = [];
      currentEvent = null;
    }
  };

  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) {
        break;
      }
      remainder += decoder.decode(chunk.value, { stream: true });
      let newlineIndex = remainder.indexOf("\n");
      while (newlineIndex >= 0) {
        const line = remainder.slice(0, newlineIndex).replace(/\r$/, "");
        remainder = remainder.slice(newlineIndex + 1);
        if (line === "") {
          flush();
        } else if (line.startsWith("event:")) {
          currentEvent = line.slice(6).trim();
        } else if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).trimStart());
        }
        newlineIndex = remainder.indexOf("\n");
      }
    }
    flush();
  } finally {
    reader.releaseLock();
  }
}

function formatOpenAiMessages(
  messages: NativeMessage[],
  systemPrompt?: string,
): Array<Record<string, unknown>> {
  const formatted: Array<Record<string, unknown>> = [];
  if (systemPrompt && systemPrompt.trim().length > 0) {
    formatted.push({ role: "system", content: systemPrompt });
  }
  for (const message of messages) {
    if (message.role === "user") {
      formatted.push({ role: "user", content: message.content });
    } else if (message.role === "assistant") {
      const entry: Record<string, unknown> = {
        role: "assistant",
        content: message.content || null,
      };
      if (message.toolCalls && message.toolCalls.length > 0) {
        entry["tool_calls"] = message.toolCalls.map((call) => ({
          id: call.id,
          type: "function",
          function: {
            name: call.name,
            arguments: JSON.stringify(call.arguments),
          },
        }));
      }
      formatted.push(entry);
    } else {
      formatted.push({
        role: "tool",
        tool_call_id: message.toolCallId,
        content: message.content,
      });
    }
  }
  return formatted;
}

function formatAnthropicMessages(
  messages: NativeMessage[],
  cacheBoundaries?: PromptCacheBoundaryRegistry | null,
): Array<Record<string, unknown>> {
  const formatted: Array<Record<string, unknown>> = [];
  for (const message of messages) {
    if (message.role === "user") {
      const splitBlocks = cacheBoundaries?.splitAnthropicCacheBlocks(message.content) ?? null;
      formatted.push({
        role: "user",
        content: splitBlocks ?? message.content,
      });
    } else if (message.role === "assistant") {
      const blocks: Array<Record<string, unknown>> = [];
      if (message.content) {
        blocks.push({ type: "text", text: message.content });
      }
      for (const call of message.toolCalls ?? []) {
        blocks.push({
          type: "tool_use",
          id: call.id,
          name: call.name,
          input: call.arguments,
        });
      }
      formatted.push({ role: "assistant", content: blocks });
    } else {
      const resultBlock = {
        type: "tool_result",
        tool_use_id: message.toolCallId,
        content: message.content,
        is_error: Boolean(message.isError),
      };
      const previous = formatted[formatted.length - 1];
      if (previous && previous["role"] === "user" && Array.isArray(previous["content"])) {
        (previous["content"] as Array<Record<string, unknown>>).push(resultBlock);
      } else {
        formatted.push({ role: "user", content: [resultBlock] });
      }
    }
  }
  return formatted;
}

const TRANSIENT_HTTP_STATUSES = new Set([408, 429, 502, 503, 504, 520, 522, 524]);
const DEFAULT_RETRY_DELAYS_MS = [1500, 3500] as const;

function isHtmlErrorBody(rawText: string): boolean {
  return /<!doctype\s+html|<html\b|<!--\[if\b/i.test(rawText);
}

function extractHtmlTitle(rawText: string): string | null {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(rawText);
  const title = match?.[1]?.replace(/\s+/g, " ").trim();
  return title ? title.slice(0, 140) : null;
}

export function formatHttpErrorDetail(status: number, rawText: string): string {
  const trimmed = rawText.trim();
  if (isHtmlErrorBody(trimmed)) {
    if (status === 524) {
      return "Gateway timed out waiting for the provider to start responding (Cloudflare 524)";
    }
    if (status === 522) {
      return "Gateway connection timed out reaching the provider (Cloudflare 522)";
    }
    if (status === 504) {
      return "Gateway timeout waiting for the provider (504)";
    }
    if (status === 502 || status === 503 || status === 520) {
      return `Provider gateway temporarily unavailable (${status})`;
    }
    return extractHtmlTitle(trimmed) ?? `Provider returned an HTML error page (${status})`;
  }
  return trimmed.slice(0, 300);
}

function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) {
    return null;
  }
  const numericSeconds = Number(headerValue.trim());
  if (!Number.isFinite(numericSeconds) || numericSeconds < 0) {
    return null;
  }
  return Math.min(15_000, Math.round(numericSeconds * 1000));
}

function sleepWithAbort(delayMs: number, signal?: AbortSignal | null): Promise<void> {
  if (delayMs <= 0) {
    if (signal?.aborted) {
      return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    }
    return Promise.resolve();
  }
  return new Promise((resolvePromise, rejectPromise) => {
    if (signal?.aborted) {
      rejectPromise(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", handleAbort);
      resolvePromise();
    }, delayMs);
    const handleAbort = () => {
      clearTimeout(timer);
      rejectPromise(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", handleAbort, { once: true });
  });
}

export class HttpSseNativeLlmTransport implements NativeLlmTransport {
  private readonly fetchImpl: FetchLike;
  private readonly retryDelaysMs: readonly number[];

  constructor(
    fetchImpl: FetchLike = fetch,
    options?: { retryDelaysMs?: readonly number[] },
  ) {
    this.fetchImpl = fetchImpl;
    this.retryDelaysMs = options?.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  }

  private async fetchWithTransientRetry(endpoint: string, init: RequestInit): Promise<Response> {
    const maxAttempts = this.retryDelaysMs.length + 1;
    let lastResponse: Response | null = null;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      let response: Response;
      try {
        response = await this.fetchImpl(endpoint, init);
      } catch (error) {
        const isAbortError =
          Boolean(init.signal?.aborted) ||
          (error instanceof Error && error.name === "AbortError");
        if (isAbortError || attempt >= this.retryDelaysMs.length) {
          throw error;
        }
        const delayMs = this.retryDelaysMs[attempt] ?? 1500;
        await sleepWithAbort(delayMs, init.signal);
        continue;
      }
      if (
        response.ok ||
        !TRANSIENT_HTTP_STATUSES.has(response.status) ||
        attempt >= this.retryDelaysMs.length
      ) {
        return response;
      }
      lastResponse = response;
      const retryAfterMs = parseRetryAfterMs(response.headers?.get?.("retry-after") ?? null);
      const delayMs = retryAfterMs ?? this.retryDelaysMs[attempt] ?? 1500;
      void response.body?.cancel?.().catch(() => {});
      await sleepWithAbort(delayMs, init.signal);
    }
    return lastResponse as Response;
  }

  async complete(request: NativeTransportRequest): Promise<NativeTransportResponse> {
    const apiFormat = request.profile.apiFormat ?? "openai";
    if (apiFormat === "anthropic") {
      return this.completeAnthropic(request);
    }
    return this.completeOpenAi(request);
  }

  private async completeOpenAi(request: NativeTransportRequest): Promise<NativeTransportResponse> {
    const baseUrl = request.profile.baseUrl;
    if (!baseUrl) {
      throw new Error(`Profile '${request.profile.id}' is missing baseUrl`);
    }
    const apiKey = request.profile.apiKeyEnv ? process.env[request.profile.apiKeyEnv] : undefined;
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (apiKey) {
      headers["authorization"] = `Bearer ${apiKey}`;
    }

    const body: Record<string, unknown> = {
      model: request.model,
      stream: true,
      stream_options: { include_usage: true },
      messages: formatOpenAiMessages(request.messages, request.systemPrompt),
      tools: request.tools.map((tool) => ({
        type: "function",
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.inputSchema,
        },
      })),
    };
    if (typeof request.maxTokens === "number" && request.maxTokens > 0) {
      body["max_tokens"] = Math.max(16, Math.trunc(request.maxTokens));
    }
    const supportedEfforts = resolveModelSupportedEfforts(request.profile, request.model);
    const parsedEffort = request.effort
      ? ReasoningEffortSchema.safeParse(request.effort)
      : null;
    const effectiveEffort =
      parsedEffort?.success
        ? clampEffortToSupported(parsedEffort.data, supportedEfforts)
        : null;
    const sentReasoningEffort = Boolean(effectiveEffort);
    if (effectiveEffort) {
      body["reasoning_effort"] = effectiveEffort;
    }

    const endpoint = joinBaseUrl(baseUrl, "/chat/completions");
    let response = await this.fetchWithTransientRetry(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: request.signal,
    });
    if (!response.ok && response.status === 400 && sentReasoningEffort) {
      const errorText = await response.text().catch(() => "");
      if (errorText.toLowerCase().includes("reasoning_effort")) {
        delete body["reasoning_effort"];
        response = await this.fetchWithTransientRetry(endpoint, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal: request.signal,
        });
      } else {
        throw new Error(
          `OpenAI-compatible request failed (${response.status}): ${formatHttpErrorDetail(response.status, errorText)}`,
        );
      }
    }
    if (!response.ok || !response.body) {
      const errorText = await response.text().catch(() => "");
      throw new Error(
        `OpenAI-compatible request failed (${response.status}): ${formatHttpErrorDetail(response.status, errorText)}`,
      );
    }

    let text = "";
    let reasoning = "";
    const toolBuilders = new Map<number, { id: string; name: string; argsRaw: string }>();
    const usage: TokenUsage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };

    await consumeSseStream(response.body, (_eventName, data) => {
      if (data === "[DONE]") {
        return;
      }
      let chunk: Record<string, unknown>;
      try {
        chunk = JSON.parse(data) as Record<string, unknown>;
      } catch {
        return;
      }
      const chunkUsage = chunk["usage"] as Record<string, unknown> | undefined;
      if (chunkUsage) {
        usage.inputTokens = Math.trunc(Number(chunkUsage["prompt_tokens"] ?? usage.inputTokens));
        usage.outputTokens = Math.trunc(Number(chunkUsage["completion_tokens"] ?? usage.outputTokens));
        const promptDetails = chunkUsage["prompt_tokens_details"] as Record<string, unknown> | undefined;
        usage.cachedTokens = Math.trunc(Number(promptDetails?.["cached_tokens"] ?? usage.cachedTokens));
      }
      const choices = chunk["choices"] as Array<Record<string, unknown>> | undefined;
      const delta = choices?.[0]?.["delta"] as Record<string, unknown> | undefined;
      if (!delta) {
        return;
      }
      if (typeof delta["content"] === "string" && delta["content"].length > 0) {
        text += delta["content"];
        request.onTextDelta(delta["content"]);
      }
      if (typeof delta["reasoning_content"] === "string" && delta["reasoning_content"].length > 0) {
        reasoning += delta["reasoning_content"];
        request.onReasoningDelta(delta["reasoning_content"]);
      } else if (typeof delta["reasoning"] === "string" && delta["reasoning"].length > 0) {
        reasoning += delta["reasoning"];
        request.onReasoningDelta(delta["reasoning"]);
      }
      const toolDeltas = delta["tool_calls"] as Array<Record<string, unknown>> | undefined;
      if (toolDeltas) {
        for (const item of toolDeltas) {
          const index = typeof item["index"] === "number" ? item["index"] : 0;
          const builder = toolBuilders.get(index) ?? {
            id: `call-${randomUUID()}`,
            name: "",
            argsRaw: "",
          };
          if (typeof item["id"] === "string" && item["id"].length > 0) {
            builder.id = item["id"];
          }
          const toolFunction = item["function"] as Record<string, unknown> | undefined;
          if (typeof toolFunction?.["name"] === "string") {
            builder.name += toolFunction["name"];
          }
          if (typeof toolFunction?.["arguments"] === "string") {
            builder.argsRaw += toolFunction["arguments"];
          }
          toolBuilders.set(index, builder);
        }
      }
    });

    const toolCalls: NativeToolCall[] = Array.from(toolBuilders.entries())
      .sort(([left], [right]) => left - right)
      .map(([, builder]) => ({
        id: builder.id,
        name: builder.name,
        arguments: safeJsonParseObject(builder.argsRaw),
      }))
      .filter((call) => call.name.length > 0);

    return { text, reasoning, toolCalls, usage };
  }

  private async completeAnthropic(request: NativeTransportRequest): Promise<NativeTransportResponse> {
    const baseUrl = request.profile.baseUrl;
    if (!baseUrl) {
      throw new Error(`Profile '${request.profile.id}' is missing baseUrl`);
    }
    const apiKey = request.profile.apiKeyEnv ? process.env[request.profile.apiKeyEnv] : undefined;
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "anthropic-version": "2023-06-01",
    };
    if (apiKey) {
      headers["x-api-key"] = apiKey;
    }

    const baseMaxTokens =
      typeof request.maxTokens === "number" && request.maxTokens > 0
        ? Math.max(16, Math.trunc(request.maxTokens))
        : 4096;
    const body: Record<string, unknown> = {
      model: request.model,
      max_tokens: baseMaxTokens,
      stream: true,
      messages: formatAnthropicMessages(request.messages, request.cacheBoundaries),
      tools: request.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.inputSchema,
      })),
    };
    if (request.systemPrompt && request.systemPrompt.trim().length > 0) {
      body["system"] = [
        {
          type: "text",
          text: request.systemPrompt,
          cache_control: { type: "ephemeral" },
        },
      ];
    }

    const supportedEfforts = resolveModelSupportedEfforts(request.profile, request.model);
    const parsedEffort =
      request.effort && request.profile.capabilities.reasoningEffort
        ? ReasoningEffortSchema.safeParse(request.effort)
        : null;
    const effectiveEffort =
      parsedEffort?.success
        ? clampEffortToSupported(parsedEffort.data, supportedEfforts)
        : null;
    const budgetByEffort: Record<ReasoningEffort, number> = {
      low: 2048,
      medium: 8192,
      high: 16384,
      xhigh: 24576,
      max: 32768,
      ultra: 32768,
      persistent: 32768,
    };
    let sentThinking = false;
    if (effectiveEffort) {
      const budgetTokens = budgetByEffort[effectiveEffort];
      body["thinking"] = { type: "enabled", budget_tokens: budgetTokens };
      body["max_tokens"] =
        typeof request.maxTokens === "number" && request.maxTokens > 0
          ? budgetTokens + Math.max(64, Math.trunc(request.maxTokens))
          : Math.max(4096, budgetTokens + 4096);
      sentThinking = true;
    }

    const endpoint = joinBaseUrl(baseUrl, "/messages");
    let response = await this.fetchWithTransientRetry(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: request.signal,
    });
    if (!response.ok && response.status === 400 && sentThinking) {
      const errorText = await response.text().catch(() => "");
      if (errorText.toLowerCase().includes("thinking")) {
        delete body["thinking"];
        body["max_tokens"] = 4096;
        response = await this.fetchWithTransientRetry(endpoint, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal: request.signal,
        });
      } else {
        throw new Error(
          `Anthropic request failed (${response.status}): ${formatHttpErrorDetail(response.status, errorText)}`,
        );
      }
    }
    if (!response.ok || !response.body) {
      const errorText = await response.text().catch(() => "");
      throw new Error(
        `Anthropic request failed (${response.status}): ${formatHttpErrorDetail(response.status, errorText)}`,
      );
    }

    let text = "";
    let reasoning = "";
    const toolBuilders = new Map<number, { id: string; name: string; argsRaw: string }>();
    const usage: TokenUsage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };

    await consumeSseStream(response.body, (eventName, data) => {
      let chunk: Record<string, unknown>;
      try {
        chunk = JSON.parse(data) as Record<string, unknown>;
      } catch {
        return;
      }
      const type = eventName ?? String(chunk["type"] ?? "");
      if (type === "message_start") {
        const messageUsage = (chunk["message"] as Record<string, unknown> | undefined)?.["usage"] as
          | Record<string, unknown>
          | undefined;
        if (messageUsage) {
          usage.inputTokens = Math.trunc(Number(messageUsage["input_tokens"] ?? usage.inputTokens));
          usage.cachedTokens = Math.trunc(Number(messageUsage["cache_read_input_tokens"] ?? usage.cachedTokens));
        }
      } else if (type === "message_delta") {
        const deltaUsage = chunk["usage"] as Record<string, unknown> | undefined;
        if (deltaUsage) {
          usage.outputTokens = Math.trunc(Number(deltaUsage["output_tokens"] ?? usage.outputTokens));
        }
      } else if (type === "content_block_start") {
        const index = typeof chunk["index"] === "number" ? chunk["index"] : 0;
        const block = chunk["content_block"] as Record<string, unknown> | undefined;
        if (block?.["type"] === "tool_use") {
          toolBuilders.set(index, {
            id: typeof block["id"] === "string" ? block["id"] : `call-${randomUUID()}`,
            name: typeof block["name"] === "string" ? block["name"] : "",
            argsRaw: "",
          });
        }
      } else if (type === "content_block_delta") {
        const index = typeof chunk["index"] === "number" ? chunk["index"] : 0;
        const delta = chunk["delta"] as Record<string, unknown> | undefined;
        if (delta?.["type"] === "text_delta" && typeof delta["text"] === "string") {
          text += delta["text"];
          request.onTextDelta(delta["text"]);
        } else if (delta?.["type"] === "thinking_delta" && typeof delta["thinking"] === "string") {
          reasoning += delta["thinking"];
          request.onReasoningDelta(delta["thinking"]);
        } else if (delta?.["type"] === "input_json_delta" && typeof delta["partial_json"] === "string") {
          const builder = toolBuilders.get(index);
          if (builder) {
            builder.argsRaw += delta["partial_json"];
          }
        }
      }
    });

    const toolCalls: NativeToolCall[] = Array.from(toolBuilders.entries())
      .sort(([left], [right]) => left - right)
      .map(([, builder]) => ({
        id: builder.id,
        name: builder.name,
        arguments: safeJsonParseObject(builder.argsRaw),
      }))
      .filter((call) => call.name.length > 0);

    return { text, reasoning, toolCalls, usage };
  }
}

export function spillOversizedBashOutput(
  output: string,
  threadId: string,
  callId: string,
  spillRootDirectory?: string,
): { text: string; spilledPath: string | null } {
  const byteLength = Buffer.byteLength(output, "utf8");
  if (byteLength <= BASH_SPILL_THRESHOLD_BYTES) {
    return { text: output, spilledPath: null };
  }
  const safeThreadId = threadId.replace(/[^a-zA-Z0-9_-]/g, "_") || "default";
  const safeCallId = callId.replace(/[^a-zA-Z0-9_-]/g, "_") || randomUUID();
  const baseDir = spillRootDirectory ?? join(homedir(), ".batten", "tmp", "tool-out");
  const targetDir = join(baseDir, safeThreadId);
  const spilledPath = join(targetDir, `${safeCallId}.log`);
  try {
    mkdirSync(targetDir, { recursive: true });
    writeFileSync(spilledPath, output, "utf8");
  } catch {
    const head = output.slice(0, BASH_SPILL_HEAD_BYTES);
    const tail = output.slice(-BASH_SPILL_TAIL_BYTES);
    return {
      text: `${head}\n... [truncated ${byteLength - BASH_SPILL_HEAD_BYTES - BASH_SPILL_TAIL_BYTES} bytes] ...\n${tail}`,
      spilledPath: null,
    };
  }
  const rawBuffer = Buffer.from(output, "utf8");
  const head = rawBuffer.subarray(0, BASH_SPILL_HEAD_BYTES).toString("utf8");
  const tail = rawBuffer.subarray(Math.max(BASH_SPILL_HEAD_BYTES, rawBuffer.byteLength - BASH_SPILL_TAIL_BYTES)).toString("utf8");
  const omitted = Math.max(0, rawBuffer.byteLength - BASH_SPILL_HEAD_BYTES - BASH_SPILL_TAIL_BYTES);
  return {
    text: `${head}\n... [truncated ${omitted} bytes; full log saved to ${spilledPath}] ...\n${tail}`,
    spilledPath,
  };
}

function resolvePostEditDiagnosticCommand(
  workingDirectory: string,
  filePath: string,
): string[] | null {
  const extension = extname(filePath).toLowerCase();
  const relativePath = relative(workingDirectory, filePath).replace(/\\/g, "/");
  if (!relativePath || relativePath.startsWith("..")) {
    return null;
  }
  if (extension === ".py") {
    if (Bun.which("ruff")) {
      return ["ruff", "check", "--output-format=concise", relativePath];
    }
    const pythonBin = Bun.which("python3") ?? Bun.which("python");
    if (pythonBin) {
      return [pythonBin, "-m", "py_compile", relativePath];
    }
    return null;
  }
  if (extension === ".ts" || extension === ".tsx" || extension === ".js" || extension === ".jsx") {
    const localBiome = join(workingDirectory, "node_modules", ".bin", process.platform === "win32" ? "biome.cmd" : "biome");
    if (existsSync(localBiome)) {
      return [localBiome, "check", "--reporter=compact", relativePath];
    }
    const localEslint = join(workingDirectory, "node_modules", ".bin", process.platform === "win32" ? "eslint.cmd" : "eslint");
    if (existsSync(localEslint) && (
      existsSync(join(workingDirectory, "eslint.config.js")) ||
      existsSync(join(workingDirectory, "eslint.config.mjs")) ||
      existsSync(join(workingDirectory, ".eslintrc.json")) ||
      existsSync(join(workingDirectory, ".eslintrc.js"))
    )) {
      return [localEslint, "--format", "unix", relativePath];
    }
    return null;
  }
  if (extension === ".json") {
    return null;
  }
  if (extension === ".rs" && existsSync(join(workingDirectory, "Cargo.toml")) && Bun.which("cargo")) {
    return ["cargo", "check", "--quiet", "--message-format=short"];
  }
  return null;
}

export async function runFastPostEditDiagnostics(
  workingDirectory: string,
  filePath: string,
  env?: Record<string, string>,
  timeoutMs = POST_EDIT_DIAGNOSTIC_TIMEOUT_MS,
): Promise<string | null> {
  const argv = resolvePostEditDiagnosticCommand(workingDirectory, filePath);
  if (!argv) {
    return null;
  }
  let subprocess: Bun.Subprocess<"ignore", "pipe", "pipe">;
  try {
    subprocess = Bun.spawn(argv, {
      cwd: workingDirectory,
      env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch {
    return null;
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      subprocess.kill();
    } catch {
      // Ignore already exited diagnostic process.
    }
  }, timeoutMs);
  try {
    const [exitCode, stdoutBytes, stderrBytes] = await Promise.all([
      subprocess.exited,
      new Response(subprocess.stdout).arrayBuffer(),
      new Response(subprocess.stderr).arrayBuffer(),
    ]);
    if (timedOut || exitCode === 0) {
      return null;
    }
    const combined = [decoder.decode(stdoutBytes), decoder.decode(stderrBytes)]
      .filter((chunk) => chunk.trim().length > 0)
      .join("\n")
      .trim();
    if (!combined) {
      return null;
    }
    const lines = combined
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    const capped = lines.slice(0, POST_EDIT_DIAGNOSTIC_MAX_LINES);
    const moreCount = lines.length - capped.length;
    const suffix = moreCount > 0 ? `\n... (${moreCount} more diagnostic lines)` : "";
    return `${capped.join("\n")}${suffix}`;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export class NativeLlmInstance implements RuntimeInstance {
  readonly profile: RuntimeProfile;
  vendorSessionId: string | null;
  private readonly transport: NativeLlmTransport;
  private readonly approvalEngine: AutoApprovalEngine | null;
  private readonly guardBinaryPath?: string;
  private readonly getGuardBinaryPath?: () => string | undefined;
  private readonly nativeSearch?: NativeLlmDriverOptions["nativeSearch"];
  private readonly lspHub: LspHub | null;
  private readonly memoryStore: FrozenMemoryStore | null;
  private readonly cacheBoundaries: PromptCacheBoundaryRegistry | null;
  private readonly frozenMemoryBlock: string;
  private readonly getSandboxMode?: () => EffectiveSandboxMode;
  private readonly getShellPrefix?: () => string[];
  private readonly getEnv?: () => Record<string, string>;
  private readonly getSecretValues?: () => SecretEntry[];
  private readonly onBeforeFileMutate?: (threadId: string, filePath: string) => void;
  private readonly onBeforeToolHook?: NativeLlmDriverOptions["onBeforeToolHook"];
  private readonly onPostEditHook?: NativeLlmDriverOptions["onPostEditHook"];
  private readonly maxToolSteps: number;
  private readonly mcpToolCatalog: NativeMcpToolCatalogEntry[];
  private readonly hasMcpServers?: (workingDirectory?: string) => boolean;
  private readonly getMcpToolCatalog?: (
    workingDirectory?: string,
  ) => Promise<NativeMcpToolCatalogEntry[]> | NativeMcpToolCatalogEntry[];
  private readonly callMcpTool?: (
    serverName: string,
    toolName: string,
    argumentsPayload: Record<string, unknown>,
    signal: AbortSignal,
    workingDirectory?: string,
  ) => Promise<{
    content: string;
    isError?: boolean;
    uiResourceUri?: string;
    structuredContent?: Record<string, unknown>;
  }>;
  private readonly getWebSearchConfig?: () => { provider: WebSearchProvider; searxngUrl?: string | null };
  private readonly getWebFetchImpl?: () => FetchLike | undefined;
  private readonly renderSpaHtml?: (url: string) => Promise<string | null>;
  private readonly askUser?: (request: AskUserRequest, signal: AbortSignal) => Promise<string>;
  private readonly updateTasks?: (request: {
    threadId: string;
    tasks: Array<{ title: string; status: ThreadTaskStatus; note?: string | null }>;
  }) => Promise<ThreadTask[]>;
  private readonly startBackgroundCommand?: NativeLlmDriverOptions["startBackgroundCommand"];
  private readonly manageTask?: NativeLlmDriverOptions["manageTask"];
  private readonly scheduleAction?: NativeLlmDriverOptions["scheduleAction"];
  private readonly listSessions?: NativeLlmDriverOptions["listSessions"];
  private readonly searchSessions?: NativeLlmDriverOptions["searchSessions"];
  private readonly manageSkill?: NativeLlmDriverOptions["manageSkill"];
  private readonly readSession?: NativeLlmDriverOptions["readSession"];
  private readonly messageSession?: NativeLlmDriverOptions["messageSession"];
  private readonly operateSession?: NativeLlmDriverOptions["operateSession"];
  private readonly getSessionApprovalContext?: NativeLlmDriverOptions["getSessionApprovalContext"];
  private readonly enablePostEditDiagnostics: boolean;
  private readonly spillDirectory?: string;
  private readonly fetchImpl?: FetchLike;
  private readonly maskKeepRecent: number;
  private readonly messages: NativeMessage[] = [];
  private readonly backgroundJobs = new Map<string, BackgroundBashJob>();
  private readonly pendingApprovals = new Map<
    string,
    {
      resolve: (decision: ApprovalDecision) => void;
      taskKey: string;
      alwaysAllowKeys: string[];
      threadId: string;
      branchId: string;
    }
  >();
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
    this.vendorSessionId = existingSessionId ?? `native-${randomUUID()}`;
    this.transport = options.transport ?? new HttpSseNativeLlmTransport(options.fetchImpl);
    this.approvalEngine = options.approvalEngine ?? null;
    this.guardBinaryPath = options.guardBinaryPath;
    this.getGuardBinaryPath = options.getGuardBinaryPath;
    this.nativeSearch = options.nativeSearch;
    this.lspHub = options.lspHub ?? null;
    this.memoryStore = options.memoryStore ?? null;
    this.cacheBoundaries = options.cacheBoundaries ?? null;
    this.frozenMemoryBlock = this.memoryStore
      ? this.memoryStore.captureFrozenSnapshot().promptBlock
      : "";
    this.getSandboxMode = options.getSandboxMode;
    this.getShellPrefix = options.getShellPrefix;
    this.getEnv = options.getEnv;
    this.getSecretValues = options.getSecretValues;
    this.onBeforeFileMutate = options.onBeforeFileMutate;
    this.onBeforeToolHook = options.onBeforeToolHook;
    this.onPostEditHook = options.onPostEditHook;
    this.maxToolSteps =
      options.maxToolSteps === undefined
        ? DEFAULT_MAX_TOOL_STEPS
        : options.maxToolSteps <= 0
          ? Number.POSITIVE_INFINITY
          : Math.max(1, options.maxToolSteps);
    this.mcpToolCatalog = options.mcpToolCatalog ?? [];
    this.hasMcpServers = options.hasMcpServers;
    this.getMcpToolCatalog = options.getMcpToolCatalog;
    this.callMcpTool = options.callMcpTool;
    this.getWebSearchConfig = options.getWebSearchConfig;
    this.getWebFetchImpl = options.getWebFetchImpl;
    this.renderSpaHtml = options.renderSpaHtml;
    this.askUser = options.askUser;
    this.updateTasks = options.updateTasks;
    this.startBackgroundCommand = options.startBackgroundCommand;
    this.manageTask = options.manageTask;
    this.scheduleAction = options.scheduleAction;
    this.listSessions = options.listSessions;
    this.searchSessions = options.searchSessions;
    this.manageSkill = options.manageSkill;
    this.readSession = options.readSession;
    this.messageSession = options.messageSession;
    this.operateSession = options.operateSession;
    this.getSessionApprovalContext = options.getSessionApprovalContext;
    this.enablePostEditDiagnostics = options.enablePostEditDiagnostics ?? true;
    this.spillDirectory = options.spillDirectory;
    this.fetchImpl = options.fetchImpl;
    this.maskKeepRecent = Math.max(1, options.maskKeepRecent ?? DEFAULT_MASK_KEEP_RECENT);
  }

  private async resolveMcpToolCatalog(workingDirectory?: string): Promise<NativeMcpToolCatalogEntry[]> {
    if (this.getMcpToolCatalog) {
      const dynamicCatalog = await this.getMcpToolCatalog(workingDirectory);
      if (this.mcpToolCatalog.length === 0) {
        return dynamicCatalog;
      }
      return [...this.mcpToolCatalog, ...dynamicCatalog];
    }
    return this.mcpToolCatalog;
  }

  private async requestUserApproval(
    input: StartTurnInput,
    toolName: string,
    command: string | undefined,
    targetPaths: string[],
    reason: string,
    rule: string | null,
    onEvent: (event: ThreadEvent) => void,
    signal?: AbortSignal,
  ): Promise<ApprovalDecision> {
    const approvalId = `apr-${randomUUID()}`;
    const request: ApprovalRequest = {
      approvalId,
      threadId: input.threadId,
      branchId: input.branchId,
      toolName,
      command,
      targetPaths,
      risk: "one_way",
      reason,
      requestedAt: new Date().toISOString(),
    };
    const approvalInput = {
      threadId: input.threadId,
      branchId: input.branchId,
      toolName,
      command,
      targetPaths,
      workingDirectory: input.workingDirectory,
    };
    const taskKey = buildAllowTaskKey(approvalInput, rule);
    const alwaysAllowKeys = buildAlwaysAllowKeys(approvalInput, rule);

    if (signal?.aborted) {
      return {
        approvalId,
        action: "deny_stop",
        decidedBy: "guard",
        decidedAt: new Date().toISOString(),
        note: "Turn cancelled",
      };
    }

    let handleAbort: (() => void) | null = null;
    const decisionPromise = new Promise<ApprovalDecision>((resolveDecision) => {
      this.pendingApprovals.set(approvalId, {
        resolve: resolveDecision,
        taskKey,
        alwaysAllowKeys,
        threadId: input.threadId,
        branchId: input.branchId,
      });
      if (signal) {
        handleAbort = () => {
          const waiter = this.pendingApprovals.get(approvalId);
          if (!waiter) {
            return;
          }
          this.pendingApprovals.delete(approvalId);
          waiter.resolve({
            approvalId,
            action: "deny_stop",
            decidedBy: "guard",
            decidedAt: new Date().toISOString(),
            note: "Turn cancelled",
          });
        };
        signal.addEventListener("abort", handleAbort, { once: true });
      }
    });

    onEvent({
      type: "approval_requested",
      threadId: input.threadId,
      branchId: input.branchId,
      request,
      timestamp: new Date().toISOString(),
    });

    let decision: ApprovalDecision;
    try {
      decision = await decisionPromise;
    } finally {
      if (signal && handleAbort) {
        signal.removeEventListener("abort", handleAbort);
      }
    }
    onEvent({
      type: "approval_resolved",
      threadId: input.threadId,
      branchId: input.branchId,
      decision,
      timestamp: new Date().toISOString(),
    });
    return decision;
  }

  private scrubOutputText(text: string): string {
    if (!text) {
      return text;
    }
    return scrubSecrets(text, {
      exactSecrets: this.getSecretValues?.() ?? [],
    }).text;
  }

  private async runCoreTool(
    call: NativeToolCall,
    input: StartTurnInput,
    turnId: string,
    signal: AbortSignal,
    onEvent: (event: ThreadEvent) => void,
    currentStep = 0,
  ): Promise<{
    content: string;
    status: "ok" | "error" | "blocked";
    exitCode?: number;
    summary: string;
    sources?: Array<{ title: string; url: string }>;
    suggestedCapabilities?: string[];
    widget?: ChatWidgetPayload;
  }> {
    const executionMode: ExecutionMode = input.mode ?? "auto";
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
    const mcpToolName =
      call.name === "mcp_call" && typeof call.arguments["tool"] === "string"
        ? call.arguments["tool"].trim()
        : undefined;
    const targetPaths = resolvedPath ? [resolvedPath] : [];

    if (this.approvalEngine) {
      const targetThreadId =
        (call.name === "message_session" || call.name === "operate_session") &&
        typeof call.arguments["threadId"] === "string"
          ? call.arguments["threadId"].trim()
          : undefined;
      const crossAction =
        call.name === "operate_session" && typeof call.arguments["action"] === "string"
          ? call.arguments["action"].trim()
          : undefined;
      const resolvedSessionContext =
        targetThreadId && this.getSessionApprovalContext
          ? this.getSessionApprovalContext(input.threadId, targetThreadId)
          : undefined;
      const crossSessionContext =
        call.name === "message_session" || call.name === "operate_session"
          ? {
              action: crossAction,
              targetThreadId,
              targetWorkingDirectory: resolvedSessionContext?.targetWorkingDirectory,
              mentionedThreadIds: resolvedSessionContext?.mentionedThreadIds,
            }
          : undefined;
      const activeSandboxMode = this.getSandboxMode?.() ?? "off";
      const evaluated = await this.approvalEngine.evaluate({
        threadId: input.threadId,
        branchId: input.branchId,
        toolName: call.name,
        mcpToolName,
        command: commandText,
        targetPaths,
        workingDirectory: input.workingDirectory,
        mode: executionMode,
        sandboxMode: activeSandboxMode,
        additionalDirectories: input.additionalDirectories,
        ...(crossSessionContext ? { crossSessionContext } : {}),
      });

      if (evaluated.outcome === "deny_and_continue") {
        return {
          status: "blocked",
          content: `Blocked by policy (${evaluated.rule ?? "guard"}): ${evaluated.reason}`,
          summary: evaluated.reason,
        };
      }

      if (evaluated.outcome === "ask_user") {
        const decision = await this.requestUserApproval(
          input,
          call.name,
          commandText,
          targetPaths,
          evaluated.reason,
          evaluated.rule,
          onEvent,
          signal,
        );
        if (decision.action === "deny_stop") {
          throw new Error(`Approval denied by user: ${evaluated.reason}`);
        }
        if (decision.action === "deny_and_continue") {
          return {
            status: "blocked",
            content: `Denied by user: ${decision.note ?? evaluated.reason}`,
            summary: decision.note ?? evaluated.reason,
          };
        }
      }
    }

    if (this.onBeforeToolHook) {
      const hookCheck = await this.onBeforeToolHook(
        input.workingDirectory,
        call.name,
        call.arguments,
      );
      if (!hookCheck.allowed) {
        return {
          status: "blocked",
          content: hookCheck.denyMessage ?? `Blocked by pre_tool hook for '${call.name}'.`,
          summary: `hook denied ${call.name}`,
        };
      }
    }

    if (call.name === "ask_user") {
      const parsedAsk = AskUserInputSchema.safeParse(call.arguments);
      if (!parsedAsk.success) {
        const issueMessage = parsedAsk.error.issues
          .map((issue) =>
            issue.path.length > 0 ? `${issue.path.join(".")}: ${issue.message}` : issue.message,
          )
          .join("; ");
        return {
          status: "error",
          content: `Invalid ask_user arguments: ${issueMessage}`,
          summary: "invalid_args",
        };
      }
      const rawItems =
        "question" in parsedAsk.data ? [parsedAsk.data] : parsedAsk.data.questions;
      const questions: AskUserQuestionItem[] = rawItems.map((item, index) => ({
        id: item.id ?? `q-${index + 1}`,
        question: item.question.trim(),
        options: item.options
          .map((entry) => entry.trim())
          .filter((entry) => entry.length > 0)
          .slice(0, 6),
        allowFreeText: true,
        multiSelect: Boolean(item.multiSelect),
      }));
      const firstQuestion = questions[0]!;
      if (!this.askUser) {
        return {
          status: "ok",
          content: "Interactive ask_user is unavailable in this runtime; proceed with your best reasonable assumption and state it clearly.",
          summary: "ask_user_unavailable",
        };
      }
      const questionId = `q-${randomUUID()}`;
      try {
        const answer = await this.askUser(
          {
            questionId,
            threadId: input.threadId,
            branchId: input.branchId,
            question: firstQuestion.question,
            options: firstQuestion.options,
            allowFreeText: true,
            multiSelect: firstQuestion.multiSelect,
            questions,
          },
          signal,
        );
        return {
          status: "ok",
          content: answer.trim() || "(user skipped question)",
          summary: "user answered",
        };
      } catch (askError) {
        return {
          status: "error",
          content: askError instanceof Error ? askError.message : String(askError),
          summary: "ask_user_failed",
        };
      }
    }

    if (call.name === "read_widget_guide") {
      const chosenModel = resolveTurnModel(this.profile, input.model);
      if (!isFrontierWidgetCapable(this.profile, chosenModel)) {
        return {
          status: "error",
          content: "Tier 3 widgets require a frontier model; use show_native_widget.",
          summary: "tier3_requires_frontier",
        };
      }
      const topic =
        typeof call.arguments["topic"] === "string" && call.arguments["topic"].trim().length > 0
          ? call.arguments["topic"].trim()
          : "all";
      this.widgetGuideReadAtStep = currentStep;
      return {
        status: "ok",
        content: getWidgetGuide(topic),
        summary: `read_widget_guide ${topic}`,
      };
    }

    if (call.name === "show_native_widget") {
      const parsedNative = ShowNativeWidgetInputSchema.safeParse(call.arguments);
      if (!parsedNative.success) {
        const issueMessage = parsedNative.error.issues
          .map((issue) =>
            issue.path.length > 0 ? `${issue.path.join(".")}: ${issue.message}` : issue.message,
          )
          .join("; ");
        return {
          status: "error",
          content: `Invalid show_native_widget arguments: ${issueMessage}`,
          summary: "invalid_args",
        };
      }
      const primitive = Tier1PrimitiveSchema.parse(parsedNative.data);
      const widgetId = `widget-${randomUUID()}`;
      const title = primitive.title ?? defaultTitleForTier1Primitive(primitive);
      const widget: ChatWidgetPayload = {
        widgetId,
        tier: 1,
        title,
        ...(parsedNative.data.summary ? { summary: parsedNative.data.summary } : {}),
        ...(parsedNative.data.icon ? { icon: parsedNative.data.icon } : {}),
        primitive,
        ...(parsedNative.data.actions ? { actions: parsedNative.data.actions } : {}),
        ...(parsedNative.data.hasTabsOrFilters !== undefined
          ? { hasTabsOrFilters: parsedNative.data.hasTabsOrFilters }
          : {}),
      };
      return {
        status: "ok",
        content: JSON.stringify({ widgetId, tier: 1, kind: primitive.kind, title }),
        summary: `show_native_widget ${primitive.kind}`,
        widget,
      };
    }

    if (call.name === "show_widget") {
      const chosenModel = resolveTurnModel(this.profile, input.model);
      if (!isFrontierWidgetCapable(this.profile, chosenModel)) {
        return {
          status: "error",
          content: "Tier 3 widgets require a frontier model; use show_native_widget.",
          summary: "tier3_requires_frontier",
        };
      }
      const parsedWidget = ShowWidgetInputSchema.safeParse(call.arguments);
      if (!parsedWidget.success) {
        const issueMessage = parsedWidget.error.issues
          .map((issue) =>
            issue.path.length > 0 ? `${issue.path.join(".")}: ${issue.message}` : issue.message,
          )
          .join("; ");
        return {
          status: "error",
          content: `Invalid show_widget arguments: ${issueMessage}`,
          summary: "invalid_args",
        };
      }
      if (
        (parsedWidget.data.kind === "html" || parsedWidget.data.kind === "svg") &&
        (this.widgetGuideReadAtStep === null || currentStep <= this.widgetGuideReadAtStep)
      ) {
        return {
          status: "error",
          content:
            "Call read_widget_guide in an earlier step before calling show_widget so theme tokens, CSP, and layout budget rules are loaded.",
          summary: "widget_guide_required",
        };
      }
      const widgetId = `widget-${randomUUID()}`;
      const widget: ChatWidgetPayload = {
        widgetId,
        tier: 3,
        title: parsedWidget.data.title,
        kind: parsedWidget.data.kind,
        ...(parsedWidget.data.summary ? { summary: parsedWidget.data.summary } : {}),
        ...(parsedWidget.data.icon ? { icon: parsedWidget.data.icon } : {}),
        ...(parsedWidget.data.html ? { html: parsedWidget.data.html } : {}),
        ...(parsedWidget.data.resourceUri ? { resourceUri: parsedWidget.data.resourceUri } : {}),
        ...(parsedWidget.data.serverName ? { serverName: parsedWidget.data.serverName } : {}),
        ...(parsedWidget.data.initialData ? { initialData: parsedWidget.data.initialData } : {}),
        ...(parsedWidget.data.allowedConnectOrigins
          ? { allowedConnectOrigins: parsedWidget.data.allowedConnectOrigins }
          : {}),
        ...(parsedWidget.data.widthHint ? { widthHint: parsedWidget.data.widthHint } : {}),
        ...(parsedWidget.data.hasTabsOrFilters !== undefined
          ? { hasTabsOrFilters: parsedWidget.data.hasTabsOrFilters }
          : {}),
        ...(parsedWidget.data.actions ? { actions: parsedWidget.data.actions } : {}),
      };
      return {
        status: "ok",
        content: JSON.stringify({
          widgetId,
          tier: 3,
          kind: parsedWidget.data.kind,
          title: parsedWidget.data.title,
        }),
        summary: `show_widget ${parsedWidget.data.kind}`,
        widget,
      };
    }

    if (call.name === "update_tasks") {
      const parsedTasks = UpdateTasksInputSchema.safeParse(call.arguments);
      if (!parsedTasks.success) {
        const issueMessage = parsedTasks.error.issues
          .map((issue) =>
            issue.path.length > 0 ? `${issue.path.join(".")}: ${issue.message}` : issue.message,
          )
          .join("; ");
        return {
          status: "error",
          content: `Invalid update_tasks arguments: ${issueMessage}`,
          summary: "invalid_args",
        };
      }
      const taskItems = parsedTasks.data.tasks;
      if (this.updateTasks) {
        const persisted = await this.updateTasks({
          threadId: input.threadId,
          tasks: taskItems,
        });
        const passedCount = persisted.filter((item) => item.status === "passed").length;
        const inProgressCount = persisted.filter((item) => item.status === "in_progress").length;
        const pendingCount = persisted.filter((item) => item.status === "pending").length;
        return {
          status: "ok",
          content: `Updated ${persisted.length} tasks (${passedCount} passed, ${inProgressCount} in progress, ${pendingCount} pending).`,
          summary: `updated ${persisted.length} tasks`,
        };
      }
      return {
        status: "ok",
        content: `Task checklist updated locally (${taskItems.length} items).`,
        summary: `updated ${taskItems.length} tasks`,
      };
    }

    if (call.name === "manage_task") {
      const action = String(call.arguments["action"] ?? "list");
      if (!["list", "status", "send_input", "kill"].includes(action)) {
        return { status: "error", content: `Invalid manage_task action: ${action}`, summary: "invalid_args" };
      }
      if (!this.manageTask) {
        return { status: "ok", content: "No daemon background task manager attached.", summary: "manage_task" };
      }
      const message = await this.manageTask({
        threadId: input.threadId,
        action: action as "list" | "status" | "send_input" | "kill",
        taskId: typeof call.arguments["taskId"] === "string" ? call.arguments["taskId"] : undefined,
        input: typeof call.arguments["input"] === "string" ? call.arguments["input"] : undefined,
      });
      return { status: "ok", content: message, summary: `manage_task ${action}` };
    }

    if (call.name === "schedule") {
      const prompt = typeof call.arguments["prompt"] === "string" ? call.arguments["prompt"].trim() : "";
      if (!prompt) {
        return { status: "error", content: "Missing schedule prompt.", summary: "invalid_args" };
      }
      if (!this.scheduleAction) {
        return { status: "error", content: "Scheduler is not available in this runtime.", summary: "unavailable" };
      }
      try {
        const message = await this.scheduleAction({
          threadId: input.threadId,
          branchId: input.branchId,
          durationSeconds:
            typeof call.arguments["durationSeconds"] === "number"
              ? call.arguments["durationSeconds"]
              : undefined,
          cronExpression:
            typeof call.arguments["cronExpression"] === "string"
              ? call.arguments["cronExpression"]
              : undefined,
          prompt,
          timerCondition:
            typeof call.arguments["timerCondition"] === "string"
              ? call.arguments["timerCondition"]
              : undefined,
          exactTiming: Boolean(call.arguments["exactTiming"]),
          isDaemon: Boolean(call.arguments["isDaemon"]),
          maxIterations:
            typeof call.arguments["maxIterations"] === "number"
              ? Math.trunc(call.arguments["maxIterations"])
              : undefined,
          executionMode:
            call.arguments["executionMode"] === "isolated" ? "isolated" : "in_thread",
          model:
            typeof call.arguments["model"] === "string" && call.arguments["model"].trim().length > 0
              ? call.arguments["model"].trim()
              : undefined,
          expiresInHours:
            typeof call.arguments["expiresInHours"] === "number" &&
            call.arguments["expiresInHours"] > 0
              ? call.arguments["expiresInHours"]
              : undefined,
        });
        return { status: "ok", content: message, summary: "scheduled" };
      } catch (scheduleError) {
        return {
          status: "error",
          content: scheduleError instanceof Error ? scheduleError.message : String(scheduleError),
          summary: "schedule_error",
        };
      }
    }

    if (call.name === "bash_output") {
      const jobId = typeof call.arguments["jobId"] === "string" ? call.arguments["jobId"].trim() : "";
      const job = this.backgroundJobs.get(jobId);
      if (!job) {
        return {
          status: "error",
          content: `No background job found for jobId '${jobId}'.`,
          summary: "job_not_found",
        };
      }
      const offset =
        typeof call.arguments["offset"] === "number" && call.arguments["offset"] >= 0
          ? Math.trunc(call.arguments["offset"])
          : 0;
      const limit =
        typeof call.arguments["limit"] === "number" && call.arguments["limit"] > 0
          ? Math.min(24_000, Math.trunc(call.arguments["limit"]))
          : 8_000;
      const combined = [job.stdout, job.stderr].filter(Boolean).join("\n");
      const slice = combined.slice(offset, offset + limit);
      const statusLabel = job.done ? `done (exit ${job.exitCode ?? "unknown"})` : "running";
      return {
        status: "ok",
        content: `[job ${jobId}] status=${statusLabel} elapsedMs=${Date.now() - job.startedAtMs} totalChars=${combined.length}\n${slice || "(no output yet)"}`,
        summary: `bash_output ${jobId} ${statusLabel}`,
      };
    }

    if (call.name === "bash_kill") {
      const jobId = typeof call.arguments["jobId"] === "string" ? call.arguments["jobId"].trim() : "";
      const job = this.backgroundJobs.get(jobId);
      if (!job) {
        return {
          status: "error",
          content: `No background job found for jobId '${jobId}'.`,
          summary: "job_not_found",
        };
      }
      try {
        job.subprocess.kill();
      } catch {
        // Ignore already exited background job.
      }
      job.done = true;
      this.backgroundJobs.delete(jobId);
      return {
        status: "ok",
        content: `Killed background job '${jobId}' (${job.command.slice(0, 80)}).`,
        summary: `bash_kill ${jobId}`,
      };
    }

    if (call.name === "glob") {
      const pattern = typeof call.arguments["pattern"] === "string" ? call.arguments["pattern"].trim() : "";
      if (!pattern) {
        return { status: "error", content: "Missing glob pattern", summary: "invalid_args" };
      }
      const cwdArg = typeof call.arguments["cwd"] === "string" ? call.arguments["cwd"].trim() : "";
      const searchRoot = cwdArg ? resolve(input.workingDirectory, cwdArg) : input.workingDirectory;
      if (!existsSync(searchRoot)) {
        return { status: "error", content: `Directory not found: ${cwdArg || "."}`, summary: "dir_not_found" };
      }
      const limit =
        typeof call.arguments["limit"] === "number" && call.arguments["limit"] > 0
          ? Math.min(MAX_READ_LINES, Math.trunc(call.arguments["limit"]))
          : 200;
      if (this.nativeSearch && !cwdArg) {
        try {
          const persistent = await this.nativeSearch.glob({
            root: input.workingDirectory,
            pattern,
            limit,
          });
          if (persistent.available) {
            const body =
              persistent.files.length > 0
                ? capLinesAndBytes(persistent.files.join("\n"))
                : "(no matches)";
            return {
              status: "ok",
              content: body,
              summary: `glob ${pattern} (${persistent.files.length})`,
            };
          }
        } catch {
          // Fall back to one-shot native or TS glob walk.
        }
      }
      const activeGuardPath = this.getGuardBinaryPath ? this.getGuardBinaryPath() : this.guardBinaryPath;
      if (activeGuardPath && existsSync(activeGuardPath) && !cwdArg) {
        try {
          const nativeOutput = Bun.spawnSync([
            activeGuardPath,
            "glob",
            "--root",
            input.workingDirectory,
            "--pattern",
            pattern,
            "--limit",
            String(limit),
          ]);
          if (nativeOutput.exitCode === 0) {
            const parsed = JSON.parse(decoder.decode(nativeOutput.stdout)) as {
              files?: string[];
            };
            const nativeFiles = Array.isArray(parsed.files) ? parsed.files : [];
            const body =
              nativeFiles.length > 0 ? capLinesAndBytes(nativeFiles.join("\n")) : "(no matches)";
            return { status: "ok", content: body, summary: `glob ${pattern} (${nativeFiles.length})` };
          }
        } catch {
          // Fall back cleanly to TypeScript glob walk.
        }
      }
      const matcher = globToRegExp(pattern);
      const candidates: string[] = [];
      walkWorkspaceFiles(input.workingDirectory, searchRoot, candidates, 10_000);
      const matched = candidates.filter((filePath) => matcher.test(filePath)).slice(0, limit);
      const body = matched.length > 0 ? capLinesAndBytes(matched.join("\n")) : "(no matches)";
      return { status: "ok", content: body, summary: `glob ${pattern} (${matched.length})` };
    }

    if (call.name === "grep") {
      const pattern = typeof call.arguments["pattern"] === "string" ? call.arguments["pattern"] : "";
      if (!pattern) {
        return { status: "error", content: "Missing grep pattern", summary: "invalid_args" };
      }
      const pathArg = typeof call.arguments["path"] === "string" ? call.arguments["path"].trim() : "";
      const targetRoot = pathArg ? resolve(input.workingDirectory, pathArg) : input.workingDirectory;
      if (!existsSync(targetRoot)) {
        return { status: "error", content: `Path not found: ${pathArg || "."}`, summary: "path_not_found" };
      }
      const caseSensitive = Boolean(call.arguments["caseSensitive"]);
      const limit =
        typeof call.arguments["limit"] === "number" && call.arguments["limit"] > 0
          ? Math.min(MAX_READ_LINES, Math.trunc(call.arguments["limit"]))
          : 200;
      if (this.nativeSearch) {
        try {
          const persistent = await this.nativeSearch.grep({
            root: input.workingDirectory,
            path: pathArg || undefined,
            pattern,
            caseSensitive,
            limit,
          });
          if (persistent.available) {
            const body =
              persistent.matches.length > 0
                ? capLinesAndBytes(persistent.matches.join("\n"))
                : "(no matches)";
            return {
              status: "ok",
              content: body,
              summary: `grep ${pattern} (${persistent.matches.length})`,
            };
          }
        } catch {
          // Fall back to one-shot native or TS grep scan.
        }
      }
      const activeGuardPath = this.getGuardBinaryPath ? this.getGuardBinaryPath() : this.guardBinaryPath;
      if (activeGuardPath && existsSync(activeGuardPath)) {
        try {
          const grepArgs = [
            activeGuardPath,
            "grep",
            "--root",
            input.workingDirectory,
            "--pattern",
            pattern,
            "--limit",
            String(limit),
          ];
          if (pathArg) {
            grepArgs.push("--path", pathArg);
          }
          if (caseSensitive) {
            grepArgs.push("--case-sensitive");
          }
          const nativeOutput = Bun.spawnSync(grepArgs);
          if (nativeOutput.exitCode === 0) {
            const parsed = JSON.parse(decoder.decode(nativeOutput.stdout)) as {
              matches?: string[];
            };
            const nativeMatches = Array.isArray(parsed.matches) ? parsed.matches : [];
            const body =
              nativeMatches.length > 0
                ? capLinesAndBytes(nativeMatches.join("\n"))
                : "(no matches)";
            return { status: "ok", content: body, summary: `grep ${pattern} (${nativeMatches.length})` };
          }
        } catch {
          // Fall back cleanly to TypeScript grep scan.
        }
      }
      let regex: RegExp;
      try {
        regex = new RegExp(pattern, caseSensitive ? "" : "i");
      } catch {
        const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        regex = new RegExp(escaped, caseSensitive ? "" : "i");
      }
      const fileList: string[] = [];
      if (statSync(targetRoot).isFile()) {
        fileList.push(relative(input.workingDirectory, targetRoot).replace(/\\/g, "/"));
      } else {
        walkWorkspaceFiles(input.workingDirectory, targetRoot, fileList, 5_000);
      }
      const hits: string[] = [];
      for (const relPath of fileList) {
        if (hits.length >= limit) {
          break;
        }
        const fullPath = resolve(input.workingDirectory, relPath);
        let text: string;
        try {
          if (statSync(fullPath).size > 2 * 1024 * 1024) {
            continue;
          }
          text = readFileSync(fullPath, "utf8");
        } catch {
          continue;
        }
        if (text.includes("\u0000")) {
          continue;
        }
        const lines = text.split(/\r?\n/);
        for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
          const line = lines[lineIndex]!;
          if (regex.test(line)) {
            hits.push(`${relPath}:${lineIndex + 1}:${line.slice(0, 240)}`);
            if (hits.length >= limit) {
              break;
            }
          }
        }
      }
      const body = hits.length > 0 ? capLinesAndBytes(hits.join("\n")) : "(no matches)";
      return { status: "ok", content: body, summary: `grep ${pattern} (${hits.length})` };
    }

    if (call.name === "tool_search") {
      const query = typeof call.arguments["query"] === "string" ? call.arguments["query"].trim().toLowerCase() : "";
      if (!query) {
        return { status: "error", content: "Missing search query", summary: "invalid_args" };
      }
      const catalog = await this.resolveMcpToolCatalog(input.workingDirectory);
      const matches = catalog
        .filter(
          (entry) =>
            entry.toolName.toLowerCase().includes(query) ||
            entry.serverName.toLowerCase().includes(query) ||
            entry.description.toLowerCase().includes(query),
        )
        .slice(0, 20);
      return {
        status: "ok",
        content: matches.length > 0 ? JSON.stringify(matches, null, 2) : "(no matching MCP tools)",
        summary: `tool_search ${query} (${matches.length})`,
      };
    }

    if (call.name === "lsp_diagnostics") {
      if (!rawPath || !resolvedPath || !existsSync(resolvedPath)) {
        return {
          status: "error",
          content: `File not found: ${rawPath}`,
          summary: "file_not_found",
        };
      }
      if (this.lspHub) {
        const result = await this.lspHub.getDiagnostics(input.workingDirectory, resolvedPath, {
          waitMs: 1500,
        });
        if (result.available) {
          return {
            status: "ok",
            content:
              result.diagnostics.length > 0
                ? capLinesAndBytes(result.formatted)
                : `No diagnostics from ${result.serverId}.`,
            summary: `lsp_diagnostics ${rawPath} (${result.diagnostics.length})`,
          };
        }
      }
      const fallback = await runFastPostEditDiagnostics(
        input.workingDirectory,
        resolvedPath,
        this.getEnv ? this.getEnv() : undefined,
      );
      return {
        status: "ok",
        content: fallback ?? "No diagnostics (no LSP server installed for this language).",
        summary: `lsp_diagnostics ${rawPath} (fallback)`,
      };
    }

    if (call.name === "lsp_definition") {
      if (!rawPath || !resolvedPath || !existsSync(resolvedPath)) {
        return { status: "error", content: `File not found: ${rawPath}`, summary: "file_not_found" };
      }
      if (!this.lspHub) {
        return { status: "error", content: "LSP hub is not available.", summary: "lsp_unavailable" };
      }
      const line = typeof call.arguments["line"] === "number" ? call.arguments["line"] : 1;
      const character = typeof call.arguments["character"] === "number" ? call.arguments["character"] : 1;
      const result = await this.lspHub.getDefinition(input.workingDirectory, resolvedPath, line, character);
      if (!result.available) {
        return {
          status: "error",
          content: `No language server installed for ${rawPath}.`,
          summary: "lsp_unavailable",
        };
      }
      return {
        status: "ok",
        content: capLinesAndBytes(result.formatted),
        summary: `lsp_definition ${rawPath} (${result.locations.length})`,
      };
    }

    if (call.name === "lsp_references") {
      if (!rawPath || !resolvedPath || !existsSync(resolvedPath)) {
        return { status: "error", content: `File not found: ${rawPath}`, summary: "file_not_found" };
      }
      if (!this.lspHub) {
        return { status: "error", content: "LSP hub is not available.", summary: "lsp_unavailable" };
      }
      const line = typeof call.arguments["line"] === "number" ? call.arguments["line"] : 1;
      const character = typeof call.arguments["character"] === "number" ? call.arguments["character"] : 1;
      const includeDeclaration = call.arguments["includeDeclaration"] !== false;
      const limit =
        typeof call.arguments["limit"] === "number" && call.arguments["limit"] > 0
          ? Math.min(200, Math.trunc(call.arguments["limit"]))
          : 40;
      const result = await this.lspHub.getReferences(
        input.workingDirectory,
        resolvedPath,
        line,
        character,
        includeDeclaration,
        limit,
      );
      if (!result.available) {
        return {
          status: "error",
          content: `No language server installed for ${rawPath}.`,
          summary: "lsp_unavailable",
        };
      }
      return {
        status: "ok",
        content: capLinesAndBytes(result.formatted),
        summary: `lsp_references ${rawPath} (${result.locations.length})`,
      };
    }

    if (call.name === "lsp_symbols") {
      if (!this.lspHub) {
        return { status: "error", content: "LSP hub is not available.", summary: "lsp_unavailable" };
      }
      const filePathArg =
        typeof call.arguments["path"] === "string" ? call.arguments["path"].trim() : "";
      const queryArg =
        typeof call.arguments["query"] === "string" ? call.arguments["query"].trim() : "";
      const limit =
        typeof call.arguments["limit"] === "number" && call.arguments["limit"] > 0
          ? Math.min(200, Math.trunc(call.arguments["limit"]))
          : 60;
      const result = await this.lspHub.getSymbols(input.workingDirectory, {
        filePath: filePathArg || undefined,
        query: queryArg || undefined,
        limit,
      });
      if (!result.available) {
        return {
          status: "error",
          content: "No matching language server installed.",
          summary: "lsp_unavailable",
        };
      }
      return {
        status: "ok",
        content: capLinesAndBytes(result.formatted),
        summary: `lsp_symbols (${result.symbols.length})`,
      };
    }

    if (call.name === "list_sessions") {
      if (!this.listSessions) {
        return {
          status: "error",
          content: "Cross-session listing is not available in this runtime.",
          summary: "list_sessions unavailable",
        };
      }
      const query = typeof call.arguments["query"] === "string" ? call.arguments["query"] : undefined;
      const project = typeof call.arguments["project"] === "string" ? call.arguments["project"] : undefined;
      const limit = typeof call.arguments["limit"] === "number" ? call.arguments["limit"] : undefined;
      const output = await this.listSessions({
        currentThreadId: input.threadId,
        query,
        project,
        limit,
      });
      return {
        status: "ok",
        content: capLinesAndBytes(output),
        summary: query ? `list_sessions ${query}` : "list_sessions",
      };
    }

    if (call.name === "read_session") {
      if (!this.readSession) {
        return {
          status: "error",
          content: "Cross-session reading is not available in this runtime.",
          summary: "read_session unavailable",
        };
      }
      const targetThreadId =
        typeof call.arguments["threadId"] === "string" ? call.arguments["threadId"].trim() : "";
      if (!targetThreadId) {
        return { status: "error", content: "Missing required argument: threadId.", summary: "invalid_args" };
      }
      const includeRaw = call.arguments["include"];
      const include =
        includeRaw === "messages" || includeRaw === "diffs" || includeRaw === "tasks" || includeRaw === "all"
          ? includeRaw
          : undefined;
      const result = await this.readSession({
        currentThreadId: input.threadId,
        threadId: targetThreadId,
        branchId: typeof call.arguments["branchId"] === "string" ? call.arguments["branchId"] : undefined,
        include,
        limit: typeof call.arguments["limit"] === "number" ? call.arguments["limit"] : undefined,
        beforeIndex: typeof call.arguments["beforeIndex"] === "number" ? call.arguments["beforeIndex"] : undefined,
        search: typeof call.arguments["search"] === "string" ? call.arguments["search"] : undefined,
      });
      return {
        status: result.ok ? "ok" : "error",
        content: capLinesAndBytes(result.content),
        summary: `read_session ${result.title ?? targetThreadId}`,
      };
    }

    if (call.name === "message_session") {
      if (!this.messageSession) {
        return {
          status: "error",
          content: "Cross-session messaging is not available in this runtime.",
          summary: "message_session unavailable",
        };
      }
      const targetThreadId =
        typeof call.arguments["threadId"] === "string" ? call.arguments["threadId"].trim() : "";
      const message =
        typeof call.arguments["message"] === "string" ? call.arguments["message"] : "";
      if (!targetThreadId || !message.trim()) {
        return {
          status: "error",
          content: "Missing required arguments: threadId and message.",
          summary: "invalid_args",
        };
      }
      const modeRaw = call.arguments["mode"];
      const mode =
        modeRaw === "send" || modeRaw === "interrupt" || modeRaw === "note" ? modeRaw : undefined;
      const result = await this.messageSession(
        {
          sourceThreadId: input.threadId,
          sourceBranchId: input.branchId,
          targetThreadId,
          message,
          mode,
          waitForReply: Boolean(call.arguments["waitForReply"]),
          notifyOnComplete: Boolean(call.arguments["notifyOnComplete"]),
          timeoutSeconds:
            typeof call.arguments["timeoutSeconds"] === "number"
              ? call.arguments["timeoutSeconds"]
              : undefined,
        },
        signal,
      );
      return {
        status: result.ok ? "ok" : "error",
        content: capLinesAndBytes(result.content),
        summary: `message_session ${result.targetTitle ?? targetThreadId}`,
      };
    }

    if (call.name === "operate_session") {
      if (!this.operateSession) {
        return {
          status: "error",
          content: "Cross-session operations are not available in this runtime.",
          summary: "operate_session unavailable",
        };
      }
      const targetThreadId =
        typeof call.arguments["threadId"] === "string" ? call.arguments["threadId"].trim() : "";
      const actionRaw = call.arguments["action"];
      if (
        !targetThreadId ||
        (actionRaw !== "status" &&
          actionRaw !== "cancel" &&
          actionRaw !== "fork" &&
          actionRaw !== "sync_context" &&
          actionRaw !== "copy_tasks")
      ) {
        return {
          status: "error",
          content: "Missing or invalid arguments: threadId and action.",
          summary: "invalid_args",
        };
      }
      const directionRaw = call.arguments["direction"];
      const direction = directionRaw === "push" || directionRaw === "pull" ? directionRaw : undefined;
      const result = await this.operateSession({
        sourceThreadId: input.threadId,
        sourceBranchId: input.branchId,
        targetThreadId,
        action: actionRaw,
        label: typeof call.arguments["label"] === "string" ? call.arguments["label"] : undefined,
        direction,
      });
      return {
        status: result.ok ? "ok" : "error",
        content: capLinesAndBytes(result.content),
        summary: `operate_session ${actionRaw} ${result.targetTitle ?? targetThreadId}`,
      };
    }

    if (call.name === "memory") {
      if (!this.memoryStore) {
        return { status: "error", content: "Frozen memory store is not enabled.", summary: "memory_unavailable" };
      }
      const target = call.arguments["target"] === "user" ? "user" : "memory";
      const rawAction = String(call.arguments["action"] ?? "");
      if (rawAction !== "add" && rawAction !== "patch" && rawAction !== "remove") {
        return { status: "error", content: `Invalid memory action: ${rawAction}`, summary: "invalid_args" };
      }
      const result = this.memoryStore.applyOperation({
        target,
        action: rawAction,
        text: typeof call.arguments["text"] === "string" ? call.arguments["text"] : undefined,
        oldText: typeof call.arguments["oldText"] === "string" ? call.arguments["oldText"] : undefined,
      });
      return {
        status: result.ok ? "ok" : "error",
        content: result.message,
        summary: result.ok ? `memory ${rawAction} ${target}` : `memory rejected`,
      };
    }

    if (call.name === "session_search") {
      if (!this.searchSessions) {
        return {
          status: "error",
          content: "Session search is not wired for this runtime.",
          summary: "session_search_unavailable",
        };
      }
      const query = typeof call.arguments["query"] === "string" ? call.arguments["query"].trim() : "";
      if (!query) {
        return { status: "error", content: "Missing required argument: query.", summary: "invalid_args" };
      }
      const rawScope = String(call.arguments["scope"] ?? "workspace");
      const scope = rawScope === "thread" || rawScope === "all" ? rawScope : "workspace";
      const rawLimit = typeof call.arguments["limit"] === "number" ? Math.trunc(call.arguments["limit"]) : 8;
      const limit = Math.max(1, Math.min(20, rawLimit));
      const hits = await this.searchSessions({
        query,
        limit,
        threadId: scope === "thread" ? input.threadId : undefined,
        workingDirectory: scope === "all" ? undefined : input.workingDirectory,
      });
      if (hits.length === 0) {
        return {
          status: "ok",
          content: `No matching session turns found for "${query}".`,
          summary: "session_search 0 hits",
        };
      }
      const secretValues = this.getSecretValues?.() ?? [];
      const formatted = hits
        .map(
          (hit, idx) =>
            `[${idx + 1}] (${hit.kind} @ ${hit.createdAt.slice(0, 19)} | thread=${hit.threadId}) ${hit.snippet}`,
        )
        .join("\n");
      const scrubbed = scrubSecrets(formatted, { exactSecrets: secretValues }).text;
      const capped = scrubbed.length > 2_400 ? `${scrubbed.slice(0, 2_400)}\n... [truncated]` : scrubbed;
      return {
        status: "ok",
        content: capped,
        summary: `session_search ${hits.length} hit${hits.length === 1 ? "" : "s"}`,
      };
    }

    if (call.name === "skill_manage") {
      if (!this.manageSkill) {
        return {
          status: "error",
          content: "Skill management is not wired for this runtime.",
          summary: "skill_manage_unavailable",
        };
      }
      const slug = typeof call.arguments["slug"] === "string" ? call.arguments["slug"].trim() : "";
      const rawAction = String(call.arguments["action"] ?? "");
      const rawScope = String(call.arguments["scope"] ?? "project");
      if (!slug || (rawAction !== "create" && rawAction !== "patch")) {
        return {
          status: "error",
          content: "Invalid arguments: require slug and action ('create' or 'patch').",
          summary: "invalid_args",
        };
      }
      const scope = rawScope === "global" ? "global" : "project";
      const result = await this.manageSkill({
        slug,
        scope,
        action: rawAction,
        projectDirectory: input.workingDirectory,
        content: typeof call.arguments["content"] === "string" ? call.arguments["content"] : undefined,
        oldText: typeof call.arguments["oldText"] === "string" ? call.arguments["oldText"] : undefined,
        text: typeof call.arguments["text"] === "string" ? call.arguments["text"] : undefined,
      });
      if (!result.ok) {
        if (result.humanModified) {
          return {
            status: "error",
            content: `Preserved existing human edits in ${result.filePath ?? slug}: ${result.reason ?? "file hash changed"}. Present proposed changes to the user instead of overwriting.`,
            summary: `skill_manage preserved ${slug}`,
          };
        }
        return {
          status: "error",
          content: result.reason ?? `Skill ${rawAction} failed for '${slug}'.`,
          summary: `skill_manage rejected`,
        };
      }
      return {
        status: "ok",
        content: `Skill '${slug}' ${rawAction === "create" ? "created" : "patched"} at ${result.filePath ?? slug} (ledger=${result.ledgerId ?? "recorded"}).`,
        summary: `skill_manage ${rawAction} ${slug}`,
      };
    }

    if (call.name === "mcp_call") {
      if (!this.callMcpTool) {
        return {
          status: "error",
          content: "MCP execution is not wired for this runtime.",
          summary: "mcp_unavailable",
        };
      }
      const serverName =
        typeof call.arguments["server"] === "string" ? call.arguments["server"].trim() : "";
      const toolName =
        typeof call.arguments["tool"] === "string" ? call.arguments["tool"].trim() : "";
      const argumentsPayload =
        call.arguments["arguments"] && typeof call.arguments["arguments"] === "object"
          ? (call.arguments["arguments"] as Record<string, unknown>)
          : {};
      if (!serverName || !toolName) {
        return {
          status: "error",
          content: "Missing required arguments: server and tool.",
          summary: "invalid_args",
        };
      }
      try {
        const outcome = await this.callMcpTool(
          serverName,
          toolName,
          argumentsPayload,
          signal,
          input.workingDirectory,
        );
        const chosenModel = resolveTurnModel(this.profile, input.model);
        let widget: ChatWidgetPayload | undefined;
        if (
          !outcome.isError &&
          typeof outcome.uiResourceUri === "string" &&
          outcome.uiResourceUri.startsWith("ui://") &&
          isFrontierWidgetCapable(this.profile, chosenModel)
        ) {
          widget = {
            widgetId: `widget-${randomUUID()}`,
            tier: 3,
            title: `${serverName}: ${toolName}`,
            kind: "mcp_app",
            resourceUri: outcome.uiResourceUri,
            serverName,
            ...(outcome.structuredContent ? { initialData: outcome.structuredContent } : {}),
          };
        }
        return {
          status: outcome.isError ? "error" : "ok",
          content: capLinesAndBytes(outcome.content),
          summary: `mcp ${serverName}/${toolName}`,
          ...(widget ? { widget } : {}),
        };
      } catch (mcpError) {
        const message = mcpError instanceof Error ? mcpError.message : String(mcpError);
        return {
          status: "error",
          content: `MCP call failed (${serverName}/${toolName}): ${message}`,
          summary: `mcp_error ${serverName}/${toolName}`,
        };
      }
    }

    if (call.name === "browser_check") {
      const targetUrl = typeof call.arguments["url"] === "string" ? call.arguments["url"].trim() : "";
      if (!targetUrl) {
        return { status: "error", content: "Missing required argument: url", summary: "invalid_args" };
      }
      const mobileCheck =
        typeof call.arguments["mobileCheck"] === "boolean" ? call.arguments["mobileCheck"] : true;
      const width = typeof call.arguments["width"] === "number" ? call.arguments["width"] : undefined;
      const height = typeof call.arguments["height"] === "number" ? call.arguments["height"] : undefined;
      const timeoutMs =
        typeof call.arguments["timeoutMs"] === "number" ? call.arguments["timeoutMs"] : undefined;
      const checkResult = await runBrowserCheck({
        url: targetUrl,
        mobileCheck,
        width,
        height,
        timeoutMs,
        includeScreenshotBase64: false,
      });
      const payload = {
        ok: checkResult.ok,
        url: checkResult.url,
        title: checkResult.title,
        consoleErrors: checkResult.consoleErrors,
        pageErrors: checkResult.pageErrors,
        desktopOverflowPx: checkResult.desktopOverflowPx,
        mobileOverflowPx: checkResult.mobileOverflowPx,
        ...(checkResult.error ? { error: checkResult.error } : {}),
      };
      return {
        status: checkResult.ok ? "ok" : "error",
        content: JSON.stringify(payload, null, 2),
        summary: checkResult.ok
          ? `browser_check ok (${checkResult.desktopOverflowPx}px/${checkResult.mobileOverflowPx ?? "-"}px)`
          : `browser_check failed`,
      };
    }

    if (call.name === "web_search") {
      const query = typeof call.arguments["query"] === "string" ? call.arguments["query"].trim() : "";
      if (!query) {
        return { status: "error", content: "Missing search query", summary: "invalid_args" };
      }
      const maxResults =
        typeof call.arguments["maxResults"] === "number" ? call.arguments["maxResults"] : undefined;
      const allowedDomains = Array.isArray(call.arguments["allowedDomains"])
        ? call.arguments["allowedDomains"].filter((entry): entry is string => typeof entry === "string")
        : undefined;
      const blockedDomains = Array.isArray(call.arguments["blockedDomains"])
        ? call.arguments["blockedDomains"].filter((entry): entry is string => typeof entry === "string")
        : undefined;
      const searchConfig = this.getWebSearchConfig?.() ?? { provider: "auto" as const, searxngUrl: null };
      const outcome = await executeWebSearch(
        { query, maxResults, allowedDomains, blockedDomains },
        {
          provider: searchConfig.provider,
          searxngUrl: searchConfig.searxngUrl,
          env: this.getEnv ? this.getEnv() : process.env,
          fetchImpl: this.getWebFetchImpl?.() ?? this.fetchImpl,
        },
      );
      return {
        status: outcome.ok ? "ok" : "error",
        content: capLinesAndBytes(outcome.content),
        summary: outcome.ok
          ? `web_search ${outcome.provider} (${outcome.results.length}${outcome.cached ? ", cached" : ""})`
          : `web_search failed (${outcome.provider})`,
        sources:
          outcome.ok && outcome.results.length > 0
            ? outcome.results.map((entry) => ({ title: entry.title, url: entry.url }))
            : undefined,
        suggestedCapabilities: outcome.suggestedCapabilities,
      };
    }

    if (call.name === "web_fetch") {
      const url = typeof call.arguments["url"] === "string" ? call.arguments["url"].trim() : "";
      if (!url) {
        return { status: "error", content: "Missing url", summary: "invalid_args" };
      }
      const offset = typeof call.arguments["offset"] === "number" ? call.arguments["offset"] : undefined;
      const maxChars = typeof call.arguments["maxChars"] === "number" ? call.arguments["maxChars"] : undefined;
      const outcome = await executeWebFetch(
        { url, offset, maxChars },
        {
          fetchImpl: this.getWebFetchImpl?.() ?? this.fetchImpl,
          renderSpaHtml: this.renderSpaHtml,
        },
      );
      return {
        status: outcome.ok ? "ok" : "error",
        content: outcome.content,
        summary: outcome.ok
          ? outcome.redirectedTo
            ? `web_fetch redirect`
            : `web_fetch ${outcome.status ?? 200}${outcome.renderedSpa ? " (spa)" : ""}${outcome.cached ? " (cached)" : ""}`
          : `web_fetch failed`,
        suggestedCapabilities: outcome.suggestedCapabilities,
      };
    }

    if (call.name === "read") {
      if (!resolvedPath || !existsSync(resolvedPath)) {
        return { status: "error", content: `File not found: ${rawPath}`, summary: "file_not_found" };
      }
      const rawText = readFileSync(resolvedPath, "utf8");
      const lines = rawText.split(/\r?\n/);
      const start =
        typeof call.arguments["startLine"] === "number"
          ? Math.max(1, Math.trunc(call.arguments["startLine"]))
          : 1;
      const end =
        typeof call.arguments["endLine"] === "number"
          ? Math.min(lines.length, Math.trunc(call.arguments["endLine"]))
          : lines.length;
      const slice = lines.slice(start - 1, end).join("\n");
      const effectiveFormat = resolveEffectiveEditFormat(
        this.profile,
        resolveTurnModel(this.profile, input.model),
      );
      const formattedSlice =
        effectiveFormat === "hashline" ? formatWithHashlines(slice, start) : slice;
      const capped = capLinesAndBytes(formattedSlice, MAX_READ_LINES, MAX_READ_BYTES);
      return { status: "ok", content: capped, summary: `read ${rawPath}` };
    }

    if (call.name === "write") {
      if (!resolvedPath || typeof call.arguments["content"] !== "string") {
        return { status: "error", content: "Missing path or content", summary: "invalid_args" };
      }
      const before = existsSync(resolvedPath) ? readFileSync(resolvedPath, "utf8") : "";
      this.onBeforeFileMutate?.(input.threadId, resolvedPath);
      mkdirSync(dirname(resolvedPath), { recursive: true });
      const content = call.arguments["content"];
      writeFileSync(resolvedPath, content, "utf8");
      const diff = computeSimpleDiff(before, content);
      onEvent({
        type: "file_diff",
        threadId: input.threadId,
        branchId: input.branchId,
        turnId,
        filePath: rawPath,
        patch: diff.patch,
        additions: diff.additions,
        deletions: diff.deletions,
        timestamp: new Date().toISOString(),
      });
      let diagnosticSuffix = "";
      if (this.enablePostEditDiagnostics) {
        if (this.lspHub) {
          const lspDiag = await this.lspHub.getDiagnostics(input.workingDirectory, resolvedPath, {
            syncContent: content,
            waitMs: 1200,
          });
          if (lspDiag.available) {
            diagnosticSuffix =
              lspDiag.formatted.length > 0
                ? `\n[LSP diagnostics (${lspDiag.serverId})]\n${lspDiag.formatted}`
                : "";
          } else {
            const fallbackDiag = await runFastPostEditDiagnostics(
              input.workingDirectory,
              resolvedPath,
              this.getEnv ? this.getEnv() : undefined,
            );
            diagnosticSuffix = fallbackDiag ? `\n[Post-edit diagnostics]\n${fallbackDiag}` : "";
          }
        } else {
          const fallbackDiag = await runFastPostEditDiagnostics(
            input.workingDirectory,
            resolvedPath,
            this.getEnv ? this.getEnv() : undefined,
          );
          diagnosticSuffix = fallbackDiag ? `\n[Post-edit diagnostics]\n${fallbackDiag}` : "";
        }
      }
      return {
        status: "ok",
        content: `Wrote ${rawPath} (+${diff.additions}/-${diff.deletions})${diagnosticSuffix}`,
        summary: `wrote ${rawPath}`,
      };
    }

    if (call.name === "edit") {
      const startHash = typeof call.arguments["startHash"] === "string" ? call.arguments["startHash"].trim() : "";
      const target = typeof call.arguments["target"] === "string" ? call.arguments["target"] : "";
      const replacement =
        typeof call.arguments["replacement"] === "string" ? call.arguments["replacement"] : "";
      if (!resolvedPath || !existsSync(resolvedPath)) {
        return { status: "error", content: `File not found: ${rawPath}`, summary: "file_not_found" };
      }
      const before = readFileSync(resolvedPath, "utf8");
      let after: string;
      if (startHash.length > 0) {
        const endHash = typeof call.arguments["endHash"] === "string" ? call.arguments["endHash"] : undefined;
        const operation =
          call.arguments["operation"] === "insert_after" || call.arguments["operation"] === "delete"
            ? call.arguments["operation"]
            : "replace";
        const hashlineOutcome = applyHashlineEdit(before, {
          startHash,
          endHash,
          replacement,
          operation,
        });
        if (!hashlineOutcome.ok) {
          return {
            status: "error",
            content: hashlineOutcome.error ?? "Hashline edit failed.",
            summary: "hashline_mismatch",
          };
        }
        after = hashlineOutcome.content;
      } else {
        if (target.length === 0) {
          return { status: "error", content: "Invalid path or empty target/startHash", summary: "invalid_args" };
        }
        if (!before.includes(target)) {
          return { status: "error", content: `Target text not found in ${rawPath}`, summary: "target_not_found" };
        }
        after = before.replace(target, replacement);
      }
      this.onBeforeFileMutate?.(input.threadId, resolvedPath);
      writeFileSync(resolvedPath, after, "utf8");
      const diff = computeSimpleDiff(before, after);
      onEvent({
        type: "file_diff",
        threadId: input.threadId,
        branchId: input.branchId,
        turnId,
        filePath: rawPath,
        patch: diff.patch,
        additions: diff.additions,
        deletions: diff.deletions,
        timestamp: new Date().toISOString(),
      });
      let diagnosticSuffix = "";
      if (this.enablePostEditDiagnostics) {
        if (this.lspHub) {
          const lspDiag = await this.lspHub.getDiagnostics(input.workingDirectory, resolvedPath, {
            syncContent: after,
            waitMs: 1200,
          });
          if (lspDiag.available) {
            diagnosticSuffix =
              lspDiag.formatted.length > 0
                ? `\n[LSP diagnostics (${lspDiag.serverId})]\n${lspDiag.formatted}`
                : "";
          } else {
            const fallbackDiag = await runFastPostEditDiagnostics(
              input.workingDirectory,
              resolvedPath,
              this.getEnv ? this.getEnv() : undefined,
            );
            diagnosticSuffix = fallbackDiag ? `\n[Post-edit diagnostics]\n${fallbackDiag}` : "";
          }
        } else {
          const fallbackDiag = await runFastPostEditDiagnostics(
            input.workingDirectory,
            resolvedPath,
            this.getEnv ? this.getEnv() : undefined,
          );
          diagnosticSuffix = fallbackDiag ? `\n[Post-edit diagnostics]\n${fallbackDiag}` : "";
        }
      }
      const hookResult = this.onPostEditHook
        ? await this.onPostEditHook(input.workingDirectory, resolvedPath)
        : null;
      const hookSuffix =
        hookResult?.extraContext && hookResult.extraContext.length > 0
          ? `\n[post_edit hook]\n${hookResult.extraContext.join("\n")}`
          : "";
      return {
        status: "ok",
        content: `Edited ${rawPath} (+${diff.additions}/-${diff.deletions})${diagnosticSuffix}${hookSuffix}`,
        summary: `edited ${rawPath}`,
      };
    }

    if (call.name === "bash") {
      if (!commandText || commandText.trim().length === 0) {
        return { status: "error", content: "Missing shell command", summary: "invalid_args" };
      }
      const runInBackground = Boolean(call.arguments["run_in_background"]);
      const waitMsBeforeAsync =
        typeof call.arguments["waitMsBeforeAsync"] === "number" &&
        call.arguments["waitMsBeforeAsync"] >= 0
          ? Math.min(60_000, Math.trunc(call.arguments["waitMsBeforeAsync"]))
          : undefined;
      const notificationTimeoutSeconds =
        typeof call.arguments["notificationTimeoutSeconds"] === "number" &&
        call.arguments["notificationTimeoutSeconds"] > 0
          ? Math.trunc(call.arguments["notificationTimeoutSeconds"])
          : undefined;
      const isDaemon = Boolean(call.arguments["isDaemon"]);
      const watchPattern =
        typeof call.arguments["watchPattern"] === "string" &&
        call.arguments["watchPattern"].trim().length > 0
          ? call.arguments["watchPattern"].trim()
          : undefined;
      const watchCooldownSeconds =
        typeof call.arguments["watchCooldownSeconds"] === "number" &&
        call.arguments["watchCooldownSeconds"] >= 0
          ? Math.min(3600, call.arguments["watchCooldownSeconds"])
          : undefined;
      if (this.startBackgroundCommand && (runInBackground || waitMsBeforeAsync !== undefined)) {
        const started = await this.startBackgroundCommand({
          threadId: input.threadId,
          branchId: input.branchId,
          command: commandText,
          workingDirectory: input.workingDirectory,
          isDaemon,
          waitMsBeforeAsync,
          notificationTimeoutSeconds,
          watchPattern,
          watchCooldownSeconds,
        });
        if (started.finished) {
          const exitCode = started.exitCode ?? 0;
          return {
            status: exitCode === 0 ? "ok" : "error",
            content: started.output || `(exit ${exitCode})`,
            summary: `exit ${exitCode}`,
            exitCode,
          };
        }
        return {
          status: "ok",
          content: `Started background task ${started.taskId} (${started.status ?? "running"})${started.logPath ? `, log: ${started.logPath}` : ""}.`,
          summary: `bg ${started.taskId}`,
        };
      }
      const timeoutMs =
        typeof call.arguments["timeoutMs"] === "number" && call.arguments["timeoutMs"] > 0
          ? Math.min(300_000, Math.trunc(call.arguments["timeoutMs"]))
          : 60_000;
      const activeGuardPath = this.getGuardBinaryPath ? this.getGuardBinaryPath() : this.guardBinaryPath;
      const activeSandboxMode = this.getSandboxMode?.() ?? "off";
      const activeShellPrefix = this.getShellPrefix ? this.getShellPrefix() : undefined;
      const activeEnv = this.getEnv ? this.getEnv() : undefined;
      const argv = buildShellCommand(commandText, activeGuardPath, activeShellPrefix, {
        mode: activeSandboxMode,
        workspace: input.workingDirectory,
        additionalDirectories: input.additionalDirectories,
      });
      const subprocess = Bun.spawn(argv, {
        cwd: input.workingDirectory,
        env: activeEnv,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });

      if (runInBackground) {
        const jobId = `bg-${randomUUID().slice(0, 8)}`;
        const job: BackgroundBashJob = {
          jobId,
          command: commandText,
          subprocess,
          stdout: "",
          stderr: "",
          exitCode: null,
          done: false,
          startedAtMs: Date.now(),
        };
        this.backgroundJobs.set(jobId, job);
        const pumpStream = async (
          stream: ReadableStream<Uint8Array> | null,
          channel: "stdout" | "stderr",
        ): Promise<void> => {
          if (!stream) {
            return;
          }
          const reader = stream.getReader();
          try {
            while (true) {
              const { value, done } = await reader.read();
              if (done) {
                break;
              }
              const chunk = decoder.decode(value);
              const nextValue = (channel === "stdout" ? job.stdout : job.stderr) + chunk;
              const capped =
                nextValue.length > MAX_BACKGROUND_OUTPUT_BYTES
                  ? nextValue.slice(-MAX_BACKGROUND_OUTPUT_BYTES)
                  : nextValue;
              if (channel === "stdout") {
                job.stdout = capped;
              } else {
                job.stderr = capped;
              }
            }
          } catch {
            // Stream closed on termination.
          } finally {
            reader.releaseLock();
          }
        };
        void Promise.all([
          pumpStream(subprocess.stdout, "stdout"),
          pumpStream(subprocess.stderr, "stderr"),
          subprocess.exited.then((code) => {
            job.exitCode = code;
            job.done = true;
          }),
        ]);
        return {
          status: "ok",
          content: `Started background job ${jobId} for: ${commandText.slice(0, 120)}. Use bash_output to inspect or bash_kill to stop.`,
          summary: `started ${jobId}`,
        };
      }

      this.activeSubprocess = subprocess;
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        subprocess.kill();
      }, timeoutMs);
      const abortListener = () => subprocess.kill();
      signal.addEventListener("abort", abortListener, { once: true });

      try {
        const [exitCode, stdoutBytes, stderrBytes] = await Promise.all([
          subprocess.exited,
          new Response(subprocess.stdout).arrayBuffer(),
          new Response(subprocess.stderr).arrayBuffer(),
        ]);
        const stdoutText = this.scrubOutputText(decoder.decode(stdoutBytes));
        const stderrText = this.scrubOutputText(decoder.decode(stderrBytes));
        if (stdoutText.length > 0) {
          onEvent({
            type: "tool_output",
            threadId: input.threadId,
            branchId: input.branchId,
            turnId,
            callId: call.id,
            stream: "stdout",
            chunk: stdoutText.slice(0, 16_000),
            timestamp: new Date().toISOString(),
          });
        }
        if (stderrText.length > 0) {
          onEvent({
            type: "tool_output",
            threadId: input.threadId,
            branchId: input.branchId,
            turnId,
            callId: call.id,
            stream: "stderr",
            chunk: stderrText.slice(0, 16_000),
            timestamp: new Date().toISOString(),
          });
        }
        const rawCombined = [stdoutText, stderrText].filter(Boolean).join("\n");
        const spilled = spillOversizedBashOutput(
          rawCombined,
          input.threadId,
          call.id,
          this.spillDirectory,
        );
        if (timedOut) {
          return {
            status: "error",
            content: `Command timed out after ${timeoutMs}ms\n${spilled.text}`,
            summary: `timeout after ${timeoutMs}ms`,
          };
        }
        return {
          status: exitCode === 0 ? "ok" : "error",
          exitCode,
          content: spilled.text || `(exit ${exitCode})`,
          summary: `exit ${exitCode}`,
        };
      } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", abortListener);
        if (this.activeSubprocess === subprocess) {
          this.activeSubprocess = null;
        }
      }
    }

    return { status: "error", content: `Unknown tool: ${call.name}`, summary: "unknown_tool" };
  }

  async startTurn(
    input: StartTurnInput,
    onEvent: (event: ThreadEvent) => void,
  ): Promise<void> {
    const turnId = `turn-${randomUUID()}`;
    const chosenModel = resolveTurnModel(this.profile, input.model);
    this.widgetGuideReadAtStep = null;
    const abortController = new AbortController();
    this.activeAbortController = abortController;

    const timeoutTimer = input.timeoutMs
      ? setTimeout(() => abortController.abort(new Error("Turn timed out")), input.timeoutMs)
      : null;

    const basePrompt = input.bridgePacket
      ? `${formatBridgePrompt(input.bridgePacket)}\n\n${input.prompt}`
      : input.prompt;
    const effectivePrompt = input.systemPromptAppend
      ? `<batten-reminder>\n${input.systemPromptAppend.trim()}\n</batten-reminder>\n\n${basePrompt}`
      : basePrompt;
    const baseTier0 = input.systemPromptOverride ?? buildImmutableTier0Prompt();
    const immutableSystemPrompt =
      !input.systemPromptOverride && this.frozenMemoryBlock.length > 0
        ? `${baseTier0}\n\n${this.frozenMemoryBlock}`
        : baseTier0;
    const includeToolSearch =
      this.mcpToolCatalog.length > 0 || Boolean(this.hasMcpServers?.(input.workingDirectory));
    const enableTier3Widgets = isFrontierWidgetCapable(this.profile, chosenModel);
    const enableCrossSession = Boolean(
      this.listSessions || this.readSession || this.messageSession || this.operateSession,
    );
    const enableLsp = Boolean(this.lspHub);
    const enableMemory = Boolean(this.memoryStore);
    const enableSessionSearch = Boolean(this.searchSessions);
    const enableSkillManage = Boolean(this.manageSkill);
    const sortedTools = getSortedCoreTools({
      readOnly: input.readOnly,
      focus: input.focus,
      allowedTools: input.allowedTools,
      includeToolSearch,
      enableTier3Widgets,
      enableCrossSession,
      enableLsp,
      enableMemory,
      enableSessionSearch,
      enableSkillManage,
    });
    if (
      this.messages.length === 0 &&
      !input.bridgePacket &&
      Array.isArray(input.initialHistory) &&
      input.initialHistory.length > 0
    ) {
      for (const entry of input.initialHistory) {
        const text = entry.content.trim();
        if (text.length === 0) {
          continue;
        }
        const previous = this.messages[this.messages.length - 1];
        if (previous && previous.role === entry.role) {
          previous.content = `${previous.content}\n\n${text}`;
        } else {
          this.messages.push({ role: entry.role, content: text });
        }
      }
    }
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

    const totalUsage: TokenUsage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0, cacheHitPercent: 0 };
    let lastStepSignature = "";
    let consecutiveSameSteps = 0;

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

        const effectiveMessages = maskOldToolObservations(this.messages, this.maskKeepRecent);
        const result = await this.transport.complete({
          profile: this.profile,
          model: chosenModel,
          systemPrompt: immutableSystemPrompt,
          messages: effectiveMessages,
          tools: sortedTools,
          effort: input.reasoningEffort,
          cacheBoundaries: this.cacheBoundaries,
          signal: abortController.signal,
          onTextDelta: (delta) => {
            onEvent({
              type: "text_delta",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId,
              delta,
              timestamp: new Date().toISOString(),
            });
          },
          onReasoningDelta: (delta) => {
            onEvent({
              type: "reasoning_delta",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId,
              delta,
              timestamp: new Date().toISOString(),
            });
          },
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

        // Batch contiguous read-only tool calls in parallel while keeping mutations sequential.
        let cursor = 0;
        while (cursor < result.toolCalls.length) {
          const firstCall = result.toolCalls[cursor]!;
          if (PARALLEL_SAFE_TOOLS.has(firstCall.name)) {
            const batch: NativeToolCall[] = [firstCall];
            cursor += 1;
            while (
              cursor < result.toolCalls.length &&
              PARALLEL_SAFE_TOOLS.has(result.toolCalls[cursor]!.name)
            ) {
              batch.push(result.toolCalls[cursor]!);
              cursor += 1;
            }
            for (const call of batch) {
              onEvent({
                type: "tool_started",
                threadId: input.threadId,
                branchId: input.branchId,
                turnId,
                callId: call.id,
                toolName: call.name,
                arguments: call.arguments,
                timestamp: new Date().toISOString(),
              });
            }
            const batchResults = await Promise.all(
              batch.map((call) =>
                this.runCoreTool(call, input, turnId, abortController.signal, onEvent, step),
              ),
            );
            for (let batchIndex = 0; batchIndex < batch.length; batchIndex += 1) {
              const call = batch[batchIndex]!;
              const rawToolResult = batchResults[batchIndex]!;
              const scrubbedContent = this.scrubOutputText(rawToolResult.content);
              const scrubbedSummary = this.scrubOutputText(rawToolResult.summary);
              onEvent({
                type: "tool_finished",
                threadId: input.threadId,
                branchId: input.branchId,
                turnId,
                callId: call.id,
                status: rawToolResult.status,
                exitCode: rawToolResult.exitCode,
                summary: scrubbedSummary,
                sources: rawToolResult.sources,
                suggestedCapabilities: rawToolResult.suggestedCapabilities,
                ...(rawToolResult.widget ? { widget: rawToolResult.widget } : {}),
                timestamp: new Date().toISOString(),
              });
              this.messages.push({
                role: "tool",
                toolCallId: call.id,
                toolName: call.name,
                content: scrubbedContent,
                isError: rawToolResult.status !== "ok",
              });
            }
          } else {
            cursor += 1;
            onEvent({
              type: "tool_started",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId,
              callId: firstCall.id,
              toolName: firstCall.name,
              arguments: firstCall.arguments,
              timestamp: new Date().toISOString(),
            });
            const rawToolResult = await this.runCoreTool(
              firstCall,
              input,
              turnId,
              abortController.signal,
              onEvent,
              step,
            );
            const scrubbedContent = this.scrubOutputText(rawToolResult.content);
            const scrubbedSummary = this.scrubOutputText(rawToolResult.summary);
            onEvent({
              type: "tool_finished",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId,
              callId: firstCall.id,
              status: rawToolResult.status,
              exitCode: rawToolResult.exitCode,
              summary: scrubbedSummary,
              sources: rawToolResult.sources,
              suggestedCapabilities: rawToolResult.suggestedCapabilities,
              ...(rawToolResult.widget ? { widget: rawToolResult.widget } : {}),
              timestamp: new Date().toISOString(),
            });
            this.messages.push({
              role: "tool",
              toolCallId: firstCall.id,
              toolName: firstCall.name,
              content: scrubbedContent,
              isError: rawToolResult.status !== "ok",
            });
          }
        }

        const stepSignature = buildToolStepSignature(result.toolCalls);
        if (stepSignature.length > 0 && stepSignature === lastStepSignature) {
          consecutiveSameSteps += 1;
        } else {
          lastStepSignature = stepSignature;
          consecutiveSameSteps = 1;
        }

        if (consecutiveSameSteps === DOOM_LOOP_NUDGE_THRESHOLD) {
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
      const recordedToolCallIds = new Set<string>();
      for (let index = this.messages.length - 1; index >= 0; index -= 1) {
        const message = this.messages[index];
        if (!message || message.role === "user") {
          break;
        }
        if (message.role === "tool") {
          recordedToolCallIds.add(message.toolCallId);
          continue;
        }
        if (message.role === "assistant" && message.toolCalls && message.toolCalls.length > 0) {
          for (const call of message.toolCalls) {
            if (!recordedToolCallIds.has(call.id)) {
              this.messages.push({
                role: "tool",
                toolCallId: call.id,
                toolName: call.name,
                content: cancelled
                  ? "Interrupted because the user stopped or redirected the turn."
                  : "Tool call did not finish before the turn ended.",
                isError: true,
              });
            }
          }
          break;
        }
      }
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

  private resolvePendingApprovalsAsCancelled(note: string): void {
    const decidedAt = new Date().toISOString();
    for (const [approvalId, waiter] of this.pendingApprovals) {
      waiter.resolve({
        approvalId,
        action: "deny_stop",
        decidedBy: "guard",
        decidedAt,
        note,
      });
    }
    this.pendingApprovals.clear();
  }

  async cancel(): Promise<void> {
    this.activeAbortController?.abort(new Error("Turn cancelled"));
    this.resolvePendingApprovalsAsCancelled("Turn cancelled");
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
      if (controller.signal.aborted) {
        return null;
      }
      return response.text.trim() || null;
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
    this.resolvePendingApprovalsAsCancelled("Driver disposed");
  }
}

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

export interface RunIsolatedNativeSubagentInput {
  profile: RuntimeProfile;
  model?: string;
  workingDirectory: string;
  prompt: string;
  systemPrompt?: string;
  allowBash?: boolean;
  maxToolSteps?: number;
  timeoutMs?: number;
  driverOptions?: Omit<NativeLlmDriverOptions, "maxToolSteps">;
}

export interface IsolatedNativeSubagentResult {
  text: string;
  usage: TokenUsage;
  durationMs: number;
  toolCallsCount: number;
  status: "completed" | "cancelled" | "failed";
  errorMessage?: string;
}

export async function runIsolatedNativeSubagent(
  input: RunIsolatedNativeSubagentInput,
): Promise<IsolatedNativeSubagentResult> {
  const startedAt = performance.now();
  const instance = new NativeLlmInstance(input.profile, {
    ...input.driverOptions,
    maxToolSteps: input.maxToolSteps ?? 8,
  });
  let text = "";
  let toolCallsCount = 0;
  let usage: TokenUsage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0, cacheHitPercent: 0 };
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
      ? ["bash", "glob", "grep", "read"]
      : ["glob", "grep", "read"];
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
