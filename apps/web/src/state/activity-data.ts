import { produce } from "solid-js/store";
import {
  cancelScheduleApi,
  createScheduleApi,
  createThreadTask,
  deleteThreadTask,
  fetchActivity,
  fetchBackgroundTaskLogs,
  fetchBackgroundTasks,
  fetchLiveDiff,
  fetchMcpDrift,
  fetchMetrics,
  fetchProviders,
  fetchSkills,
  fetchThreadPromptSuggestion,
  fetchThreads,
  fetchThreadSwarms,
  fetchThreadTasks,
  fetchTraces,
  fetchUsage,
  fetchWebSearchStatus,
  initVerifyConfig,
  killBackgroundTask,
  pauseScheduleApi,
  resumeScheduleApi,
  sendBackgroundTaskInputApi,
  updateThreadTask,
} from "../lib/api";
import { writeCachedUsageReport } from "../lib/quota-indicator";
import type {
  AppSettings,
  GoalLedgerState,
  ProviderCatalogResponse,
  ThreadTaskStatus,
  UsageWindow,
} from "../lib/types";
import type { BattenState, CachedThreadEntry, ShowToastFn, StoreSetState } from "./types";

export interface ActivityDataDeps {
  state: BattenState;
  setState: StoreSetState;
  showToast: ShowToastFn;
  upsertCachedThread: (
    threadId: string,
    branchId: string | null | undefined,
    patch: Partial<CachedThreadEntry>,
  ) => void;
  pickDefaultProvider: (catalog: ProviderCatalogResponse, settings: AppSettings) => void;
  triggerVerify: (threadId: string) => Promise<void>;
}

