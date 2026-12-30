import { For, Show } from "solid-js";
import type { BackgroundTaskRecord, GoalLedgerState, ScheduleRecord } from "../../lib/types";
import { battenStore } from "../../state/store";
import { CloseIcon, PauseIcon, PlayIcon, StopCircleIcon } from "../Icons";
import { formatExpiryLabel, formatRemainingTime, outcomeTone } from "./helpers";

export function SchedulesSection(props: {
  schedules: ScheduleRecord[];
  nowMs: number;
}) {
  return (
    <Show when={props.schedules.length > 0}>
      <div class="flex flex-col gap-1.5">
        <span class="text-[11px] font-medium text-muted">Timers and schedules</span>
        <For each={props.schedules}>
          {(entry) => {
            const isFinished = () =>
              entry.status === "expired" ||
              entry.status === "fired" ||
              entry.status === "cancelled";
            const expiryText = () => formatExpiryLabel(entry.expiresAt, props.nowMs);
            return (
              <div class="rounded-control bg-surface-2/60 px-2.5 py-1.5 flex items-center justify-between gap-2 min-w-0">
                <div class="flex flex-col min-w-0 flex-1">
                  <span class="text-fg truncate">{entry.prompt}</span>
                  <span class="text-[11px] font-mono tabular-nums text-muted flex flex-wrap items-center gap-x-1.5">
                    <span>
                      {entry.kind === "timer" && entry.status === "active"
                        ? `timer in ${formatRemainingTime(entry.nextFireAt, props.nowMs)}`
                        : `${entry.cronExpression ?? entry.kind} (${entry.status})`}
                    </span>
                    <Show when={entry.executionMode}>
                      <span>
                        {entry.executionMode === "isolated" ? "isolated" : "in thread"}
                      </span>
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
                        aria-label={
                          entry.status === "paused" ? "Resume schedule" : "Pause schedule"
                        }
                        onClick={() =>
                          void battenStore.togglePauseSchedule(
                            entry.id,
                            entry.status === "paused",
                          )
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
  );
}

export function BackgroundTasksSection(props: {
  tasks: BackgroundTaskRecord[];
  selectedLogTaskId: string | null;
  loadedLogLines: string[];
  followLogs: boolean;
  stdinDraft: string;
  onToggleLogs: (taskId: string) => void;
  onToggleFollowLogs: () => void;
  onStdinDraftChange: (value: string) => void;
  onSendStdin: (taskId: string, event: Event) => void;
}) {
  return (
    <Show when={props.tasks.length > 0}>
      <div class="flex flex-col gap-1.5">
        <div class="flex items-center justify-between gap-2">
          <span class="text-[11px] font-medium text-muted">Background tasks</span>
          <span class="text-[11px] font-mono tabular-nums text-muted">
            limit {battenStore.state.maxConcurrentBackgroundTasks}
          </span>
        </div>
        <For each={props.tasks}>
          {(task) => (
            <div class="rounded-control bg-surface-2/60 px-2.5 py-1.5 flex flex-col gap-1.5 min-w-0">
              <div class="flex items-center justify-between gap-2 min-w-0">
                <div class="flex flex-col min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={() => props.onToggleLogs(task.id)}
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
              <Show when={props.selectedLogTaskId === task.id}>
                <div class="flex flex-col gap-1.5">
                  <div class="flex items-center justify-between gap-2">
                    <span class="text-[10.5px] font-mono text-muted">Live output</span>
                    <button
                      type="button"
                      aria-pressed={props.followLogs}
                      onClick={() => props.onToggleFollowLogs()}
                      class={`h-6 px-2 rounded-control text-[10.5px] transition-colors ${
                        props.followLogs
                          ? "bg-surface text-fg font-medium"
                          : "text-muted hover:text-fg"
                      }`}
                    >
                      {props.followLogs ? "Following" : "Follow"}
                    </button>
                  </div>
                  <pre class="rounded-control bg-code-bg px-2 py-1.5 font-mono text-[10.5px] text-muted overflow-x-auto max-h-28 whitespace-pre-wrap break-words">
                    {props.loadedLogLines.length > 0
                      ? props.loadedLogLines.join("\n")
                      : "No output yet."}
                  </pre>
                  <Show when={task.status === "running" && task.kind === "shell_bg"}>
                    <form
                      onSubmit={(event) => props.onSendStdin(task.id, event)}
                      class="flex items-center gap-1.5"
                    >
                      <input
                        type="text"
                        value={props.stdinDraft}
                        onInput={(event) => props.onStdinDraftChange(event.currentTarget.value)}
                        placeholder="Send stdin..."
                        aria-label="Send stdin to background task"
                        class="flex-1 min-w-0 h-7 rounded-control border border-line bg-surface px-2 text-[11px] font-mono text-fg focus:outline-none focus:border-fg"
                      />
                      <button
                        type="submit"
                        disabled={!props.stdinDraft}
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
  );
}

export function ActiveGoalsSection(props: {
  goals: Array<{ threadId: string; ledger: GoalLedgerState }>;
  onOpenTasksInspector: () => void;
}) {
  return (
    <Show when={props.goals.length > 0}>
      <div class="flex flex-col gap-1.5">
        <span class="text-[11px] font-medium text-muted">Active goals</span>
        <For each={props.goals}>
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
                    onClick={() => props.onOpenTasksInspector()}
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
  );
}
