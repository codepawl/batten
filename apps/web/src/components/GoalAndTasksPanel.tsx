import { createMemo, createSignal, For, Show } from "solid-js";
import type { ThreadTask } from "../lib/types";
import { battenStore } from "../state/store";
import {
  AlertTriangleIcon,
  CheckCircleIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  StopCircleIcon,
  TrashIcon,
} from "./Icons";

export function GoalAndTasksPanel() {
  const [newTitle, setNewTitle] = createSignal("");
  const [submitting, setSubmitting] = createSignal(false);
  const [clearingDone, setClearingDone] = createSignal(false);

  const tasks = () => battenStore.state.threadTasks;
  const activeThreadId = () => battenStore.state.activeThreadId;
  const goalLedger = () => battenStore.state.goalLedger;

  const doneCount = createMemo(() => tasks().filter((entry) => entry.status === "passed").length);
  const progressRatio = createMemo(() => {
    const total = tasks().length;
    if (total === 0) {
      return 0;
    }
    return Math.min(1, Math.max(0, doneCount() / total));
  });

  const goalStatusTone = (status: string): string => {
    if (status === "verified") {
      return "text-ok";
    }
    if (status === "running") {
      return "text-fg";
    }
    if (status === "paused") {
      return "text-warn";
    }
    return "text-bad";
  };

  const goalStatusLabel = (status: string): string => {
    if (status === "verified") {
      return "Verified";
    }
    if (status === "running") {
      return "Running";
    }
    if (status === "paused") {
      return "Paused";
    }
    if (status === "budget_exceeded") {
      return "Budget reached";
    }
    if (status === "timeout") {
      return "Timed out";
    }
    if (status === "stagnated") {
      return "Stagnated";
    }
    if (status === "test_tampering") {
      return "Test tampered";
    }
    if (status === "contradiction_abort") {
      return "Aborted";
    }
    return "Failed";
  };

  const handleAddTask = async (event: Event) => {
    event.preventDefault();
    const threadId = activeThreadId();
    const title = newTitle().trim();
    if (!threadId || !title || submitting()) {
      return;
    }
    setSubmitting(true);
    const created = await battenStore.addThreadTask(threadId, { title });
    setSubmitting(false);
    if (created) {
      setNewTitle("");
    }
  };

  const handleToggleTask = async (task: ThreadTask) => {
    const threadId = activeThreadId();
    if (!threadId) {
      return;
    }
    if (task.status === "passed") {
      await battenStore.patchThreadTask(threadId, task.id, { status: "pending" });
      return;
    }
    await battenStore.patchThreadTask(threadId, task.id, {
      status: "passed",
      lastEvidence: task.lastEvidence || "Completed",
    });
  };

  const handleClearDone = async () => {
    const threadId = activeThreadId();
    if (!threadId || clearingDone()) {
      return;
    }
    const doneTasks = tasks().filter((entry) => entry.status === "passed");
    if (doneTasks.length === 0) {
      return;
    }
    setClearingDone(true);
    for (const task of doneTasks) {
      await battenStore.removeThreadTask(threadId, task.id);
    }
    setClearingDone(false);
  };

  return (
    <div class="flex-1 overflow-y-auto p-3 flex flex-col gap-3 batten-scroll-contain min-h-0 batten-fade-in">
      <Show when={goalLedger()}>
        {(ledger) => (
          <div class="rounded-card border border-line bg-surface p-3 flex flex-col gap-2">
            <div class="flex items-start justify-between gap-2">
              <div class="flex flex-col gap-0.5 min-w-0">
                <div class="flex items-center gap-2 flex-wrap">
                  <span class="text-[12px] font-semibold text-fg">Goal Ledger</span>
                  <span class={`text-[11px] font-medium ${goalStatusTone(ledger().status)}`}>
                    {goalStatusLabel(ledger().status)}
                  </span>
                  <span class="text-[11px] text-muted tabular-nums">
                    Round {ledger().roundsRun}/{ledger().maxRounds}
                  </span>
                  <Show when={(ledger().spentUsd ?? 0) > 0 || (ledger().maxBudgetUsd ?? 0) > 0}>
                    <span class="text-[11px] font-mono text-muted tabular-nums">
                      ${(ledger().spentUsd ?? 0).toFixed(3)}
                      {(ledger().maxBudgetUsd ?? 0) > 0
                        ? ` / $${(ledger().maxBudgetUsd ?? 0).toFixed(2)}`
                        : ""}
                    </span>
                  </Show>
                  <Show when={ledger().rollbackCount > 0}>
                    <span class="text-[11px] text-warn tabular-nums">
                      {ledger().rollbackCount} rollback
                    </span>
                  </Show>
                </div>
                <p class="text-[12px] text-muted leading-snug line-clamp-2">{ledger().goal}</p>
              </div>
              <div class="flex items-center gap-1.5 shrink-0">
                <Show when={ledger().status === "paused"}>
                  <button
                    type="button"
                    onClick={() => {
                      const threadId = activeThreadId();
                      if (threadId) {
                        void battenStore.resumeThreadGoal(threadId);
                      }
                    }}
                    class="h-7 px-2.5 rounded-pill border border-line bg-surface-2 hover:bg-surface-hover text-[11px] font-medium text-fg inline-flex items-center gap-1 shrink-0 transition-colors"
                  >
                    <PlayIcon class="w-3 h-3" />
                    <span>Resume</span>
                  </button>
                </Show>
                <Show when={ledger().status === "running" || battenStore.state.goalRunning}>
                  <button
                    type="button"
                    onClick={() => {
                      const threadId = activeThreadId();
                      if (threadId) {
                        void battenStore.pauseThreadGoal(threadId);
                      }
                    }}
                    class="h-7 px-2.5 rounded-pill border border-line bg-surface-2 hover:bg-surface-hover text-[11px] font-medium text-fg inline-flex items-center gap-1 shrink-0 transition-colors"
                  >
                    <PauseIcon class="w-3 h-3" />
                    <span>Pause</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const threadId = activeThreadId();
                      if (threadId) {
                        void battenStore.stopGoal(threadId);
                      }
                    }}
                    class="h-7 px-2.5 rounded-pill border border-line bg-surface-2 hover:bg-surface-hover text-[11px] font-medium text-fg inline-flex items-center gap-1 shrink-0 transition-colors"
                  >
                    <StopCircleIcon class="w-3 h-3" />
                    <span>Stop</span>
                  </button>
                </Show>
              </div>
            </div>

            <Show when={ledger().tamperedTestFiles && ledger().tamperedTestFiles.length > 0}>
              <div class="rounded-control bg-bad/10 px-2.5 py-1.5 flex items-start gap-2 text-[11.5px] text-bad">
                <AlertTriangleIcon class="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>
                  Test tampering detected: {ledger().tamperedTestFiles.join(", ")}
                </span>
              </div>
            </Show>

            <Show when={ledger().rounds && ledger().rounds.length > 0}>
              <div class="flex flex-col gap-1">
                <For each={ledger().rounds}>
                  {(roundEntry) => (
                    <div class="rounded-control bg-surface-2/50 px-2 py-1.5 flex items-center justify-between gap-2 text-[11px]">
                      <span class="font-medium text-fg tabular-nums">
                        R{roundEntry.round}
                        {roundEntry.escalated ? " (escalated)" : ""}
                      </span>
                      <span class="text-muted truncate flex-1">{roundEntry.workerSummary}</span>
                      <span
                        class={`font-medium tabular-nums shrink-0 ${
                          roundEntry.verifyPassed ? "text-ok" : "text-bad"
                        }`}
                      >
                        {roundEntry.passedCount}P / {roundEntry.failedCount}F
                      </span>
                    </div>
                  )}
                </For>
              </div>
            </Show>

            <Show when={ledger().siblingGaps && ledger().siblingGaps.length > 0}>
              <div class="flex flex-col gap-1 pt-0.5">
                <span class="text-[11px] font-medium text-muted">Sibling gaps (click to queue)</span>
                <For each={ledger().siblingGaps}>
                  {(gapItem) => (
                    <button
                      type="button"
                      onClick={() => {
                        battenStore.appendComposerDraft(`Also fix sibling gap: ${gapItem}`);
                        battenStore.showToast("Added gap to composer");
                      }}
                      class="text-left rounded-control bg-surface-2/60 hover:bg-surface-hover px-2 py-1 text-[11.5px] text-fg transition-colors"
                    >
                      {gapItem}
                    </button>
                  )}
                </For>
              </div>
            </Show>

            <Show when={ledger().reason}>
              <span class="text-[11px] text-subtle">{ledger().reason}</span>
            </Show>
          </div>
        )}
      </Show>

      <form onSubmit={(event) => void handleAddTask(event)} class="flex items-center gap-1.5">
        <input
          type="text"
          value={newTitle()}
          onInput={(event) => setNewTitle(event.currentTarget.value)}
          placeholder="Add a task..."
          class="flex-1 min-w-0 h-8 rounded-control border border-line bg-surface px-2.5 text-[12.5px] text-fg placeholder:text-subtle outline-none focus:border-fg/40"
        />
        <button
          type="submit"
          disabled={!newTitle().trim() || submitting() || !activeThreadId()}
          aria-label="Add task"
          class="h-8 px-3 rounded-pill bg-action text-action-fg text-[12px] font-medium inline-flex items-center gap-1 disabled:opacity-40 hover:opacity-90 transition-opacity shrink-0"
        >
          <PlusIcon class="w-3.5 h-3.5" />
          <span>Add</span>
        </button>
      </form>

      <Show when={tasks().length > 0}>
        <div class="flex flex-col gap-1.5">
          <div class="flex items-center justify-between gap-2 text-[11.5px]">
            <span class="text-muted tabular-nums">
              {doneCount()} of {tasks().length} done
            </span>
            <Show when={doneCount() > 0}>
              <button
                type="button"
                disabled={clearingDone()}
                onClick={() => void handleClearDone()}
                class="text-muted hover:text-fg disabled:opacity-40 transition-colors"
              >
                Clear done
              </button>
            </Show>
          </div>
          <div class="h-1 w-full rounded-pill bg-surface-2 overflow-hidden">
            <div
              class="h-full w-full rounded-pill bg-fg origin-left transition-transform duration-150"
              style={{ transform: `scaleX(${progressRatio()})` }}
            />
          </div>
        </div>
      </Show>

      <Show
        when={!battenStore.state.tasksLoading || tasks().length > 0}
        fallback={
          <div class="flex flex-col gap-2" aria-busy="true" aria-label="Loading tasks">
            <div class="h-9 rounded-control batten-skeleton-bar" />
            <div class="h-9 rounded-control batten-skeleton-bar" />
          </div>
        }
      >
        <Show
          when={tasks().length > 0 || Boolean(goalLedger())}
          fallback={
            <div class="rounded-card border border-dashed border-line p-4 text-[12px] text-subtle text-center leading-relaxed">
              No tasks yet. The agent updates this checklist during multi-step work, or add a note above.
            </div>
          }
        >
          <div class="flex flex-col gap-1.5">
            <For each={tasks()}>
              {(task) => {
                const isPassed = () => task.status === "passed";
                const isInProgress = () => task.status === "in_progress";
                const isFailed = () => task.status === "failed";
                const noteText = () =>
                  task.lastEvidence && task.lastEvidence !== "Completed" ? task.lastEvidence : null;
                return (
                  <div class="shrink-0 rounded-control border border-line bg-surface px-2.5 py-2 flex items-start justify-between gap-2">
                    <div class="flex items-start gap-2 min-w-0 flex-1">
                      <button
                        type="button"
                        aria-label={
                          isPassed()
                            ? `Mark ${task.title} as pending`
                            : `Mark ${task.title} as done`
                        }
                        aria-pressed={isPassed()}
                        onClick={() => void handleToggleTask(task)}
                        class="w-6 h-6 -ml-0.5 rounded-control hover:bg-surface-2 flex items-center justify-center shrink-0 transition-colors"
                      >
                        <Show
                          when={isPassed()}
                          fallback={
                            <Show
                              when={isInProgress()}
                              fallback={
                                <Show
                                  when={isFailed()}
                                  fallback={
                                    <span
                                      class="w-3.5 h-3.5 rounded-full border border-muted/70"
                                      aria-hidden="true"
                                    />
                                  }
                                >
                                  <AlertTriangleIcon class="w-3.5 h-3.5 text-bad" />
                                </Show>
                              }
                            >
                              <span
                                class="w-3.5 h-3.5 rounded-full border-2 border-fg border-t-transparent animate-spin motion-reduce:animate-none"
                                aria-hidden="true"
                              />
                            </Show>
                          }
                        >
                          <CheckCircleIcon class="w-3.5 h-3.5 text-ok" />
                        </Show>
                      </button>
                      <div class="flex flex-col gap-0.5 min-w-0 flex-1 pt-0.5">
                        <span
                          class={`text-[12.5px] leading-snug break-words ${
                            isPassed()
                              ? "text-muted line-through"
                              : isInProgress()
                                ? "font-medium text-fg"
                                : "text-fg"
                          }`}
                        >
                          {task.title}
                        </span>
                        <Show when={noteText()}>
                          {(note) => (
                            <span
                              class="text-[11px] text-muted truncate"
                              title={note()}
                            >
                              {note()}
                            </span>
                          )}
                        </Show>
                      </div>
                    </div>
                    <button
                      type="button"
                      aria-label={`Delete task ${task.title}`}
                      onClick={() => {
                        const threadId = activeThreadId();
                        if (threadId) {
                          void battenStore.removeThreadTask(threadId, task.id);
                        }
                      }}
                      class="w-6 h-6 rounded-control text-muted hover:text-bad hover:bg-surface-2 flex items-center justify-center shrink-0 transition-colors"
                    >
                      <TrashIcon class="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              }}
            </For>
          </div>
        </Show>
      </Show>
    </div>
  );
}
