import type {
  BranchRecord,
  CriticReviewResult,
  ExecutionMode,
  ReasoningEffort,
  SearchHit,
  SessionNode,
  SwarmPreset,
  SwarmRunRecord,
  ThreadRecord,
  ThreadTask,
  ThreadTaskStatus,
  VerifyGateReport,
  WorkspaceLease,
  WorkspaceMode,
} from "../types";
import { ApiError, requestJson } from "./client";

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
): Promise<{ runs: SwarmRunRecord[] }> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/swarm`);
}

export function runThreadSwarm(
  threadId: string,
  input: {
    goal: string;
    preset?: SwarmPreset;
    maxParallelWorkers?: number;
    plannerProviderId?: string;
    plannerModel?: string;
    workerProviderId?: string;
    workerModel?: string;
    verifierProviderId?: string;
    verifierModel?: string;
  },
): Promise<{ ok: boolean; swarm: SwarmRunRecord }> {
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
    smartMode?: boolean;
    backupProfileId?: string | null;
    backupModel?: string | null;
    crossCheck?: boolean;
    checkerProfileId?: string | null;
    checkerModel?: string | null;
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
