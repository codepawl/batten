import type {
  ActivitySnapshot,
  AppSettings,
  ApprovalDecisionAction,
  ApprovalRequest,
  ApprovalTelemetrySummary,
  BackgroundTaskRecord,
  BranchRecord,
  ContextBudgetReport,
  CriticReviewResult,
  DaemonMetrics,
  EnvironmentReport,
  ExecutionMode,
  GitShipStatusResponse,
  HealthResponse,
  JudgeStatusReport,
  JudgeTestResult,
  LiveDiffResponse,
  McpDriftResponse,
  McpProbeResult,
  PermissionRulesReport,
  ProjectConfig,
  ProjectInspection,
  ProjectListEntry,
  ProviderCatalogResponse,
  ProviderTestResponse,
  ReasoningEffort,
  RuntimeProfile,
  ScheduleRecord,
  SearchHit,
  SessionNode,
  SkillEntry,
  ThreadRecord,
  ThreadTask,
  ThreadTaskStatus,
  TraceEvent,
  UsageReport,
  WorkspaceFileView,
  UsageWindow,
  VerifyGateReport,
  WorkspaceEntry,
  WorkspaceLease,
  WorkspaceMode,
} from "./types";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message?: string) {
    super(message ?? code);
    this.status = status;
    this.code = code;
  }
}

export function formatApiErrorMessage(code: string, fallbackMessage?: string): string {
  const normalized = code.trim();
  if (normalized === "invalid_token") {
    return "Invalid daemon token. Check the token printed by batten up in your terminal.";
  }
  if (normalized === "invalid_or_expired_pairing_code") {
    return "Invalid or expired pairing code. Generate a new 8-character code and try again.";
  }
  if (normalized === "lan_disabled") {
    return fallbackMessage || "Remote pairing is disabled. Start the daemon with batten up --lan to enable it.";
  }
  if (normalized === "origin_not_allowed") {
    return "This browser origin is not allowed by the daemon. Open the workspace from the URL printed by batten up.";
  }
  if (normalized === "invalid_json" || normalized.startsWith("invalid_json:")) {
    return "Malformed request data. Please check your input and try again.";
  }
  return fallbackMessage || normalized;
}

async function requestJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  const response = await fetch(url, {
    ...init,
    credentials: "include",
    headers,
  });
  const text = await response.text();
  let parsed: unknown = null;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { error: text };
    }
  }
  if (!response.ok) {
    const errorCode =
      parsed && typeof parsed === "object" && "error" in parsed
        ? String((parsed as { error: unknown }).error)
        : `http_${response.status}`;
    const serverMessage =
      parsed && typeof parsed === "object" && "message" in parsed && typeof (parsed as { message: unknown }).message === "string"
        ? (parsed as { message: string }).message
        : undefined;
    throw new ApiError(
      response.status,
      errorCode,
      formatApiErrorMessage(errorCode, serverMessage),
    );
  }
  return parsed as T;
}

export interface NetworkStatusResponse {
  bindHost: string;
  port: number;
  lanEnabled: boolean;
  lanLockedByCli?: boolean;
  urls: string[];
}

export interface PairingCodeResponse {
  code: string;
  expiresAt: string;
  urls: string[];
}

export interface ProjectHooksStatusResponse {
  projectPath: string;
  projectExists: boolean;
  projectHash: string | null;
  projectTrusted: boolean;
  projectHooks: Array<{ name: string; event: string; command: string[]; matcher?: string; timeoutMs?: number }>;
  globalHooks: Array<{ name: string; event: string; command: string[]; matcher?: string; timeoutMs?: number }>;
}

export function fetchNetworkStatus(): Promise<NetworkStatusResponse> {
  return requestJson<NetworkStatusResponse>("/api/network/status");
}

export function setRemoteAccessEnabled(
  enabled: boolean,
): Promise<NetworkStatusResponse & { settings?: AppSettings }> {
  return requestJson<NetworkStatusResponse & { settings?: AppSettings }>(
    "/api/network/remote-access",
    {
      method: "POST",
      body: JSON.stringify({ enabled }),
    },
  );
}

