import type { PolymorphicProps } from "@kobalte/core/polymorphic";
import * as SwitchPrimitive from "@kobalte/core/switch";
import { type JSX, splitProps, type ValidComponent } from "solid-js";
import { cn } from "../../lib/cn";

export const Switch = SwitchPrimitive.Root;
export const SwitchLabel = SwitchPrimitive.Label;
export const SwitchDescription = SwitchPrimitive.Description;

export type SwitchControlProps<T extends ValidComponent = "div"> =
  SwitchPrimitive.SwitchControlProps<T> & {
    class?: string;
    children?: JSX.Element;
  };

export function SwitchControl<T extends ValidComponent = "div">(
  props: PolymorphicProps<T, SwitchControlProps<T>>,
) {
  const [local, rest] = splitProps(props as SwitchControlProps, ["class", "children"]);
  return (
    <>
      <SwitchPrimitive.Input class="peer" />
      <SwitchPrimitive.Control
        class={cn(
          "inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-transparent bg-secondary p-0.5 transition-colors peer-focus-visible:outline-none peer-focus-visible:ring-2 peer-focus-visible:ring-ring data-[checked]:bg-primary data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50",
          local.class,
        )}
        {...rest}
      >
        {local.children ?? <SwitchThumb />}
      </SwitchPrimitive.Control>
    </>
  );
}

export type SwitchThumbProps<T extends ValidComponent = "div"> =
  SwitchPrimitive.SwitchThumbProps<T> & {
    class?: string;
  };

export function SwitchThumb<T extends ValidComponent = "div">(
  props: PolymorphicProps<T, SwitchThumbProps<T>>,
) {
  const [local, rest] = splitProps(props as SwitchThumbProps, ["class"]);
  return (
    <SwitchPrimitive.Thumb
      class={cn(
        "pointer-events-none block size-4 rounded-full bg-background shadow-sm transition-transform data-[checked]:translate-x-4",
        local.class,
      )}
      {...rest}
    />
  );
}
