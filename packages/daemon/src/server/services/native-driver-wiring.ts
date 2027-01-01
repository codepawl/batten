import { resolve } from "node:path";
import { NativeLlmDriver, type AskUserRequest } from "@batten/adapters";
import {
  collectRuntimeSecrets,
  formatSessionTranscript,
  inspectProjectHooks,
  resolveConfiguredShellPrefix,
  runLifecycleHooks,
} from "@batten/core";
import { resolveEffectiveSandboxMode } from "@batten/protocol";
import type { DaemonContext } from "../types";
import { runAdvisorConsultation } from "./multi-model-service";

export function createNativeLlmDriverForContext(ctx: DaemonContext): NativeLlmDriver {
  const { token, config, state, services, ops } = ctx;
  const { dataDirectory, guardBinaryPath, defaultScratchDirectory } = config;
  const {
    approvalEngine,
    guardClient,
    lspHub,
    memoryStore,
    cacheBoundaries,
    store,
    skillManager,
    extensionManager,
    mcpRuntime,
    workspaceManager,
    scheduler,
  } = services;

  return new NativeLlmDriver({
    approvalEngine,
    guardBinaryPath,
    getGuardBinaryPath: ops.resolveEffectiveGuardBinaryPath,
    nativeSearch: {
      glob: (searchInput) => guardClient.glob(searchInput),
      grep: (searchInput) => guardClient.grep(searchInput),
      inventory: (invInput) => guardClient.inventory(invInput),
    },
    lspHub,
    memoryStore,
    cacheBoundaries,
    searchSessions: async (searchInput) =>
      store.searchText(searchInput.query, searchInput.limit ?? 8, {
        threadId: searchInput.threadId,
        workingDirectory: searchInput.workingDirectory,
      }),
    manageSkill: async (skillInput) => {
      const projectTrusted = skillInput.projectDirectory
        ? inspectProjectHooks(resolve(skillInput.projectDirectory), { dataDirectory })
            .projectTrusted
        : false;
      return skillManager.apply({
        ...skillInput,
        projectTrusted,
        allowGlobalWrite: false,
      });
    },
    getSandboxMode: () =>
      resolveEffectiveSandboxMode(
        state.currentSettings.sandboxMode,
        state.currentSettings.experienceProfile,
      ),
    getShellPrefix: () => resolveConfiguredShellPrefix(state.currentSettings.defaultShell),
    getEnv: ops.resolveEffectiveEnv,
    acquireSubagentSlot: (slotInput) =>
      services.backgroundRegistry.acquireExternalSlot({
        id: slotInput.id,
        kind: "subagent",
        label: slotInput.label,
        threadId: slotInput.threadId,
        branchId: slotInput.branchId,
      }),
    startBackgroundCommand: async (bgInput) => {
      const shellPrefix = resolveConfiguredShellPrefix(state.currentSettings.defaultShell);
      const argv = [...shellPrefix, bgInput.command];
      const snapshot = services.backgroundRegistry.enqueueShellTask({
        label: bgInput.command.slice(0, 60),
        command: bgInput.command,
        argv,
        cwd: bgInput.workingDirectory,
        env: ops.resolveEffectiveEnv(),
        threadId: bgInput.threadId,
        branchId: bgInput.branchId,
        isDaemon: bgInput.isDaemon,
        notificationTimeoutSeconds: bgInput.notificationTimeoutSeconds,
        watchPattern: bgInput.watchPattern,
        watchCooldownSeconds: bgInput.watchCooldownSeconds,
      });
      if (typeof bgInput.waitMsBeforeAsync === "number" && bgInput.waitMsBeforeAsync > 0) {
        const deadline = Date.now() + bgInput.waitMsBeforeAsync;
        while (Date.now() < deadline) {
          const current = services.backgroundRegistry.get(snapshot.id);
          if (
            current &&
            (current.status === "completed" ||
              current.status === "failed" ||
              current.status === "killed")
          ) {
            return {
              finished: true,
              output: services.backgroundRegistry.readLogTail(snapshot.id, 100).join("\n"),
              exitCode: current.exitCode,
              taskId: current.id,
              status: current.status,
              logPath: current.logPath,
            };
          }
          await new Promise((resolveWait) => setTimeout(resolveWait, 50));
        }
      }
      const latest = services.backgroundRegistry.get(snapshot.id) ?? snapshot;
      return {
        finished: false,
        taskId: latest.id,
        status: latest.status,
        logPath: latest.logPath,
      };
    },
    manageTask: async (taskInput) => {
      if (taskInput.action === "list") {
        const items = services.backgroundRegistry.list({
          threadId: taskInput.threadId,
          includeFinished: false,
        });
        if (items.length === 0) {
          return "No active or queued background tasks.";
        }
        return items
          .map((item) => `- ${item.id} [${item.status}] ${item.label}`)
          .join("\n");
      }
      const targetId = taskInput.taskId?.trim() ?? "";
      if (!targetId) {
        return "Missing taskId.";
      }
      if (taskInput.action === "status") {
        const item = services.backgroundRegistry.get(targetId);
        if (!item) {
          return `Task '${targetId}' not found.`;
        }
        const tail = services.backgroundRegistry.readLogTail(targetId, 30).join("\n");
        return `Task ${item.id}: status=${item.status}, exit=${item.exitCode ?? "running"}${tail ? `\n${tail}` : ""}`;
      }
      if (taskInput.action === "send_input") {
        const sendResult = services.backgroundRegistry.sendInput(targetId, taskInput.input ?? "");
        return sendResult.ok ? `Sent input to ${targetId}.` : `Failed: ${sendResult.error}`;
      }
      const killed = services.backgroundRegistry.kill(targetId);
      return killed.ok ? `Killed ${targetId}.` : `Failed: ${killed.error}`;
    },
    scheduleAction: async (schedInput) => {
      const record = scheduler.createSchedule({
        threadId: schedInput.threadId,
        branchId: schedInput.branchId,
        durationSeconds: schedInput.durationSeconds,
        cronExpression: schedInput.cronExpression,
        prompt: schedInput.prompt,
        timerCondition: schedInput.timerCondition,
        exactTiming: schedInput.exactTiming,
        isDaemon: schedInput.isDaemon,
        maxIterations: schedInput.maxIterations,
        executionMode: schedInput.executionMode,
        model: schedInput.model,
        expiresInHours: schedInput.expiresInHours,
      });
      return `Scheduled ${record.kind} ${record.id} (${record.executionMode}, next fire: ${record.nextFireAt ?? "none"}).`;
    },
    getSecretValues: () =>
      collectRuntimeSecrets(ops.resolveEffectiveEnv(), {
        ...state.loadedSecretEnv,
        DAEMON_TOKEN: token,
      }),
    getWebFetchImpl: ops.resolveWebFetchImpl,
    renderSpaHtml: ops.renderSpaHtmlViaBridge,
    hasMcpServers: (workingDirectory) =>
      ops.listEnabledCanonicalMcpSpecs().length > 0 || ops.hasAnyExtensionFiles(workingDirectory),
    getMcpToolCatalog: async (workingDirectory) => {
      const mcpCatalog = await ops.loadMcpToolCatalog();
      if (!ops.hasAnyExtensionFiles(workingDirectory)) {
        return mcpCatalog;
      }
      const resolvedCwd = workingDirectory ? resolve(workingDirectory) : undefined;
      const projectTrusted = resolvedCwd
        ? inspectProjectHooks(resolvedCwd, { dataDirectory }).projectTrusted
        : false;
      const discovered = await extensionManager.discover({
        workingDirectory: resolvedCwd,
        projectTrusted,
      });
      if (discovered.tools.length === 0) {
        return mcpCatalog;
      }
      return [
        ...mcpCatalog,
        ...discovered.tools.map((tool) => ({
          serverName: `extension:${tool.extensionName}`,
          toolName: tool.toolName,
          description: tool.description,
          inputSchema: tool.inputSchema,
        })),
      ];
    },
    callMcpTool: async (serverName, toolName, argumentsPayload, _signal, workingDirectory) => {
      if (serverName.startsWith("extension:")) {
        const extensionName = serverName.slice("extension:".length);
        const resolvedCwd = workingDirectory ? resolve(workingDirectory) : defaultScratchDirectory;
        const projectTrusted = inspectProjectHooks(resolvedCwd, { dataDirectory }).projectTrusted;
        const result = await extensionManager.callTool({
          workingDirectory: resolvedCwd,
          projectTrusted,
          extensionName,
          toolName,
          args: argumentsPayload,
        });
        return { content: result.content, isError: result.isError };
      }
      const spec = ops.listEnabledCanonicalMcpSpecs().find((entry) => entry.name === serverName);
      if (!spec) {
        return {
          content: `MCP server '${serverName}' is not enabled or not configured.`,
          isError: true,
        };
      }
      const callResult = await mcpRuntime.callTool<Record<string, unknown>>(
        spec,
        toolName,
        argumentsPayload,
        30_000,
      );
      const rawRecord =
        callResult.raw && typeof callResult.raw === "object" && !Array.isArray(callResult.raw)
          ? (callResult.raw as Record<string, unknown>)
          : undefined;
      const rawContent = rawRecord as
        | { content?: Array<{ type?: string; text?: string }> }
        | undefined;
      const textBlocks = Array.isArray(rawContent?.content)
        ? rawContent.content
            .filter((block) => block.type === "text" && typeof block.text === "string")
            .map((block) => block.text ?? "")
            .join("\n")
        : "";
      const contentText =
        textBlocks.trim().length > 0
          ? textBlocks
          : JSON.stringify(callResult.data ?? callResult.raw ?? {}, null, 2);
      const metaRecord =
        rawRecord?.["_meta"] && typeof rawRecord["_meta"] === "object"
          ? (rawRecord["_meta"] as Record<string, unknown>)
          : undefined;
      const uiMeta =
        metaRecord?.["ui"] && typeof metaRecord["ui"] === "object"
          ? (metaRecord["ui"] as Record<string, unknown>)
          : undefined;
      const uiResourceUri =
        typeof uiMeta?.["resourceUri"] === "string" ? uiMeta["resourceUri"] : undefined;
      const structuredContent =
        rawRecord?.["structuredContent"] &&
        typeof rawRecord["structuredContent"] === "object" &&
        !Array.isArray(rawRecord["structuredContent"])
          ? (rawRecord["structuredContent"] as Record<string, unknown>)
          : callResult.data;
      return {
        content: contentText,
        isError: Boolean(callResult.isError),
        ...(uiResourceUri ? { uiResourceUri } : {}),
        ...(structuredContent ? { structuredContent } : {}),
      };
    },
    getWebSearchConfig: () => ({
      provider: state.currentSettings.webSearchProvider,
      searxngUrl: state.currentSettings.searxngUrl,
    }),
    onBeforeFileMutate: (threadId, filePath) => {
      workspaceManager.captureFileSnapshot(threadId, filePath);
    },
    onBeforeToolHook: async (workingDirectory, toolName, args) => {
      const result = await runLifecycleHooks(
        workingDirectory,
        "pre_tool",
        { toolName, arguments: args },
        { dataDirectory, targetLabel: toolName, env: ops.resolveEffectiveEnv() },
      );
      return {
        allowed: result.allowed,
        denyMessage: result.denyMessage,
        extraContext: result.extraContext,
      };
    },
    onPostEditHook: async (workingDirectory, filePath) => {
      const result = await runLifecycleHooks(
        workingDirectory,
        "post_edit",
        { filePath },
        { dataDirectory, targetLabel: filePath, env: ops.resolveEffectiveEnv() },
      );
      return { extraContext: result.extraContext };
    },
    askUser: async (request: AskUserRequest, signal: AbortSignal) => {
      if (state.activeGoalControllers.has(request.threadId)) {
        return "Proceed with your best reasonable assumption during unattended /goal execution.";
      }
      return await new Promise<string>((resolveAnswer) => {
        const onAbort = () => {
          state.pendingQuestions.delete(request.questionId);
          ops.broadcast({
            type: "user_question_resolved",
            threadId: request.threadId,
            branchId: request.branchId,
            questionId: request.questionId,
            answer: "",
          });
          resolveAnswer("Cancelled.");
        };
        signal.addEventListener("abort", onAbort, { once: true });
        state.pendingQuestions.set(request.questionId, {
          request,
          resolve: (answer: string) => {
            signal.removeEventListener("abort", onAbort);
            state.pendingQuestions.delete(request.questionId);
            ops.broadcast({
              type: "user_question_resolved",
              threadId: request.threadId,
              branchId: request.branchId,
              questionId: request.questionId,
              answer,
            });
            resolveAnswer(answer);
          },
        });
        ops.broadcast({
          type: "user_question_requested",
          threadId: request.threadId,
          branchId: request.branchId,
          request,
        });
      });
    },
    updateTasks: async (request) => {
      const tasks = store.replaceThreadTasks(
        request.threadId,
        request.tasks.map((item) => ({
          title: item.title,
          status: item.status,
          evidence: item.note ?? null,
        })),
      );
      ops.broadcast({ type: "tasks_updated", threadId: request.threadId, tasks });
      return tasks;
    },
    listSessions: async (listInput) => {
      const normalizedQuery = (listInput.query ?? "").trim().toLowerCase();
      const normalizedProject = (listInput.project ?? "").trim().toLowerCase();
      const limit = Math.max(1, Math.min(40, Math.trunc(listInput.limit ?? 15)));
      const matches = store
        .listThreads()
        .filter((thread) => !thread.archived)
        .filter((thread) => thread.id !== listInput.currentThreadId)
        .filter((thread) => {
          if (normalizedQuery && !thread.title.toLowerCase().includes(normalizedQuery)) {
            return false;
          }
          if (
            normalizedProject &&
            !thread.workingDirectory.toLowerCase().includes(normalizedProject)
          ) {
            return false;
          }
          return true;
        })
        .slice(0, limit);
      if (matches.length === 0) {
        return "No matching sessions found.";
      }
      return matches
        .map((thread) => {
          const liveStatus = ops.getThreadLiveStatus(thread.id);
          return `- ${thread.id} | ${thread.title} | ${liveStatus.state} | ${thread.workingDirectory}`;
        })
        .join("\n");
    },
    readSession: async (readInput) => {
      const targetThread = store.getThread(readInput.threadId);
      const outcome = formatSessionTranscript(store, readInput.threadId, {
        branchId: readInput.branchId,
        include: readInput.include,
        limit: readInput.limit,
        beforeIndex: readInput.beforeIndex,
        search: readInput.search,
        liveStatus: targetThread ? ops.getThreadLiveStatus(targetThread.id) : undefined,
      });
      if (!outcome.ok) {
        return { ok: false, content: outcome.error };
      }
      return { ok: true, content: outcome.text, title: outcome.thread.title };
    },
    messageSession: async (messageInput, signal) => {
      const result = await ops.dispatchCrossSessionMessage({
        sourceThreadId: messageInput.sourceThreadId,
        sourceBranchId: messageInput.sourceBranchId,
        targetThreadId: messageInput.targetThreadId,
        message: messageInput.message,
        mode: messageInput.mode ?? "send",
        waitForReply: Boolean(messageInput.waitForReply),
        notifyOnComplete: Boolean(messageInput.notifyOnComplete),
        timeoutSeconds: messageInput.timeoutSeconds ?? 120,
        signal,
      });
      return {
        ok: result.ok,
        content: result.content,
        targetTitle: result.targetTitle,
      };
    },
    operateSession: async (operateInput) => {
      const result = await ops.executeCrossSessionOperation({
        sourceThreadId: operateInput.sourceThreadId,
        sourceBranchId: operateInput.sourceBranchId,
        targetThreadId: operateInput.targetThreadId,
        action: operateInput.action,
        label: operateInput.label,
        direction: operateInput.direction ?? "pull",
      });
      return {
        ok: result.ok,
        content: result.content,
        targetTitle: result.targetTitle,
      };
    },
    getSessionApprovalContext: (sourceThreadId, targetThreadId) => {
      const sourceThread = store.getThread(sourceThreadId);
      const targetThread = store.getThread(targetThreadId);
      const meta = sourceThread
        ? state.activeCrossSessionMeta.get(`${sourceThreadId}:${sourceThread.activeBranchId}`)
        : undefined;
      return {
        targetWorkingDirectory: targetThread?.workingDirectory,
        mentionedThreadIds: meta ? Array.from(meta.mentionedThreadIds) : [],
      };
    },
    consultAdvisor: (advisorInput, signal) => runAdvisorConsultation(ctx, advisorInput, signal),
  });
}
