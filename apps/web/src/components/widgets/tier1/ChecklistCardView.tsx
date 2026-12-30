import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import type { Tier1Primitive } from "@batten/protocol";
import { CheckIcon } from "../../Icons";
import { WidgetIcon } from "./WidgetIcon";

export function ChecklistCardView(props: {
  primitive: Extract<Tier1Primitive, { kind: "checklist_card" }>;
  onChecklistChange?: (items: Array<{ id: string; checked: boolean }>) => void;
}) {
  const [checkedById, setCheckedById] = createSignal<Record<string, boolean>>({});

  createEffect(() => {
    const initialMap: Record<string, boolean> = {};
    for (const item of props.primitive.items) {
      initialMap[item.id] = Boolean(item.checked);
    }
    setCheckedById(initialMap);
  });

  const completedCount = createMemo(() => {
    const map = checkedById();
    return props.primitive.items.filter((item) => Boolean(map[item.id])).length;
  });

  const isInteractive = () => props.primitive.interactive !== false;

  const toggleItem = (itemId: string) => {
    if (!isInteractive()) {
      return;
    }
    setCheckedById((previous) => {
      const nextMap = {
        ...previous,
        [itemId]: !Boolean(previous[itemId]),
      };
      props.onChecklistChange?.(
        props.primitive.items.map((item) => ({
          id: item.id,
          checked: Boolean(nextMap[item.id]),
        })),
      );
      return nextMap;
    });
  };

  return (
    <div class="flex flex-col gap-2">
      <div class="flex items-center justify-between gap-2 text-[11.5px] text-muted">
        <span>
          {completedCount()}/{props.primitive.items.length} completed
        </span>
      </div>
      <div class="flex flex-col gap-1">
        <For each={props.primitive.items}>
          {(item) => {
            const isChecked = () => Boolean(checkedById()[item.id]);
            return (
              <button
                type="button"
                role="checkbox"
                aria-checked={isChecked()}
                disabled={!isInteractive()}
                onClick={() => toggleItem(item.id)}
                class={`w-full px-2.5 py-2 rounded-control flex items-start gap-2.5 text-left transition-colors ${
                  isInteractive()
                    ? "hover:bg-surface-2/70 cursor-pointer"
                    : "cursor-default"
                }`}
              >
                <span
                  class={`w-4 h-4 rounded-[4px] border flex items-center justify-center shrink-0 mt-0.5 transition-colors ${
                    isChecked()
                      ? "bg-action text-action-fg border-action"
                      : "bg-surface border-line text-transparent"
                  }`}
                >
                  <CheckIcon class="w-3 h-3" />
                </span>
                <div class="flex-1 min-w-0 flex flex-col gap-0.5">
                  <div class="flex items-center gap-1.5 min-w-0">
                    <Show when={Boolean(item.icon)}>
                      <WidgetIcon name={item.icon} class="w-3.5 h-3.5 text-muted shrink-0" />
                    </Show>
                    <span
                      class={`text-[12.5px] leading-snug ${
                        isChecked() ? "text-muted line-through" : "text-fg"
                      }`}
                    >
                      {item.label}
                    </span>
                  </div>
                  <Show when={Boolean(item.detail)}>
                    <span class="text-[11.5px] text-muted leading-snug">{item.detail}</span>
                  </Show>
                </div>
              </button>
            );
          }}
        </For>
      </div>
    </div>
  );
}
