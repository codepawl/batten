import { createMemo, For, Show } from "solid-js";
import { formatModelDisplayName } from "@batten/protocol";
import { formatWorkedDuration } from "../../lib/timeline-groups";
import type { SubagentRunRecord } from "../../lib/types";
import { battenStore } from "../../state/store";
import { ArrowLeftIcon, SubagentIcon } from "../Icons";
import { MarkdownBlock } from "../MarkdownBlock";

export function InspectorSubagentsTab(props: {
  runs: SubagentRunRecord[];
  loading: boolean;
}) {
  const selectedSubagent = createMemo<SubagentRunRecord | null>(() => {
    const targetId = battenStore.state.activeSubagentId;
    if (!targetId) {
      return null;
    }
    return props.runs.find((entry) => entry.subagentId === targetId) ?? null;
  });

  return (
    <div class="flex-1 overflow-y-auto p-3 flex flex-col gap-3 batten-scroll-contain min-h-0 select-text">
      <Show
        when={selectedSubagent()}
        fallback={
          <Show
            when={!props.loading}
            fallback={
              <div class="flex flex-col gap-2.5" aria-busy="true" aria-label="Loading subagents">
                <span class="text-[12px] batten-shimmer-text self-start">Loading subagents</span>
                <For each={["62%", "48%"]}>
                  {(roleWidth) => (
                    <div class="w-full rounded-card border border-line bg-surface px-3 py-2.5 flex items-center justify-between gap-2">
                      <div class="flex items-center gap-2 min-w-0 flex-1">
                        <div class="w-4 h-4 rounded-full batten-skeleton-bar shrink-0" />
                        <div class="h-3 rounded-[4px] batten-skeleton-bar" style={{ width: roleWidth }} />
                      </div>
                      <div class="h-2.5 w-10 rounded-[4px] batten-skeleton-bar shrink-0" />
                    </div>
                  )}
                </For>
              </div>
            }
          >
            <Show
              when={props.runs.length > 0}
              fallback={
                <div class="rounded-card border border-dashed border-line p-4 text-[12.5px] text-subtle text-center batten-fade-in">
                  No subagents ran in this thread yet.
                </div>
              }
            >
              <div class="flex flex-col gap-2.5 batten-fade-in">
                <For each={props.runs}>
                  {(run) => (
                    <button
                      type="button"
                      onClick={() => battenStore.setState("activeSubagentId", run.subagentId)}
                      class="w-full rounded-card border border-line bg-surface hover:border-fg/30 px-3 py-2.5 flex items-center justify-between gap-2 text-left transition-colors"
                    >
                      <span class="flex items-center gap-2 min-w-0">
                        <SubagentIcon class="w-4 h-4 text-info shrink-0" />
                        <span class="text-[13px] font-medium text-fg truncate">{run.role}</span>
                      </span>
                      <span
                        class={`text-[11.5px] font-mono shrink-0 ${
                          run.status === "failed"
                            ? "text-bad"
                            : run.status === "started"
                              ? "text-info"
                              : "text-muted"
                        }`}
                      >
                        {run.status === "started"
                          ? "working"
                          : run.status === "failed"
                            ? "failed"
                            : (formatWorkedDuration(run.durationMs)?.replace("Worked for ", "") ?? "done")}
                      </span>
                    </button>
                  )}
                </For>
              </div>
            </Show>
          </Show>
        }
      >
        {(run) => (
          <div class="flex flex-col gap-3">
            <div class="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => battenStore.setState("activeSubagentId", null)}
                class="flex items-center gap-2 min-w-0 text-left text-fg hover:opacity-80 transition-opacity"
              >
                <ArrowLeftIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                <SubagentIcon class="w-4 h-4 text-info shrink-0" />
                <span class="text-[13.5px] font-medium truncate">{run().role}</span>
              </button>
              <Show when={run().model}>
                <span class="text-[11.5px] text-muted truncate shrink-0">
                  {formatModelDisplayName(run().model!)}
                  {run().effort ? `, ${run().effort}` : ""}
                </span>
              </Show>
            </div>
            <Show when={formatWorkedDuration(run().durationMs)}>
              {(worked) => <span class="text-[12px] text-subtle">{worked()}</span>}
            </Show>
            <Show
              when={run().text.trim().length > 0}
              fallback={
                <div class="rounded-control bg-surface-2/60 px-3 py-2 text-[12px] text-muted">
                  {run().status === "started" ? "Working..." : "No output returned."}
                </div>
              }
            >
              <MarkdownBlock markdown={run().text} />
            </Show>
          </div>
        )}
      </Show>
    </div>
  );
}
