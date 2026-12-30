import { formatModelDisplayName, formatProviderDisplayName } from "@batten/protocol";
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { attachDismissHandlers } from "../../lib/dismiss";
import {
  countActiveProviderFilters,
  DEFAULT_PROVIDER_FILTER_STATE,
  filterAndSortProviders,
  type ProviderFilterState,
  type ProviderSortMode,
  type ProviderSourceFilter,
  type ProviderStatusFilter,
  type ProviderTypeFilter,
} from "../../lib/provider-list";
import type { RuntimeProfile } from "../../lib/types";
import { battenStore } from "../../state/store";
import {
  CheckIcon,
  CloseIcon,
  EditIcon,
  PlusIcon,
  SearchIcon,
  SlidersIcon,
  TrashIcon,
} from "../Icons";
import { ProviderLogo } from "../ProviderLogo";

export function ProvidersTab(props: {
  onAddProvider: () => void;
  onEditProvider: (profile: RuntimeProfile) => void;
}) {
  const [providerFilterOpen, setProviderFilterOpen] = createSignal(false);
  const [providerFilter, setProviderFilter] = createSignal<ProviderFilterState>(
    DEFAULT_PROVIDER_FILTER_STATE,
  );

  let providerFilterButtonRef: HTMLButtonElement | undefined;
  let providerFilterPopoverRef: HTMLDivElement | undefined;
  let providerFilterSearchRef: HTMLInputElement | undefined;

  createEffect(() => {
    if (!providerFilterOpen()) {
      return;
    }
    queueMicrotask(() => {
      providerFilterSearchRef?.focus();
    });
    const cleanup = attachDismissHandlers(
      () => [providerFilterPopoverRef, providerFilterButtonRef],
      () => setProviderFilterOpen(false),
    );
    onCleanup(cleanup);
  });

  const effectiveDefaultProfileId = createMemo(() =>
    battenStore.resolvedDefaultProfileId() ?? battenStore.state.settings.defaultProfileId,
  );

  const statuses = createMemo(() => battenStore.state.providers?.statuses ?? []);
  const activeProviderFilterCount = createMemo(() =>
    countActiveProviderFilters(providerFilter()),
  );
  const filteredStatuses = createMemo(() =>
    filterAndSortProviders(
      statuses(),
      providerFilter(),
      battenStore.state.settings.defaultProfileId,
    ),
  );
  const hasRemovableProvider = createMemo(() =>
    filteredStatuses().some((entry) => entry.source === "user"),
  );
  const updateProviderFilter = (patch: Partial<ProviderFilterState>) => {
    setProviderFilter((current) => ({ ...current, ...patch }));
  };
  const resetProviderFilter = () => {
    setProviderFilter(DEFAULT_PROVIDER_FILTER_STATE);
  };

  return (
    <>
      <div class="flex flex-wrap items-center justify-between gap-4">
        <div class="flex flex-col gap-1">
          <h1 class="text-[22px] font-medium tracking-tight text-fg">Providers</h1>
          <p class="text-[13px] text-muted">
            Connect AI coding assistants and choose defaults for new threads.
          </p>
        </div>
        <button
          type="button"
          onClick={() => props.onAddProvider()}
          class="rounded-pill bg-action text-action-fg px-4 py-2 text-[13px] font-medium flex items-center gap-1.5 hover:opacity-90 transition-opacity shrink-0"
        >
          <PlusIcon class="w-3.5 h-3.5" />
          <span>Add provider</span>
        </button>
      </div>

      <section class="flex flex-col gap-2.5">
        <div class="flex items-center justify-between gap-3">
          <div class="flex items-baseline gap-2 min-w-0">
            <h2 class="text-[14px] font-semibold text-fg">Connected</h2>
            <Show when={statuses().length > 0}>
              <span class="text-[12px] text-subtle tabular-nums">
                {filteredStatuses().length === statuses().length
                  ? `${statuses().length}`
                  : `${filteredStatuses().length} of ${statuses().length}`}
              </span>
            </Show>
          </div>
          <Show when={statuses().length > 0}>
            <div class="relative shrink-0">
              <button
                ref={providerFilterButtonRef}
                type="button"
                aria-label="Filter and sort providers"
                aria-expanded={providerFilterOpen()}
                aria-haspopup="true"
                onClick={() => setProviderFilterOpen(!providerFilterOpen())}
                class={`h-7 rounded-control px-2 flex items-center gap-1.5 text-[12px] font-medium transition-colors ${
                  activeProviderFilterCount() > 0
                    ? "bg-action text-action-fg"
                    : "text-muted hover:text-fg hover:bg-surface-2"
                }`}
              >
                <SlidersIcon class="w-3.5 h-3.5 shrink-0" />
                <span>Filter</span>
                <Show when={activeProviderFilterCount() > 0}>
                  <span class="text-[11px] tabular-nums opacity-85">
                    {activeProviderFilterCount()}
                  </span>
                </Show>
              </button>

              <Show when={providerFilterOpen()}>
                <div
                  ref={providerFilterPopoverRef}
                  role="dialog"
                  aria-label="Sort and filter providers"
                  class="absolute right-0 top-full mt-1.5 z-30 w-[280px] max-w-[calc(100vw-48px)] rounded-card border border-line bg-surface shadow-popover p-3 flex flex-col gap-3"
                >
                  <div class="flex items-center justify-between gap-2">
                    <span class="text-[12px] font-medium text-fg">Sort &amp; filter</span>
                    <Show when={activeProviderFilterCount() > 0}>
                      <button
                        type="button"
                        onClick={() => resetProviderFilter()}
                        class="text-[11.5px] font-medium text-muted hover:text-fg transition-colors"
                      >
                        Reset
                      </button>
                    </Show>
                  </div>

                  <div class="h-8 rounded-control border border-line bg-surface px-2.5 flex items-center gap-1.5 focus-within:border-fg">
                    <SearchIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                    <input
                      ref={providerFilterSearchRef}
                      type="text"
                      aria-label="Search connected providers"
                      value={providerFilter().query}
                      onInput={(event) =>
                        updateProviderFilter({ query: event.currentTarget.value })
                      }
                      onKeyDown={(event) => {
                        if (event.key === "Escape" && providerFilter().query.length > 0) {
                          event.stopPropagation();
                          updateProviderFilter({ query: "" });
                        }
                      }}
                      placeholder="Search providers..."
                      class="flex-1 min-w-0 bg-transparent text-[12px] text-fg placeholder:text-subtle focus:outline-none"
                    />
                    <Show when={providerFilter().query.length > 0}>
                      <button
                        type="button"
                        aria-label="Clear provider search"
                        onClick={() => {
                          updateProviderFilter({ query: "" });
                          providerFilterSearchRef?.focus();
                        }}
                        class="w-4 h-4 rounded-control text-muted hover:text-fg flex items-center justify-center shrink-0"
                      >
                        <CloseIcon class="w-3 h-3" />
                      </button>
                    </Show>
                  </div>

                  <div class="flex flex-col gap-1.5">
                    <span class="text-[11.5px] font-medium text-muted">Sort by</span>
                    <div class="flex flex-wrap gap-1.5">
                      {(
                        [
                          { value: "recommended", label: "Recommended" },
                          { value: "name", label: "Name" },
                          { value: "status", label: "Status" },
                          { value: "source", label: "Added first" },
                        ] as Array<{ value: ProviderSortMode; label: string }>
                      ).map((option) => (
                        <button
                          type="button"
                          aria-pressed={providerFilter().sort === option.value}
                          onClick={() => updateProviderFilter({ sort: option.value })}
                          class={`h-7 px-2.5 rounded-control text-[12px] font-medium transition-colors whitespace-nowrap ${
                            providerFilter().sort === option.value
                              ? "bg-action text-action-fg"
                              : "bg-surface-2/70 text-muted hover:text-fg hover:bg-surface-hover"
                          }`}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div class="flex flex-col gap-1.5">
                    <span class="text-[11.5px] font-medium text-muted">Status</span>
                    <div class="flex flex-wrap gap-1.5">
                      {(
                        [
                          { value: "all", label: "All" },
                          { value: "ready", label: "Ready" },
                          { value: "needs-setup", label: "Needs setup" },
                        ] as Array<{ value: ProviderStatusFilter; label: string }>
                      ).map((option) => (
                        <button
                          type="button"
                          aria-pressed={providerFilter().status === option.value}
                          onClick={() => updateProviderFilter({ status: option.value })}
                          class={`h-7 px-2.5 rounded-control text-[12px] font-medium transition-colors whitespace-nowrap ${
                            providerFilter().status === option.value
                              ? "bg-action text-action-fg"
                              : "bg-surface-2/70 text-muted hover:text-fg hover:bg-surface-hover"
                          }`}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div class="flex flex-col gap-1.5">
                    <span class="text-[11.5px] font-medium text-muted">Type</span>
                    <div class="flex flex-wrap gap-1.5">
                      {(
                        [
                          { value: "all", label: "All" },
                          { value: "cli", label: "CLI" },
                          { value: "api", label: "API & Local" },
                        ] as Array<{ value: ProviderTypeFilter; label: string }>
                      ).map((option) => (
                        <button
                          type="button"
                          aria-pressed={providerFilter().type === option.value}
                          onClick={() => updateProviderFilter({ type: option.value })}
                          class={`h-7 px-2.5 rounded-control text-[12px] font-medium transition-colors whitespace-nowrap ${
                            providerFilter().type === option.value
                              ? "bg-action text-action-fg"
                              : "bg-surface-2/70 text-muted hover:text-fg hover:bg-surface-hover"
                          }`}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div class="flex flex-col gap-1.5">
                    <span class="text-[11.5px] font-medium text-muted">Source</span>
                    <div class="flex flex-wrap gap-1.5">
                      {(
                        [
                          { value: "all", label: "All" },
                          { value: "detected", label: "Detected" },
                          { value: "user", label: "Added" },
                        ] as Array<{ value: ProviderSourceFilter; label: string }>
                      ).map((option) => (
                        <button
                          type="button"
                          aria-pressed={providerFilter().source === option.value}
                          onClick={() => updateProviderFilter({ source: option.value })}
                          class={`h-7 px-2.5 rounded-control text-[12px] font-medium transition-colors whitespace-nowrap ${
                            providerFilter().source === option.value
                              ? "bg-action text-action-fg"
                              : "bg-surface-2/70 text-muted hover:text-fg hover:bg-surface-hover"
                          }`}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </Show>
            </div>
          </Show>
        </div>

        <Show
          when={statuses().length > 0}
          fallback={
            <div class="rounded-card border border-dashed border-line px-5 py-8 flex flex-col items-center gap-3 text-center">
              <p class="text-[13px] text-muted">
                No providers detected on this machine yet.
              </p>
              <button
                type="button"
                onClick={() => props.onAddProvider()}
                class="rounded-pill bg-surface-2 hover:bg-surface-hover text-fg px-3.5 py-1.5 text-[12.5px] font-medium transition-colors"
              >
                Add provider
              </button>
            </div>
          }
        >
          <div class="rounded-card border border-line bg-surface p-2 flex flex-col gap-0.5">
            <Show
              when={filteredStatuses().length > 0}
              fallback={
                <div class="py-6 px-3 flex flex-col items-center gap-2 text-center">
                  <span class="text-[13px] text-muted">
                    No providers match your filters.
                  </span>
                  <button
                    type="button"
                    onClick={() => resetProviderFilter()}
                    class="rounded-pill bg-surface-2 hover:bg-surface-hover text-fg px-3 py-1 text-[12px] font-medium transition-colors"
                  >
                    Reset filters
                  </button>
                </div>
              }
            >
              <For each={filteredStatuses()}>
                {(entry) => {
                  const isDefault = () => effectiveDefaultProfileId() === entry.profile.id;
                  return (
                    <div class="py-2.5 px-3 rounded-control hover:bg-surface-2/60 flex flex-wrap items-center justify-between gap-3 transition-colors">
                      <div class="flex items-center gap-3 min-w-0 flex-1">
                        <div class="w-7 h-7 rounded-control bg-surface-2 flex items-center justify-center shrink-0">
                          <ProviderLogo
                            profile={entry.profile}
                            class="w-4 h-4 text-fg shrink-0"
                          />
                        </div>
                        <div class="flex flex-col gap-0.5 min-w-0">
                          <span class="text-[13.5px] font-medium text-fg truncate">
                            {formatProviderDisplayName(entry.profile)}
                          </span>
                          <span class="text-[12px] text-muted truncate">
                            Default: {formatModelDisplayName(entry.profile.defaultModel)}
                          </span>
                        </div>
                      </div>
                      <div class="flex items-center gap-2 shrink-0">
                        <Show
                          when={isDefault()}
                          fallback={
                            <Show when={entry.ready}>
                              <button
                                type="button"
                                onClick={() => {
                                  battenStore.setState("selectedProfileId", entry.profile.id);
                                  battenStore.setState("selectedModel", entry.profile.defaultModel);
                                  void battenStore.updateSettings({
                                    defaultProfileId: entry.profile.id,
                                    defaultModel: entry.profile.defaultModel || null,
                                  });
                                  battenStore.showToast(
                                    `Default set to ${formatProviderDisplayName(entry.profile)}`,
                                  );
                                }}
                                class="h-7 px-2.5 rounded-pill text-[12px] text-muted hover:text-fg hover:bg-surface-hover transition-colors"
                              >
                                Set default
                              </button>
                            </Show>
                          }
                        >
                          <span class="h-7 px-2.5 flex items-center text-[12px] font-medium text-fg">
                            Default
                          </span>
                        </Show>
                        <Show
                          when={entry.ready}
                          fallback={
                            <span class="text-[12px] text-subtle px-1">
                              {entry.missingEnvKey ? `Needs ${entry.missingEnvKey}` : "Not installed"}
                            </span>
                          }
                        >
                          <span class="flex items-center gap-1 text-[12px] font-medium text-ok px-1">
                            <CheckIcon class="w-3.5 h-3.5" />
                            <span>Ready</span>
                          </span>
                        </Show>
                        <button
                          type="button"
                          aria-label={`Edit ${entry.profile.label}`}
                          title="Edit provider"
                          onClick={() => props.onEditProvider(entry.profile)}
                          class="w-7 h-7 rounded-control text-muted hover:text-fg hover:bg-surface-hover flex items-center justify-center transition-colors"
                        >
                          <EditIcon class="w-3.5 h-3.5" />
                        </button>
                        <Show when={hasRemovableProvider()}>
                          <Show
                            when={entry.source === "user"}
                            fallback={<span class="w-7 h-7 shrink-0" aria-hidden="true" />}
                          >
                            <button
                              type="button"
                              aria-label={`Remove ${entry.profile.label}`}
                              title="Remove provider"
                              onClick={() =>
                                battenStore.confirmDeleteProvider(entry.profile.id, entry.profile.label)
                              }
                              class="w-7 h-7 rounded-control text-muted hover:text-bad hover:bg-bad/5 flex items-center justify-center transition-colors"
                            >
                              <TrashIcon class="w-3.5 h-3.5" />
                            </button>
                          </Show>
                        </Show>
                      </div>
                    </div>
                  );
                }}
              </For>
            </Show>
          </div>
        </Show>
      </section>
    </>
  );
}
