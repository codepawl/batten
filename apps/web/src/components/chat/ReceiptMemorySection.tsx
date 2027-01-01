import { createSignal, For, Show } from "solid-js";
import { archiveLearningEntry, submitLearningFeedback } from "../../lib/api";
import type { TurnReceiptMemoryItem } from "../../lib/types";
import { battenStore } from "../../state/store";

export interface ReceiptMemorySectionProps {
  recalledMemory: TurnReceiptMemoryItem[];
  frozenMemoryActive?: boolean;
  learnedCount?: number;
}

export function ReceiptMemorySection(props: ReceiptMemorySectionProps) {
  const [busyId, setBusyId] = createSignal<string | null>(null);
  const [feedbackState, setFeedbackState] = createSignal<
    Record<string, "helpful" | "harmful" | "archived">
  >({});

  const handleFeedback = async (item: TurnReceiptMemoryItem, helpful: boolean) => {
    if (busyId()) {
      return;
    }
    setBusyId(item.id);
    try {
      await submitLearningFeedback(item.id, helpful);
      setFeedbackState((prev) => ({ ...prev, [item.id]: helpful ? "helpful" : "harmful" }));
      battenStore.showToast(
        helpful ? `Marked "${item.title}" helpful` : `Flagged "${item.title}" as wrong`,
      );
    } catch (error) {
      battenStore.showToast(
        error instanceof Error ? error.message : "Could not record memory feedback",
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleForget = async (item: TurnReceiptMemoryItem) => {
    if (busyId()) {
      return;
    }
    setBusyId(item.id);
    try {
      await archiveLearningEntry(item.id);
      setFeedbackState((prev) => ({ ...prev, [item.id]: "archived" }));
      battenStore.showToast(`Archived "${item.title}"`);
    } catch (error) {
      battenStore.showToast(
        error instanceof Error ? error.message : "Could not archive memory entry",
      );
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div class="flex flex-col gap-1.5 pt-2 mt-0.5" data-receipt-memory="true">
      <div class="flex items-center justify-between gap-2">
        <span class="text-subtle font-sans font-medium">
          Memory context
          <Show when={props.frozenMemoryActive}>
            <span class="text-info font-normal"> (MEMORY.md/USER.md active)</span>
          </Show>
          <Show when={(props.learnedCount ?? 0) > 0}>
            <span class="text-ok font-normal"> (+{props.learnedCount} learned)</span>
          </Show>
        </span>
        <button
          type="button"
          onClick={() => battenStore.openSettings("memory")}
          class="font-sans text-[11px] text-muted hover:text-fg underline underline-offset-2 transition-colors shrink-0"
        >
          Open in Graph
        </button>
      </div>
      <Show when={props.recalledMemory.length > 0}>
        <div class="flex flex-col gap-1">
          <For each={props.recalledMemory}>
            {(item) => {
              const state = () => feedbackState()[item.id];
              return (
                <div class="flex items-center justify-between gap-2 rounded-control bg-surface border border-line/70 px-2 py-1">
                  <div class="min-w-0 flex-1 flex items-center gap-1.5">
                    <span class="px-1 py-px rounded bg-surface-2 text-[11px] font-sans text-muted shrink-0">
                      {item.kind === "anti_pattern" ? "avoid" : item.kind}
                    </span>
                    <span
                      class={`truncate font-sans text-[11px] ${
                        state() === "archived" ? "text-subtle line-through" : "text-fg"
                      }`}
                      title={item.title}
                    >
                      {item.title}
                    </span>
                  </div>
                  <div class="flex items-center gap-1 shrink-0 font-sans text-[10.5px]">
                    <Show
                      when={!state()}
                      fallback={
                        <span
                          class={
                            state() === "helpful"
                              ? "text-ok font-medium"
                              : state() === "harmful"
                                ? "text-bad font-medium"
                                : "text-subtle"
                          }
                        >
                          {state() === "helpful"
                            ? "Helpful"
                            : state() === "harmful"
                              ? "Flagged"
                              : "Archived"}
                        </span>
                      }
                    >
                      <button
                        type="button"
                        disabled={busyId() === item.id}
                        onClick={() => void handleFeedback(item, true)}
                        class="px-1.5 py-0.5 rounded bg-surface-2 hover:bg-ok/15 hover:text-ok text-muted transition-colors disabled:opacity-50"
                        title="Mark this recalled rule as helpful"
                      >
                        Helpful
                      </button>
                      <button
                        type="button"
                        disabled={busyId() === item.id}
                        onClick={() => void handleFeedback(item, false)}
                        class="px-1.5 py-0.5 rounded bg-surface-2 hover:bg-bad/15 hover:text-bad text-muted transition-colors disabled:opacity-50"
                        title="Mark this recalled rule as unhelpful or wrong"
                      >
                        Wrong
                      </button>
                      <button
                        type="button"
                        disabled={busyId() === item.id}
                        onClick={() => void handleForget(item)}
                        class="px-1.5 py-0.5 rounded bg-surface-2 hover:bg-surface-hover text-subtle hover:text-fg transition-colors disabled:opacity-50"
                        title="Archive this rule so it is no longer recalled"
                      >
                        Forget
                      </button>
                    </Show>
                  </div>
                </div>
              );
            }}
          </For>
        </div>
      </Show>
    </div>
  );
}
