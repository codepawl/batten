import { createMemo, createSignal, For, Show } from "solid-js";
import type { ThreadTask } from "../lib/types";
import { battenStore } from "../state/store";
import {
  AlertTriangleIcon,
  CheckCircleIcon,
  ChecklistIcon,
  PlusIcon,
  StopCircleIcon,
  TrashIcon,
} from "./Icons";

export function GoalAndTasksPanel() {
  const [newTitle, setNewTitle] = createSignal("");
  const [newVerifyCommand, setNewVerifyCommand] = createSignal("");
  const [evidenceDrafts, setEvidenceDrafts] = createSignal<Record<string, string>>({});
  const [submitting, setSubmitting] = createSignal(false);

  const tasks = () => battenStore.state.threadTasks;
  const activeThreadId = () => battenStore.state.activeThreadId;
  const diffCount = () => battenStore.state.liveDiff?.files.length ?? 0;
  const goalLedger = () => battenStore.state.goalLedger;

  const goalStatusTone = (status: string): string => {
    if (status === "verified") {
      return "text-ok";
    }
    if (status === "running") {
      return "text-fg";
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

  const verifySummary = createMemo(() => {
    const report = battenStore.state.latestVerify;
    if (!report || report.results.length === 0) {
      return { label: "Unverified", tone: "text-muted" };
    }
    const passed = report.results.filter((entry) => entry.passed).length;
    if (passed === report.results.length) {
      return { label: `${passed}/${report.results.length} passed`, tone: "text-ok" };
    }
    return { label: `${passed}/${report.results.length} passed`, tone: "text-bad" };
  });

  const taskSummary = createMemo(() => {
    const list = tasks();
    if (list.length === 0) {
      return "0 tasks";
    }
    const verifiedCount = list.filter((entry) => entry.status === "passed").length;
    return `${verifiedCount}/${list.length} verified`;
  });

  const latestCacheHit = createMemo(() => {
    const nodes = battenStore.state.nodes;
    for (let index = nodes.length - 1; index >= 0; index -= 1) {
      const node = nodes[index];
      if (!node || node.kind !== "assistant_message") {
        continue;
      }
      const usage = node.payload["usage"] as Record<string, unknown> | undefined;
      if (!usage) {
        continue;
      }
      const inputTokens = Number(usage["inputTokens"] ?? 0);
      const cachedTokens = Number(usage["cachedTokens"] ?? 0);
      if (inputTokens > 0) {
        return `${Math.round((cachedTokens / inputTokens) * 100)}%`;
      }
    }
    return null;
  });

  const handleAddTask = async (event: Event) => {
    event.preventDefault();
    const threadId = activeThreadId();
    const title = newTitle().trim();
    if (!threadId || !title || submitting()) {
      return;
    }
    setSubmitting(true);
    const created = await battenStore.addThreadTask(threadId, {
      title,
      verifyCommand: newVerifyCommand().trim() || null,
    });
    setSubmitting(false);
    if (created) {
      setNewTitle("");
      setNewVerifyCommand("");
    }
  };

  const handleMarkStatus = async (task: ThreadTask, nextStatus: ThreadTask["status"]) => {
    const threadId = activeThreadId();
    if (!threadId) {
      return;
    }
    if (nextStatus === "passed") {
      const draftEvidence = (evidenceDrafts()[task.id] ?? "").trim();
      const report = battenStore.state.latestVerify;
      const autoEvidence =
        report && report.passed && report.results.length > 0
          ? `checks ${report.results.length}/${report.results.length} passed`
          : "";
      const evidence = draftEvidence || task.lastEvidence || autoEvidence;
      if (!evidence) {
        battenStore.showToast("Add verification evidence before marking passed");
        return;
      }
      const updated = await battenStore.patchThreadTask(threadId, task.id, {
        status: "passed",
        lastEvidence: evidence,
      });
      if (updated) {
        setEvidenceDrafts((previous) => {
          const next = { ...previous };
          delete next[task.id];
          return next;
        });
      }
      return;
    }
    await battenStore.patchThreadTask(threadId, task.id, { status: nextStatus });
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
                  <span class="text-[11px] text-subtle tabular-nums">
                    Round {ledger().roundsRun}/{ledger().maxRounds}
                  </span>
                  <Show when={ledger().rollbackCount > 0}>
                    <span class="text-[11px] text-warn tabular-nums">
                      {ledger().rollbackCount} rollback
                    </span>
                  </Show>
                </div>
                <p class="text-[12px] text-muted leading-snug line-clamp-2">{ledger().goal}</p>
              </div>
              <Show when={ledger().status === "running" || battenStore.state.goalRunning}>
                <button
                  type="button"
                  onClick={() => {
                    const threadId = activeThreadId();
                    if (threadId) {
                      void battenStore.stopGoal(threadId);
                    }
                  }}
                  class="h-6 px-2.5 rounded-pill border border-line bg-surface-2 hover:bg-surface-hover text-[11px] font-medium text-fg inline-flex items-center gap-1 shrink-0 transition-colors"
                >
                  <StopCircleIcon class="w-3 h-3" />
                  <span>Stop Goal</span>
                </button>
              </Show>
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

      <div class="rounded-card border border-line bg-surface-2/40 px-3 py-2 flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[11.5px]">
        <span class="inline-flex items-center gap-1.5">
          <span class="text-muted">Checks</span>
          <span class={`font-medium tabular-nums ${verifySummary().tone}`}>
            {verifySummary().label}
          </span>
        </span>
        <span class="inline-flex items-center gap-1.5">
          <span class="text-muted">Tasks</span>
          <span class="font-medium text-fg tabular-nums">{taskSummary()}</span>
        </span>
        <span class="inline-flex items-center gap-1.5">
          <span class="text-muted">Diff</span>
          <span class="font-medium text-fg tabular-nums">
            {diffCount()} {diffCount() === 1 ? "file" : "files"}
          </span>
        </span>
        <Show when={latestCacheHit()}>
          {(hit) => (
            <span class="inline-flex items-center gap-1.5">
              <span class="text-muted">Cache</span>
              <span class="font-medium text-fg tabular-nums">{hit()}</span>
            </span>
          )}
        </Show>
      </div>

      <form onSubmit={(event) => void handleAddTask(event)} class="flex flex-col gap-2">
        <div class="flex items-center gap-1.5">
          <input
            type="text"
            value={newTitle()}
            onInput={(event) => setNewTitle(event.currentTarget.value)}
            placeholder="Add verified task (default-FAIL)..."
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
        </div>
        <input
          type="text"
          value={newVerifyCommand()}
          onInput={(event) => setNewVerifyCommand(event.currentTarget.value)}
          placeholder="Optional verify command (e.g. bun test)"
          class="h-7 rounded-control border border-line bg-surface px-2.5 font-mono text-[11.5px] text-fg placeholder:text-subtle outline-none focus:border-fg/40"
        />
      </form>

      <Show
        when={!battenStore.state.tasksLoading || tasks().length > 0}
        fallback={
          <div class="flex flex-col gap-2" aria-busy="true" aria-label="Loading tasks">
            <div class="h-12 rounded-card batten-skeleton-bar" />
            <div class="h-12 rounded-card batten-skeleton-bar" />
          </div>
        }
      >
        <Show
          when={tasks().length > 0}
          fallback={
            <div class="rounded-card border border-dashed border-line p-4 text-[12.5px] text-subtle text-center">
              No tasks tracked yet. New tasks start pending and require verification evidence before passing.
            </div>
          }
        >
          <div class="flex flex-col gap-2">
            <For each={tasks()}>
              {(task) => {
                const isPassed = () => task.status === "passed";
                const isFailed = () => task.status === "failed";
                return (
                  <div class="shrink-0 rounded-card border border-line bg-surface p-2.5 flex flex-col gap-2">
                    <div class="flex items-start justify-between gap-2">
                      <div class="flex items-start gap-2 min-w-0 flex-1">
                        <Show
                          when={isPassed()}
                          fallback={
                            <Show
                              when={isFailed()}
                              fallback={<ChecklistIcon class="w-3.5 h-3.5 text-muted shrink-0 mt-0.5" />}
                            >
                              <AlertTriangleIcon class="w-3.5 h-3.5 text-bad shrink-0 mt-0.5" />
                            </Show>
                          }
                        >
                          <CheckCircleIcon class="w-3.5 h-3.5 text-ok shrink-0 mt-0.5" />
                        </Show>
                        <div class="flex flex-col gap-0.5 min-w-0 flex-1">
                          <span class={`text-[12.5px] font-medium ${isPassed() ? "text-muted line-through" : "text-fg"}`}>
                            {task.title}
                          </span>
                          <Show when={task.verifyCommand}>
                            <span class="font-mono text-[11px] text-subtle truncate">
                              {task.verifyCommand}
                            </span>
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

                    <Show when={task.lastEvidence}>
                      <div class="font-mono text-[11px] text-ok bg-code-bg rounded-control px-2 py-1 truncate" title={task.lastEvidence!}>
                        {task.lastEvidence}
                      </div>
                    </Show>

                    <div class="flex items-center gap-1.5 flex-wrap">
                      <input
                        type="text"
                        value={evidenceDrafts()[task.id] ?? ""}
                        onInput={(event) =>
                          setEvidenceDrafts((previous) => ({
                            ...previous,
                            [task.id]: event.currentTarget.value,
                          }))
                        }
                        placeholder="Evidence to mark passed..."
                        class="flex-1 min-w-[120px] h-7 rounded-control border border-line bg-surface-2/40 px-2 font-mono text-[11px] text-fg placeholder:text-subtle outline-none focus:border-fg/40"
                      />
                      <Show when={!isPassed()}>
                        <button
                          type="button"
                          onClick={() => void handleMarkStatus(task, "passed")}
                          class="h-7 px-2.5 rounded-pill bg-surface-2 hover:bg-surface-hover text-[11.5px] font-medium text-fg transition-colors whitespace-nowrap"
                        >
                          Mark passed
                        </button>
                      </Show>
                      <Show when={!isFailed()}>
                        <button
                          type="button"
                          onClick={() => void handleMarkStatus(task, "failed")}
                          class="h-7 px-2.5 rounded-pill bg-surface-2 hover:bg-surface-hover text-[11.5px] font-medium text-muted hover:text-bad transition-colors whitespace-nowrap"
                        >
                          Fail
                        </button>
                      </Show>
                    </div>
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
