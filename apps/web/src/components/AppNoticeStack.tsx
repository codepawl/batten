import { Show } from "solid-js";
import { battenStore } from "../state/store";
import { AlertTriangleIcon, CheckIcon, CloseIcon } from "./Icons";

function isErrorToast(message: string): boolean {
  return /\b(fail|failed|error|cannot|unable|blocked|invalid|denied|not_found|not found|unauthorized|forbidden|timeout|timed out|unavailable|rejected|missing|expired|restart)\b/i.test(message);
}

export function AppNoticeStack(props: { floating?: boolean; align?: "center" | "end" }) {
  return (
    <Show when={battenStore.state.toast || battenStore.state.updateAvailable}>
      <div
        class={`flex flex-col gap-1.5 w-full ${
          props.align === "end" ? "items-end" : "items-center"
        }`}
      >
        <Show when={battenStore.state.toast}>
          <div
            role="status"
            aria-live="polite"
            data-app-toast="true"
            class={`pointer-events-auto w-fit max-w-full rounded-card bg-surface/95 backdrop-blur-md border border-glass-border ring-1 ring-glass-ring text-fg px-3 py-1.5 text-[12px] font-medium leading-snug flex items-center gap-2 break-words ${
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
            <Show when={battenStore.state.toastAction}>
              {(action) => (
                <button
                  type="button"
                  onClick={() => {
                    const callback = action().onClick;
                    battenStore.dismissToast();
                    callback();
                  }}
                  class="h-6 px-2.5 rounded-pill bg-surface-2 hover:bg-surface-hover text-fg text-[12px] font-medium leading-none inline-flex items-center justify-center whitespace-nowrap shrink-0 transition-colors"
                >
                  {action().label}
                </button>
              )}
            </Show>
          </div>
        </Show>
        <Show when={battenStore.state.updateAvailable}>
          <div
            role="status"
            data-update-banner="true"
            class={`pointer-events-auto w-fit max-w-full rounded-pill bg-surface/95 backdrop-blur-md border border-glass-border ring-1 ring-glass-ring pl-3.5 pr-1.5 py-1.5 flex items-center gap-2.5 ${
              props.floating ? "shadow-glass" : "shadow-viewport"
            }`}
          >
            <div class="flex items-baseline gap-1.5 min-w-0 leading-[1.2]">
              <span class="text-[12px] font-medium text-fg whitespace-nowrap leading-[1.2]">
                App updated
              </span>
              <span class="text-[12px] text-muted hidden sm:inline whitespace-nowrap leading-[1.2]">
                Reload to apply
              </span>
            </div>
            <div class="flex items-center gap-0.5 shrink-0">
              <button
                type="button"
                onClick={() => window.location.reload()}
                class="h-6 rounded-pill bg-action text-action-fg px-2.5 text-[12px] font-medium leading-none inline-flex items-center justify-center hover:opacity-90 transition-opacity shrink-0"
              >
                Reload
              </button>
              <button
                type="button"
                aria-label="Dismiss update notice"
                title="Dismiss"
                onClick={() => battenStore.setState("updateAvailable", false)}
                class="w-6 h-6 rounded-pill text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors shrink-0"
              >
                <CloseIcon class="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </Show>
      </div>
    </Show>
  );
}
