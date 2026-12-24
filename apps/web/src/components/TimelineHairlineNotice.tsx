import { type JSX, Show } from "solid-js";

export interface TimelineHairlineNoticeProps {
  icon?: JSX.Element;
  message: JSX.Element | string;
  actions?: JSX.Element;
  dataNoticeKind?: string;
}

export function TimelineHairlineNotice(props: TimelineHairlineNoticeProps) {
  return (
    <div
      data-hairline-notice={props.dataNoticeKind}
      class="flex flex-col items-center gap-2 py-2"
    >
      <div class="w-full flex items-center gap-3 text-[12px] text-muted">
        <span aria-hidden="true" class="flex-1 h-px bg-line/70" />
        <span class="inline-flex items-center gap-1.5 text-center max-w-[80%] min-w-0 leading-snug">
          <Show when={props.icon}>
            <span class="shrink-0 flex items-center">{props.icon}</span>
          </Show>
          <span class="min-w-0 break-words">{props.message}</span>
        </span>
        <span aria-hidden="true" class="flex-1 h-px bg-line/70" />
      </div>
      <Show when={props.actions}>
        <div class="flex flex-wrap items-center justify-center gap-2">
          {props.actions}
        </div>
      </Show>
    </div>
  );
}