export function createPairingCode(): Promise<PairingCodeResponse> {
  return requestJson<PairingCodeResponse>("/api/auth/pairing-code", {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function exchangePairingCode(code: string): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>("/api/auth/pair", {
    method: "POST",
    body: JSON.stringify({ code }),
  });
}

export function fetchProjectHooks(cwd: string): Promise<ProjectHooksStatusResponse> {
  return requestJson<ProjectHooksStatusResponse>(
    `/api/projects/hooks?cwd=${encodeURIComponent(cwd)}`,
  );
}

export function setProjectHooksTrustApi(
  cwd: string,
  trusted: boolean,
): Promise<ProjectHooksStatusResponse> {
  return requestJson<ProjectHooksStatusResponse>("/api/projects/hooks/trust", {
    method: "POST",
    body: JSON.stringify({ cwd, trusted }),
  });
}

export function fetchGitShipStatus(threadId: string): Promise<GitShipStatusResponse> {
  return requestJson<GitShipStatusResponse>(
    `/api/threads/${encodeURIComponent(threadId)}/git/status`,
  );
}

export function revertThreadDiffHunk(
  threadId: string,
  filePath: string,
  hunkPatch: string,
): Promise<{ ok: boolean; message: string }> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/diff/revert-hunk`, {
    method: "POST",
    body: JSON.stringify({ filePath, hunkPatch }),
  });
}

export function commitThreadGit(
  threadId: string,
  input: { message: string; files?: string[] },
): Promise<{ committed: boolean; sha: string | null; branch: string | null; message: string }> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/git/commit`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function pushThreadGitPr(
  threadId: string,
  input: { title?: string; body?: string; draft?: boolean; baseBranch?: string; createPr?: boolean },
): Promise<{ pushed: boolean; prUrl: string | null; branch: string | null; error?: string }> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/git/pr`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function timeTravelUndo(
  threadId: string,
  targetUserNodeId?: string,
): Promise<{
  ok: boolean;
  checkpointId: string;
  promptText: string;
  undoneCount: number;
  filesRestored: boolean;
  nodes: SessionNode[];
}> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/time-travel/undo`, {
    method: "POST",
    body: JSON.stringify(targetUserNodeId ? { targetUserNodeId } : {}),
  });
}

export function timeTravelRedo(threadId: string): Promise<{
  ok: boolean;
  checkpointId: string;
  restoredCount: number;
  filesRestored: boolean;
  nodes: SessionNode[];
}> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/time-travel/redo`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function compactThread(
  threadId: string,
  options?:
    | number
    | {
        keepRecentTokens?: number;
        profileId?: string | null;
        model?: string | null;
      },
): Promise<{
  ok: boolean;
  compacted: boolean;
  delegated?: boolean;
  reason?: string;
  node?: SessionNode;
  checkpoint?: Record<string, unknown>;
}> {
  const payload =
    typeof options === "number"
      ? { keepRecentTokens: options }
      : {
          ...(options?.keepRecentTokens ? { keepRecentTokens: options.keepRecentTokens } : {}),
          ...(options?.profileId ? { profileId: options.profileId } : {}),
          ...(options?.model ? { model: options.model } : {}),
        };
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/compact`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function runThreadGoal(
  threadId: string,
  input: {
    goal: string;
    maxRounds?: number;
    maxBudgetUsd?: number;
    maxDurationMinutes?: number;
    replayFork?: boolean;
    profileId?: string;
    model?: string;
    reasoningEffort?: ReasoningEffort;
  },
): Promise<{ ok: boolean; status: string; goal: string; maxRounds: number; replayFork: boolean }> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/goal/run`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function cancelThreadGoal(threadId: string): Promise<{ ok: boolean; cancelled: boolean }> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/goal/cancel`, {
    method: "POST",
  });
}

export function pauseThreadGoal(threadId: string): Promise<{ ok: boolean; status: string }> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/goal/pause`, {
    method: "POST",
  });
}

export function resumeThreadGoal(
  threadId: string,
): Promise<{ ok: boolean; status: string; startRound?: number }> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/goal/resume`, {
    method: "POST",
  });
}

export function fetchThreadSwarms(
  threadId: string,
): Promise<{ runs: import("./types").SwarmRunRecord[] }> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/swarm`);
}

export function runThreadSwarm(
  threadId: string,
  input: {
    goal: string;
    preset?: import("./types").SwarmPreset;
    maxParallelWorkers?: number;
    plannerProviderId?: string;
    plannerModel?: string;
    workerProviderId?: string;
    workerModel?: string;
    verifierProviderId?: string;
    verifierModel?: string;
  },
): Promise<{ ok: boolean; swarm: import("./types").SwarmRunRecord }> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/swarm/run`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function cancelThreadSwarm(
  threadId: string,
  swarmId: string,
): Promise<{ ok: boolean; cancelled: boolean }> {
  return requestJson(
    `/api/threads/${encodeURIComponent(threadId)}/swarm/${encodeURIComponent(swarmId)}/cancel`,
    { method: "POST" },
  );
}

