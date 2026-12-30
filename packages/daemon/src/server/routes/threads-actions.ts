import { randomUUID } from "node:crypto";
import {
  DEFAULT_CRITIC_OPTIONS,
  detectDefaultVerifyChecks,
  forkThreadWithBridge,
  runCrossVendorCritic,
  runVerifyGate,
  writeDefaultVerifyConfig,
  type CriticExecutionAdapter,
} from "@batten/core";
import { applyCorsHeaders, parseJsonBody } from "../http-utils";
import {
  AppendNodeBodySchema,
  CriticBodySchema,
  ForkThreadBodySchema,
  SwitchBranchBodySchema,
} from "../schemas";
import type { DaemonContext, RouteRequestContext } from "../types";

export async function handleThreadsActionRoutes(
  ctx: DaemonContext,
  req: RouteRequestContext,
): Promise<Response | undefined> {
  const { services, ops } = ctx;
  const { request, requestUrl, pathname, originHeader, reply } = req;

  const verifyInitMatch = /^\/api\/threads\/([^/]+)\/verify\/init$/.exec(pathname);
  if (verifyInitMatch && request.method === "POST") {
    const threadId = decodeURIComponent(verifyInitMatch[1] ?? "");
    const thread = services.store.getThread(threadId);
    if (!thread) {
      return reply({ error: "thread_not_found" }, 404);
    }
    const detected = detectDefaultVerifyChecks(thread.workingDirectory);
    if (detected.length === 0) {
      return reply({ error: "no_checks_detected" }, 400);
    }
    const configPath = writeDefaultVerifyConfig(thread.workingDirectory, detected);
    return reply({ ok: true, configPath, checks: detected });
  }

  const verifyMatch = /^\/api\/threads\/([^/]+)\/verify$/.exec(pathname);
  if (verifyMatch && request.method === "POST") {
    const threadId = decodeURIComponent(verifyMatch[1] ?? "");
    const thread = services.store.getThread(threadId);
    if (!thread) {
      return reply({ error: "thread_not_found" }, 404);
    }
    try {
      const report = await runVerifyGate({
        workingDirectory: thread.workingDirectory,
        traceBus: services.traceBus,
        threadId,
        branchId: thread.activeBranchId,
        autoDetect: true,
      });
      if (report.results.length > 0) {
        services.store.appendNode({
          threadId,
          branchId: thread.activeBranchId,
          kind: "system_note",
          profileId: null,
          model: null,
          searchText: report.passed ? "checks passed" : "checks failed",
          payload: {
            subtype: "verify_report",
            report,
          },
        });
      }
      ops.broadcast({
        type: "verify_completed",
        threadId,
        branchId: thread.activeBranchId,
        report,
      });
      return reply({ report });
    } catch (verifyError) {
      return reply(
        { error: verifyError instanceof Error ? verifyError.message : String(verifyError) },
        400,
      );
    }
  }

  const criticMatch = /^\/api\/threads\/([^/]+)\/critic$/.exec(pathname);
  if (criticMatch && request.method === "POST") {
    const threadId = decodeURIComponent(criticMatch[1] ?? "");
    const thread = services.store.getThread(threadId);
    if (!thread) {
      return reply({ error: "thread_not_found" }, 404);
    }
    const bodyResult = await parseJsonBody(request, CriticBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    const criticAdapter: CriticExecutionAdapter = {
      async runReview(prompt, criticOptions) {
        const loadedProfiles = ops.loadProviderSnapshot().profiles;
        const profile = loadedProfiles.find(
          (candidate) => candidate.id === criticOptions.profileId,
        );
        if (!profile) {
          throw new Error(`Critic provider profile '${criticOptions.profileId}' not found`);
        }
        const instance = await services.driverRegistry.createInstance(profile, {
          workingDirectory: criticOptions.workingDirectory,
        });
        let textOutput = "";
        try {
          await instance.startTurn(
            {
              threadId: `critic-${threadId}`,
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
    const review = await runCrossVendorCritic({
      workingDirectory: thread.workingDirectory,
      goal: bodyResult.data.goal ?? thread.title,
      adapter: criticAdapter,
      profileId: bodyResult.data.profileId ?? DEFAULT_CRITIC_OPTIONS.profileId,
      model: bodyResult.data.model ?? DEFAULT_CRITIC_OPTIONS.model,
      effort: bodyResult.data.effort ?? DEFAULT_CRITIC_OPTIONS.effort,
      diffOverride: bodyResult.data.diffOverride,
      timeoutMs: bodyResult.data.timeoutMs ?? DEFAULT_CRITIC_OPTIONS.timeoutMs,
      traceBus: services.traceBus,
      threadId,
      branchId: thread.activeBranchId,
    });
    ops.broadcast({
      type: "critic_completed",
      threadId,
      branchId: thread.activeBranchId,
      review,
    });
    return reply({ review });
  }

  const branchesMatch = /^\/api\/threads\/([^/]+)\/branches$/.exec(pathname);
  if (branchesMatch && request.method === "GET") {
    const threadId = decodeURIComponent(branchesMatch[1] ?? "");
    if (!services.store.getThread(threadId)) {
      return reply({ error: "thread_not_found" }, 404);
    }
    return reply({ branches: services.store.listBranches(threadId) });
  }

  const switchBranchMatch = /^\/api\/threads\/([^/]+)\/branches\/switch$/.exec(pathname);
  if (switchBranchMatch && request.method === "POST") {
    const threadId = decodeURIComponent(switchBranchMatch[1] ?? "");
    const bodyResult = await parseJsonBody(request, SwitchBranchBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    try {
      const thread = services.store.switchBranch(threadId, bodyResult.data.branchId);
      return reply({ thread });
    } catch (error) {
      return reply({ error: error instanceof Error ? error.message : String(error) }, 404);
    }
  }

  const exportMatch = /^\/api\/threads\/([^/]+)\/export$/.exec(pathname);
  if (exportMatch && request.method === "GET") {
    const threadId = decodeURIComponent(exportMatch[1] ?? "");
    if (!services.store.getThread(threadId)) {
      return reply({ error: "thread_not_found" }, 404);
    }
    const format = (requestUrl.searchParams.get("format") ?? "md").toLowerCase();
    const branchId = requestUrl.searchParams.get("branchId") ?? undefined;
    const responseHeaders = new Headers();
    applyCorsHeaders(responseHeaders, originHeader);
    if (format === "jsonl") {
      responseHeaders.set("content-type", "application/x-ndjson; charset=utf-8");
      return new Response(services.store.exportJsonl(threadId, branchId), {
        status: 200,
        headers: responseHeaders,
      });
    }
    responseHeaders.set("content-type", "text/markdown; charset=utf-8");
    return new Response(services.store.exportMarkdown(threadId, branchId), {
      status: 200,
      headers: responseHeaders,
    });
  }

  const nodesMatch = /^\/api\/threads\/([^/]+)\/nodes$/.exec(pathname);
  if (nodesMatch) {
    const threadId = decodeURIComponent(nodesMatch[1] ?? "");
    if (!services.store.getThread(threadId)) {
      return reply({ error: "thread_not_found" }, 404);
    }
    if (request.method === "GET") {
      const branchId = requestUrl.searchParams.get("branchId") ?? undefined;
      const allNodes = services.store.getBranchNodes(threadId, branchId);
      const rawLimit = requestUrl.searchParams.get("limit");
      const rawOffset = requestUrl.searchParams.get("offset");
      const offset =
        rawOffset !== null && Number.isFinite(Number(rawOffset)) && Number(rawOffset) >= 0
          ? Math.trunc(Number(rawOffset))
          : 0;
      const limit =
        rawLimit !== null && Number.isFinite(Number(rawLimit)) && Number(rawLimit) > 0
          ? Math.trunc(Number(rawLimit))
          : undefined;
      const sliced =
        limit !== undefined
          ? allNodes.slice(offset, offset + limit)
          : offset > 0
            ? allNodes.slice(offset)
            : allNodes;
      return reply({
        nodes: sliced,
        totalCount: allNodes.length,
      });
    }
    if (request.method === "POST") {
      const bodyResult = await parseJsonBody(request, AppendNodeBodySchema);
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
      try {
        const node = services.store.appendNode({
          threadId,
          ...bodyResult.data,
        });
        return reply({ node }, 201);
      } catch (appendError) {
        return reply(
          { error: appendError instanceof Error ? appendError.message : String(appendError) },
          400,
        );
      }
    }
  }

  const forkMatch = /^\/api\/threads\/([^/]+)\/fork$/.exec(pathname);
  if (forkMatch && request.method === "POST") {
    const threadId = decodeURIComponent(forkMatch[1] ?? "");
    const thread = services.store.getThread(threadId);
    if (!thread) {
      return reply({ error: "thread_not_found" }, 404);
    }
    const bodyResult = await parseJsonBody(request, ForkThreadBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    try {
      if (bodyResult.data.workspaceMode === "auto-worktree") {
        const sourceNodes = services.store.getBranchNodes(threadId, thread.activeBranchId);
        const forkIndex = sourceNodes.findIndex((node) => node.id === bodyResult.data.fromNodeId);
        if (forkIndex < 0) {
          return reply({ error: "source_node_not_found" }, 400);
        }
        const slicedNodes = sourceNodes.slice(0, forkIndex + 1);
        const forkedThreadId = `thread-${randomUUID()}`;
        const lease = services.workspaceManager.acquire({
          threadId: forkedThreadId,
          workingDirectory: thread.workingDirectory,
          requestedMode: "auto-worktree",
        });
        try {
          const forkedThread = services.store.createThread({
            id: forkedThreadId,
            title: `${thread.title} (fork)`,
            workingDirectory: lease.effectiveDirectory,
            workspaceMode: lease.mode,
            lastProfileId: bodyResult.data.targetProfileId ?? thread.lastProfileId,
            lastModel:
              bodyResult.data.targetProfileId &&
              bodyResult.data.targetProfileId !== thread.lastProfileId
                ? null
                : thread.lastModel,
            lastEffort: thread.lastEffort,
          });
          const nodeIdMap = new Map<string, string>();
          for (const sourceNode of slicedNodes) {
            const remappedParentId =
              sourceNode.parentId === null
                ? null
                : (nodeIdMap.get(sourceNode.parentId) ?? null);
            const clonedNode = services.store.appendNode({
              threadId: forkedThread.id,
              branchId: forkedThread.activeBranchId,
              parentId: remappedParentId,
              kind: sourceNode.kind,
              profileId: sourceNode.profileId,
              model: sourceNode.model,
              searchText: sourceNode.searchText,
              payload: sourceNode.payload,
            });
            nodeIdMap.set(sourceNode.id, clonedNode.id);
          }
          const branches = services.store.listBranches(forkedThread.id);
          const mainBranch =
            branches.find((entry) => entry.id === forkedThread.activeBranchId) ?? branches[0];
          return reply(
            {
              branch: mainBranch,
              thread: services.store.getThread(forkedThread.id),
              workspace: lease,
            },
            201,
          );
        } catch (cloneError) {
          services.workspaceManager.release(forkedThreadId);
          throw cloneError;
        }
      }
      if (bodyResult.data.targetProfileId) {
        const sourceNodes = services.store.getBranchNodes(threadId, thread.activeBranchId);
        const sourceNode =
          sourceNodes.find((node) => node.id === bodyResult.data.fromNodeId) ??
          sourceNodes[sourceNodes.length - 1];
        const bridged = forkThreadWithBridge({
          store: services.store,
          threadId,
          fromNodeId: bodyResult.data.fromNodeId,
          label: bodyResult.data.label,
          sourceBranchId: thread.activeBranchId,
          sourceProfileId: bodyResult.data.sourceProfileId ?? sourceNode?.profileId ?? "unknown",
          targetProfileId: bodyResult.data.targetProfileId,
          workingDirectory: thread.workingDirectory,
          goal: bodyResult.data.goal,
          includeGitDiff: bodyResult.data.includeGitDiff,
          switchToNewBranch: bodyResult.data.switchToNewBranch,
        });
        return reply(bridged, 201);
      }
      const branch = services.store.forkBranch({
        threadId,
        fromNodeId: bodyResult.data.fromNodeId,
        label: bodyResult.data.label,
      });
      return reply({ branch }, 201);
    } catch (forkError) {
      return reply(
        { error: forkError instanceof Error ? forkError.message : String(forkError) },
        400,
      );
    }
  }

  return undefined;
}
