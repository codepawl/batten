import type {
  AutoApprovalEngine,
  FetchLike,
  FrozenMemoryStore,
  LspHub,
  PromptCacheBoundaryRegistry,
  SecretEntry,
} from "@batten/core";
import type {
  ApprovalDecision,
  ChatWidgetPayload,
  EffectiveSandboxMode,
  RuntimeProfile,
  StartTurnInput,
  ThreadEvent,
  ThreadTask,
  ThreadTaskStatus,
  TokenUsage,
  WebSearchProvider,
} from "@batten/protocol";

export type NativeToolName =
  | "ask_user"
  | "bash"
  | "bash_kill"
  | "bash_output"
  | "browser_check"
  | "consult_advisor"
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
  | "repo_inventory"
  | "schedule"
  | "session_search"
  | "show_native_widget"
  | "show_widget"
  | "skill_manage"
  | "spawn_reader"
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
    inventory?: (input: {
      root: string;
      hotspotLoc?: number;
    }) => Promise<{ available: boolean; inventory?: unknown; error?: string }>;
  };
  enableSpawnReader?: boolean;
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
  }) => Promise<
    Array<{ threadId: string; branchId: string; kind: string; createdAt: string; snippet: string }>
  >;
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
  consultAdvisor?: (
    input: {
      threadId: string;
      branchId: string;
      workingDirectory: string;
      currentProfileId: string;
      currentModel: string;
      question: string;
      context?: string;
      files?: string[];
    },
    signal: AbortSignal,
  ) => Promise<{ ok: boolean; advisorModel?: string; content: string }>;
  spillDirectory?: string;
  maskKeepRecent?: number;
  maskTriggerChars?: number;
}

export interface BackgroundBashJob {
  jobId: string;
  command: string;
  subprocess: Bun.Subprocess<"ignore", "pipe", "pipe">;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  done: boolean;
  startedAtMs: number;
}

export interface PendingApprovalWaiter {
  resolve: (decision: ApprovalDecision) => void;
  taskKey: string;
  alwaysAllowKeys: string[];
  threadId: string;
  branchId: string;
}

export interface ToolExecutionResult {
  content: string;
  status: "ok" | "error" | "blocked";
  exitCode?: number;
  summary: string;
  sources?: Array<{ title: string; url: string }>;
  suggestedCapabilities?: string[];
  widget?: ChatWidgetPayload;
}

export interface ToolExecutionContext {
  profile: RuntimeProfile;
  call: NativeToolCall;
  input: StartTurnInput;
  turnId: string;
  signal: AbortSignal;
  onEvent: (event: ThreadEvent) => void;
  currentStep: number;
  rawPath: string;
  resolvedPath: string;
  commandText: string | undefined;
  approvalEngine: AutoApprovalEngine | null;
  guardBinaryPath?: string;
  getGuardBinaryPath?: () => string | undefined;
  nativeSearch?: NativeLlmDriverOptions["nativeSearch"];
  lspHub: LspHub | null;
  memoryStore: FrozenMemoryStore | null;
  getSandboxMode?: () => EffectiveSandboxMode;
  getShellPrefix?: () => string[];
  getEnv?: () => Record<string, string>;
  getSecretValues?: () => SecretEntry[];
  onBeforeFileMutate?: (threadId: string, filePath: string) => void;
  onBeforeToolHook?: NativeLlmDriverOptions["onBeforeToolHook"];
  onPostEditHook?: NativeLlmDriverOptions["onPostEditHook"];
  getWebSearchConfig?: NativeLlmDriverOptions["getWebSearchConfig"];
  getWebFetchImpl?: NativeLlmDriverOptions["getWebFetchImpl"];
  renderSpaHtml?: NativeLlmDriverOptions["renderSpaHtml"];
  fetchImpl?: FetchLike;
  askUser?: NativeLlmDriverOptions["askUser"];
  updateTasks?: NativeLlmDriverOptions["updateTasks"];
  startBackgroundCommand?: NativeLlmDriverOptions["startBackgroundCommand"];
  manageTask?: NativeLlmDriverOptions["manageTask"];
  scheduleAction?: NativeLlmDriverOptions["scheduleAction"];
  listSessions?: NativeLlmDriverOptions["listSessions"];
  searchSessions?: NativeLlmDriverOptions["searchSessions"];
  manageSkill?: NativeLlmDriverOptions["manageSkill"];
  readSession?: NativeLlmDriverOptions["readSession"];
  messageSession?: NativeLlmDriverOptions["messageSession"];
  operateSession?: NativeLlmDriverOptions["operateSession"];
  getSessionApprovalContext?: NativeLlmDriverOptions["getSessionApprovalContext"];
  consultAdvisor?: NativeLlmDriverOptions["consultAdvisor"];
  callMcpTool?: NativeLlmDriverOptions["callMcpTool"];
  resolveMcpToolCatalog: (workingDirectory?: string) => Promise<NativeMcpToolCatalogEntry[]>;
  enablePostEditDiagnostics: boolean;
  spillDirectory?: string;
  backgroundJobs: Map<string, BackgroundBashJob>;
  setActiveSubprocess: (subprocess: Bun.Subprocess<"ignore", "pipe", "pipe"> | null) => void;
  getActiveSubprocess: () => Bun.Subprocess<"ignore", "pipe", "pipe"> | null;
  getWidgetGuideReadAtStep: () => number | null;
  setWidgetGuideReadAtStep: (step: number | null) => void;
  checkReadCache?: (
    resolvedPath: string,
    start: number,
    end: number,
    fullFile: boolean,
  ) => { start: number; end: number; linesCount: number } | null;
  recordReadCache?: (
    resolvedPath: string,
    start: number,
    end: number,
    linesCount: number,
    fullFile: boolean,
  ) => void;
  bumpEditEpoch?: (resolvedPath: string) => void;
  clearReadCache?: () => void;
  enableSpawnReader?: boolean;
  driverOptionsSnapshot?: Omit<NativeLlmDriverOptions, "maxToolSteps">;
  scrubOutputText: (text: string) => string;
  requestUserApproval: (
    input: StartTurnInput,
    toolName: string,
    command: string | undefined,
    targetPaths: string[],
    reason: string,
    rule: string | null,
    onEvent: (event: ThreadEvent) => void,
    signal?: AbortSignal,
  ) => Promise<ApprovalDecision>;
}

export type NativeToolHandler = (ctx: ToolExecutionContext) => Promise<ToolExecutionResult>;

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