export function fetchPendingQuestions(
  threadId: string,
  branchId?: string,
): Promise<{ questions: Array<Record<string, unknown>> }> {
  const query = branchId ? `?branchId=${encodeURIComponent(branchId)}` : "";
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/questions${query}`);
}

export function answerNativeQuestion(
  threadId: string,
  questionId: string,
  answer: string,
): Promise<{ ok: boolean; questionId: string }> {
  return requestJson(
    `/api/threads/${encodeURIComponent(threadId)}/questions/${encodeURIComponent(questionId)}/answer`,
    {
      method: "POST",
      body: JSON.stringify({ answer }),
    },
  );
}

export async function extractAndExchangeHashToken(): Promise<boolean> {
  const hash = window.location.hash;
  if (!hash || !hash.includes("token=")) {
    return false;
  }
  const params = new URLSearchParams(hash.slice(1));
  const token = params.get("token");
  if (!token) {
    return false;
  }
  try {
    await createAuthSession(token);
    window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
    return true;
  } catch {
    return false;
  }
}

export async function createAuthSession(token: string): Promise<void> {
  await requestJson<{ ok: boolean }>("/api/auth/session", {
    method: "POST",
    body: JSON.stringify({ token }),
  });
}

export function fetchHealth(): Promise<HealthResponse> {
  return requestJson<HealthResponse>("/api/health");
}

export function fetchMetrics(): Promise<DaemonMetrics> {
  return requestJson<DaemonMetrics>("/api/debug/metrics");
}

export function fetchTraces(
  threadId?: string,
  limit = 100,
): Promise<{ traces: TraceEvent[]; summary?: ApprovalTelemetrySummary }> {
  const params = new URLSearchParams({ limit: String(limit) });
  if (threadId) {
    params.set("threadId", threadId);
  }
  return requestJson<{ traces: TraceEvent[]; summary?: ApprovalTelemetrySummary }>(
    `/api/debug/traces?${params.toString()}`,
  );
}

export function fetchSettings(): Promise<{ settings: AppSettings }> {
  return requestJson<{ settings: AppSettings }>("/api/settings");
}

export function patchSettings(patch: Partial<AppSettings>): Promise<{ settings: AppSettings }> {
  return requestJson<{ settings: AppSettings }>("/api/settings", {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export function fetchProviders(): Promise<ProviderCatalogResponse> {
  return requestJson<ProviderCatalogResponse>("/api/providers");
}

export function saveProvider(profile: Partial<RuntimeProfile> & { id: string; label: string; driver: RuntimeProfile["driver"] }): Promise<{ profile: RuntimeProfile; filePath: string }> {
  return requestJson("/api/providers", {
    method: "POST",
    body: JSON.stringify(profile),
  });
}

export function deleteProvider(providerId: string): Promise<{ ok: boolean }> {
  return requestJson(`/api/providers/${encodeURIComponent(providerId)}`, {
    method: "DELETE",
  });
}

export function testProvider(profile: Partial<RuntimeProfile> & { id: string; label: string; driver: RuntimeProfile["driver"] }): Promise<ProviderTestResponse> {
  return requestJson<ProviderTestResponse>("/api/providers/test", {
    method: "POST",
    body: JSON.stringify(profile),
  });
}

export function saveProviderSecret(
  envKey: string,
  value: string,
): Promise<{ ok: boolean; envKey: string; configured: boolean }> {
  return requestJson<{ ok: boolean; envKey: string; configured: boolean }>(
    "/api/providers/secret",
    {
      method: "POST",
      body: JSON.stringify({ envKey, value }),
    },
  );
}

export function fetchMcpDrift(): Promise<McpDriftResponse> {
  return requestJson<McpDriftResponse>("/api/mcp/drift");
}

export interface WebSearchStatusResponse {
  provider: string;
  searxngUrl: string | null;
  resolvedProvider: string;
  configuredKeys: Record<"TAVILY_API_KEY" | "EXA_API_KEY" | "PERPLEXITY_API_KEY" | "BRAVE_API_KEY", boolean>;
  desktopBridgeConnected?: boolean;
}

export function fetchWebSearchStatus(): Promise<WebSearchStatusResponse> {
  return requestJson<WebSearchStatusResponse>("/api/web-search/status");
}

export function syncMcp(dryRun: boolean, pruneExtra = false): Promise<{ results: unknown[] }> {
  return requestJson("/api/mcp/sync", {
    method: "POST",
    body: JSON.stringify({ dryRun, pruneExtra }),
  });
}

export function upsertMcpServer(input: {
  name: string;
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  enabled?: boolean;
}): Promise<{ report: McpDriftResponse["report"] }> {
  return requestJson("/api/mcp/servers", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function patchMcpServer(
  serverName: string,
  patch: {
    command?: string;
    args?: string[];
    url?: string;
    env?: Record<string, string>;
    enabled?: boolean;
  },
): Promise<{ report: McpDriftResponse["report"] }> {
  return requestJson(`/api/mcp/servers/${encodeURIComponent(serverName)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export function deleteMcpServer(
  serverName: string,
): Promise<{ removed: boolean; report: McpDriftResponse["report"] }> {
  return requestJson(`/api/mcp/servers/${encodeURIComponent(serverName)}`, {
    method: "DELETE",
  });
}

export interface McpUiResourceResponse {
  uri: string;
  mimeType: string;
  html: string;
  cspMeta?: {
    connectDomains?: string[];
    resourceDomains?: string[];
  };
}

export function fetchMcpUiResource(
  serverName: string,
  resourceUri: string,
): Promise<McpUiResourceResponse> {
  const params = new URLSearchParams({
    server: serverName,
    uri: resourceUri,
  });
  return requestJson<McpUiResourceResponse>(`/api/mcp/ui-resource?${params.toString()}`);
}

export function reloadMcpServers(input?: {
  serverName?: string;
  probe?: boolean;
}): Promise<{ ok: boolean; report: McpDriftResponse["report"]; probe: McpProbeResult | null }> {
  return requestJson("/api/mcp/reload", {
    method: "POST",
    body: JSON.stringify(input ?? {}),
  });
}

export function fetchThreads(): Promise<{
  threads: ThreadRecord[];
  branchesByThread: Record<string, BranchRecord[]>;
}> {
  return requestJson("/api/threads");
}

export function createThread(input: {
  title: string;
  workingDirectory?: string;
  workspaceMode?: WorkspaceMode;
  lastProfileId?: string;
  lastModel?: string;
  lastEffort?: ReasoningEffort;
}): Promise<{ thread: ThreadRecord; workspace: WorkspaceLease }> {
  return requestJson("/api/threads", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function patchThread(
  threadId: string,
  patch: {
    title?: string;
    pinned?: boolean;
    archived?: boolean;
    workingDirectory?: string;
    lastProfileId?: string | null;
    lastModel?: string | null;
    lastEffort?: ReasoningEffort | null;
  },
): Promise<{ thread: ThreadRecord }> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export function deleteThread(threadId: string): Promise<{ ok: boolean }> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}`, {
    method: "DELETE",
  });
}

export function fetchThreadNodes(
  threadId: string,
  branchId?: string,
): Promise<{ nodes: SessionNode[]; totalCount: number }> {
  const params = new URLSearchParams();
  if (branchId) {
    params.set("branchId", branchId);
  }
  const suffix = params.toString() ? `?${params.toString()}` : "";
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/nodes${suffix}`);
}

export function switchBranch(threadId: string, branchId: string): Promise<{ thread: ThreadRecord }> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/branches/switch`, {
    method: "POST",
    body: JSON.stringify({ branchId }),
  });
}

export function forkThread(
  threadId: string,
  input: {
    fromNodeId: string;
    label: string;
    targetProfileId?: string;
    goal?: string;
    includeGitDiff?: boolean;
    switchToNewBranch?: boolean;
    workspaceMode?: "current" | "auto-worktree";
  },
): Promise<{
  branch: BranchRecord;
  checkpointNode?: SessionNode;
  thread?: ThreadRecord;
  workspace?: WorkspaceLease;
}> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/fork`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function startTurn(
  threadId: string,
  input: {
    profileId: string;
    prompt: string;
    model?: string;
    reasoningEffort?: ReasoningEffort;
    mode?: ExecutionMode;
    branchId?: string;
    retryFromUserNodeId?: string;
    hiddenUserPrompt?: boolean;
  },
): Promise<{ ok: boolean; status: string; userNodeId: string }> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/turns`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function cancelTurn(
  threadId: string,
  options?: { reason?: "user_stopped" | "redirect" },
): Promise<{ ok: boolean; cancelledCount: number }> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/cancel`, {
    method: "POST",
    ...(options?.reason
      ? {
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ reason: options.reason }),
        }
      : {}),
  });
}

