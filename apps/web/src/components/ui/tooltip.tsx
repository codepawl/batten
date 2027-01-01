import type { PolymorphicProps } from "@kobalte/core/polymorphic";
import * as TooltipPrimitive from "@kobalte/core/tooltip";
import { splitProps, type ValidComponent } from "solid-js";
import { cn } from "../../lib/cn";

export const TooltipTrigger = TooltipPrimitive.Trigger;

export function Tooltip(props: TooltipPrimitive.TooltipRootProps) {
  return <TooltipPrimitive.Root gutter={6} openDelay={250} closeDelay={80} {...props} />;
}

export type TooltipContentProps<T extends ValidComponent = "div"> =
  TooltipPrimitive.TooltipContentProps<T> & {
    class?: string;
  };

export function TooltipContent<T extends ValidComponent = "div">(
  props: PolymorphicProps<T, TooltipContentProps<T>>,
) {
  const [local, rest] = splitProps(props as TooltipContentProps, ["class"]);
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        class={cn(
          "z-50 rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground shadow-md",
          local.class,
        )}
        {...rest}
      />
    </TooltipPrimitive.Portal>
  );
}
