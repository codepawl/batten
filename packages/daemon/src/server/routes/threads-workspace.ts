import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import {
  buildContextBridgePacket,
  collectLiveDiffAsync,
  invalidateLiveDiffCache,
  type BranchRecord,
} from "@batten/core";
import {
  buildShellArgs,
  listWorkspaceFiles,
  spawnDetachedExternal,
} from "../helpers/project-fs";
import {
  isLoopbackAddress,
  parseJsonBody,
  parseOptionalJsonBody,
} from "../http-utils";
import {
  CreateThreadBodySchema,
  OpenExternalBodySchema,
  PatchThreadBodySchema,
  TerminalExecBodySchema,
  TerminalKillBodySchema,
  UndoBodySchema,
} from "../schemas";
import type { DaemonContext, RouteRequestContext } from "../types";

export async function handleThreadsWorkspaceRoutes(
  ctx: DaemonContext,
  req: RouteRequestContext,
): Promise<Response | undefined> {
  const { config, state, services, ops } = ctx;
  const { request, requestUrl, pathname, reply } = req;

  if (pathname === "/api/threads" && request.method === "GET") {
    const threads = services.store.listThreads();
    const branchesByThread: Record<string, BranchRecord[]> = {};
    for (const thread of threads) {
      branchesByThread[thread.id] = services.store.listBranches(thread.id);
    }
    return reply({ threads, branchesByThread });
  }

  if (pathname === "/api/threads" && request.method === "POST") {
    const bodyResult = await parseJsonBody(request, CreateThreadBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    const targetDirectory =
      bodyResult.data.workingDirectory?.trim() ||
      state.currentSettings.defaultWorkingDirectory?.trim() ||
      config.defaultScratchDirectory;
    if (resolve(targetDirectory) === config.defaultScratchDirectory) {
      mkdirSync(config.defaultScratchDirectory, { recursive: true });
    }
    const threadId = `thread-${randomUUID()}`;
    let lease;
    try {
      lease = services.workspaceManager.acquire({
        threadId,
        workingDirectory: targetDirectory,
        requestedMode: bodyResult.data.workspaceMode,
      });
    } catch (workspaceError) {
      return reply(
        { error: workspaceError instanceof Error ? workspaceError.message : String(workspaceError) },
        400,
      );
    }
    const thread = services.store.createThread({
      id: threadId,
      title: bodyResult.data.title,
      workingDirectory: lease.effectiveDirectory,
      workspaceMode: lease.mode,
      lastProfileId: bodyResult.data.lastProfileId ?? null,
      lastModel: bodyResult.data.lastModel ?? null,
      lastEffort: bodyResult.data.lastEffort ?? null,
    });
    return reply({ thread, workspace: lease }, 201);
  }

  if (pathname === "/api/search" && request.method === "GET") {
    const queryText = requestUrl.searchParams.get("q") ?? "";
    return reply({ hits: services.store.searchText(queryText) });
  }

  const threadDetailMatch = /^\/api\/threads\/([^/]+)$/.exec(pathname);
  if (threadDetailMatch) {
    const threadId = decodeURIComponent(threadDetailMatch[1] ?? "");
    if (request.method === "GET") {
      const thread = services.store.getThread(threadId);
      if (!thread) {
        return reply({ error: "thread_not_found" }, 404);
      }
      return reply({ thread, branches: services.store.listBranches(threadId) });
    }
    if (request.method === "PATCH") {
      const bodyResult = await parseJsonBody(request, PatchThreadBodySchema);
      if (!bodyResult.ok) {
        return reply(
          {
            error: bodyResult.error.startsWith("invalid_json")
              ? "invalid_json"
              : bodyResult.error,
          },
          400,
        );
      }
      const existingThread = services.store.getThread(threadId);
      if (!existingThread) {
        return reply({ error: "thread_not_found" }, 404);
      }
      const patchPayload = { ...bodyResult.data };
      if (
        bodyResult.data.workingDirectory &&
        resolve(bodyResult.data.workingDirectory) !== resolve(existingThread.workingDirectory)
      ) {
        const nextDir = resolve(bodyResult.data.workingDirectory);
        if (!existsSync(nextDir) || !statSync(nextDir).isDirectory()) {
          return reply({ error: "directory_not_found" }, 400);
        }
        services.workspaceManager.release(threadId);
        let lease;
        try {
          lease = services.workspaceManager.acquire({
            threadId,
            workingDirectory: nextDir,
            requestedMode: existingThread.workspaceMode,
          });
        } catch (workspaceError) {
          try {
            services.workspaceManager.acquire({
              threadId,
              workingDirectory: existingThread.workingDirectory,
              requestedMode: existingThread.workspaceMode,
            });
          } catch {
            // Best-effort restore of previous lease.
          }
          return reply(
            {
              error:
                workspaceError instanceof Error ? workspaceError.message : String(workspaceError),
            },
            400,
          );
        }
        for (const [key, instance] of state.activeInstances) {
          if (key.startsWith(`${threadId}:`)) {
            state.activeInstances.delete(key);
            state.instanceLastActiveAt.delete(key);
            await instance.dispose().catch(() => {});
          }
        }
        for (const key of Array.from(state.hibernatedSessionIds.keys())) {
          if (key.startsWith(`${threadId}:`)) {
            state.hibernatedSessionIds.delete(key);
          }
        }
        const existingBranchNodes = services.store.getBranchNodes(
          threadId,
          existingThread.activeBranchId,
        );
        if (existingBranchNodes.length > 0) {
          const lastProfileNode = [...existingBranchNodes]
            .reverse()
            .find((node) => typeof node.profileId === "string" && node.profileId.length > 0);
          if (lastProfileNode && lastProfileNode.profileId) {
            const bridgePacket = buildContextBridgePacket({
              store: services.store,
              threadId,
              sourceBranchId: existingThread.activeBranchId,
              sourceNodeId: lastProfileNode.id,
              sourceProfileId: lastProfileNode.profileId,
              targetProfileId: lastProfileNode.profileId,
              workingDirectory: lease.effectiveDirectory,
              includeGitDiff: true,
            });
            const handoffNode = services.store.appendNode({
              threadId,
              branchId: existingThread.activeBranchId,
              kind: "handoff_checkpoint",
              profileId: lastProfileNode.profileId,
              searchText: bridgePacket.goal,
              payload: {
                ...(bridgePacket as unknown as Record<string, unknown>),
                directoryChanged: true,
                targetDirectory: lease.effectiveDirectory,
              },
            });
            ops.broadcast({
              type: "handoff_created",
              threadId,
              branchId: existingThread.activeBranchId,
              node: handoffNode,
            });
          }
        }
        patchPayload.workingDirectory = lease.effectiveDirectory;
      }
      const updated = services.store.updateThreadMetadata(threadId, patchPayload);
      if (!updated) {
        return reply({ error: "thread_not_found" }, 404);
      }
      ops.broadcast({ type: "thread_updated", thread: updated });
      return reply({ thread: updated });
    }
    if (request.method === "DELETE") {
      const branches = services.store.listBranches(threadId);
      for (const branch of branches) {
        services.approvalEngine.resetBranch(threadId, branch.id);
        state.activeTurns.delete(`${threadId}:${branch.id}`);
      }
      for (const [key, instance] of state.activeInstances) {
        if (key.startsWith(`${threadId}:`)) {
          state.activeInstances.delete(key);
          await instance.dispose().catch(() => {});
        }
      }
      ops.clearPendingApprovalsForScope(threadId);
      services.workspaceManager.release(threadId);
      const deleted = services.store.deleteThread(threadId);
      if (!deleted) {
        return reply({ error: "thread_not_found" }, 404);
      }
      return reply({ ok: true });
    }
  }

  const workspaceMatch = /^\/api\/threads\/([^/]+)\/workspace$/.exec(pathname);
  if (workspaceMatch && request.method === "GET") {
    const threadId = decodeURIComponent(workspaceMatch[1] ?? "");
    const thread = services.store.getThread(threadId);
    if (!thread) {
      return reply({ error: "thread_not_found" }, 404);
    }
    const lease = services.workspaceManager.getLease(threadId);
    if (lease) {
      return reply({ workspace: lease });
    }
    return reply({
      workspace: {
        threadId: thread.id,
        mode: thread.workspaceMode,
        originalDirectory: thread.workingDirectory,
        effectiveDirectory: thread.workingDirectory,
        repoRoot: null,
        worktreePath: null,
        branchName: null,
        undoDir: null,
        snapshotCount: 0,
        createdAt: thread.createdAt,
      },
    });
  }

  const undoMatch = /^\/api\/threads\/([^/]+)\/undo$/.exec(pathname);
  if (undoMatch && request.method === "POST") {
    const threadId = decodeURIComponent(undoMatch[1] ?? "");
    const thread = services.store.getThread(threadId);
    if (!thread) {
      return reply({ error: "thread_not_found" }, 404);
    }
    const bodyResult = await parseOptionalJsonBody(request, UndoBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    const filePath = bodyResult.data.filePath;
    try {
      if (filePath) {
        const result = services.workspaceManager.undoFile(
          threadId,
          filePath,
          thread.workingDirectory,
        );
        return reply({ ok: true, filePath, ...result });
      }
      const result = services.workspaceManager.undo(threadId);
      return reply({ ok: true, ...result });
    } catch (undoError) {
      return reply(
        { error: undoError instanceof Error ? undoError.message : String(undoError) },
        400,
      );
    }
  }

  const diffMatch = /^\/api\/threads\/([^/]+)\/diff$/.exec(pathname);
  if (diffMatch && request.method === "GET") {
    const threadId = decodeURIComponent(diffMatch[1] ?? "");
    const thread = services.store.getThread(threadId);
    if (!thread) {
      return reply({ error: "thread_not_found" }, 404);
    }
    const liveDiff = await collectLiveDiffAsync(thread.workingDirectory);
    let files = liveDiff.files;
    let totalAdditions = liveDiff.totalAdditions;
    let totalDeletions = liveDiff.totalDeletions;
    if (!liveDiff.isGitRepo && files.length === 0) {
      const nodes = services.store.getBranchNodes(threadId, thread.activeBranchId);
      const byFile = new Map<string, (typeof files)[number]>();
      const totalDeletionsByFile = new Map<string, number>();
      for (const node of nodes) {
        if (node.kind !== "file_diff") {
          continue;
        }
        const filePath = String(node.payload["filePath"] ?? "unknown");
        const patch = String(node.payload["patch"] ?? "");
        const additions = Number(node.payload["additions"] ?? 0);
        const deletions = Number(node.payload["deletions"] ?? 0);
        const safeAdditions = Number.isFinite(additions) ? additions : 0;
        const safeDeletions = Number.isFinite(deletions) ? deletions : 0;
        totalDeletionsByFile.set(
          filePath,
          (totalDeletionsByFile.get(filePath) ?? 0) + safeDeletions,
        );
        byFile.set(filePath, {
          filePath,
          status: "modified",
          additions: safeAdditions,
          deletions: safeDeletions,
          patch,
          truncated: false,
        });
      }
      files = Array.from(byFile.values()).filter((entry) => {
        const resolvedPath = isAbsolute(entry.filePath)
          ? entry.filePath
          : resolve(thread.workingDirectory, entry.filePath);
        const recordedDeletions = totalDeletionsByFile.get(entry.filePath) ?? 0;
        if (!existsSync(resolvedPath) && recordedDeletions === 0) {
          return false;
        }
        return true;
      });
      totalAdditions = files.reduce((sum, entry) => sum + entry.additions, 0);
      totalDeletions = files.reduce((sum, entry) => sum + entry.deletions, 0);
    }
    return reply({
      isGitRepo: liveDiff.isGitRepo,
      repoRoot: liveDiff.repoRoot,
      files,
      totalAdditions,
      totalDeletions,
      workspace: services.workspaceManager.getLease(threadId) ?? null,
    });
  }

  const mergeWorkspaceMatch = /^\/api\/threads\/([^/]+)\/workspace\/merge$/.exec(pathname);
  if (mergeWorkspaceMatch && request.method === "POST") {
    const threadId = decodeURIComponent(mergeWorkspaceMatch[1] ?? "");
    const thread = services.store.getThread(threadId);
    if (!thread) {
      return reply({ error: "thread_not_found" }, 404);
    }
    try {
      const result = services.workspaceManager.mergeWorktree(threadId);
      invalidateLiveDiffCache(thread.workingDirectory);
      ops.broadcast({ type: "workspace_updated", threadId, action: "merged", result });
      return reply({ ok: true, ...result });
    } catch (mergeError) {
      return reply(
        { error: mergeError instanceof Error ? mergeError.message : String(mergeError) },
        400,
      );
    }
  }

  const discardWorkspaceMatch = /^\/api\/threads\/([^/]+)\/workspace\/discard$/.exec(pathname);
  if (discardWorkspaceMatch && request.method === "POST") {
    const threadId = decodeURIComponent(discardWorkspaceMatch[1] ?? "");
    const thread = services.store.getThread(threadId);
    if (!thread) {
      return reply({ error: "thread_not_found" }, 404);
    }
    try {
      const result = services.workspaceManager.discardWorktree(threadId);
      invalidateLiveDiffCache(thread.workingDirectory);
      ops.broadcast({ type: "workspace_updated", threadId, action: "discarded", result });
      return reply({ ok: true, ...result });
    } catch (discardError) {
      return reply(
        { error: discardError instanceof Error ? discardError.message : String(discardError) },
        400,
      );
    }
  }

  const filesMatch = /^\/api\/threads\/([^/]+)\/files$/.exec(pathname);
  if (filesMatch && request.method === "GET") {
    const threadId = decodeURIComponent(filesMatch[1] ?? "");
    const thread = services.store.getThread(threadId);
    if (!thread) {
      return reply({ error: "thread_not_found" }, 404);
    }
    const query = requestUrl.searchParams.get("q") ?? "";
    return reply({ files: listWorkspaceFiles(thread.workingDirectory, query) });
  }

  const terminalExecMatch = /^\/api\/threads\/([^/]+)\/terminal\/exec$/.exec(pathname);
  if (terminalExecMatch && request.method === "POST") {
    const threadId = decodeURIComponent(terminalExecMatch[1] ?? "");
    const thread = services.store.getThread(threadId);
    if (!thread) {
      return reply({ error: "thread_not_found" }, 404);
    }
    const bodyResult = await parseJsonBody(request, TerminalExecBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    const execId = `term-${randomUUID().slice(0, 8)}`;
    const cwd = bodyResult.data.cwd
      ? resolve(thread.workingDirectory, bodyResult.data.cwd)
      : thread.workingDirectory;
    const shellArgs = buildShellArgs(bodyResult.data.command, state.currentSettings.defaultShell);
    const effectiveGuardPath = ops.resolveEffectiveGuardBinaryPath();
    const spawnArgs =
      effectiveGuardPath && existsSync(effectiveGuardPath)
        ? [effectiveGuardPath, "run", "--parent-pid", String(process.pid), "--", ...shellArgs]
        : shellArgs;
    const subprocess = Bun.spawn(spawnArgs, {
      cwd,
      env: ops.resolveEffectiveEnv(),
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    state.activeTerminals.set(execId, { execId, threadId, subprocess });
    const pumpStream = async (
      readable: ReadableStream<Uint8Array>,
      stream: "stdout" | "stderr",
    ) => {
      const reader = readable.getReader();
      const streamDecoder = new TextDecoder();
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) {
            break;
          }
          const chunk = streamDecoder.decode(value, { stream: true });
          if (chunk.length > 0) {
            ops.broadcast({ type: "terminal_output", threadId, execId, stream, chunk });
          }
        }
      } finally {
        reader.releaseLock();
      }
    };
    void Promise.all([
      pumpStream(subprocess.stdout, "stdout"),
      pumpStream(subprocess.stderr, "stderr"),
      subprocess.exited,
    ])
      .then(([, , exitCode]) => {
        ops.broadcast({ type: "terminal_exit", threadId, execId, exitCode });
      })
      .finally(() => {
        state.activeTerminals.delete(execId);
      });
    return reply({ ok: true, execId }, 202);
  }

  const terminalKillMatch = /^\/api\/threads\/([^/]+)\/terminal\/kill$/.exec(pathname);
  if (terminalKillMatch && request.method === "POST") {
    const bodyResult = await parseJsonBody(request, TerminalKillBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    const entry = state.activeTerminals.get(bodyResult.data.execId);
    if (!entry) {
      return reply({ error: "terminal_not_found" }, 404);
    }
    try {
      entry.subprocess.kill();
    } catch {
      // Process already exited.
    }
    state.activeTerminals.delete(bodyResult.data.execId);
    return reply({ ok: true });
  }

  const openExternalMatch = /^\/api\/threads\/([^/]+)\/open-external$/.exec(pathname);
  if (openExternalMatch && request.method === "POST") {
    const threadId = decodeURIComponent(openExternalMatch[1] ?? "");
    const thread = services.store.getThread(threadId);
    if (!thread) {
      return reply({ error: "thread_not_found" }, 404);
    }
    const bodyResult = await parseJsonBody(request, OpenExternalBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    if (!isLoopbackAddress(requestUrl.hostname)) {
      return reply({ error: "local_host_only", directory: thread.workingDirectory }, 403);
    }
    try {
      spawnDetachedExternal(
        bodyResult.data.target,
        thread.workingDirectory,
        state.currentSettings.defaultShell,
      );
      return reply({ ok: true, directory: thread.workingDirectory });
    } catch (openError) {
      return reply(
        { error: openError instanceof Error ? openError.message : String(openError) },
        500,
      );
    }
  }

  return undefined;
}