export function fetchApprovals(): Promise<{ approvals: ApprovalRequest[] }> {
  return requestJson("/api/approvals");
}

export function resolveApproval(
  approvalId: string,
  action: ApprovalDecisionAction,
  note?: string,
): Promise<{ ok: boolean }> {
  return requestJson(`/api/approvals/${encodeURIComponent(approvalId)}/resolve`, {
    method: "POST",
    body: JSON.stringify({ action, note }),
  });
}

export function fetchLiveDiff(threadId: string): Promise<LiveDiffResponse> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/diff`);
}

export function undoChanges(
  threadId: string,
  filePath?: string,
): Promise<{ ok: boolean; restored?: string[] | boolean; deleted?: string[] }> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/undo`, {
    method: "POST",
    body: filePath ? JSON.stringify({ filePath }) : undefined,
  });
}

export function mergeWorktree(threadId: string): Promise<{ ok: boolean; message: string }> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/workspace/merge`, {
    method: "POST",
  });
}

export function discardWorktree(threadId: string): Promise<{ ok: boolean }> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/workspace/discard`, {
    method: "POST",
  });
}

export function runVerify(threadId: string): Promise<{ report: VerifyGateReport }> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/verify`, {
    method: "POST",
  });
}

export function initVerifyConfig(
  threadId: string,
): Promise<{ ok: boolean; configPath: string; checks: Array<{ name: string; command: string[]; required: boolean }> }> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/verify/init`, {
    method: "POST",
  });
}

