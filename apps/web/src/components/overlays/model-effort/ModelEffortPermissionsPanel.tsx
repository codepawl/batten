import { For, Show } from "solid-js";
import type { ExecutionMode } from "../../../lib/types";
import { battenStore } from "../../../state/store";
import {
  AlertTriangleIcon,
  CheckIcon,
  ChevronLeftIcon,
  EyeIcon,
  QuestionMarkIcon,
} from "../../Icons";
import { PERMISSION_OPTIONS } from "../shared";

function renderPermissionIcon(mode: ExecutionMode) {
  return (
    <>
      <Show when={mode === "plan"}>
        <EyeIcon class="w-3.5 h-3.5 shrink-0" />
      </Show>
      <Show when={mode === "ask"}>
        <QuestionMarkIcon class="w-3.5 h-3.5 shrink-0" />
      </Show>
      <Show when={mode === "auto"}>
        <CheckIcon class="w-3.5 h-3.5 shrink-0" />
      </Show>
      <Show when={mode === "accept-edits"}>
        <AlertTriangleIcon class="w-3.5 h-3.5 shrink-0" />
      </Show>
    </>
  );
}

export function ModelEffortPermissionsPanel(props: { onBack: () => void }) {
  return (
    <div class="p-1.5 flex flex-col gap-0.5">
      <div class="flex items-center px-1.5 py-1">
        <button
          type="button"
          onClick={() => props.onBack()}
          class="flex items-center gap-1 text-[12px] font-medium text-muted hover:text-fg transition-colors"
        >
          <ChevronLeftIcon class="w-3.5 h-3.5 shrink-0" />
          <span>Permissions</span>
        </button>
      </div>
      <For each={PERMISSION_OPTIONS}>
        {(option) => {
          const isSelected = () => battenStore.state.selectedMode === option.mode;
          return (
            <button
              type="button"
              onClick={() => {
                battenStore.setState("selectedMode", option.mode);
                props.onBack();
              }}
              class={`w-full px-2.5 py-2 rounded-control flex items-center justify-between gap-2 text-left transition-colors ${
                isSelected() ? "bg-surface-hover text-fg" : "hover:bg-surface-2"
              }`}
            >
              <span class="flex items-start gap-2.5 min-w-0">
                <span class={`pt-0.5 ${option.danger ? "text-warn" : "text-muted"}`}>
                  {renderPermissionIcon(option.mode)}
                </span>
                <span class="flex flex-col min-w-0">
                  <span
                    class={`text-[12.5px] ${
                      option.danger
                        ? "text-warn font-medium"
                        : isSelected()
                          ? "font-medium text-fg"
                          : "text-fg"
                    }`}
                  >
                    {option.label}
                  </span>
                  <span class="text-[11px] text-subtle">{option.description}</span>
                </span>
              </span>
              <Show when={isSelected()}>
                <CheckIcon class="w-3.5 h-3.5 text-fg shrink-0" />
              </Show>
            </button>
          );
        }}
      </For>
    </div>
  );
}
