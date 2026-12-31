import { For, Show } from "solid-js";
import type { EscalatedWidgetEntry } from "../../lib/types";
import { battenStore } from "../../state/store";
import { ChatWidgetHost } from "../ChatWidgetHost";
import { FileIcon, RetryIcon, StopCircleIcon, TerminalIcon } from "../Icons";
import { MarkdownReviewHost } from "../review/MarkdownReviewHost";

export function InspectorWidgetTab(props: {
  widgets: EscalatedWidgetEntry[];
  activeWidget: EscalatedWidgetEntry | null;
}) {
  return (
    <div class="flex-1 overflow-y-auto p-3 flex flex-col gap-3 batten-scroll-contain min-h-0 select-text">
      <Show when={props.widgets.length > 1}>
        <div
          role="group"
          aria-label="Escalated widgets"
          class="shrink-0 flex items-center gap-1.5 overflow-x-auto batten-scroll-strip pb-0.5"
        >
          <For each={props.widgets}>
            {(entry) => {
              const isSelected = () => props.activeWidget?.widgetId === entry.widgetId;
              return (
                <button
                  type="button"
                  aria-pressed={isSelected()}
                  onClick={() => battenStore.setActiveWidgetId(entry.widgetId)}
                  class={`px-2.5 py-1 rounded-pill text-[11.5px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                    isSelected()
                      ? "bg-action text-action-fg"
                      : "bg-surface-2 text-muted hover:text-fg hover:bg-surface-hover"
                  }`}
                >
                  {entry.widget.title}
                </button>
              );
            }}
          </For>
        </div>
      </Show>
      <Show
        when={props.activeWidget}
        fallback={
          <div class="rounded-card border border-dashed border-line p-4 text-[12.5px] text-subtle text-center batten-fade-in">
            No escalated widgets in this thread yet.
          </div>
        }
      >
        {(entry) => (
          <div class="batten-fade-in flex flex-col gap-2">
            <ChatWidgetHost
              widget={entry().widget}
              mode="inspector"
              surroundingText={entry().surroundingText ?? null}
              onActionPrompt={(promptText) => void battenStore.submitPrompt(promptText)}
            />
          </div>
        )}
      </Show>
    </div>
  );
}

export function InspectorArtifactTab() {
  return (
    <div class="flex-1 overflow-y-auto p-3.5 flex flex-col gap-3 batten-scroll-contain min-h-0 batten-fade-in select-text">
      <Show
        when={battenStore.state.activeArtifactView}
        fallback={
          <div class="rounded-card border border-dashed border-line p-4 text-[12.5px] text-subtle text-center">
            Select an artifact from the + New Tab hub to view it.
          </div>
        }
      >
        {(artifact) => (
          <>
            <div class="flex items-center gap-2 text-[13px] font-medium text-fg">
              <FileIcon class="w-4 h-4 text-info shrink-0" />
              <span class="truncate">{artifact().title}</span>
            </div>
            <MarkdownReviewHost
              filePath={artifact().title}
              markdown={artifact().markdown}
              source="artifact"
            />
          </>
        )}
      </Show>
    </div>
  );
}

export function InspectorBackgroundTab() {
  return (
    <div class="flex-1 overflow-y-auto p-3 flex flex-col gap-2.5 batten-scroll-contain min-h-0 batten-fade-in select-text">
      <div class="flex items-center justify-between gap-2">
        <span class="text-[12.5px] font-medium text-fg">Background tasks</span>
        <button
          type="button"
          aria-label="Refresh background tasks"
          onClick={() => void battenStore.refreshBackgroundTasks()}
          class="w-7 h-7 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
        >
          <RetryIcon class="w-3.5 h-3.5" />
        </button>
      </div>
      <Show
        when={battenStore.state.backgroundTasks.length > 0}
        fallback={
          <div class="rounded-card border border-dashed border-line p-4 text-[12.5px] text-subtle text-center">
            No active background turns or terminals right now.
          </div>
        }
      >
        <For each={battenStore.state.backgroundTasks}>
          {(task) => (
            <div class="rounded-card border border-line bg-surface px-3 py-2 flex items-center justify-between gap-2">
              <div class="flex items-center gap-2 min-w-0">
                <TerminalIcon class="w-3.5 h-3.5 text-info shrink-0" />
                <div class="flex flex-col min-w-0">
                  <span class="text-[12.5px] font-medium text-fg truncate">{task.label}</span>
                  <span class="text-[11px] text-subtle font-mono">{task.kind}</span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void battenStore.stopBackgroundTask(task.id)}
                class="rounded-pill bg-surface-2 hover:bg-surface-hover px-2.5 py-1 text-[11.5px] font-medium text-bad inline-flex items-center gap-1 shrink-0 transition-colors"
              >
                <StopCircleIcon class="w-3 h-3" />
                <span>Stop</span>
              </button>
            </div>
          )}
        </For>
      </Show>
    </div>
  );
}
