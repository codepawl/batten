import {
  commitWorkspaceChanges,
  getGitShipStatus,
  invalidateLiveDiffCache,
  pushAndCreatePullRequest,
  restoreTurnSnapshot,
  revertDiffHunk,
  suggestCommitMessage,
} from "@batten/core";
import { parseJsonBody } from "../http-utils";
import {
  GitCommitBodySchema,
  GitPrBodySchema,
  RevertDiffHunkBodySchema,
  TimeTravelUndoBodySchema,
} from "../schemas";
import type { DaemonContext, RouteRequestContext } from "../types";

export async function handleGitTimeTravelRoutes(
  ctx: DaemonContext,
  req: RouteRequestContext,
): Promise<Response | undefined> {
  const { services, ops } = ctx;
  const { request, pathname, reply } = req;

  const gitStatusMatch = /^\/api\/threads\/([^/]+)\/git\/status$/.exec(pathname);
  if (gitStatusMatch && request.method === "GET") {
    const threadId = decodeURIComponent(gitStatusMatch[1] ?? "");
    const thread = services.store.getThread(threadId);
    if (!thread) {
      return reply({ error: "thread_not_found" }, 404);
    }
    const status = await getGitShipStatus(thread.workingDirectory);
    const suggestedMessage = status.isGitRepo
      ? suggestCommitMessage(thread.workingDirectory)
      : "";
    return reply({ ...status, suggestedMessage });
  }

  const revertHunkMatch = /^\/api\/threads\/([^/]+)\/diff\/revert-hunk$/.exec(pathname);
  if (revertHunkMatch && request.method === "POST") {
    const threadId = decodeURIComponent(revertHunkMatch[1] ?? "");
    const thread = services.store.getThread(threadId);
    if (!thread) {
      return reply({ error: "thread_not_found" }, 404);
    }
    const bodyResult = await parseJsonBody(request, RevertDiffHunkBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    const outcome = revertDiffHunk(
      thread.workingDirectory,
      bodyResult.data.filePath,
      bodyResult.data.hunkPatch,
    );
    if (!outcome.reverted) {
      return reply({ error: outcome.message }, 400);
    }
    invalidateLiveDiffCache(thread.workingDirectory);
    ops.broadcast({ type: "workspace_updated", threadId, action: "hunk_reverted" });
    return reply({ ok: true, message: outcome.message });
  }

  const gitCommitMatch = /^\/api\/threads\/([^/]+)\/git\/commit$/.exec(pathname);
  if (gitCommitMatch && request.method === "POST") {
    const threadId = decodeURIComponent(gitCommitMatch[1] ?? "");
    const thread = services.store.getThread(threadId);
    if (!thread) {
      return reply({ error: "thread_not_found" }, 404);
    }
    const bodyResult = await parseJsonBody(request, GitCommitBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    try {
      const result = commitWorkspaceChanges(thread.workingDirectory, bodyResult.data);
      invalidateLiveDiffCache(thread.workingDirectory);
      ops.broadcast({ type: "workspace_updated", threadId, action: "committed" });
      return reply(result);
    } catch (commitError) {
      return reply(
        { error: commitError instanceof Error ? commitError.message : String(commitError) },
        400,
      );
    }
  }

  const gitPrMatch = /^\/api\/threads\/([^/]+)\/git\/pr$/.exec(pathname);
  if (gitPrMatch && request.method === "POST") {
    const threadId = decodeURIComponent(gitPrMatch[1] ?? "");
    const thread = services.store.getThread(threadId);
    if (!thread) {
      return reply({ error: "thread_not_found" }, 404);
    }
    const bodyResult = await parseJsonBody(request, GitPrBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    const result = await pushAndCreatePullRequest(thread.workingDirectory, bodyResult.data);
    if (!result.pushed) {
      return reply({ error: result.error ?? "Push failed", ...result }, 400);
    }
    invalidateLiveDiffCache(thread.workingDirectory);
    ops.broadcast({ type: "workspace_updated", threadId, action: "pushed" });
    return reply(result);
  }

  const timeTravelUndoMatch = /^\/api\/threads\/([^/]+)\/time-travel\/undo$/.exec(pathname);
  if (timeTravelUndoMatch && request.method === "POST") {
    const threadId = decodeURIComponent(timeTravelUndoMatch[1] ?? "");
    const thread = services.store.getThread(threadId);
    if (!thread) {
      return reply({ error: "thread_not_found" }, 404);
    }
    const bodyResult = await parseJsonBody(request, TimeTravelUndoBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    const undone = services.store.undoLatestTurnCheckpoint(
      threadId,
      thread.activeBranchId,
      bodyResult.data.targetUserNodeId,
    );
    if (!undone) {
      return reply({ error: "nothing_to_undo" }, 404);
    }
    await ops.invalidateBranchInstances(threadId, thread.activeBranchId, { clearHibernated: true });
    let filesRestored = false;
    if (undone.checkpoint.preSnapshotRef) {
      const restoreResult = restoreTurnSnapshot(
        thread.workingDirectory,
        undone.checkpoint.preSnapshotRef,
      );
      filesRestored = restoreResult.restored;
    }
    const nodes = services.store.getBranchNodes(threadId, thread.activeBranchId);
    ops.broadcast({
      type: "branch_truncated",
      threadId,
      branchId: thread.activeBranchId,
      nodes,
    });
    invalidateLiveDiffCache(thread.workingDirectory);
    ops.broadcast({ type: "workspace_updated", threadId, action: "time_travel_undo" });
    return reply({
      ok: true,
      checkpointId: undone.checkpoint.id,
      promptText: undone.checkpoint.promptText,
      undoneCount: undone.undoneCount,
      filesRestored,
      nodes,
    });
  }

  const timeTravelRedoMatch = /^\/api\/threads\/([^/]+)\/time-travel\/redo$/.exec(pathname);
  if (timeTravelRedoMatch && request.method === "POST") {
    const threadId = decodeURIComponent(timeTravelRedoMatch[1] ?? "");
    const thread = services.store.getThread(threadId);
    if (!thread) {
      return reply({ error: "thread_not_found" }, 404);
    }
    const redone = services.store.redoLatestTurnCheckpoint(threadId, thread.activeBranchId);
    if (!redone) {
      return reply({ error: "nothing_to_redo" }, 404);
    }
    await ops.invalidateBranchInstances(threadId, thread.activeBranchId, { clearHibernated: true });
    let filesRestored = false;
    if (redone.checkpoint.postSnapshotRef) {
      const restoreResult = restoreTurnSnapshot(
        thread.workingDirectory,
        redone.checkpoint.postSnapshotRef,
      );
      filesRestored = restoreResult.restored;
    }
    const nodes = services.store.getBranchNodes(threadId, thread.activeBranchId);
    ops.broadcast({
      type: "branch_truncated",
      threadId,
      branchId: thread.activeBranchId,
      nodes,
    });
    invalidateLiveDiffCache(thread.workingDirectory);
    ops.broadcast({ type: "workspace_updated", threadId, action: "time_travel_redo" });
    return reply({
      ok: true,
      checkpointId: redone.checkpoint.id,
      restoredCount: redone.restoredCount,
      filesRestored,
      nodes,
    });
  }

  return undefined;
}
