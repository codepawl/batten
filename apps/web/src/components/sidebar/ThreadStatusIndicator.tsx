import { createUniqueId, Match, Switch } from "solid-js";
import type { ThreadRowStatus } from "./SidebarThreadRow";

export function ThreadStatusIndicator(props: {
  status: Exclude<ThreadRowStatus, "idle">;
}) {
  const maskId = `batten-attn-mask-${createUniqueId()}`;

  return (
    <Switch>
      <Match when={props.status === "attention"}>
        <span
          role="status"
          aria-label="Needs input"
          title="Needs approval or answer"
          data-thread-status="attention"
          class="inline-flex w-4 h-4 items-center justify-center shrink-0 text-muted"
        >
          <svg viewBox="0 0 16 16" class="w-4 h-4 block overflow-visible" aria-hidden="true">
            <defs>
              <mask id={maskId}>
                <rect x="0" y="0" width="16" height="16" fill="white" />
                <circle cx="12.4" cy="3.6" r="3.1" fill="black" />
              </mask>
            </defs>
            <circle
              cx="7.5"
              cy="8.5"
              r="5.1"
              fill="none"
              stroke="currentColor"
              stroke-width="1.25"
              mask={`url(#${maskId})`}
            />
            <path
              d="M5.85 6.85a1.68 1.68 0 1 1 2.42 1.52c-.52.27-.77.62-.77 1.15"
              fill="none"
              stroke="currentColor"
              stroke-width="1.25"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
            <circle cx="7.5" cy="11.15" r="0.68" fill="currentColor" />
            <circle cx="12.4" cy="3.6" r="2.1" fill="var(--warn)" />
          </svg>
        </span>
      </Match>
      <Match when={props.status === "running"}>
        <span
          role="status"
          aria-label="Running"
          title="Running"
          data-thread-status="running"
          class="inline-flex w-4 h-4 items-center justify-center shrink-0 text-muted"
        >
          <svg viewBox="0 0 16 16" class="w-4 h-4 block" aria-hidden="true">
            <circle cx="5.5" cy="5.5" r="1.45" fill="currentColor" class="batten-task-dot-1" />
            <circle cx="10.5" cy="5.5" r="1.45" fill="currentColor" class="batten-task-dot-2" />
            <circle cx="10.5" cy="10.5" r="1.45" fill="currentColor" class="batten-task-dot-3" />
            <circle cx="5.5" cy="10.5" r="1.45" fill="currentColor" class="batten-task-dot-4" />
          </svg>
        </span>
      </Match>
      <Match when={props.status === "done"}>
        <span
          role="status"
          aria-label="Completed"
          title="Completed"
          data-thread-status="done"
          class="inline-flex w-4 h-4 items-center justify-center shrink-0"
        >
          <svg viewBox="0 0 16 16" class="w-4 h-4 block" aria-hidden="true">
            <circle cx="8" cy="8" r="6" fill="var(--warn)" opacity="0.16" />
            <circle cx="8" cy="8" r="2.4" fill="var(--warn)" />
          </svg>
        </span>
      </Match>
      <Match when={props.status === "error"}>
        <span
          role="status"
          aria-label="Error"
          title="Last turn failed"
          data-thread-status="error"
          class="inline-flex w-4 h-4 items-center justify-center shrink-0"
        >
          <svg viewBox="0 0 16 16" class="w-4 h-4 block" aria-hidden="true">
            <circle cx="8" cy="8" r="6" fill="var(--bad)" opacity="0.16" />
            <circle cx="8" cy="8" r="2.4" fill="var(--bad)" />
          </svg>
        </span>
      </Match>
    </Switch>
  );
}
