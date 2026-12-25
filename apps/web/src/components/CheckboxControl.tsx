import { Show } from "solid-js";
import { CheckIcon } from "./Icons";

export function CheckboxControl(props: {
  checked: boolean;
  onChange?: (checked: boolean) => void;
  label: string;
  description?: string;
  disabled?: boolean;
  ariaLabel?: string;
  class?: string;
}) {
  return (
    <label
      class={`group inline-flex items-start gap-2.5 select-none ${
        props.disabled ? "cursor-not-allowed opacity-55" : "cursor-pointer"
      } ${props.class ?? ""}`.trim()}
    >
      <input
        type="checkbox"
        aria-label={props.ariaLabel ?? props.label}
        checked={props.checked}
        disabled={props.disabled}
        onChange={(event) => props.onChange?.(event.currentTarget.checked)}
        class="sr-only peer"
      />
      <span
        aria-hidden="true"
        class={`mt-0.5 w-4 h-4 rounded-[5px] border flex items-center justify-center shrink-0 transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-fg/35 peer-focus-visible:ring-offset-1 peer-focus-visible:ring-offset-surface ${
          props.checked
            ? "border-action bg-action text-action-fg"
            : "border-line bg-surface group-hover:border-fg/40"
        }`}
      >
        <Show when={props.checked}>
          <CheckIcon class="w-3 h-3" />
        </Show>
      </span>
      <span class="flex flex-col gap-0.5 min-w-0 leading-snug">
        <span class="text-[12.5px] text-fg">{props.label}</span>
        <Show when={props.description}>
          <span class="text-[11.5px] text-muted">{props.description}</span>
        </Show>
      </span>
    </label>
  );
}
