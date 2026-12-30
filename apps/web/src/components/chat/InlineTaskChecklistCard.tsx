import { createSignal, For, Show } from "solid-js";
import type { ThreadTask } from "../../lib/types";
import { AlertTriangleIcon, CheckCircleIcon, ChevronDownIcon } from "../Icons";

function TaskProgressDots() {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      class="w-4 h-4 text-fg shrink-0 mt-0.5"
    >
      <circle cx="5.5" cy="5.5" r="1.5" fill="currentColor" class="batten-task-dot-1" />
      <circle cx="10.5" cy="5.5" r="1.5" fill="currentColor" class="batten-task-dot-2" />
      <circle cx="10.5" cy="10.5" r="1.5" fill="currentColor" class="batten-task-dot-3" />
      <circle cx="5.5" cy="10.5" r="1.5" fill="currentColor" class="batten-task-dot-4" />
    </svg>
  );
}

export function InlineTaskChecklistCard(props: {
  tasks: ThreadTask[];
  isStreaming: boolean;
}) {
  const [collapsed, setCollapsed] = createSignal(false);

  const allDone = () =>
    props.tasks.length > 0 && props.tasks.every((task) => task.status === "passed");
  const canCollapse = () => allDone() && !props.isStreaming;

  return (
    <Show when={props.tasks.length > 0}>
      <div class="pb-3">
        <div
          data-inline-task-checklist="true"
          class="w-full rounded-card border border-line bg-surface px-3.5 py-2.5 flex flex-col gap-2"
        >
          <Show when={canCollapse()}>
            <button
              type="button"
              aria-expanded={!collapsed()}
              onClick={() => setCollapsed((previous) => !previous)}
              class="self-start flex items-center gap-1.5 text-[11.5px] font-medium text-muted hover:text-fg transition-colors cursor-pointer"
            >
              <CheckCircleIcon class="w-3.5 h-3.5 text-muted shrink-0" />
              <span>
                {props.tasks.length} {props.tasks.length === 1 ? "task" : "tasks"} completed
              </span>
              <ChevronDownIcon
                class={`w-3.5 h-3.5 transition-transform duration-150 ${
                  collapsed() ? "-rotate-90" : ""
                }`}
              />
            </button>
          </Show>
          <Show when={!collapsed() || !canCollapse()}>
            <div class="flex flex-col gap-1.5">
              <For each={props.tasks}>
                {(task) => {
                  const isPassed = () => task.status === "passed";
                  const isActive = () => task.status === "in_progress";
                  const isFailed = () => task.status === "failed";
                  return (
                    <div
                      data-task-status={task.status}
                      class="flex items-start gap-2.5 min-w-0"
                    >
                      <Show when={isPassed()}>
                        <CheckCircleIcon class="w-4 h-4 text-muted shrink-0 mt-0.5" />
                      </Show>
                      <Show when={isActive()}>
                        <TaskProgressDots />
                      </Show>
                      <Show when={isFailed()}>
                        <AlertTriangleIcon class="w-4 h-4 text-bad shrink-0 mt-0.5" />
                      </Show>
                      <Show when={!isPassed() && !isActive() && !isFailed()}>
                        <span
                          aria-hidden="true"
                          class="w-3.5 h-3.5 rounded-full border border-muted/60 shrink-0 mt-[3px] ml-[1px]"
                        />
                      </Show>
                      <span
                        class={`text-[12.5px] leading-snug min-w-0 break-words ${
                          isActive()
                            ? "font-medium text-fg"
                            : isFailed()
                              ? "text-bad"
                              : isPassed()
                                ? "text-muted"
                                : "text-fg/90"
                        }`}
                      >
                        {task.title}
                      </span>
                    </div>
                  );
                }}
              </For>
            </div>
          </Show>
        </div>
      </div>
    </Show>
  );
}
