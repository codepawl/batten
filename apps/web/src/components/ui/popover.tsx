import type { PolymorphicProps } from "@kobalte/core/polymorphic";
import * as PopoverPrimitive from "@kobalte/core/popover";
import { splitProps, type ValidComponent } from "solid-js";
import { cn } from "../../lib/cn";

export const Popover = PopoverPrimitive.Root;
export const PopoverTrigger = PopoverPrimitive.Trigger;
export const PopoverAnchor = PopoverPrimitive.Anchor;
export const PopoverPortal = PopoverPrimitive.Portal;
export const PopoverTitle = PopoverPrimitive.Title;
export const PopoverDescription = PopoverPrimitive.Description;
export const PopoverClose = PopoverPrimitive.CloseButton;

export type PopoverContentProps<T extends ValidComponent = "div"> =
  PopoverPrimitive.PopoverContentProps<T> & {
    class?: string;
  };

export function PopoverContent<T extends ValidComponent = "div">(
  props: PolymorphicProps<T, PopoverContentProps<T>>,
) {
  const [local, rest] = splitProps(props as PopoverContentProps, ["class"]);
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        class={cn(
          "z-50 w-72 rounded-lg border border-border bg-popover p-3.5 text-popover-foreground shadow-md backdrop-blur-md focus-visible:outline-none",
          local.class,
        )}
        {...rest}
      />
    </PopoverPrimitive.Portal>
  );
}
