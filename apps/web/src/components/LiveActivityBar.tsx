import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import type { BackgroundTaskRecord, GoalLedgerState, ScheduleRecord } from "../lib/types";
import { battenStore } from "../state/store";
import { CloseIcon, PauseIcon, PlayIcon, PlusIcon, StopCircleIcon } from "./Icons";

function formatRemainingTime(targetIso: string | null, nowMs: number): string {
  if (!targetIso) {
    return "0s";
  }
  const targetMs = Date.parse(targetIso);
  if (!Number.isFinite(targetMs)) {
    return "0s";
  }
  const remainingSeconds = Math.max(0, Math.ceil((targetMs - nowMs) / 1000));
  if (remainingSeconds < 60) {
    return `${remainingSeconds}s`;
  }
  const minutes = Math.floor(remainingSeconds / 60);
  const seconds = remainingSeconds % 60;
  if (minutes < 60) {
    return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  const remainderMinutes = minutes % 60;
  return remainderMinutes > 0 ? `${hours}h ${remainderMinutes}m` : `${hours}h`;
}

function formatExpiryLabel(expiresAt: string | null | undefined, nowMs: number): string {
  if (!expiresAt) {
    return "";
  }
  const targetMs = Date.parse(expiresAt);
  if (!Number.isFinite(targetMs)) {
    return "";
  }
  if (targetMs <= nowMs) {
    return "expired";
  }
  return `exp ${formatRemainingTime(expiresAt, nowMs)}`;
}

type CadencePreset = "5m" | "15m" | "1h" | "daily" | "once5m" | "custom";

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

  const outcomeTone = (outcome: string | null | undefined): string => {
    if (outcome === "ok") {
      return "text-ok";
    }
    if (outcome === "error") {
      return "text-bad";
    }
    return "text-muted";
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
              <form
                onSubmit={(event) => void handleCreateSchedule(event)}
                class="rounded-control bg-surface-2/60 p-2.5 flex flex-col gap-2"
              >
                <input
                  type="text"
                  value={newPrompt()}
                  onInput={(event) => setNewPrompt(event.currentTarget.value)}
                  placeholder="What should be checked or done?"
                  aria-label="Schedule prompt"
                  class="w-full h-7 rounded-control border border-line bg-surface px-2.5 text-[12px] text-fg placeholder:text-subtle focus:outline-none focus:border-fg"
                />
                <div class="flex flex-wrap items-center gap-1.5">
                  <For
                    each={[
                      { id: "5m", label: "Every 5m" },
                      { id: "15m", label: "Every 15m" },
                      { id: "1h", label: "Every 1h" },
                      { id: "daily", label: "Daily 09:00" },
                      { id: "once5m", label: "In 5m" },
                      { id: "custom", label: "Custom" },
                    ] as const}
                  >
                    {(preset) => (
                      <button
                        type="button"
                        aria-pressed={cadencePreset() === preset.id}
                        onClick={() => setCadencePreset(preset.id)}
                        class={`h-6 px-2 rounded-control text-[11px] transition-colors ${
                          cadencePreset() === preset.id
                            ? "bg-action text-action-fg font-medium"
                            : "bg-surface text-muted hover:text-fg"
                        }`}
                      >
                        {preset.label}
                      </button>
                    )}
                  </For>
                </div>
                <Show when={cadencePreset() === "custom"}>
                  <input
                    type="text"
                    value={customCron()}
                    onInput={(event) => setCustomCron(event.currentTarget.value)}
                    placeholder="*/10 * * * *"
                    aria-label="Custom cron expression"
                    class="w-full h-7 rounded-control border border-line bg-surface px-2.5 text-[11.5px] font-mono text-fg focus:outline-none focus:border-fg"
                  />
                </Show>
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <div class="flex items-center gap-1.5">
                    <button
                      type="button"
                      aria-pressed={executionMode() === "isolated"}
                      onClick={() => setExecutionMode("isolated")}
                      class={`h-6 px-2 rounded-control text-[11px] transition-colors ${
                        executionMode() === "isolated"
                          ? "bg-action text-action-fg font-medium"
                          : "bg-surface text-muted hover:text-fg"
                      }`}
                    >
                      Isolated
                    </button>
                    <button
                      type="button"
                      aria-pressed={executionMode() === "in_thread"}
                      onClick={() => setExecutionMode("in_thread")}
                      class={`h-6 px-2 rounded-control text-[11px] transition-colors ${
                        executionMode() === "in_thread"
                          ? "bg-action text-action-fg font-medium"
                          : "bg-surface text-muted hover:text-fg"
                      }`}
                    >
                      In thread
                    </button>
                    <Show when={cadencePreset() !== "once5m"}>
                      <button
                        type="button"
                        aria-pressed={autoExpire72h()}
                        onClick={() => setAutoExpire72h((previous) => !previous)}
                        class={`h-6 px-2 rounded-control text-[11px] transition-colors ${
                          autoExpire72h()
                            ? "bg-surface-hover text-fg font-medium"
                            : "bg-surface text-muted hover:text-fg"
                        }`}
                      >
                        {autoExpire72h() ? "Expires 72h" : "No expiry"}
                      </button>
                    </Show>
                  </div>
                  <button
                    type="submit"
                    disabled={creatingSchedule() || !newPrompt().trim()}
                    class="h-7 px-3 rounded-pill bg-action text-action-fg text-[11px] font-medium disabled:opacity-45 transition-opacity"
                  >
                    Create
                  </button>
                </div>
              </form>
            </Show>

            <Show when={threadSchedules().length > 0}>
              <div class="flex flex-col gap-1.5">
                <span class="text-[11px] font-medium text-muted">Timers and schedules</span>
                <For each={threadSchedules()}>
                  {(entry) => {
                    const isFinished = () =>
                      entry.status === "expired" || entry.status === "fired" || entry.status === "cancelled";
                    const expiryText = () => formatExpiryLabel(entry.expiresAt, nowMs());
                    return (
                      <div class="rounded-control bg-surface-2/60 px-2.5 py-1.5 flex items-center justify-between gap-2 min-w-0">
                        <div class="flex flex-col min-w-0 flex-1">
                          <span class="text-fg truncate">{entry.prompt}</span>
                          <span class="text-[11px] font-mono tabular-nums text-muted flex flex-wrap items-center gap-x-1.5">
                            <span>
                              {entry.kind === "timer" && entry.status === "active"
                                ? `timer in ${formatRemainingTime(entry.nextFireAt, nowMs())}`
                                : `${entry.cronExpression ?? entry.kind} (${entry.status})`}
                            </span>
                            <Show when={entry.executionMode}>
                              <span>{entry.executionMode === "isolated" ? "isolated" : "in thread"}</span>
                            </Show>
                            <Show when={expiryText() && entry.status === "active"}>
                              <span>{expiryText()}</span>
                            </Show>
                            <Show when={entry.lastOutcome}>
                              <span class={outcomeTone(entry.lastOutcome)}>
                                last: {entry.lastOutcome}
                              </span>
                            </Show>
                          </span>
                        </div>
                        <Show when={!isFinished()}>
                          <div class="flex items-center gap-1 shrink-0">
                            <Show when={entry.kind === "cron"}>
                              <button
                                type="button"
                                aria-label={entry.status === "paused" ? "Resume schedule" : "Pause schedule"}
                                onClick={() =>
                                  void battenStore.togglePauseSchedule(entry.id, entry.status === "paused")
                                }
                                class="w-6 h-6 rounded-control text-muted hover:text-fg hover:bg-surface flex items-center justify-center transition-colors"
                              >
                                <Show
                                  when={entry.status === "paused"}
                                  fallback={<PauseIcon class="w-3.5 h-3.5" />}
                                >
                                  <PlayIcon class="w-3.5 h-3.5" />
                                </Show>
                              </button>
                            </Show>
                            <button
                              type="button"
                              aria-label="Cancel schedule"
                              onClick={() => void battenStore.cancelSchedule(entry.id)}
                              class="w-6 h-6 rounded-control text-muted hover:text-bad hover:bg-surface flex items-center justify-center transition-colors"
                            >
                              <CloseIcon class="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </Show>
                      </div>
                    );
                  }}
                </For>
              </div>
            </Show>

            <Show when={threadTasks().length > 0}>
              <div class="flex flex-col gap-1.5">
                <div class="flex items-center justify-between gap-2">
                  <span class="text-[11px] font-medium text-muted">Background tasks</span>
                  <span class="text-[11px] font-mono tabular-nums text-muted">
                    limit {battenStore.state.maxConcurrentBackgroundTasks}
                  </span>
                </div>
                <For each={threadTasks()}>
                  {(task) => (
                    <div class="rounded-control bg-surface-2/60 px-2.5 py-1.5 flex flex-col gap-1.5 min-w-0">
                      <div class="flex items-center justify-between gap-2 min-w-0">
                        <div class="flex flex-col min-w-0 flex-1">
                          <button
                            type="button"
                            onClick={() => void handleToggleLogs(task.id)}
                            class="min-h-6 py-0.5 text-left text-fg truncate hover:opacity-80 transition-opacity"
                          >
                            {task.label}
                          </button>
                          <span class="text-[11px] font-mono tabular-nums text-muted">
                            {task.status}
                            {task.kind === "subagent" ? " (subagent)" : ""}
                            {task.watchPattern ? ` | watch ${task.watchPattern}` : ""}
                          </span>
                        </div>
                        <button
                          type="button"
                          aria-label={task.status === "queued" ? "Remove queued task" : "Kill task"}
                          onClick={() => void battenStore.stopBackgroundTask(task.id)}
                          class="h-7 px-2.5 rounded-control text-[11px] text-muted hover:text-bad hover:bg-surface transition-colors shrink-0"
                        >
                          {task.status === "queued" ? "Remove" : "Kill"}
                        </button>
                      </div>
                      <Show when={selectedLogTaskId() === task.id}>
                        <div class="flex flex-col gap-1.5">
                          <div class="flex items-center justify-between gap-2">
                            <span class="text-[10.5px] font-mono text-muted">Live output</span>
                            <button
                              type="button"
                              aria-pressed={followLogs()}
                              onClick={() => setFollowLogs((previous) => !previous)}
                              class={`h-6 px-2 rounded-control text-[10.5px] transition-colors ${
                                followLogs()
                                  ? "bg-surface text-fg font-medium"
                                  : "text-muted hover:text-fg"
                              }`}
                            >
                              {followLogs() ? "Following" : "Follow"}
                            </button>
                          </div>
                          <pre class="rounded-control bg-code-bg px-2 py-1.5 font-mono text-[10.5px] text-muted overflow-x-auto max-h-28 whitespace-pre-wrap break-words">
                            {loadedLogLines().length > 0
                              ? loadedLogLines().join("\n")
                              : "No output yet."}
                          </pre>
                          <Show when={task.status === "running" && task.kind === "shell_bg"}>
                            <form
                              onSubmit={(event) => void handleSendStdin(task.id, event)}
                              class="flex items-center gap-1.5"
                            >
                              <input
                                type="text"
                                value={stdinDraft()}
                                onInput={(event) => setStdinDraft(event.currentTarget.value)}
                                placeholder="Send stdin..."
                                aria-label="Send stdin to background task"
                                class="flex-1 min-w-0 h-7 rounded-control border border-line bg-surface px-2 text-[11px] font-mono text-fg focus:outline-none focus:border-fg"
                              />
                              <button
                                type="submit"
                                disabled={!stdinDraft()}
                                class="h-7 px-2.5 rounded-control bg-surface hover:bg-surface-hover text-[11px] text-fg font-medium disabled:opacity-45 transition-colors"
                              >
                                Send
                              </button>
                            </form>
                          </Show>
                        </div>
                      </Show>
                    </div>
                  )}
                </For>
              </div>
            </Show>

            <Show when={activeGoals().length > 0}>
              <div class="flex flex-col gap-1.5">
                <span class="text-[11px] font-medium text-muted">Active goals</span>
                <For each={activeGoals()}>
                  {(item) => {
                    const isPaused = () => item.ledger.status === "paused";
                    const budgetLabel = () => {
                      const spent = item.ledger.spentUsd ?? 0;
                      const maxBudget = item.ledger.maxBudgetUsd;
                      if (typeof maxBudget === "number" && maxBudget > 0) {
                        return `$${spent.toFixed(3)} / $${maxBudget.toFixed(2)}`;
                      }
                      if (spent > 0) {
                        return `$${spent.toFixed(3)}`;
                      }
                      return "";
                    };
                    return (
                      <div class="rounded-control bg-surface-2/60 px-2.5 py-1.5 flex items-center justify-between gap-2 min-w-0">
                        <div class="flex flex-col min-w-0 flex-1">
                          <button
                            type="button"
                            onClick={() => {
                              setExpanded(false);
                              battenStore.openInspectorTab("tasks");
                            }}
                            class="min-h-6 py-0.5 text-left text-fg truncate hover:opacity-80 transition-opacity"
                          >
                            {item.ledger.goal}
                          </button>
                          <span class="text-[11px] font-mono tabular-nums text-muted">
                            Round {item.ledger.roundsRun}/{item.ledger.maxRounds}
                            {isPaused() ? " (paused)" : ""}
                            {budgetLabel() ? ` | ${budgetLabel()}` : ""}
                          </span>
                        </div>
                        <div class="flex items-center gap-1 shrink-0">
                          <Show
                            when={isPaused()}
                            fallback={
                              <button
                                type="button"
                                aria-label="Pause goal"
                                onClick={() => void battenStore.pauseThreadGoal(item.threadId)}
                                class="h-7 px-2 rounded-control text-[11px] text-fg bg-surface hover:bg-surface-hover inline-flex items-center gap-1 transition-colors"
                              >
                                <PauseIcon class="w-3 h-3" />
                                <span>Pause</span>
                              </button>
                            }
                          >
                            <button
                              type="button"
                              aria-label="Resume goal"
                              onClick={() => void battenStore.resumeThreadGoal(item.threadId)}
                              class="h-7 px-2 rounded-control text-[11px] text-fg bg-surface hover:bg-surface-hover inline-flex items-center gap-1 transition-colors"
                            >
                              <PlayIcon class="w-3 h-3" />
                              <span>Resume</span>
                            </button>
                          </Show>
                          <button
                            type="button"
                            aria-label="Stop goal"
                            onClick={() => void battenStore.stopGoal(item.threadId)}
                            class="h-7 px-2 rounded-control text-[11px] text-muted hover:text-bad hover:bg-surface inline-flex items-center gap-1 transition-colors"
                          >
                            <StopCircleIcon class="w-3 h-3" />
                            <span>Stop</span>
                          </button>
                        </div>
                      </div>
                    );
                  }}
                </For>
              </div>
            </Show>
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