export function runCritic(threadId: string, goal?: string): Promise<{ review: CriticReviewResult }> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/critic`, {
    method: "POST",
    body: JSON.stringify(goal ? { goal } : {}),
  });
}

export function searchNodes(query: string): Promise<{ hits: SearchHit[] }> {
  return requestJson(`/api/search?q=${encodeURIComponent(query)}`);
}

export function fetchUsage(
  window: UsageWindow = "7d",
  limit = 25,
  refresh = false,
): Promise<UsageReport> {
  const params = new URLSearchParams({
    window,
    limit: String(limit),
  });
  if (refresh) {
    params.set("refresh", "true");
  }
  return requestJson(`/api/usage?${params.toString()}`);
}

export function searchFiles(threadId: string, query: string): Promise<{ files: string[] }> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/files?q=${encodeURIComponent(query)}`);
}

export function execTerminalCommand(
  threadId: string,
  command: string,
): Promise<{ ok: boolean; execId: string }> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/terminal/exec`, {
    method: "POST",
    body: JSON.stringify({ command }),
  });
}

export function killTerminalCommand(threadId: string, execId: string): Promise<{ ok: boolean }> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/terminal/kill`, {
    method: "POST",
    body: JSON.stringify({ execId }),
  });
}

export function openExternal(
  threadId: string,
  target: "folder" | "terminal",
): Promise<{ ok: boolean; directory: string }> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/open-external`, {
    method: "POST",
    body: JSON.stringify({ target }),
  });
}

export function pickFolder(
  initialDirectory?: string,
): Promise<{ cancelled: boolean; path: string | null }> {
  return requestJson("/api/fs/pick-folder", {
    method: "POST",
    body: initialDirectory ? JSON.stringify({ initialDirectory }) : undefined,
  });
}

export function fetchProjects(): Promise<{ projects: ProjectListEntry[] }> {
  return requestJson<{ projects: ProjectListEntry[] }>("/api/projects");
}

export function inspectProject(directory: string): Promise<ProjectInspection> {
  return requestJson<ProjectInspection>(
    `/api/fs/inspect-project?directory=${encodeURIComponent(directory)}`,
  );
}

export function fetchWorkspaceEntries(
  directory: string,
  query: string,
): Promise<{ entries: WorkspaceEntry[] }> {
  const params = new URLSearchParams({ directory });
  if (query.trim()) {
    params.set("q", query.trim());
  }
  return requestJson<{ entries: WorkspaceEntry[] }>(`/api/fs/entries?${params.toString()}`);
}

export function fetchSkills(directory?: string): Promise<{ skills: SkillEntry[] }> {
  const suffix = directory && directory.trim()
    ? `?directory=${encodeURIComponent(directory.trim())}`
    : "";
  return requestJson<{ skills: SkillEntry[] }>(`/api/skills${suffix}`);
}

export function stageAttachment(input: {
  name: string;
  mimeType: string;
  dataBase64: string;
}): Promise<{ path: string; name: string; mimeType: string; sizeBytes: number }> {
  return requestJson("/api/fs/stage-attachment", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function openFolder(
  directory: string,
): Promise<{ ok: boolean; directory: string }> {
  return requestJson("/api/fs/open-folder", {
    method: "POST",
    body: JSON.stringify({ directory }),
  });
}

export function fetchProjectConfig(directory: string): Promise<{ config: ProjectConfig }> {
  return requestJson(`/api/projects/config?directory=${encodeURIComponent(directory)}`);
}

export function updateProjectConfig(patch: {
  directory: string;
  displayName?: string | null;
  additionalDirectories?: string[];
  instructions?: string;
  readRepoAgentsMd?: boolean;
  defaultModel?: string | null;
  defaultEffort?: ReasoningEffort | null;
  defaultMode?: ExecutionMode | null;
}): Promise<{ config: ProjectConfig }> {
  return requestJson("/api/projects/config", {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export function fetchContextBudget(directory?: string): Promise<{ report: ContextBudgetReport }> {
  const query = directory && directory.trim().length > 0
    ? `?directory=${encodeURIComponent(directory.trim())}`
    : "";
  return requestJson(`/api/context/budget${query}`);
}

export function fetchPermissionRules(): Promise<PermissionRulesReport> {
  return requestJson("/api/permissions/rules");
}

export function revokeAlwaysAllowRule(key?: string): Promise<{
  ok: boolean;
  alwaysAllowRules: PermissionRulesReport["alwaysAllowRules"];
}> {
  return requestJson("/api/permissions/always-allow", {
    method: "DELETE",
    body: JSON.stringify(key ? { key } : {}),
  });
}

export function addAlwaysAllowRule(key: string): Promise<{
  ok: boolean;
  key: string;
  alwaysAllowRules: PermissionRulesReport["alwaysAllowRules"];
}> {
  return requestJson("/api/permissions/always-allow", {
    method: "POST",
    body: JSON.stringify({ key }),
  });
}

export function updateAlwaysAllowRule(
  oldKey: string,
  newKey: string,
): Promise<{
  ok: boolean;
  key: string;
  alwaysAllowRules: PermissionRulesReport["alwaysAllowRules"];
}> {
  return requestJson("/api/permissions/always-allow", {
    method: "PATCH",
    body: JSON.stringify({ oldKey, newKey }),
  });
}

export function compactStorage(): Promise<{
  ok: boolean;
  databaseBytesBefore: number;
  databaseBytesAfter: number;
}> {
  return requestJson("/api/storage/compact", {
    method: "POST",
  });
}

export function fetchEnvironments(): Promise<EnvironmentReport> {
  return requestJson("/api/environments");
}

export function fetchSafetyJudgeStatus(): Promise<JudgeStatusReport> {
  return requestJson("/api/permissions/judge");
}

export function downloadSafetyJudgeModel(modelId: string): Promise<JudgeStatusReport> {
  return requestJson("/api/permissions/judge/download", {
    method: "POST",
    body: JSON.stringify({ modelId }),
  });
}

export function cancelSafetyJudgeDownload(modelId: string): Promise<{
  ok: boolean;
  cancelled: boolean;
  status: JudgeStatusReport;
}> {
  return requestJson("/api/permissions/judge/cancel", {
    method: "POST",
    body: JSON.stringify({ modelId }),
  });
}

export function deleteSafetyJudgeModel(modelId: string): Promise<{
  ok: boolean;
  deleted: boolean;
  status: JudgeStatusReport;
  settings: AppSettings;
}> {
  return requestJson(`/api/permissions/judge/${encodeURIComponent(modelId)}`, {
    method: "DELETE",
  });
}

export function testSafetyJudge(command?: string): Promise<JudgeTestResult> {
  return requestJson("/api/permissions/judge/test", {
    method: "POST",
    body: JSON.stringify(command ? { command } : {}),
  });
}

export function clearSafetyJudgeCache(): Promise<{
  ok: boolean;
  cleared: number;
  status: JudgeStatusReport;
}> {
  return requestJson("/api/permissions/judge/cache", {
    method: "DELETE",
  });
}

export function importExternalMcp(): Promise<{
  ok: boolean;
  imported?: number;
  skipped?: number;
  sources?: string[];
}> {
  return requestJson("/api/mcp/import", {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function fetchThreadTasks(threadId: string): Promise<{ tasks: ThreadTask[] }> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/tasks`);
}

