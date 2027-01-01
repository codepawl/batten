import { createSignal, For, Show } from "solid-js";
import { createLearningEntry } from "../../lib/api";
import type { TurnDecisionItem } from "../../lib/types";
import { battenStore } from "../../state/store";

export interface ReceiptDecisionsSectionProps {
  decisions: TurnDecisionItem[];
  workingDirectory?: string | null;
  onSwitchAlternative: (item: TurnDecisionItem) => void;
}

export function ReceiptDecisionsSection(props: ReceiptDecisionsSectionProps) {
  const [savingKey, setSavingKey] = createSignal<string | null>(null);
  const [savedKeys, setSavedKeys] = createSignal<Record<string, boolean>>({});

  const isGuided = () => battenStore.state.settings.experienceProfile === "guided";

  const handleSavePreference = async (item: TurnDecisionItem, key: string) => {
    if (savingKey() || savedKeys()[key]) {
      return;
    }
    setSavingKey(key);
    try {
      await createLearningEntry({
        projectKey: props.workingDirectory?.trim() || "global",
        kind: "rule",
        title: item.topic,
        content: `Prefer ${item.chosen} (over ${item.alternative}).`,
        failureSignature: `pref:${item.topic.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 60)}`,
      });
      setSavedKeys((prev) => ({ ...prev, [key]: true }));
      battenStore.showToast(`Saved preference: ${item.topic}`);
    } catch (error) {
      battenStore.showToast(
        error instanceof Error ? error.message : "Could not save preference",
      );
    } finally {
      setSavingKey(null);
    }
  };

  return (
    <div class="flex flex-col gap-1.5 pt-2 mt-0.5" data-receipt-decisions="true">
      <div class="flex items-center justify-between gap-2">
        <span class="text-subtle font-sans font-medium">
          {isGuided() ? "Choices made for you" : "Design decisions"}
        </span>
        <span class="text-[10.5px] font-sans text-subtle">
          {props.decisions.length} {props.decisions.length === 1 ? "item" : "items"}
        </span>
      </div>
      <div class="flex flex-col gap-1.5">
        <For each={props.decisions}>
          {(item, index) => {
            const key = () => `${index()}:${item.topic}`;
            const saved = () => Boolean(savedKeys()[key()]);
            return (
              <div class="rounded-control bg-surface border border-line/70 px-2.5 py-2 flex flex-col gap-1.5 font-sans">
                <div class="flex items-center justify-between gap-2 min-w-0">
                  <span class="text-[11.5px] font-medium text-fg truncate" title={item.topic}>
                    {item.topic}
                  </span>
                  <Show when={!isGuided() && item.file}>
                    <span
                      class="rounded bg-surface-2 px-1.5 py-px font-mono text-[11px] text-muted truncate max-w-[180px] shrink-0"
                      title={item.file}
                    >
                      {item.file}
                    </span>
                  </Show>
                </div>
                <div class="flex flex-col gap-0.5 text-[11px] leading-snug">
                  <span class="text-fg">
                    <span class="text-subtle">{isGuided() ? "Picked: " : "Chosen: "}</span>
                    {item.chosen}
                  </span>
                  <span class="text-muted">
                    <span class="text-subtle">{isGuided() ? "Other option: " : "Alternative: "}</span>
                    {item.alternative}
                  </span>
                </div>
                <div class="flex flex-wrap items-center gap-1.5 pt-0.5 text-[10.5px]">
                  <button
                    type="button"
                    onClick={() => props.onSwitchAlternative(item)}
                    class="px-2 py-0.5 rounded bg-surface-2 hover:bg-surface-hover text-fg transition-colors"
                  >
                    {isGuided() ? "Change this" : "Switch"}
                  </button>
                  <button
                    type="button"
                    disabled={saved() || savingKey() === key()}
                    onClick={() => void handleSavePreference(item, key())}
                    class={`px-2 py-0.5 rounded transition-colors disabled:opacity-60 ${
                      saved()
                        ? "bg-ok/15 text-ok font-medium"
                        : "bg-surface-2 hover:bg-ok/15 hover:text-ok text-muted"
                    }`}
                  >
                    {saved()
                      ? "Saved"
                      : savingKey() === key()
                        ? "Saving..."
                        : isGuided()
                          ? "Always do this"
                          : "Save preference"}
                  </button>
                </div>
              </div>
            );
          }}
        </For>
      </div>
    </div>
  );
}
