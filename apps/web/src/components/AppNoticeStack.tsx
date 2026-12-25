import { Show } from "solid-js";
import { battenStore } from "../state/store";
import { AlertTriangleIcon, CheckIcon } from "./Icons";

function isErrorToast(message: string): boolean {
  return /\b(fail|failed|error|cannot|unable|blocked|invalid|denied)\b/i.test(message);
}

export function AppNoticeStack(props: { floating?: boolean }) {
  return (
    <Show when={battenStore.state.toast || battenStore.state.updateAvailable}>
      <div class="flex flex-col gap-2 w-full">
        <Show when={battenStore.state.toast}>
          <div
            role="status"
            aria-live="polite"
            data-app-toast="true"
            class={`pointer-events-auto rounded-control bg-surface border border-line text-fg px-2.5 py-2 text-[12px] font-medium leading-snug flex items-center gap-2 break-words ${
              props.floating ? "shadow-glass" : "shadow-viewport"
            }`}
          >
            <Show
              when={isErrorToast(battenStore.state.toast!)}
              fallback={<CheckIcon class="w-3.5 h-3.5 text-muted shrink-0" />}
            >
              <AlertTriangleIcon class="w-3.5 h-3.5 text-bad shrink-0" />
            </Show>
            <span class="min-w-0 flex-1">{battenStore.state.toast}</span>
          </div>
        </Show>
        <Show when={battenStore.state.updateAvailable}>
          <div
            role="status"
            data-update-banner="true"
            class={`pointer-events-auto rounded-card bg-surface border border-line px-3 py-2.5 flex items-center justify-between gap-2 ${
              props.floating ? "shadow-glass" : "shadow-viewport"
            }`}
          >
            <div class="flex items-center gap-2 min-w-0">
              <span
                aria-hidden="true"
                class="w-2 h-2 rounded-pill bg-good shrink-0"
              />
              <div class="flex flex-col gap-0.5 min-w-0 leading-tight">
                <span class="text-[12.5px] font-medium text-fg truncate">
                  App updated
                </span>
                <span class="text-[11px] text-muted truncate">
                  Reload to apply
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => window.location.reload()}
              class="h-7 rounded-pill bg-action text-action-fg px-3 text-[11.5px] font-medium leading-none inline-flex items-center justify-center hover:opacity-90 transition-opacity shrink-0"
            >
              Reload
            </button>
          </div>
        </Show>
      </div>
    </Show>
  );
}