export function createThreadTask(
  threadId: string,
  input: { title: string; verifyCommand?: string | null },
): Promise<{ task: ThreadTask }> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/tasks`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function updateThreadTask(
  threadId: string,
  taskId: string,
  patch: {
    title?: string;
    status?: ThreadTaskStatus;
    verifyCommand?: string | null;
    lastEvidence?: string | null;
  },
): Promise<{ task: ThreadTask }> {
  return requestJson(
    `/api/threads/${encodeURIComponent(threadId)}/tasks/${encodeURIComponent(taskId)}`,
    {
      method: "PATCH",
      body: JSON.stringify(patch),
    },
  );
}

export function deleteThreadTask(
  threadId: string,
  taskId: string,
): Promise<{ ok: boolean }> {
  return requestJson(
    `/api/threads/${encodeURIComponent(threadId)}/tasks/${encodeURIComponent(taskId)}`,
    { method: "DELETE" },
  );
}

export function fetchBackgroundTasks(): Promise<{
  tasks: BackgroundTaskRecord[];
  maxConcurrent?: number;
}> {
  return requestJson("/api/background-tasks");
}

export function fetchBackgroundTaskLogs(
  taskId: string,
  lines = 30,
): Promise<{ taskId: string; lines: string[] }> {
  return requestJson(
    `/api/background-tasks/${encodeURIComponent(taskId)}/logs?lines=${encodeURIComponent(String(lines))}`,
  );
}

export function killBackgroundTask(taskId: string): Promise<{ ok: boolean }> {
  return requestJson(`/api/background-tasks/${encodeURIComponent(taskId)}/kill`, {
    method: "POST",
  });
}

export function sendBackgroundTaskInputApi(
  taskId: string,
  input: string,
): Promise<{ ok: boolean; error?: string }> {
  return requestJson(`/api/background-tasks/${encodeURIComponent(taskId)}/input`, {
    method: "POST",
    body: JSON.stringify({ input }),
  });
}

export function createScheduleApi(input: {
  threadId: string;
  branchId?: string;
  durationSeconds?: number;
  cronExpression?: string;
  prompt: string;
  executionMode?: "in_thread" | "isolated";
  profileId?: string | null;
  model?: string | null;
  expiresInHours?: number | null;
}): Promise<{ schedule: ScheduleRecord }> {
  return requestJson<{ schedule: ScheduleRecord }>("/api/schedules", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function fetchActivity(): Promise<ActivitySnapshot> {
  return requestJson<ActivitySnapshot>("/api/activity");
}

export function cancelScheduleApi(scheduleId: string): Promise<{ ok: boolean }> {
  return requestJson(`/api/schedules/${encodeURIComponent(scheduleId)}`, {
    method: "DELETE",
  });
}

export function pauseScheduleApi(scheduleId: string): Promise<{ ok: boolean }> {
  return requestJson(`/api/schedules/${encodeURIComponent(scheduleId)}/pause`, {
    method: "POST",
  });
}

export function resumeScheduleApi(scheduleId: string): Promise<{ ok: boolean }> {
  return requestJson(`/api/schedules/${encodeURIComponent(scheduleId)}/resume`, {
    method: "POST",
  });
}

export function fetchWorkspaceFile(
  threadId: string,
  relativePath: string,
): Promise<WorkspaceFileView> {
  return requestJson(
    `/api/threads/${encodeURIComponent(threadId)}/file?path=${encodeURIComponent(relativePath)}`,
  );
}

export function readLocalFile(
  filePath: string,
  threadId?: string | null,
): Promise<WorkspaceFileView> {
  const params = new URLSearchParams({ path: filePath });
  if (threadId && threadId.trim()) {
    params.set("threadId", threadId.trim());
  }
  return requestJson(`/api/fs/read-file?${params.toString()}`);
}

export function revealOrOpenFile(
  filePath: string,
  action: "reveal" | "open",
  threadId?: string | null,
): Promise<{ ok: boolean; path: string; action: "reveal" | "open" }> {
  return requestJson("/api/fs/reveal-file", {
    method: "POST",
    body: JSON.stringify({
      path: filePath,
      action,
      ...(threadId && threadId.trim() ? { threadId: threadId.trim() } : {}),
    }),
  });
}

export function buildRawFileUrl(
  filePath: string,
  threadId?: string | null,
): string {
  const params = new URLSearchParams({ path: filePath });
  if (threadId && threadId.trim()) {
    params.set("threadId", threadId.trim());
  }
  return `/api/fs/raw-file?${params.toString()}`;
}

export async function exportThread(
  threadId: string,
  format: "md" | "jsonl",
): Promise<string> {
  const response = await fetch(
    `/api/threads/${encodeURIComponent(threadId)}/export?format=${format}`,
    { credentials: "include" },
  );
  if (!response.ok) {
    throw new ApiError(response.status, `export_failed_${response.status}`);
  }
  return response.text();
}

export async function issueWsTicket(): Promise<string> {
  const data = await requestJson<{ ticket: string }>("/api/auth/ws-ticket", {
    method: "POST",
  });
  return data.ticket;
}

export function connectDaemonSocket(handlers: {
  onOpen: () => void;
  onEvent: (event: Record<string, unknown>) => void;
  onClose: () => void;
}): { close: () => void } {
  let disposed = false;
  let activeSocket: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let retryAttempt = 0;

  const openSocket = async () => {
    if (disposed) {
      return;
    }
    try {
      const ticket = await issueWsTicket();
      if (disposed) {
        return;
      }
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const socket = new WebSocket(`${protocol}//${window.location.host}/ws?ticket=${ticket}`);
      activeSocket = socket;

      socket.onopen = () => {
        retryAttempt = 0;
        handlers.onOpen();
      };

      socket.onmessage = (messageEvent) => {
        try {
          const parsed = JSON.parse(String(messageEvent.data)) as Record<string, unknown>;
          if (parsed["type"] === "event_batch" && Array.isArray(parsed["events"])) {
            for (const nested of parsed["events"]) {
              if (nested && typeof nested === "object") {
                handlers.onEvent(nested as Record<string, unknown>);
              }
            }
            return;
          }
          handlers.onEvent(parsed);
        } catch {
          // Ignore malformed WS frame.
        }
      };

      socket.onclose = () => {
        if (disposed) {
          return;
        }
        handlers.onClose();
        const delayMs = Math.min(8000, 1000 * 2 ** retryAttempt);
        retryAttempt += 1;
        reconnectTimer = setTimeout(() => {
          void openSocket();
        }, delayMs);
      };

      socket.onerror = () => {
        socket.close();
      };
    } catch {
      if (disposed) {
        return;
      }
      handlers.onClose();
      const delayMs = Math.min(8000, 1000 * 2 ** retryAttempt);
      retryAttempt += 1;
      reconnectTimer = setTimeout(() => {
        void openSocket();
      }, delayMs);
    }
  };

  void openSocket();

  return {
    close() {
      disposed = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
      }
      activeSocket?.close();
    },
  };
}

