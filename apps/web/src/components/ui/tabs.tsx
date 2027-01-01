import type { PolymorphicProps } from "@kobalte/core/polymorphic";
import * as TabsPrimitive from "@kobalte/core/tabs";
import { splitProps, type ValidComponent } from "solid-js";
import { cn } from "../../lib/cn";

export const Tabs = TabsPrimitive.Root;

export type TabsListProps<T extends ValidComponent = "div"> =
  TabsPrimitive.TabsListProps<T> & {
    class?: string;
  };

export function TabsList<T extends ValidComponent = "div">(
  props: PolymorphicProps<T, TabsListProps<T>>,
) {
  const [local, rest] = splitProps(props as TabsListProps, ["class"]);
  return (
    <TabsPrimitive.List
      class={cn(
        "relative inline-flex items-center gap-1 rounded-lg bg-secondary p-1 text-muted-foreground",
        local.class,
      )}
      {...rest}
    />
  );
}

export type TabsTriggerProps<T extends ValidComponent = "button"> =
  TabsPrimitive.TabsTriggerProps<T> & {
    class?: string;
  };

export function TabsTrigger<T extends ValidComponent = "button">(
  props: PolymorphicProps<T, TabsTriggerProps<T>>,
) {
  const [local, rest] = splitProps(props as TabsTriggerProps, ["class"]);
  return (
    <TabsPrimitive.Trigger
      class={cn(
        "inline-flex items-center justify-center whitespace-nowrap rounded-md px-3 py-1 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 data-[selected]:bg-background data-[selected]:text-foreground data-[selected]:shadow-sm",
        local.class,
      )}
      {...rest}
    />
  );
}

export type TabsContentProps<T extends ValidComponent = "div"> =
  TabsPrimitive.TabsContentProps<T> & {
    class?: string;
  };

export function TabsContent<T extends ValidComponent = "div">(
  props: PolymorphicProps<T, TabsContentProps<T>>,
) {
  const [local, rest] = splitProps(props as TabsContentProps, ["class"]);
  return (
    <TabsPrimitive.Content
      class={cn("mt-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", local.class)}
      {...rest}
    />
  );
}
