import { For } from "solid-js";
import { ChevronDownIcon } from "./Icons";

export interface SelectOption {
  value: string;
  label: string;
}

export function SelectControl(props: {
  ariaLabel: string;
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  variant?: "pill" | "field";
  align?: "start" | "end";
  class?: string;
}) {
  const variant = () => props.variant ?? "pill";
  const effectiveAlign = () => props.align ?? (variant() === "pill" ? "end" : "start");
  const wrapperClass = () =>
    variant() === "field"
      ? `relative inline-flex items-center w-full ${props.class ?? ""}`.trim()
      : `relative inline-flex items-center shrink-0 ${props.class ?? ""}`.trim();
  const selectClass = () => {
    const base =
      variant() === "field"
        ? "batten-select h-9 w-full rounded-control pl-3 pr-8 text-[12.5px] font-normal cursor-pointer"
        : "batten-select h-8 rounded-pill pl-3 pr-8 text-[12.5px] font-medium whitespace-nowrap cursor-pointer";
    return effectiveAlign() === "end" ? `${base} batten-select-align-end` : base;
  };

  return (
    <div class={wrapperClass()}>
      <select
        aria-label={props.ariaLabel}
        value={props.value}
        onPointerDown={(event) => {
          event.currentTarget.dataset.pointerFocus = "true";
        }}
        onKeyDown={(event) => {
          if (event.key === "Tab") {
            delete event.currentTarget.dataset.pointerFocus;
          }
        }}
        onBlur={(event) => {
          delete event.currentTarget.dataset.pointerFocus;
        }}
        onChange={(event) => {
          const select = event.currentTarget;
          props.onChange(select.value);
          if (select.dataset.pointerFocus === "true") {
            select.blur();
          }
        }}
        class={selectClass()}
      >
        <For each={props.options}>
          {(option) => (
            <option value={option.value} selected={option.value === props.value}>
              {option.label}
            </option>
          )}
        </For>
      </select>
      <ChevronDownIcon class="batten-select-chevron w-3.5 h-3.5 text-muted absolute right-2.5 pointer-events-none transition-transform duration-150" />
    </div>
  );
}
