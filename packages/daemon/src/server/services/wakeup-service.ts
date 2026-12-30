import { randomUUID } from "node:crypto";
import { BackgroundTaskRegistry, TurnReceiptCollector, type ScheduleRecord } from "@batten/core";
import { buildInitialHistoryFromBranchNodes } from "../helpers/turn-prompt";
import type { DaemonContext } from "../types";
import { createTurnAccumulatorState, persistTurnEvent } from "./turn-persistence";

export function createWakeupService(ctx: DaemonContext) {
  const { config, state, services, ops } = ctx;

  const listUnifiedBackgroundTasks = () => {
    const managed = services.backgroundRegistry.list({ includeFinished: false }).map((entry) => ({
      id: entry.id,
      kind: entry.kind,
      label: entry.label,
      command: entry.command,
      threadId: entry.threadId,
      branchId: entry.branchId,
      status: entry.status,
      isDaemon: entry.isDaemon,
      createdAt: entry.createdAt,
      startedAt: entry.startedAt,
      exitCode: entry.exitCode,
      logPath: entry.logPath,
      logTail: entry.logTail.slice(-20),
    }));
    const legacy: Array<{
      id: string;
      kind: "turn" | "terminal";
      label: string;
      threadId: string;
      status: "running";
    }> = [];
    for (const turnKey of state.activeTurns) {
      const [turnThreadId = ""] = turnKey.split(":");
      const turnThread = services.store.getThread(turnThreadId);
      legacy.push({
        id: `turn:${turnKey}`,
        kind: "turn",
        label: turnThread?.title ?? turnThreadId,
        threadId: turnThreadId,
        status: "running",
      });
    }
    for (const [execId, proc] of state.activeTerminals) {
      legacy.push({
        id: `terminal:${execId}`,
        kind: "terminal",
        label: `Terminal ${execId.slice(0, 8)}`,
        threadId: proc.threadId,
        status: "running",
      });
    }
    return [...managed, ...legacy];
  };

  const runHiddenWakeupTurn = async (
    threadId: string,
    branchId: string,
    combinedPrompt: string,
    sourceLabels: string[] = [],
  ): Promise<void> => {
    const scopeKey = `${threadId}:${branchId}`;
    if (state.activeTurns.has(scopeKey)) {
      return;
    }
    const thread = services.store.getThread(threadId);
    if (!thread) {
      return;
    }
    const nowMs = Date.now();
    const recentTimestamps = (state.wakeupTimestampsByScope.get(scopeKey) ?? []).filter(
      (timestamp) => nowMs - timestamp < config.wakeupCircuitWindowMs,
    );
    if (recentTimestamps.length >= config.wakeupCircuitMaxRuns) {
      state.wakeupTimestampsByScope.set(scopeKey, recentTimestamps);
      services.traceBus.emit({
        kind: "driver_turn",
        threadId,
        branchId,
        durationMs: 0,
        outcome: "blocked",
        detail: "wakeup_circuit_breaker",
        error: "Paused automatic background wakeups after 6 consecutive triggers without user input.",
      });
      const pausedNote = services.store.appendNode({
        threadId,
        branchId,
        kind: "system_note",
        profileId: null,
        model: null,
        searchText: "Paused automatic background wakeups",
        payload: {
          subtype: "wakeup_paused",
          message:
            "Paused automatic background wakeups after 6 consecutive triggers without user input.",
        },
      });
      ops.broadcast({
        type: "node_appended",
        threadId,
        branchId,
        node: pausedNote,
      });
      return;
    }
    recentTimestamps.push(nowMs);
    state.wakeupTimestampsByScope.set(scopeKey, recentTimestamps);

    const { profiles } = ops.loadProviderSnapshot();
    const chosenProfile =
      (thread.lastProfileId
        ? profiles.find((entry) => entry.id === thread.lastProfileId && entry.enabled)
        : undefined) ??
      (state.currentSettings.defaultProfileId
        ? profiles.find(
            (entry) => entry.id === state.currentSettings.defaultProfileId && entry.enabled,
          )
        : undefined) ??
      profiles.find((entry) => entry.enabled);
    if (!chosenProfile) {
      return;
    }
    const chosenModel = thread.lastModel ?? chosenProfile.defaultModel;
    const wakeupStartedAt = performance.now();
    state.activeTurns.add(scopeKey);
    ops.broadcast({
      type: "wakeup_triggered",
      threadId,
      branchId,
      promptPreview: combinedPrompt.slice(0, 140),
    });
    const noteNode = services.store.appendNode({
      threadId,
      branchId,
      kind: "user_message",
      profileId: chosenProfile.id,
      model: chosenModel ?? null,
      searchText: combinedPrompt,
      payload: { text: combinedPrompt, hidden: true, source: "background_wakeup" },
    });
    ops.broadcast({
      type: "node_appended",
      threadId,
      branchId,
      node: noteNode,
    });

    const acc = createTurnAccumulatorState();
    const receiptCollector = new TurnReceiptCollector();
    try {
      const instance = await ops.getOrCreateInstance(
        threadId,
        branchId,
        chosenProfile.id,
        thread.workingDirectory,
      );
      const historyNodes = services.store.getBranchNodes(threadId, branchId).slice(0, -1);
      const initialHistory = buildInitialHistoryFromBranchNodes(historyNodes);
      await instance.startTurn(
        {
          threadId,
          branchId,
          prompt: combinedPrompt,
          workingDirectory: thread.workingDirectory,
          model: chosenModel,
          reasoningEffort: thread.lastEffort ?? state.currentSettings.defaultEffort,
          mode: state.currentSettings.defaultMode,
          initialHistory,
        },
        (event) => {
          persistTurnEvent(event, {
            store: services.store,
            receiptCollector,
            state: acc,
            threadId,
            branchId,
            profileId: chosenProfile.id,
            model: chosenModel,
            maxToolOutputChars: config.maxToolOutputChars,
          });
          ops.broadcast(event);
        },
      );
      const trimmedReply = acc.assistantText.trim();
      const isSilentNoOp =
        (trimmedReply === "NO_REPLY" || trimmedReply === "HEARTBEAT_OK") &&
        !acc.mutatedFilesInTurn &&
        acc.toolCallCount === 0 &&
        !acc.finalErrorMessage;
      services.traceBus.emit({
        kind: "driver_turn",
        threadId,
        branchId,
        durationMs: Number((performance.now() - wakeupStartedAt).toFixed(3)),
        outcome: isSilentNoOp ? "completed" : acc.finalStatus,
        detail: isSilentNoOp ? "background_wakeup:silent" : "background_wakeup",
        error: acc.finalErrorMessage,
      });
      if (
        !isSilentNoOp &&
        (trimmedReply.length > 0 || acc.reasoningText.length > 0 || acc.finalErrorMessage)
      ) {
        const finalizedReceipt = receiptCollector.finalize();
        const payload: Record<string, unknown> = {
          text: trimmedReply,
          status: acc.finalStatus,
          durationMs: Math.max(0, Math.round(performance.now() - wakeupStartedAt)),
          source: "background_wakeup",
        };
        if (acc.reasoningText.length > 0) {
          payload["reasoning"] = acc.reasoningText;
        }
        if (acc.finalUsage) {
          payload["usage"] = acc.finalUsage;
        }
        if (acc.finalErrorMessage) {
          payload["errorMessage"] = acc.finalErrorMessage;
        }
        if (finalizedReceipt.totalActions > 0) {
          payload["receipt"] = finalizedReceipt;
        }
        const assistantNode = services.store.appendNode({
          threadId,
          branchId,
          kind: "assistant_message",
          profileId: chosenProfile.id,
          model: chosenModel ?? null,
          searchText: acc.assistantText,
          payload,
        });
        ops.broadcast({
          type: "node_appended",
          threadId,
          branchId,
          node: assistantNode,
        });
        if (finalizedReceipt.totalActions > 0) {
          ops.broadcast({
            type: "turn_receipt",
            threadId,
            branchId,
            nodeId: assistantNode.id,
            receipt: finalizedReceipt,
          });
        }
      }
      for (const sourceId of sourceLabels) {
        if (services.scheduler.getSchedule(sourceId)) {
          services.scheduler.recordRunOutcome(
            sourceId,
            acc.finalErrorMessage || acc.finalStatus === "failed"
              ? "error"
              : isSilentNoOp
                ? "silent"
                : "ok",
            acc.finalErrorMessage ?? null,
          );
        }
      }
    } catch (wakeupError) {
      const message = wakeupError instanceof Error ? wakeupError.message : String(wakeupError);
      for (const sourceId of sourceLabels) {
        if (services.scheduler.getSchedule(sourceId)) {
          services.scheduler.recordRunOutcome(sourceId, "error", message);
        }
      }
      services.traceBus.emit({
        kind: "driver_turn",
        threadId,
        branchId,
        durationMs: Number((performance.now() - wakeupStartedAt).toFixed(3)),
        outcome: "error",
        detail: "background_wakeup",
        error: message,
      });
      const failedNode = services.store.appendNode({
        threadId,
        branchId,
        kind: "assistant_message",
        profileId: chosenProfile.id,
        model: chosenModel ?? null,
        searchText: message,
        payload: {
          text: "",
          status: "failed",
          errorMessage: message,
          source: "background_wakeup",
        },
      });
      ops.broadcast({
        type: "node_appended",
        threadId,
        branchId,
        node: failedNode,
      });
      ops.broadcast({
        type: "daemon_error",
        threadId,
        message,
      });
    } finally {
      state.activeTurns.delete(scopeKey);
      drainPendingWakeups(threadId, branchId);
    }
  };

  const drainPendingWakeups = (threadId: string, branchId: string): void => {
    const scopeKey = `${threadId}:${branchId}`;
    if (state.activeTurns.has(scopeKey)) {
      return;
    }
    const queued = services.store.takePendingWakeups(threadId, branchId);
    if (queued.length === 0) {
      return;
    }
    const combinedPrompt = queued
      .map((item) => `[Background notification: ${item.sourceLabel}]\n${item.message}`)
      .join("\n\n");
    const sourceLabels = queued.map((item) => item.sourceLabel);
    void runHiddenWakeupTurn(threadId, branchId, combinedPrompt, sourceLabels);
  };

  const enqueueThreadWakeup = (
    threadId: string,
    branchId: string,
    message: string,
    sourceLabel: string,
  ): void => {
    services.scheduler.notifyMessageArrived(threadId, sourceLabel);
    const scopeKey = `${threadId}:${branchId}`;
    services.store.enqueuePendingWakeup({
      id: `wk-${randomUUID().slice(0, 8)}`,
      threadId,
      branchId,
      sourceLabel,
      message,
      createdAt: new Date().toISOString(),
    });
    if (!state.activeTurns.has(scopeKey)) {
      drainPendingWakeups(threadId, branchId);
    }
  };

  const runIsolatedScheduledTurn = async (record: ScheduleRecord): Promise<void> => {
    const thread = services.store.getThread(record.threadId);
    if (!thread) {
      services.scheduler.recordRunOutcome(record.id, "error", "Thread not found.");
      return;
    }
    const { profiles } = ops.loadProviderSnapshot();
    const chosenProfile =
      (record.profileId
        ? profiles.find((entry) => entry.id === record.profileId && entry.enabled)
        : undefined) ??
      (state.currentSettings.backgroundModelProfileId
        ? profiles.find(
            (entry) =>
              entry.id === state.currentSettings.backgroundModelProfileId && entry.enabled,
          )
        : undefined) ??
      (thread.lastProfileId
        ? profiles.find((entry) => entry.id === thread.lastProfileId && entry.enabled)
        : undefined) ??
      (state.currentSettings.defaultProfileId
        ? profiles.find(
            (entry) => entry.id === state.currentSettings.defaultProfileId && entry.enabled,
          )
        : undefined) ??
      profiles.find((entry) => entry.enabled);
    if (!chosenProfile) {
      services.scheduler.recordRunOutcome(record.id, "error", "No enabled provider available.");
      return;
    }
    const chosenModel =
      record.model ??
      (state.currentSettings.backgroundModelProfileId === chosenProfile.id &&
      state.currentSettings.backgroundModel
        ? state.currentSettings.backgroundModel
        : undefined) ??
      (thread.lastProfileId === chosenProfile.id && thread.lastModel
        ? thread.lastModel
        : undefined) ??
      chosenProfile.defaultModel;
    const startedAt = performance.now();
    const instance = await services.driverRegistry.createInstance(chosenProfile, {
      workingDirectory: thread.workingDirectory,
    });
    let assistantText = "";
    let finalStatus: "completed" | "cancelled" | "failed" = "completed";
    let finalErrorMessage: string | undefined;
    try {
      const prompt = `[Isolated scheduled check. Reply with exactly NO_REPLY if nothing requires user attention, otherwise return a brief update.]\n\n${record.prompt}`;
      await instance.startTurn(
        {
          threadId: `sched-${record.id}-${Date.now()}`,
          branchId: "isolated",
          prompt,
          workingDirectory: thread.workingDirectory,
          model: chosenModel,
          reasoningEffort: state.currentSettings.defaultEffort,
          mode: state.currentSettings.defaultMode,
        },
        (event) => {
          if (event.type === "text_delta") {
            assistantText += event.delta;
          } else if (event.type === "turn_completed") {
            finalStatus = event.status;
            finalErrorMessage = event.errorMessage;
          }
        },
      );
      const trimmedReply = assistantText.trim();
      const isSilentNoOp =
        (trimmedReply === "NO_REPLY" || trimmedReply === "HEARTBEAT_OK") && !finalErrorMessage;
      services.traceBus.emit({
        kind: "driver_turn",
        threadId: record.threadId,
        branchId: record.branchId,
        durationMs: Number((performance.now() - startedAt).toFixed(3)),
        outcome: isSilentNoOp ? "completed" : finalStatus,
        detail: isSilentNoOp ? "isolated_schedule:silent" : "isolated_schedule",
        error: finalErrorMessage,
      });
      if (isSilentNoOp) {
        services.scheduler.recordRunOutcome(record.id, "silent", null);
        return;
      }
      if ((finalStatus as string) === "failed" || finalErrorMessage) {
        services.scheduler.recordRunOutcome(
          record.id,
          "error",
          finalErrorMessage ?? "Scheduled check failed.",
        );
        return;
      }
      services.scheduler.recordRunOutcome(record.id, "ok", null);
      if (trimmedReply.length > 0) {
        const reportNode = services.store.appendNode({
          threadId: record.threadId,
          branchId: record.branchId,
          kind: "system_note",
          profileId: chosenProfile.id,
          model: chosenModel ?? null,
          searchText: `${record.prompt} ${trimmedReply}`,
          payload: {
            subtype: "schedule_report",
            scheduleId: record.id,
            label: record.prompt.slice(0, 80),
            text: trimmedReply,
            model: chosenModel ?? null,
          },
        });
        ops.broadcast({
          type: "node_appended",
          threadId: record.threadId,
          branchId: record.branchId,
          node: reportNode,
        });
        ops.broadcast({
          type: "schedule_fired",
          threadId: record.threadId,
          branchId: record.branchId,
          scheduleId: record.id,
          label: record.prompt.slice(0, 80),
          preview: trimmedReply.slice(0, 180),
        });
      }
    } catch (scheduleError) {
      const message =
        scheduleError instanceof Error ? scheduleError.message : String(scheduleError);
      services.traceBus.emit({
        kind: "driver_turn",
        threadId: record.threadId,
        branchId: record.branchId,
        durationMs: Number((performance.now() - startedAt).toFixed(3)),
        outcome: "error",
        detail: "isolated_schedule",
        error: message,
      });
      services.scheduler.recordRunOutcome(record.id, "error", message);
    } finally {
      await instance.dispose().catch(() => {});
    }
  };

  return {
    listUnifiedBackgroundTasks,
    runHiddenWakeupTurn,
    drainPendingWakeups,
    enqueueThreadWakeup,
    runIsolatedScheduledTurn,
  };
}

