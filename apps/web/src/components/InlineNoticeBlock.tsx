import { type JSX, Show } from "solid-js";

export interface InlineNoticeBlockProps {
  icon: JSX.Element;
  title: JSX.Element | string;
  code?: string;
  trailing?: JSX.Element;
  children?: JSX.Element;
  actions?: JSX.Element;
  compact?: boolean;
  class?: string;
  dataErrorCard?: boolean;
  dataApprovalCard?: boolean;
}

export function InlineNoticeBlock(props: InlineNoticeBlockProps) {
  return (
    <div
      data-error-card={props.dataErrorCard ? "true" : undefined}
      data-approval-card={props.dataApprovalCard ? "true" : undefined}
      class={`rounded-card bg-surface-2/50 flex flex-col gap-2 ${
        props.compact ? "px-3.5 py-2" : "px-4 py-3"
      } ${props.class ?? ""}`}
    >
      <div class={`flex justify-between gap-3 min-w-0 ${props.compact ? "items-center" : "items-start"}`}>
        <div class={`flex gap-2.5 min-w-0 flex-1 ${props.compact ? "items-center" : "items-start"}`}>
          <span class={props.compact ? "shrink-0 flex items-center" : "shrink-0 mt-0.5 flex items-center"}>
            {props.icon}
          </span>
          <div class={`flex flex-wrap gap-x-2 gap-y-0.5 min-w-0 flex-1 ${props.compact ? "items-center" : "items-baseline"}`}>
            <div class={`text-[13px] font-medium text-fg min-w-0 ${props.compact ? "flex items-center leading-none" : "leading-snug"}`}>
              {props.title}
            </div>
            <Show when={props.code}>
              <span class="font-mono text-[11.5px] text-muted tabular-nums">
                {props.code}
              </span>
            </Show>
          </div>
        </div>
        <Show when={props.trailing}>
          <div class="flex items-center gap-1.5 shrink-0">{props.trailing}</div>
        </Show>
      </div>

      <Show when={props.children}>
        <div class="pl-6 flex flex-col gap-2 min-w-0">{props.children}</div>
      </Show>

      <Show when={props.actions}>
        <div class="pl-6 flex flex-wrap items-center gap-2 pt-0.5">{props.actions}</div>
      </Show>
    </div>
  );
}
