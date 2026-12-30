import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js";
import type { BackgroundTaskRecord, GoalLedgerState, ScheduleRecord } from "../../lib/types";
import { battenStore } from "../../state/store";
import { CloseIcon, PlusIcon } from "../Icons";
import {
  ActiveGoalsSection,
  BackgroundTasksSection,
  SchedulesSection,
} from "./ActivitySections";
import { CreateScheduleForm } from "./CreateScheduleForm";
import { formatRemainingTime, type CadencePreset } from "./helpers";

export function LiveActivityBar(props: { threadId?: string | null }) {
  const [expanded, setExpanded] = createSignal(false);
  const [nowMs, setNowMs] = createSignal(Date.now());
  const [selectedLogTaskId, setSelectedLogTaskId] = createSignal<string | null>(null);
  const [loadedLogLines, setLoadedLogLines] = createSignal<string[]>([]);
  const [followLogs, setFollowLogs] = createSignal(true);
  const [stdinDraft, setStdinDraft] = createSignal("");
  const [showCreateForm, setShowCreateForm] = createSignal(false);
  const [newPrompt, setNewPrompt] = createSignal("");
  const [cadencePreset, setCadencePreset] = createSignal<CadencePreset>("15m");
  const [customCron, setCustomCron] = createSignal("*/10 * * * *");
  const [executionMode, setExecutionMode] = createSignal<"isolated" | "in_thread">("isolated");
  const [autoExpire72h, setAutoExpire72h] = createSignal(true);
  const [creatingSchedule, setCreatingSchedule] = createSignal(false);
  let lastSeenOpenToken = battenStore.state.activityBarOpenToken;

  // Allow `/schedule` slash command to open the popover straight to the creator form.
  createEffect(() => {
    const token = battenStore.state.activityBarOpenToken;
    if (token > lastSeenOpenToken) {
      lastSeenOpenToken = token;
      setExpanded(true);
      setShowCreateForm(true);
    }
  });

  const threadSchedules = createMemo<ScheduleRecord[]>(() => {
    const all = battenStore.state.schedules;
    if (!props.threadId) {
      return all;
    }
    return all.filter((entry) => entry.threadId === props.threadId);
  });

  const activeTimers = createMemo(() =>
    threadSchedules().filter((entry) => entry.status === "active" && entry.kind === "timer"),
  );

  const activeOrPausedCrons = createMemo(() =>
    threadSchedules().filter(
      (entry) =>
        entry.kind === "cron" && (entry.status === "active" || entry.status === "paused"),
    ),
  );

  const threadTasks = createMemo<BackgroundTaskRecord[]>(() => {
    const all = battenStore.state.backgroundTasks.filter(
      (entry) => entry.kind === "shell_bg" || entry.kind === "subagent" || entry.kind === "terminal",
    );
    if (!props.threadId) {
      return all;
    }
    return all.filter((entry) => entry.threadId === props.threadId);
  });

  const runningTasksCount = createMemo(
    () => threadTasks().filter((entry) => entry.status === "running").length,
  );
  const queuedTasksCount = createMemo(
    () => threadTasks().filter((entry) => entry.status === "queued").length,
  );

  const activeGoals = createMemo<Array<{ threadId: string; ledger: GoalLedgerState }>>(() => {
    const map = battenStore.state.activeGoalsByThread;
    const entries = Object.entries(map)
      .filter(([, ledger]) => ledger.status === "running" || ledger.status === "paused")
      .map(([threadId, ledger]) => ({ threadId, ledger }));
    if (!props.threadId) {
      return entries;
    }
    return entries.filter((entry) => entry.threadId === props.threadId);
  });

  const hasAnyActivity = createMemo(
    () =>
      threadSchedules().length > 0 ||
      threadTasks().length > 0 ||
      activeGoals().length > 0,
  );

  // Only tick every second while at least one active timer/cron exists.
  createEffect(() => {
    const hasTickingSchedule = threadSchedules().some(
      (entry) => entry.status === "active" && Boolean(entry.nextFireAt),
    );
    if (!hasTickingSchedule) {
      return;
    }
    setNowMs(Date.now());
    const intervalId = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    onCleanup(() => clearInterval(intervalId));
  });

  // Live follow tail logs for the open running task drawer.
  createEffect(() => {
    const taskId = selectedLogTaskId();
    if (!taskId || !followLogs() || !expanded()) {
      return;
    }
    const targetTask = threadTasks().find((entry) => entry.id === taskId);
    if (!targetTask || targetTask.status !== "running") {
      return;
    }
    const timerId = setInterval(() => {
      void battenStore.loadBackgroundTaskLogs(taskId, 40).then((lines) => {
        if (selectedLogTaskId() === taskId) {
          setLoadedLogLines(lines);
        }
      });
    }, 1500);
    onCleanup(() => clearInterval(timerId));
  });

  const summaryText = createMemo(() => {
    const parts: string[] = [];
    const timers = activeTimers();
    if (timers.length > 0) {
      const soonest = [...timers].sort(
        (left, right) =>
          Date.parse(left.nextFireAt ?? "") - Date.parse(right.nextFireAt ?? ""),
      )[0]!;
      const label =
        timers.length === 1
          ? `Waiting for ${formatRemainingTime(soonest.nextFireAt, nowMs())} timer`
          : `Waiting for ${timers.length} timers (${formatRemainingTime(soonest.nextFireAt, nowMs())} next)`;
      parts.push(label);
    } else if (activeOrPausedCrons().length > 0) {
      const cronCount = activeOrPausedCrons().length;
      parts.push(cronCount === 1 ? "1 schedule" : `${cronCount} schedules`);
    }

    const runningCount = runningTasksCount();
    const queuedCount = queuedTasksCount();
    if (runningCount > 0 || queuedCount > 0) {
      const taskLabel =
        runningCount === 1 ? "1 task running" : `${runningCount} tasks running`;
      if (queuedCount > 0) {
        parts.push(`${runningCount > 0 ? taskLabel : "0 tasks running"} (${queuedCount} queued)`);
      } else {
        parts.push(taskLabel);
      }
    }

    const goalList = activeGoals();
    if (goalList.length > 0) {
      const pausedCount = goalList.filter((entry) => entry.ledger.status === "paused").length;
      if (pausedCount === goalList.length) {
        parts.push(pausedCount === 1 ? "1 paused goal" : `${pausedCount} paused goals`);
      } else {
        parts.push(goalList.length === 1 ? "1 active goal" : `${goalList.length} active goals`);
      }
    }

    if (parts.length === 0) {
      return "Background activity";
    }
    return parts.join(", ");
  });

  const handleToggleLogs = async (taskId: string) => {
    if (selectedLogTaskId() === taskId) {
      setSelectedLogTaskId(null);
      setLoadedLogLines([]);
      setStdinDraft("");
      return;
    }
    setSelectedLogTaskId(taskId);
    setStdinDraft("");
    const lines = await battenStore.loadBackgroundTaskLogs(taskId, 40);
    setLoadedLogLines(lines);
  };

  const handleSendStdin = async (taskId: string, event: Event) => {
    event.preventDefault();
    const value = stdinDraft();
    if (!value) {
      return;
    }
    const ok = await battenStore.sendBackgroundTaskInput(taskId, `${value}\n`);
    if (ok) {
      setStdinDraft("");
      const lines = await battenStore.loadBackgroundTaskLogs(taskId, 40);
      setLoadedLogLines(lines);
    }
  };

  const handleCreateSchedule = async (event: Event) => {
    event.preventDefault();
    const threadId = props.threadId ?? battenStore.state.activeThreadId;
    const prompt = newPrompt().trim();
    if (!threadId || !prompt || creatingSchedule()) {
      return;
    }
    const preset = cadencePreset();
    let durationSeconds: number | undefined;
    let cronExpression: string | undefined;
    if (preset === "once5m") {
      durationSeconds = 300;
    } else if (preset === "5m") {
      cronExpression = "*/5 * * * *";
    } else if (preset === "15m") {
      cronExpression = "*/15 * * * *";
    } else if (preset === "1h") {
      cronExpression = "0 * * * *";
    } else if (preset === "daily") {
      cronExpression = "0 9 * * *";
    } else {
      cronExpression = customCron().trim();
    }
    setCreatingSchedule(true);
    const created = await battenStore.createThreadSchedule({
      threadId,
      branchId: battenStore.state.activeBranchId ?? "main",
      durationSeconds,
      cronExpression,
      prompt,
      executionMode: executionMode(),
      expiresInHours: preset === "once5m" ? null : autoExpire72h() ? 72 : null,
    });
    setCreatingSchedule(false);
    if (created) {
      setNewPrompt("");
      setShowCreateForm(false);
    }
  };

  return (
    <Show when={hasAnyActivity() || expanded()}>
      <div class="relative w-full mb-1.5 flex flex-col">
        <Show when={expanded()}>
          <div
            role="dialog"
            aria-label="Background activity"
            class="mb-1.5 rounded-card border border-line bg-surface shadow-popover p-3 flex flex-col gap-3 text-[12px] batten-fade-in max-h-[380px] overflow-y-auto batten-scroll-contain"
          >
            <div class="flex items-center justify-between gap-2">
              <span class="font-medium text-fg">Background activity</span>
              <div class="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setShowCreateForm((previous) => !previous)}
                  class="h-6 px-2 rounded-control text-[11px] font-medium text-fg bg-surface-2 hover:bg-surface-hover inline-flex items-center gap-1 transition-colors"
                >
                  <PlusIcon class="w-3 h-3" />
                  <span>New schedule</span>
                </button>
                <button
                  type="button"
                  aria-label="Close background activity"
                  onClick={() => setExpanded(false)}
                  class="w-6 h-6 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
                >
                  <CloseIcon class="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <Show when={showCreateForm()}>
              <CreateScheduleForm
                newPrompt={newPrompt()}
                cadencePreset={cadencePreset()}
                customCron={customCron()}
                executionMode={executionMode()}
                autoExpire72h={autoExpire72h()}
                creatingSchedule={creatingSchedule()}
                onPromptChange={setNewPrompt}
                onCadenceChange={setCadencePreset}
                onCustomCronChange={setCustomCron}
                onExecutionModeChange={setExecutionMode}
                onToggleAutoExpire72h={() => setAutoExpire72h((previous) => !previous)}
                onSubmit={(event) => void handleCreateSchedule(event)}
              />
            </Show>

            <SchedulesSection schedules={threadSchedules()} nowMs={nowMs()} />

            <BackgroundTasksSection
              tasks={threadTasks()}
              selectedLogTaskId={selectedLogTaskId()}
              loadedLogLines={loadedLogLines()}
              followLogs={followLogs()}
              stdinDraft={stdinDraft()}
              onToggleLogs={(taskId) => void handleToggleLogs(taskId)}
              onToggleFollowLogs={() => setFollowLogs((previous) => !previous)}
              onStdinDraftChange={setStdinDraft}
              onSendStdin={(taskId, event) => void handleSendStdin(taskId, event)}
            />

            <ActiveGoalsSection
              goals={activeGoals()}
              onOpenTasksInspector={() => {
                setExpanded(false);
                battenStore.openInspectorTab("tasks");
              }}
            />
          </div>
        </Show>

        <button
          type="button"
          aria-expanded={expanded()}
          onClick={() => setExpanded((previous) => !previous)}
          class="self-start px-2 py-0.5 rounded-control text-[12px] leading-snug text-muted hover:text-fg hover:bg-surface-2/60 transition-colors tabular-nums"
        >
          {summaryText()}
        </button>
      </div>
    </Show>
  );
}