export function fetchThreadPromptSuggestion(threadId: string): Promise<{
  suggestion: string | null;
  branchId: string | null;
  turnId: string | null;
}> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/prompt-suggestion`);
}

export function fetchPromptHistory(params: {
  prefix?: string;
  threadId?: string | null;
  cwd?: string | null;
  limit?: number;
}): Promise<{ items: string[] }> {
  const search = new URLSearchParams();
  if (params.prefix) {
    search.set("prefix", params.prefix);
  }
  if (params.threadId) {
    search.set("threadId", params.threadId);
  }
  if (params.cwd) {
    search.set("cwd", params.cwd);
  }
  if (typeof params.limit === "number") {
    search.set("limit", String(params.limit));
  }
  const query = search.toString();
  return requestJson(`/api/prompt-history${query ? `?${query}` : ""}`);
}

export function fetchMemoryState(): Promise<import("./types").MemoryStateResponse> {
  return requestJson("/api/memory");
}

export function updateMemoryContent(
  target: "memory" | "user",
  content: string,
): Promise<import("./types").MemoryWriteResponse> {
  return requestJson("/api/memory", {
    method: "PUT",
    body: JSON.stringify({ target, content }),
  });
}

export function fetchLearningState(options?: {
  projectKey?: string;
  status?: "candidate" | "active" | "archived";
  limit?: number;
}): Promise<import("./types").LearningStateResponse> {
  const params = new URLSearchParams();
  if (options?.projectKey) {
    params.set("projectKey", options.projectKey);
  }
  if (options?.status) {
    params.set("status", options.status);
  }
  if (typeof options?.limit === "number") {
    params.set("limit", String(options.limit));
  }
  const query = params.toString();
  return requestJson(`/api/learning${query ? `?${query}` : ""}`);
}

export function runAutoDream(options?: {
  projectKey?: string;
}): Promise<import("./types").AutoDreamResponse> {
  return requestJson("/api/learning/dream", {
    method: "POST",
    body: JSON.stringify(options ?? {}),
  });
}

export function promoteLearningEntry(
  entryId: string,
): Promise<{ entry: import("./types").LearningEntryItem }> {
  return requestJson(`/api/learning/${encodeURIComponent(entryId)}/promote`, {
    method: "POST",
  });
}

export function archiveLearningEntry(
  entryId: string,
): Promise<{ entry: import("./types").LearningEntryItem }> {
  return requestJson(`/api/learning/${encodeURIComponent(entryId)}/archive`, {
    method: "POST",
  });
}

export function rollbackLearningLedger(
  ledgerId: string,
): Promise<{ entry: import("./types").LearningEntryItem }> {
  return requestJson(`/api/learning/rollback/${encodeURIComponent(ledgerId)}`, {
    method: "POST",
  });
}

export function fetchSkillLedger(
  limit = 50,
): Promise<{ entries: import("./types").SkillLedgerItem[] }> {
  return requestJson(`/api/skills/ledger?limit=${encodeURIComponent(String(limit))}`);
}

export function rollbackSkill(
  slug: string,
): Promise<{ ok: boolean; filePath?: string; ledgerId?: string; reason?: string }> {
  return requestJson(`/api/skills/${encodeURIComponent(slug)}/rollback`, {
    method: "POST",
  });
}

export function fetchExtensions(cwd?: string): Promise<import("./types").ExtensionsResponse> {
  const suffix = cwd && cwd.trim() ? `?cwd=${encodeURIComponent(cwd.trim())}` : "";
  return requestJson(`/api/extensions${suffix}`);
}

export function createLearningEntry(input: {
  projectKey?: string;
  kind: "episode" | "rule" | "anti_pattern";
  title: string;
  content: string;
  failureSignature?: string;
}): Promise<{ entry: import("./types").LearningEntryItem }> {
  return requestJson("/api/learning", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function updateLearningEntry(
  entryId: string,
  patch: {
    title?: string;
    content?: string;
    kind?: "episode" | "rule" | "anti_pattern";
    failureSignature?: string;
  },
): Promise<{ entry: import("./types").LearningEntryItem }> {
  return requestJson(`/api/learning/${encodeURIComponent(entryId)}`, {
    method: "PUT",
    body: JSON.stringify(patch),
  });
}

export function manageSkillEntry(input: {
  slug: string;
  scope: "project" | "global";
  action: "create" | "patch";
  projectDirectory?: string;
  content?: string;
  oldText?: string;
  text?: string;
  allowGlobalWrite?: boolean;
}): Promise<{
  ok: boolean;
  filePath?: string;
  humanModified?: boolean;
  proposedContent?: string;
  ledgerId?: string;
  reason?: string;
}> {
  return requestJson("/api/skills/manage", {
    method: "POST",
    body: JSON.stringify(input),
  });
}