export function createActivityDataSlice(deps: ActivityDataDeps) {
  const { state, setState, showToast, upsertCachedThread, pickDefaultProvider, triggerVerify } =
    deps;

  let activeDiffLoadId = 0;
  let activeTracesLoadId = 0;

  const refreshThreads = async (): Promise<void> => {
    const data = await fetchThreads();
    setState("threads", data.threads);
    setState("branchesByThread", data.branchesByThread);
  };

  const refreshDiff = async (threadId: string): Promise<void> => {
    const requestId = ++activeDiffLoadId;
    if (state.activeThreadId === threadId) {
      setState("diffLoading", true);
    }
    try {
      const diff = await fetchLiveDiff(threadId);
      const branchId =
        state.threads.find((entry) => entry.id === threadId)?.activeBranchId ?? null;
      upsertCachedThread(threadId, branchId, { liveDiff: diff });
      if (state.activeThreadId === threadId && requestId === activeDiffLoadId) {
        setState("liveDiff", diff);
      }
    } catch {
      // Ignore transient diff errors.
    } finally {
      if (requestId === activeDiffLoadId) {
        setState("diffLoading", false);
      }
    }
  };

  const refreshTraces = async (threadId?: string): Promise<void> => {
    const requestId = ++activeTracesLoadId;
    setState("tracesLoading", true);
    try {
      const effectiveThreadId =
        state.traceScope === "all" ? undefined : (threadId ?? state.activeThreadId ?? undefined);
      const [{ traces, summary }, metrics] = await Promise.all([
        fetchTraces(effectiveThreadId, 150),
        fetchMetrics(),
      ]);
      if (requestId === activeTracesLoadId) {
        setState("traces", traces);
        setState("traceSummary", summary ?? null);
        setState("metrics", metrics);
      }
    } catch {
      // Ignore transient debug errors.
    } finally {
      if (requestId === activeTracesLoadId) {
        setState("tracesLoading", false);
      }
    }
  };

  const setTraceScope = (scope: "thread" | "all"): void => {
    setState("traceScope", scope);
    void refreshTraces(state.activeThreadId ?? undefined);
  };

  const refreshThreadTasks = async (threadId: string): Promise<void> => {
    setState("tasksLoading", true);
    try {
      const response = await fetchThreadTasks(threadId);
      void fetchThreadSwarms(threadId)
        .then((swarmResponse) => {
          setState(
            produce((draft) => {
              draft.swarmsByThread[threadId] = swarmResponse.runs;
            }),
          );
        })
        .catch(() => {});
      if (state.settings.promptSuggestionsEnabled) {
        void fetchThreadPromptSuggestion(threadId)
          .then((suggestionResponse) => {
            setState(
              produce((draft) => {
                draft.promptSuggestionsByThread[threadId] = suggestionResponse.suggestion
                  ? {
                      branchId: suggestionResponse.branchId ?? "",
                      turnId: suggestionResponse.turnId ?? null,
                      text: suggestionResponse.suggestion,
                    }
                  : null;
              }),
            );
          })
          .catch(() => {});
      }
      const branchId =
        state.threads.find((entry) => entry.id === threadId)?.activeBranchId ?? null;
      upsertCachedThread(threadId, branchId, { threadTasks: response.tasks });
      if (state.activeThreadId === threadId) {
        setState("threadTasks", response.tasks);
      }
    } catch {
      // Ignore transient task load failures.
    } finally {
      setState("tasksLoading", false);
    }
  };

  const addThreadTask = async (
    threadId: string,
    input: { title: string; verifyCommand?: string | null },
  ): Promise<boolean> => {
    try {
      const { task } = await createThreadTask(threadId, input);
      if (state.activeThreadId === threadId) {
        setState("threadTasks", (previous) =>
          previous.some((entry) => entry.id === task.id) ? previous : [...previous, task],
        );
      }
      return true;
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to create task");
      return false;
    }
  };

  const patchThreadTask = async (
    threadId: string,
    taskId: string,
    patch: {
      title?: string;
      status?: ThreadTaskStatus;
      verifyCommand?: string | null;
      lastEvidence?: string | null;
    },
  ): Promise<boolean> => {
    try {
      const { task } = await updateThreadTask(threadId, taskId, patch);
      if (state.activeThreadId === threadId) {
        setState("threadTasks", (previous) =>
          previous.map((entry) => (entry.id === taskId ? task : entry)),
        );
      }
      return true;
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to update task");
      return false;
    }
  };

  const removeThreadTask = async (threadId: string, taskId: string): Promise<void> => {
    try {
      await deleteThreadTask(threadId, taskId);
      if (state.activeThreadId === threadId) {
        setState("threadTasks", (previous) => previous.filter((entry) => entry.id !== taskId));
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to delete task");
    }
  };

  const refreshBackgroundTasks = async (): Promise<void> => {
    try {
      const { tasks, maxConcurrent } = await fetchBackgroundTasks();
      setState("backgroundTasks", tasks);
      if (typeof maxConcurrent === "number") {
        setState("maxConcurrentBackgroundTasks", maxConcurrent);
      }
    } catch {
      // Ignore transient failures.
    }
  };

  const refreshActivity = async (): Promise<void> => {
    try {
      const snapshot = await fetchActivity();
      setState("schedules", snapshot.schedules);
      setState("backgroundTasks", snapshot.tasks);
      setState("maxConcurrentBackgroundTasks", snapshot.maxConcurrent);
      const nextGoals: Record<string, GoalLedgerState> = {};
      for (const entry of snapshot.activeGoals) {
        if (entry.ledger?.status === "running") {
          nextGoals[entry.threadId] = entry.ledger;
        }
      }
      setState("activeGoalsByThread", nextGoals);
    } catch {
      // Ignore transient failures.
    }
  };

  const cancelSchedule = async (scheduleId: string): Promise<void> => {
    try {
      await cancelScheduleApi(scheduleId);
      await refreshActivity();
      showToast("Schedule cancelled");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to cancel schedule");
    }
  };

  const togglePauseSchedule = async (
    scheduleId: string,
    currentlyPaused: boolean,
  ): Promise<void> => {
    try {
      if (currentlyPaused) {
        await resumeScheduleApi(scheduleId);
      } else {
        await pauseScheduleApi(scheduleId);
      }
      await refreshActivity();
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to update schedule");
    }
  };

  const loadBackgroundTaskLogs = async (taskId: string, lines = 25): Promise<string[]> => {
    try {
      const result = await fetchBackgroundTaskLogs(taskId, lines);
      return result.lines;
    } catch {
      return [];
    }
  };

  const openSchedulePanel = (): void => {
    void refreshActivity();
    setState("activityBarOpenToken", (previous) => previous + 1);
  };

  const createThreadSchedule = async (input: {
    threadId: string;
    branchId?: string;
    durationSeconds?: number;
    cronExpression?: string;
    prompt: string;
    executionMode?: "in_thread" | "isolated";
    profileId?: string | null;
    model?: string | null;
    expiresInHours?: number | null;
  }): Promise<boolean> => {
    try {
      await createScheduleApi(input);
      await refreshActivity();
      showToast(
        input.executionMode === "isolated" ? "Isolated schedule created" : "Schedule created",
      );
      return true;
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to create schedule");
      return false;
    }
  };

  const sendBackgroundTaskInput = async (taskId: string, input: string): Promise<boolean> => {
    try {
      const result = await sendBackgroundTaskInputApi(taskId, input);
      if (!result.ok) {
        showToast(result.error ?? "Failed to send input");
        return false;
      }
      return true;
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to send input");
      return false;
    }
  };

  const stopBackgroundTask = async (taskId: string): Promise<void> => {
    try {
      await killBackgroundTask(taskId);
      await refreshBackgroundTasks();
      showToast("Task stopped");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to stop task");
    }
  };

  const saveDetectedVerifyConfig = async (threadId: string): Promise<void> => {
    try {
      await initVerifyConfig(threadId);
      showToast("Saved .batten/verify.toml");
      await triggerVerify(threadId);
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not save verify.toml");
    }
  };

  const refreshProviders = async (): Promise<void> => {
    const catalog = await fetchProviders();
    setState("providers", catalog);
    pickDefaultProvider(catalog, state.settings);
  };

  const refreshMcp = async (): Promise<void> => {
    try {
      const drift = await fetchMcpDrift();
      setState("mcpDrift", drift.report);
    } catch {
      setState("mcpDrift", null);
    }
  };

  const refreshWebSearchStatus = async (): Promise<void> => {
    try {
      const report = await fetchWebSearchStatus();
      setState("webSearchStatus", report);
    } catch {
      // Keep previous report on transient errors.
    }
  };

  const refreshUsage = async (
    window: UsageWindow = state.usageWindow,
    refresh = false,
  ): Promise<void> => {
    setState("usageWindow", window);
    setState("usageLoading", true);
    try {
      const report = await fetchUsage(window, 30, refresh);
      setState("usageReport", report);
      if (window === "7d") {
        writeCachedUsageReport(report);
      }
    } catch {
      // Keep previous report on transient errors.
    } finally {
      setState("usageLoading", false);
    }
  };

  const refreshSkills = async (directory?: string): Promise<void> => {
    try {
      const response = await fetchSkills(
        directory ?? (state.newThreadDirectory.trim() || undefined),
      );
      setState("installedSkills", response.skills);
    } catch {
      // Keep existing skills list on transient errors.
    }
  };

  return {
    refreshThreads,
    refreshDiff,
    refreshTraces,
    setTraceScope,
    refreshThreadTasks,
    addThreadTask,
    patchThreadTask,
    removeThreadTask,
    refreshBackgroundTasks,
    refreshActivity,
    cancelSchedule,
    togglePauseSchedule,
    loadBackgroundTaskLogs,
    openSchedulePanel,
    createThreadSchedule,
    sendBackgroundTaskInput,
    stopBackgroundTask,
    saveDetectedVerifyConfig,
    refreshProviders,
    refreshMcp,
    refreshWebSearchStatus,
    refreshUsage,
    refreshSkills,
  };
}
