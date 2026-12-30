import type { GitShipStatusResponse, LiveDiffResponse } from "../types";
import { requestJson } from "./client";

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
