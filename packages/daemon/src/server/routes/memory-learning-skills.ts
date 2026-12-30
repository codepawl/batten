import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  inspectProjectHooks,
  listAvailableShells,
  resolveConfiguredShellPrefix,
  resolveToolPath,
} from "@batten/core";
import { parseJsonBody } from "../http-utils";
import {
  CreateLearningBodySchema,
  LearningDreamBodySchema,
  LearningFeedbackBodySchema,
  ManageSkillBodySchema,
  PutMemoryBodySchema,
  UpdateLearningBodySchema,
} from "../schemas";
import type { DaemonContext, RouteRequestContext } from "../types";

export async function handleMemoryLearningSkillsRoutes(
  ctx: DaemonContext,
  req: RouteRequestContext,
): Promise<Response | undefined> {
  const { config, state, services, ops } = ctx;
  const { request, requestUrl, pathname, reply } = req;

  if (pathname === "/api/memory" && request.method === "GET") {
    return reply(services.memoryStore.getState());
  }

  if (pathname === "/api/prompt-history" && request.method === "GET") {
    const prefixParam = requestUrl.searchParams.get("prefix") ?? "";
    const threadIdParam = requestUrl.searchParams.get("threadId")?.trim() || undefined;
    const cwdParam = requestUrl.searchParams.get("cwd")?.trim() || undefined;
    const limitRaw = Number.parseInt(requestUrl.searchParams.get("limit") ?? "8", 10);
    const limit = Number.isFinite(limitRaw) ? limitRaw : 8;
    const items = services.store.listRecentUserPrompts({
      threadId: threadIdParam,
      workingDirectory: cwdParam,
      prefix: prefixParam,
      limit,
    });
    return reply({ items });
  }

  if (pathname === "/api/memory" && request.method === "PUT") {
    const parsedBody = await parseJsonBody(request, PutMemoryBodySchema);
    if (!parsedBody.ok) {
      return reply({ error: parsedBody.error }, 400);
    }
    const saved = services.memoryStore.replaceAll(parsedBody.data.target, parsedBody.data.content);
    if (saved.ok) {
      state.frozenMemorySnapshots.clear();
    }
    return reply(saved, saved.ok ? 200 : 400);
  }

  if (pathname === "/api/learning" && request.method === "GET") {
    const projectKeyParam = requestUrl.searchParams.get("projectKey")?.trim() || undefined;
    const statusParam = requestUrl.searchParams.get("status")?.trim();
    const statusFilter =
      statusParam === "candidate" || statusParam === "active" || statusParam === "archived"
        ? statusParam
        : undefined;
    const limitRaw = Number.parseInt(requestUrl.searchParams.get("limit") ?? "100", 10);
    const limit = Number.isFinite(limitRaw) ? limitRaw : 100;
    const entries = services.learningEngine.listEntries({
      projectKey: projectKeyParam,
      status: statusFilter,
      limit,
    });
    const ledger = services.learningEngine.listLedger(Math.min(limit, 100));
    return reply({ entries, ledger });
  }

  if (pathname === "/api/learning" && request.method === "POST") {
    const parsedBody = await parseJsonBody(request, CreateLearningBodySchema);
    if (!parsedBody.ok) {
      return reply({ error: parsedBody.error }, 400);
    }
    const projectKey = parsedBody.data.projectKey?.trim()
      ? resolve(parsedBody.data.projectKey.trim())
      : "global";
    const result = services.learningEngine.recordVerifiedLesson({
      projectKey,
      threadId: "manual-ui",
      kind: parsedBody.data.kind ?? "rule",
      title: parsedBody.data.title,
      content: parsedBody.data.content,
      failureSignature: parsedBody.data.failureSignature,
      provenance: "user",
      verifyPassed: true,
      tamperedTests: false,
    });
    if (!result.ok || !result.entry) {
      return reply({ error: result.reason ?? "Could not create learning entry." }, 400);
    }
    return reply({ entry: result.entry });
  }

  const learningItemMatch = pathname.match(/^\/api\/learning\/([^/]+)$/);
  if (learningItemMatch && learningItemMatch[1] !== "dream" && request.method === "PUT") {
    const entryId = decodeURIComponent(learningItemMatch[1]!);
    const parsedBody = await parseJsonBody(request, UpdateLearningBodySchema);
    if (!parsedBody.ok) {
      return reply({ error: parsedBody.error }, 400);
    }
    const result = services.learningEngine.updateEntry(entryId, parsedBody.data);
    if (!result.ok || !result.entry) {
      const status = result.reason === "Learning entry not found." ? 404 : 400;
      return reply({ error: result.reason ?? "Could not update learning entry." }, status);
    }
    return reply({ entry: result.entry });
  }

  if (pathname === "/api/learning/dream" && request.method === "POST") {
    const parsedBody = await parseJsonBody(request, LearningDreamBodySchema.optional());
    const body = parsedBody.ok ? parsedBody.data : undefined;
    const report = services.learningEngine.runAutoDreamConsolidation({
      projectKey: body?.projectKey?.trim() || undefined,
      staleDays: body?.staleDays,
      maxActivePerProject: body?.maxActivePerProject,
    });
    return reply(report);
  }

  const learningPromoteMatch = pathname.match(/^\/api\/learning\/([^/]+)\/promote$/);
  if (learningPromoteMatch && request.method === "POST") {
    const entryId = decodeURIComponent(learningPromoteMatch[1]!);
    const entry = services.learningEngine.promoteEntry(entryId);
    if (!entry) {
      return reply({ error: "Learning entry not found or cannot be promoted." }, 404);
    }
    return reply({ entry });
  }

  const learningArchiveMatch = pathname.match(/^\/api\/learning\/([^/]+)\/archive$/);
  if (learningArchiveMatch && request.method === "POST") {
    const entryId = decodeURIComponent(learningArchiveMatch[1]!);
    const entry = services.learningEngine.archiveEntry(entryId);
    if (!entry) {
      return reply({ error: "Learning entry not found." }, 404);
    }
    return reply({ entry });
  }

  const learningFeedbackMatch = pathname.match(/^\/api\/learning\/([^/]+)\/feedback$/);
  if (learningFeedbackMatch && request.method === "POST") {
    const entryId = decodeURIComponent(learningFeedbackMatch[1]!);
    const parsedBody = await parseJsonBody(request, LearningFeedbackBodySchema);
    if (!parsedBody.ok) {
      return reply({ error: parsedBody.error }, 400);
    }
    const existing = services.learningEngine.listEntries({ limit: 500 }).find((e) => e.id === entryId);
    if (!existing) {
      return reply({ error: "Learning entry not found." }, 404);
    }
    services.learningEngine.recordOutcomeFeedback(
      [entryId],
      parsedBody.data.helpful,
      parsedBody.data.reason ?? (parsedBody.data.helpful ? "Marked helpful in chat" : "Marked unhelpful in chat"),
    );
    const updated = services.learningEngine.listEntries({ limit: 500 }).find((e) => e.id === entryId);
    return reply({ entry: updated ?? existing });
  }

  const learningRollbackMatch = pathname.match(/^\/api\/learning\/rollback\/([^/]+)$/);
  if (learningRollbackMatch && request.method === "POST") {
    const ledgerId = decodeURIComponent(learningRollbackMatch[1]!);
    const entry = services.learningEngine.rollbackLedger(ledgerId);
    if (!entry) {
      return reply({ error: "Learning ledger entry not found or has no previous snapshot." }, 404);
    }
    return reply({ entry });
  }

  if (pathname === "/api/skills/ledger" && request.method === "GET") {
    const limitRaw = Number.parseInt(requestUrl.searchParams.get("limit") ?? "50", 10);
    const limit = Number.isFinite(limitRaw) ? limitRaw : 50;
    return reply({ entries: services.skillManager.listLedger(limit) });
  }

  const skillRollbackMatch = pathname.match(/^\/api\/skills\/([^/]+)\/rollback$/);
  if (skillRollbackMatch && request.method === "POST") {
    const slug = decodeURIComponent(skillRollbackMatch[1]!);
    const result = services.skillManager.rollback(slug);
    return reply(result, result.ok ? 200 : 404);
  }

  if (pathname === "/api/skills/manage" && request.method === "POST") {
    const parsedBody = await parseJsonBody(request, ManageSkillBodySchema);
    if (!parsedBody.ok) {
      return reply({ error: parsedBody.error }, 400);
    }
    const projectTrusted = parsedBody.data.projectDirectory
      ? inspectProjectHooks(resolve(parsedBody.data.projectDirectory), {
          dataDirectory: config.dataDirectory,
        }).projectTrusted
      : false;
    const result = services.skillManager.apply({
      slug: parsedBody.data.slug,
      scope: parsedBody.data.scope ?? "project",
      action: parsedBody.data.action,
      projectDirectory: parsedBody.data.projectDirectory,
      projectTrusted,
      allowGlobalWrite: Boolean(parsedBody.data.allowGlobalWrite),
      content: parsedBody.data.content,
      oldText: parsedBody.data.oldText,
      text: parsedBody.data.text,
    });
    return reply(result, result.ok ? 200 : 400);
  }

  if (pathname === "/api/extensions" && request.method === "GET") {
    const cwdParam = requestUrl.searchParams.get("cwd")?.trim() ?? "";
    const resolvedCwd = cwdParam ? resolve(cwdParam) : undefined;
    const projectTrusted = resolvedCwd
      ? inspectProjectHooks(resolvedCwd, { dataDirectory: config.dataDirectory }).projectTrusted
      : false;
    const discovered = await services.extensionManager.discover({
      workingDirectory: resolvedCwd,
      projectTrusted,
    });
    return reply({
      projectTrusted,
      tools: discovered.tools,
      errors: discovered.errors,
    });
  }

  if (pathname === "/api/environments" && request.method === "GET") {
    const tools = ["bun", "node", "git", "rg", "uv", "python"].map((name) => {
      const resolvedTool = resolveToolPath(name, state.currentSettings.toolPathOverrides);
      return {
        name,
        path: resolvedTool.path,
        detectedPath: resolvedTool.detectedPath,
        overridePath: resolvedTool.overridePath,
        available: resolvedTool.available,
      };
    });
    const activeShellPrefix = resolveConfiguredShellPrefix(state.currentSettings.defaultShell);
    const effectiveGuardPath = ops.resolveEffectiveGuardBinaryPath();
    const guardPathExists = Boolean(effectiveGuardPath && existsSync(effectiveGuardPath));
    const catalog = ops.loadProviderSnapshot();
    return reply({
      platform: process.platform,
      arch: process.arch,
      shell: activeShellPrefix[0] ?? "sh",
      defaultShell: state.currentSettings.defaultShell,
      availableShells: listAvailableShells(),
      guardAvailable: state.currentSettings.useNativeGuard
        ? guardPathExists || services.guardClient.isAvailable()
        : false,
      guardEnabled: state.currentSettings.useNativeGuard,
      guardBinaryPath: state.currentSettings.guardBinaryPath ?? config.guardBinaryPath,
      guardBinaryOverride: state.currentSettings.guardBinaryPath,
      activeProvidersCount: catalog.profiles.filter((entry) => entry.enabled).length,
      tools,
      lspServers: services.lspHub.detectServers(requestUrl.searchParams.get("cwd") || undefined),
      customEnvVars: state.currentSettings.customEnvVars,
    });
  }

  if (pathname === "/api/storage/compact" && request.method === "POST") {
    const compacted = services.store.compactStorage();
    return reply({
      ok: true,
      databaseBytesBefore: compacted.beforeBytes,
      databaseBytesAfter: compacted.afterBytes,
    });
  }

  if (pathname === "/api/storage/export" && request.method === "GET") {
    const exportedThreads = services.store.listThreads().map((thread) => {
      const branches = services.store.listBranches(thread.id);
      const nodesByBranch: Record<string, ReturnType<typeof services.store.getBranchNodes>> = {};
      for (const branch of branches) {
        nodesByBranch[branch.id] = services.store.getBranchNodes(thread.id, branch.id);
      }
      return {
        ...thread,
        branches,
        nodesByBranch,
      };
    });
    return reply(
      {
        exportedAt: new Date().toISOString(),
        threads: exportedThreads,
      },
      200,
      {
        "content-disposition": 'attachment; filename="batten-export.json"',
      },
    );
  }

  return undefined;
}
