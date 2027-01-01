import type { PolymorphicProps } from "@kobalte/core/polymorphic";
import * as SelectPrimitive from "@kobalte/core/select";
import { type JSX, splitProps, type ValidComponent } from "solid-js";
import { cn } from "../../lib/cn";

export const Select = SelectPrimitive.Root;
export const SelectHiddenSelect = SelectPrimitive.HiddenSelect;
export const SelectValue = SelectPrimitive.Value;
export const SelectDescription = SelectPrimitive.Description;
export const SelectErrorMessage = SelectPrimitive.ErrorMessage;

export type SelectTriggerProps<T extends ValidComponent = "button"> =
  SelectPrimitive.SelectTriggerProps<T> & {
    class?: string;
    children?: JSX.Element;
  };

export function SelectTrigger<T extends ValidComponent = "button">(
  props: PolymorphicProps<T, SelectTriggerProps<T>>,
) {
  const [local, rest] = splitProps(props as SelectTriggerProps, ["class", "children"]);
  return (
    <SelectPrimitive.Trigger
      class={cn(
        "inline-flex h-9 w-full items-center justify-between gap-2 rounded-md border border-input bg-background px-3 py-1.5 text-sm text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 data-[placeholder-shown]:text-muted-foreground",
        local.class,
      )}
      {...rest}
    >
      {local.children}
      <SelectPrimitive.Icon class="flex shrink-0 items-center text-muted-foreground">
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" class="size-4" aria-hidden="true">
          <path d="M6 8l4 4 4-4" />
        </svg>
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  );
}

export type SelectContentProps<T extends ValidComponent = "div"> =
  SelectPrimitive.SelectContentProps<T> & {
    class?: string;
  };

export function SelectContent<T extends ValidComponent = "div">(
  props: PolymorphicProps<T, SelectContentProps<T>>,
) {
  const [local, rest] = splitProps(props as SelectContentProps, ["class"]);
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content
        class={cn(
          "z-50 min-w-[8rem] overflow-hidden rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-md backdrop-blur-md focus-visible:outline-none",
          local.class,
        )}
        {...rest}
      >
        <SelectPrimitive.Listbox class="m-0 list-none p-0 focus-visible:outline-none" />
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  );
}

export type SelectItemProps<T extends ValidComponent = "li"> =
  SelectPrimitive.SelectItemProps<T> & {
    class?: string;
    children?: JSX.Element;
  };

export function SelectItem<T extends ValidComponent = "li">(
  props: PolymorphicProps<T, SelectItemProps<T>>,
) {
  const [local, rest] = splitProps(props as SelectItemProps, ["class", "children"]);
  return (
    <SelectPrimitive.Item
      class={cn(
        "relative flex cursor-pointer select-none items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-sm text-foreground outline-none transition-colors data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground",
        local.class,
      )}
      {...rest}
    >
      <SelectPrimitive.ItemLabel class="truncate">{local.children}</SelectPrimitive.ItemLabel>
      <SelectPrimitive.ItemIndicator class="inline-flex shrink-0 items-center text-foreground">
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" class="size-3.5" aria-hidden="true">
          <path d="M5 10.5l3.2 3.2L15 7" />
        </svg>
      </SelectPrimitive.ItemIndicator>
    </SelectPrimitive.Item>
  );
}
