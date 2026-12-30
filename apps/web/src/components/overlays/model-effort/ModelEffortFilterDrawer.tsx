import { createEffect, For, Show } from "solid-js";
import type { RuntimeProfile } from "../../../lib/types";
import { ProviderLogo } from "../../ProviderLogo";
import { handleStripWheel, syncScrollStripFade } from "../shared";

export interface ProviderFilterOption {
  id: string;
  name: string;
  profile: RuntimeProfile;
}

export function ModelEffortFilterDrawer(props: {
  providerFilterOptions: ProviderFilterOption[];
  selectedProviderFilter: string;
  onSelectProviderFilter: (id: string) => void;
  filterReasoning: boolean;
  onToggleReasoning: () => void;
  filterImages: boolean;
  onToggleImages: () => void;
  filterLocal: boolean;
  onToggleLocal: () => void;
  hasActiveModelFilter: boolean;
  onResetFilters: () => void;
  providerTabsFadeLeft: boolean;
  providerTabsFadeRight: boolean;
  setProviderTabsFadeLeft: (value: boolean) => void;
  setProviderTabsFadeRight: (value: boolean) => void;
}) {
  let providerTabsContainer: HTMLDivElement | undefined;

  const syncProviderTabsFade = () => {
    syncScrollStripFade(
      providerTabsContainer,
      props.setProviderTabsFadeLeft,
      props.setProviderTabsFadeRight,
    );
  };

  createEffect(() => {
    void props.providerFilterOptions.length;
    queueMicrotask(syncProviderTabsFade);
  });

  return (
    <div class="rounded-control bg-surface-2/60 px-2 py-1.5 flex flex-col gap-1.5">
      <Show when={props.providerFilterOptions.length > 1}>
        <div class="flex flex-col gap-1">
          <div class="flex items-center justify-between px-0.5">
            <span class="text-[11px] font-medium text-subtle">Provider</span>
            <Show when={props.hasActiveModelFilter}>
              <button
                type="button"
                onClick={() => props.onResetFilters()}
                class="text-[11px] font-medium text-muted hover:text-fg transition-colors"
              >
                Reset
              </button>
            </Show>
          </div>
          <div
            ref={(node) => {
              providerTabsContainer = node;
              queueMicrotask(syncProviderTabsFade);
            }}
            onScroll={syncProviderTabsFade}
            onWheel={handleStripWheel}
            data-fade-left={props.providerTabsFadeLeft ? "true" : "false"}
            data-fade-right={props.providerTabsFadeRight ? "true" : "false"}
            class="batten-scroll-strip flex flex-nowrap overflow-x-auto items-center gap-1"
          >
            <button
              type="button"
              aria-pressed={props.selectedProviderFilter === "all"}
              onClick={(event) => {
                props.onSelectProviderFilter("all");
                event.currentTarget.scrollIntoView({
                  behavior: "smooth",
                  inline: "nearest",
                  block: "nearest",
                });
              }}
              class={`h-6 px-2.5 rounded-pill text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                props.selectedProviderFilter === "all"
                  ? "bg-action text-action-fg"
                  : "bg-surface hover:bg-surface-hover text-muted hover:text-fg"
              }`}
            >
              All
            </button>
            <For each={props.providerFilterOptions}>
              {(provider) => {
                const isActive = () => props.selectedProviderFilter === provider.id;
                return (
                  <button
                    type="button"
                    title={provider.name}
                    aria-pressed={isActive()}
                    onClick={(event) => {
                      props.onSelectProviderFilter(provider.id);
                      event.currentTarget.scrollIntoView({
                        behavior: "smooth",
                        inline: "nearest",
                        block: "nearest",
                      });
                    }}
                    class={`h-6 px-2 rounded-pill text-[11px] font-medium flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
                      isActive()
                        ? "bg-action text-action-fg"
                        : "bg-surface hover:bg-surface-hover text-muted hover:text-fg"
                    }`}
                  >
                    <ProviderLogo profile={provider.profile} class="w-3 h-3 shrink-0" />
                    <span>{provider.name}</span>
                  </button>
                );
              }}
            </For>
          </div>
        </div>
      </Show>

      <div class="flex flex-col gap-1">
        <div class="flex items-center justify-between px-0.5">
          <span class="text-[11px] font-medium text-subtle">Capabilities</span>
          <Show when={props.providerFilterOptions.length <= 1 && props.hasActiveModelFilter}>
            <button
              type="button"
              onClick={() => props.onResetFilters()}
              class="text-[11px] font-medium text-muted hover:text-fg transition-colors"
            >
              Reset
            </button>
          </Show>
        </div>
        <div class="flex flex-nowrap items-center gap-1 overflow-x-auto batten-scroll-strip">
          <button
            type="button"
            aria-pressed={props.filterReasoning}
            onClick={() => props.onToggleReasoning()}
            class={`h-6 px-2.5 rounded-pill text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
              props.filterReasoning
                ? "bg-surface-hover text-fg ring-1 ring-fg/25"
                : "bg-surface hover:bg-surface-hover text-muted hover:text-fg"
            }`}
          >
            Reasoning
          </button>
          <button
            type="button"
            aria-pressed={props.filterImages}
            onClick={() => props.onToggleImages()}
            class={`h-6 px-2.5 rounded-pill text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
              props.filterImages
                ? "bg-surface-hover text-fg ring-1 ring-fg/25"
                : "bg-surface hover:bg-surface-hover text-muted hover:text-fg"
            }`}
          >
            Images
          </button>
          <button
            type="button"
            aria-pressed={props.filterLocal}
            onClick={() => props.onToggleLocal()}
            class={`h-6 px-2.5 rounded-pill text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
              props.filterLocal
                ? "bg-surface-hover text-fg ring-1 ring-fg/25"
                : "bg-surface hover:bg-surface-hover text-muted hover:text-fg"
            }`}
          >
            Local
          </button>
        </div>
      </div>
    </div>
  );
}
