import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { normalizeProjectPathKey } from "../helpers/project-fs";
import { parseJsonBody } from "../http-utils";
import {
  BackgroundTaskInputBodySchema,
  CreateScheduleBodySchema,
  CreateTaskBodySchema,
  PatchProjectConfigBodySchema,
  PatchTaskBodySchema,
} from "../schemas";
import type { DaemonContext, RouteRequestContext } from "../types";

export async function handleProjectsActivityRoutes(
  ctx: DaemonContext,
  req: RouteRequestContext,
): Promise<Response | undefined> {
  const { state, services, ops } = ctx;
  const { request, requestUrl, pathname, reply } = req;

  if (pathname === "/api/projects/config" && request.method === "GET") {
    const directory = requestUrl.searchParams.get("directory") ?? "";
    const normalizedKey = directory.trim().length > 0 ? resolve(directory.trim()) : "general";
    const stored = services.store.getProjectConfig(normalizedKey);
    return reply({
      config: stored ?? {
        projectKey: normalizedKey,
        displayName: null,
        additionalDirectories: [],
        instructions: "",
        readRepoAgentsMd: false,
        defaultModel: null,
        defaultEffort: null,
        defaultMode: null,
        updatedAt: new Date(0).toISOString(),
      },
    });
  }

  if (pathname === "/api/projects/config" && request.method === "PATCH") {
    const bodyResult = await parseJsonBody(request, PatchProjectConfigBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    const normalizedKey =
      bodyResult.data.directory.trim().length > 0 && bodyResult.data.directory !== "general"
        ? resolve(bodyResult.data.directory.trim())
        : "general";
    let resolvedAdditionalDirectories: string[] | undefined;
    if (bodyResult.data.additionalDirectories !== undefined) {
      resolvedAdditionalDirectories = [];
      const seenAdditional = new Set<string>();
      if (normalizedKey !== "general") {
        seenAdditional.add(normalizeProjectPathKey(normalizedKey));
      }
      for (const rawFolder of bodyResult.data.additionalDirectories) {
        const trimmedFolder = rawFolder.trim();
        if (!trimmedFolder) {
          continue;
        }
        const resolvedFolder = resolve(trimmedFolder);
        if (!existsSync(resolvedFolder) || !statSync(resolvedFolder).isDirectory()) {
          return reply({ error: `Folder not found: ${trimmedFolder}` }, 400);
        }
        const folderKey = normalizeProjectPathKey(resolvedFolder);
        if (!seenAdditional.has(folderKey)) {
          seenAdditional.add(folderKey);
          resolvedAdditionalDirectories.push(resolvedFolder);
        }
      }
    }
    const projConfig = services.store.upsertProjectConfig(normalizedKey, {
      displayName: bodyResult.data.displayName,
      additionalDirectories: resolvedAdditionalDirectories,
      instructions: bodyResult.data.instructions,
      readRepoAgentsMd: bodyResult.data.readRepoAgentsMd,
      defaultModel: bodyResult.data.defaultModel,
      defaultEffort: bodyResult.data.defaultEffort,
      defaultMode: bodyResult.data.defaultMode,
    });
    return reply({ config: projConfig });
  }

  if (pathname === "/api/projects" && request.method === "GET") {
    return reply({ projects: ops.listKnownProjects() });
  }

  const threadTasksMatch = /^\/api\/threads\/([^/]+)\/tasks$/.exec(pathname);
  if (threadTasksMatch && request.method === "GET") {
    const threadId = decodeURIComponent(threadTasksMatch[1] ?? "");
    const thread = services.store.getThread(threadId);
    if (!thread) {
      return reply({ error: "thread_not_found" }, 404);
    }
    return reply({ tasks: services.store.listThreadTasks(threadId) });
  }
  if (threadTasksMatch && request.method === "POST") {
    const threadId = decodeURIComponent(threadTasksMatch[1] ?? "");
    const thread = services.store.getThread(threadId);
    if (!thread) {
      return reply({ error: "thread_not_found" }, 404);
    }
    const bodyResult = await parseJsonBody(request, CreateTaskBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    const task = services.store.createThreadTask({
      threadId,
      title: bodyResult.data.title,
      verifyCommand: bodyResult.data.verifyCommand,
    });
    ops.broadcast({
      type: "tasks_updated",
      threadId,
      tasks: services.store.listThreadTasks(threadId),
    });
    return reply({ task }, 201);
  }

  const threadTaskItemMatch = /^\/api\/threads\/([^/]+)\/tasks\/([^/]+)$/.exec(pathname);
  if (threadTaskItemMatch && request.method === "PATCH") {
    const threadId = decodeURIComponent(threadTaskItemMatch[1] ?? "");
    const taskId = decodeURIComponent(threadTaskItemMatch[2] ?? "");
    const bodyResult = await parseJsonBody(request, PatchTaskBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    try {
      const updated = services.store.updateThreadTask(threadId, taskId, bodyResult.data);
      if (!updated) {
        return reply({ error: "task_not_found" }, 404);
      }
      ops.broadcast({
        type: "tasks_updated",
        threadId,
        tasks: services.store.listThreadTasks(threadId),
      });
      return reply({ task: updated });
    } catch (error) {
      return reply({ error: error instanceof Error ? error.message : String(error) }, 400);
    }
  }
  if (threadTaskItemMatch && request.method === "DELETE") {
    const threadId = decodeURIComponent(threadTaskItemMatch[1] ?? "");
    const taskId = decodeURIComponent(threadTaskItemMatch[2] ?? "");
    const removed = services.store.deleteThreadTask(threadId, taskId);
    if (removed) {
      ops.broadcast({
        type: "tasks_updated",
        threadId,
        tasks: services.store.listThreadTasks(threadId),
      });
    }
    return reply({ ok: removed });
  }

  if (pathname === "/api/activity" && request.method === "GET") {
    const activeGoals = services.store.listRunningOrPausedGoalRuns().map((entry) => {
      try {
        return { threadId: entry.threadId, ledger: JSON.parse(entry.ledgerJson) };
      } catch {
        return {
          threadId: entry.threadId,
          ledger: {
            goal: entry.goal,
            status: entry.status,
            maxRounds: entry.maxRounds,
            roundsRun: 0,
            spentUsd: entry.spentUsd,
            maxBudgetUsd: entry.maxBudgetUsd,
          },
        };
      }
    });
    const allSchedules = services.scheduler.list();
    const activeOrPausedSchedules = allSchedules.filter(
      (entry) => entry.status === "active" || entry.status === "paused",
    );
    const recentFinishedSchedules = allSchedules
      .filter(
        (entry) =>
          (entry.status === "expired" || entry.status === "fired") && Boolean(entry.lastRunAt),
      )
      .sort((left, right) => (right.lastRunAt ?? "").localeCompare(left.lastRunAt ?? ""))
      .slice(0, 10);
    return reply({
      schedules: [...activeOrPausedSchedules, ...recentFinishedSchedules],
      tasks: ops.listUnifiedBackgroundTasks(),
      maxConcurrent: services.backgroundRegistry.getMaxConcurrent(),
      activeGoals,
    });
  }

  if (pathname === "/api/schedules" && request.method === "GET") {
    const threadFilter = requestUrl.searchParams.get("threadId") ?? undefined;
    return reply({
      schedules: services.scheduler.list({ threadId: threadFilter }),
    });
  }

  if (pathname === "/api/schedules" && request.method === "POST") {
    const bodyResult = await parseJsonBody(request, CreateScheduleBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    try {
      const schedule = services.scheduler.createSchedule({
        ...bodyResult.data,
        branchId: bodyResult.data.branchId ?? "main",
      });
      return reply({ schedule }, 201);
    } catch (scheduleError) {
      return reply(
        { error: scheduleError instanceof Error ? scheduleError.message : String(scheduleError) },
        400,
      );
    }
  }

  const scheduleActionMatch = /^\/api\/schedules\/([^/]+)\/(pause|resume)$/.exec(pathname);
  if (scheduleActionMatch && request.method === "POST") {
    const scheduleId = decodeURIComponent(scheduleActionMatch[1] ?? "");
    const action = scheduleActionMatch[2];
    const ok =
      action === "pause"
        ? services.scheduler.pauseSchedule(scheduleId)
        : services.scheduler.resumeSchedule(scheduleId);
    return reply({ ok }, ok ? 200 : 404);
  }

  const scheduleDeleteMatch = /^\/api\/schedules\/([^/]+)$/.exec(pathname);
  if (scheduleDeleteMatch && request.method === "DELETE") {
    const scheduleId = decodeURIComponent(scheduleDeleteMatch[1] ?? "");
    const ok = services.scheduler.cancelSchedule(scheduleId);
    return reply({ ok }, ok ? 200 : 404);
  }

  if (pathname === "/api/background-tasks" && request.method === "GET") {
    return reply({
      tasks: ops.listUnifiedBackgroundTasks(),
      maxConcurrent: services.backgroundRegistry.getMaxConcurrent(),
    });
  }

  const backgroundLogsMatch = /^\/api\/background-tasks\/([^/]+)\/logs$/.exec(pathname);
  if (backgroundLogsMatch && request.method === "GET") {
    const taskId = decodeURIComponent(backgroundLogsMatch[1] ?? "");
    const maxLinesParam = Number(requestUrl.searchParams.get("lines") ?? "50");
    const lines = services.backgroundRegistry.readLogTail(
      taskId,
      Number.isFinite(maxLinesParam) ? maxLinesParam : 50,
    );
    return reply({ taskId, lines });
  }

  const backgroundInputMatch = /^\/api\/background-tasks\/([^/]+)\/input$/.exec(pathname);
  if (backgroundInputMatch && request.method === "POST") {
    const taskId = decodeURIComponent(backgroundInputMatch[1] ?? "");
    const bodyResult = await parseJsonBody(request, BackgroundTaskInputBodySchema);
    if (!bodyResult.ok) {
      return reply({ ok: false, error: bodyResult.error }, 400);
    }
    const sent = services.backgroundRegistry.sendInput(taskId, bodyResult.data.input);
    return reply(sent, sent.ok ? 200 : 400);
  }

  const backgroundKillMatch = /^\/api\/background-tasks\/([^/]+)\/kill$/.exec(pathname);
  if (backgroundKillMatch && request.method === "POST") {
    const taskId = decodeURIComponent(backgroundKillMatch[1] ?? "");
    const managedKill = services.backgroundRegistry.kill(taskId);
    if (managedKill.ok) {
      return reply({ ok: true, status: managedKill.status });
    }
    if (taskId.startsWith("turn:")) {
      const scopeKey = taskId.slice("turn:".length);
      const [threadId = ""] = scopeKey.split(":");
      let killed = false;
      for (const [key, instance] of state.activeInstances) {
        if (key.startsWith(`${threadId}:`)) {
          await instance.cancel();
          killed = true;
        }
      }
      ops.clearPendingApprovalsForScope(threadId);
      return reply({ ok: killed });
    }
    if (taskId.startsWith("terminal:")) {
      const execId = taskId.slice("terminal:".length);
      const proc = state.activeTerminals.get(execId);
      if (!proc) {
        return reply({ ok: false, error: "not_found" }, 404);
      }
      try {
        proc.subprocess.kill();
      } catch {
        // Process may already have exited.
      }
      state.activeTerminals.delete(execId);
      return reply({ ok: true });
    }
    return reply({ ok: false, error: "invalid_task_id" }, 400);
  }

  return undefined;
}