export function createBackgroundRegistryForContext(
  ctx: DaemonContext,
  logDirectory: string,
): BackgroundTaskRegistry {
  const { config, state, services, ops } = ctx;
  const registry = new BackgroundTaskRegistry({
    maxConcurrent: state.currentSettings.maxConcurrentBackgroundTasks,
    logDirectory,
    guardBinaryPath: config.guardBinaryPath,
    store: {
      upsertBackgroundTask: (snapshot) => services.store.upsertBackgroundTask(snapshot),
    },
    onEvent: (event) => {
      ops.broadcast({
        type: "background_tasks_updated",
        tasks: ops.listUnifiedBackgroundTasks(),
        maxConcurrent: registry.getMaxConcurrent(),
      });
      if (event.type === "timeout_notice") {
        ops.enqueueThreadWakeup(
          event.task.threadId,
          event.task.branchId,
          event.message ?? `Task '${event.task.label}' is still running.`,
          event.task.id,
        );
      } else if (event.type === "pattern_match") {
        ops.enqueueThreadWakeup(
          event.task.threadId,
          event.task.branchId,
          `Matched pattern '${event.task.watchPattern ?? ""}' in task ${event.task.id}:\n${event.matchedLine ?? ""}`,
          `Monitor: ${event.task.label}`,
        );
      } else if (event.type === "finished" && event.task.kind === "shell_bg") {
        const tailText = event.task.logTail.slice(-15).join("\n");
        const statusSummary = `Task '${event.task.label}' (${event.task.id}) ${event.task.status} (exit ${event.task.exitCode ?? "unknown"}).${tailText ? `\nLast output:\n${tailText}` : ""}`;
        ops.enqueueThreadWakeup(
          event.task.threadId,
          event.task.branchId,
          statusSummary,
          event.task.id,
        );
      }
    },
  });
  return registry;
}
