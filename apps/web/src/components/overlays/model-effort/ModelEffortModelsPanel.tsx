import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { resolveProviderQuotaSummary } from "../../../lib/quota-indicator";
import { resolveThreadPreviousModel } from "../../../lib/session-model";
import type { ReasoningEffort, RuntimeProfile } from "../../../lib/types";
import { battenStore } from "../../../state/store";
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  CloseIcon,
  GaugeIcon,
  SearchIcon,
  SlidersIcon,
} from "../../Icons";
import { ProviderLogo } from "../../ProviderLogo";
import { isLocalProfile } from "../shared";
import { ModelEffortFilterDrawer, type ProviderFilterOption } from "./ModelEffortFilterDrawer";
import type { MultiModelFlyoutMode } from "./MultiModelHoverFlyout";
import { ModelEffortRoleTopRows } from "./ModelEffortMultiModelSection";
import { QuotaRing } from "./QuotaRing";

export type ModelPickTarget = "session" | "smart-primary" | "smart-backup" | "critic";

export interface ModelChoice {
  key: string;
  profile: RuntimeProfile;
  profileId: string;
  providerName: string;
  model: string;
  modelName: string;
  supportedEfforts: ReasoningEffort[];
}

export function ModelEffortModelsPanel(props: {
  modelChoices: ModelChoice[];
  providerFilterOptions: ProviderFilterOption[];
  pickTarget?: ModelPickTarget;
  autoCandidateLabel?: string;
  activeFlyoutMode?: MultiModelFlyoutMode | null;
  onBack: () => void;
  onSelectModel: (choice: {
    profileId: string;
    model: string;
    supportedEfforts: ReasoningEffort[];
  }) => void;
  onSelectSmartMode?: () => void;
  onToggleCrossCheck?: () => void;
  onSelectAutoForRole?: () => void;
  onHoverFlyout?: (mode: MultiModelFlyoutMode) => void;
  onLeaveFlyout?: () => void;
  onOpenUsage: (focusProfileId: string) => void;
  onLayoutChange: () => void;
}) {
  const effectivePickTarget = () => props.pickTarget ?? "session";
  const pickerHeaderLabel = () => {
    switch (effectivePickTarget()) {
      case "smart-primary":
        return "Select Primary";
      case "smart-backup":
        return "Select Backup";
      case "critic":
        return "Select Checker";
      default:
        return "Select model";
    }
  };
  let modelSearchRef: HTMLInputElement | undefined;
  let modelListRef: HTMLDivElement | undefined;

  const [modelQuery, setModelQuery] = createSignal("");
  const [selectedProviderFilter, setSelectedProviderFilter] = createSignal<string>("all");
  const [filtersOpen, setFiltersOpen] = createSignal(false);
  const [filterReasoning, setFilterReasoning] = createSignal(false);
  const [filterImages, setFilterImages] = createSignal(false);
  const [filterLocal, setFilterLocal] = createSignal(false);
  const [providerTabsFadeLeft, setProviderTabsFadeLeft] = createSignal(false);
  const [providerTabsFadeRight, setProviderTabsFadeRight] = createSignal(false);

  const showSmartOption = createMemo(() => {
    if (effectivePickTarget() !== "session" || props.modelChoices.length < 2) {
      return false;
    }
    if (selectedProviderFilter() !== "all" || filterReasoning() || filterImages() || filterLocal()) {
      return false;
    }
    const q = modelQuery().trim().toLowerCase();
    return q.length === 0 || "smart".includes(q) || "multi-model".includes(q) || "backup".includes(q);
  });

  const showCrossCheckOption = createMemo(() => {
    if (effectivePickTarget() !== "session" || props.modelChoices.length < 2) {
      return false;
    }
    if (selectedProviderFilter() !== "all" || filterReasoning() || filterImages() || filterLocal()) {
      return false;
    }
    const q = modelQuery().trim().toLowerCase();
    return (
      q.length === 0 ||
      "cross-check".includes(q) ||
      "cross check".includes(q) ||
      "check".includes(q) ||
      "multi-model".includes(q) ||
      "review".includes(q)
    );
  });

  createEffect(() => {
    const scrollTimer = setTimeout(() => {
      props.onLayoutChange();
      modelSearchRef?.focus({ preventScroll: true });
      if (!modelListRef) {
        return;
      }
      if (effectivePickTarget() === "session" && battenStore.state.settings.smartModeEnabled) {
        return;
      }
      const selected = modelListRef.querySelector<HTMLElement>('[data-selected-model="true"]');
      if (!selected) {
        return;
      }
      const rawZoom = Number.parseFloat(document.documentElement.style.zoom || "1");
      const zoom = Number.isFinite(rawZoom) && rawZoom > 0 ? rawZoom : 1;
      const listRect = modelListRef.getBoundingClientRect();
      const selectedRect = selected.getBoundingClientRect();
      if (selectedRect.top >= listRect.top && selectedRect.bottom <= listRect.bottom) {
        return;
      }
      const delta =
        (selectedRect.top - listRect.top - (listRect.height - selectedRect.height) / 2) / zoom;
      modelListRef.scrollTop = Math.max(0, Math.round(modelListRef.scrollTop + delta));
    }, 0);
    onCleanup(() => clearTimeout(scrollTimer));
  });

  const activeCapabilityCount = createMemo(
    () =>
      (filterReasoning() ? 1 : 0) +
      (filterImages() ? 1 : 0) +
      (filterLocal() ? 1 : 0),
  );

  const activeFilterCount = createMemo(
    () =>
      (selectedProviderFilter() !== "all" ? 1 : 0) + activeCapabilityCount(),
  );

  const hasActiveModelFilter = createMemo(
    () =>
      modelQuery().trim().length > 0 ||
      selectedProviderFilter() !== "all" ||
      activeCapabilityCount() > 0,
  );

  const resetModelFilters = () => {
    setModelQuery("");
    setSelectedProviderFilter("all");
    setFilterReasoning(false);
    setFilterImages(false);
    setFilterLocal(false);
  };

  const filteredModelGroups = createMemo(() => {
    const normalizedQuery = modelQuery().trim().toLowerCase();
    const providerFilter = selectedProviderFilter();
    const requireReasoning = filterReasoning();
    const requireImages = filterImages();
    const requireLocal = filterLocal();

    const groups = new Map<
      string,
      {
        profileId: string;
        providerName: string;
        profile: RuntimeProfile;
        models: ModelChoice[];
      }
    >();

    for (const choice of props.modelChoices) {
      if (providerFilter !== "all" && choice.profileId !== providerFilter) {
        continue;
      }
      if (
        requireReasoning &&
        !choice.profile.capabilities.reasoningEffort &&
        choice.supportedEfforts.length === 0
      ) {
        continue;
      }
      if (requireImages && !choice.profile.capabilities.images) {
        continue;
      }
      if (requireLocal && !isLocalProfile(choice.profile)) {
        continue;
      }
      if (
        normalizedQuery.length > 0 &&
        !choice.modelName.toLowerCase().includes(normalizedQuery) &&
        !choice.model.toLowerCase().includes(normalizedQuery) &&
        !choice.providerName.toLowerCase().includes(normalizedQuery)
      ) {
        continue;
      }
      const existing = groups.get(choice.profileId);
      if (existing) {
        existing.models.push(choice);
      } else {
        groups.set(choice.profileId, {
          profileId: choice.profileId,
          providerName: choice.providerName,
          profile: choice.profile,
          models: [choice],
        });
      }
    }

    return Array.from(groups.values());
  });

  const quickSwitchModels = createMemo(() => {
    if (
      modelQuery().trim().length > 0 ||
      selectedProviderFilter() !== "all" ||
      filterReasoning() ||
      filterImages() ||
      filterLocal()
    ) {
      return [];
    }
    const choices = props.modelChoices;
    const byKey = new Map(choices.map((entry) => [entry.key, entry]));
    const currentKey = `${battenStore.state.selectedProfileId}:${battenStore.state.selectedModel}`;
    const results: Array<ModelChoice & { label: string }> = [];
    const seen = new Set<string>([currentKey]);

    const activeThread = battenStore.state.activeThreadId
      ? battenStore.state.threads.find((entry) => entry.id === battenStore.state.activeThreadId) ?? null
      : null;
    const profiles = battenStore.state.providers?.profiles ?? [];
    const previousRef = resolveThreadPreviousModel({
      thread: activeThread,
      nodes: battenStore.state.nodes,
      profiles,
      currentProfileId: battenStore.state.selectedProfileId,
      currentModel: battenStore.state.selectedModel,
    });
    if (previousRef) {
      const prevKey = `${previousRef.profileId}:${previousRef.model}`;
      const prevChoice = byKey.get(prevKey);
      if (prevChoice && !seen.has(prevKey)) {
        seen.add(prevKey);
        results.push({ ...prevChoice, label: "Previous" });
      }
    }

    for (const recent of battenStore.state.recentModels) {
      if (results.length >= 3) {
        break;
      }
      const key = `${recent.profileId}:${recent.model}`;
      if (seen.has(key)) {
        continue;
      }
      const choice = byKey.get(key);
      if (!choice) {
        continue;
      }
      seen.add(key);
      results.push({ ...choice, label: choice.providerName });
    }

    return results;
  });

  return (
    <div class="p-2 flex flex-col gap-2 flex-1 min-h-0 overflow-hidden">
      <div class="flex items-center justify-between px-1">
        <button
          type="button"
          onClick={() => props.onBack()}
          class="flex items-center gap-1 text-[12px] font-medium text-muted hover:text-fg transition-colors"
        >
          <ChevronLeftIcon class="w-3.5 h-3.5 shrink-0" />
          <span>{pickerHeaderLabel()}</span>
        </button>
        <button
          type="button"
          onClick={() => {
            battenStore.setState("modelPopoverOpen", false);
            battenStore.openSettings("providers");
          }}
          class="text-[11px] font-medium text-fg/80 hover:text-fg hover:bg-surface-2 rounded-control px-1.5 py-0.5 transition-colors"
        >
          Manage
        </button>
      </div>

      <Show
        when={props.modelChoices.length > 0}
        fallback={
          <div class="px-2.5 py-2 rounded-control bg-surface-2/60 flex items-center justify-between gap-2 text-[12px]">
            <span class="text-muted">No ready AI providers</span>
            <button
              type="button"
              onClick={() => {
                battenStore.setState("modelPopoverOpen", false);
                battenStore.openSettings("providers");
              }}
              class="text-fg font-medium hover:opacity-80 transition-opacity shrink-0"
            >
              Connect
            </button>
          </div>
        }
      >
        <div class="flex items-center gap-1.5">
          <div class="flex-1 min-w-0 h-8 rounded-control border border-line bg-surface px-2.5 flex items-center gap-1.5 focus-within:border-fg">
            <SearchIcon class="w-3.5 h-3.5 text-muted shrink-0" />
            <input
              ref={modelSearchRef}
              type="text"
              aria-label="Search models"
              value={modelQuery()}
              onInput={(event) => setModelQuery(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && modelQuery().length > 0) {
                  event.stopPropagation();
                  setModelQuery("");
                }
              }}
              placeholder="Search models..."
              class="flex-1 min-w-0 bg-transparent text-[12px] text-fg placeholder:text-subtle focus:outline-none focus-visible:outline-none"
            />
            <Show when={modelQuery().length > 0}>
              <button
                type="button"
                aria-label="Clear model search"
                onClick={() => {
                  setModelQuery("");
                  modelSearchRef?.focus();
                }}
                class="w-4 h-4 rounded-control text-muted hover:text-fg flex items-center justify-center shrink-0"
              >
                <CloseIcon class="w-3 h-3" />
              </button>
            </Show>
          </div>
          <button
            type="button"
            aria-label="Filter models"
            aria-expanded={filtersOpen()}
            title="Filter models"
            onClick={() => setFiltersOpen(!filtersOpen())}
            class={`h-8 rounded-control flex items-center justify-center shrink-0 transition-colors ${
              activeFilterCount() > 0 ? "px-2 gap-1" : "w-8"
            } ${
              activeFilterCount() > 0
                ? "bg-action text-action-fg"
                : "text-muted hover:text-fg hover:bg-surface-2"
            }`}
          >
            <SlidersIcon class="w-3.5 h-3.5" />
            <Show when={activeFilterCount() > 0}>
              <span class="font-mono text-[11px] font-medium leading-none tabular-nums">
                {activeFilterCount()}
              </span>
            </Show>
          </button>
        </div>

        <Show when={filtersOpen()}>
          <ModelEffortFilterDrawer
            providerFilterOptions={props.providerFilterOptions}
            selectedProviderFilter={selectedProviderFilter()}
            onSelectProviderFilter={setSelectedProviderFilter}
            filterReasoning={filterReasoning()}
            onToggleReasoning={() => setFilterReasoning(!filterReasoning())}
            filterImages={filterImages()}
            onToggleImages={() => setFilterImages(!filterImages())}
            filterLocal={filterLocal()}
            onToggleLocal={() => setFilterLocal(!filterLocal())}
            hasActiveModelFilter={hasActiveModelFilter()}
            onResetFilters={resetModelFilters}
            providerTabsFadeLeft={providerTabsFadeLeft()}
            providerTabsFadeRight={providerTabsFadeRight()}
            setProviderTabsFadeLeft={setProviderTabsFadeLeft}
            setProviderTabsFadeRight={setProviderTabsFadeRight}
          />
        </Show>

        <Show
          when={filteredModelGroups().length > 0}
          fallback={
            <div class="px-2.5 py-3 rounded-control bg-surface-2/60 flex items-center justify-between gap-2 text-[12px]">
              <span class="text-muted">No models match your filters</span>
              <button
                type="button"
                onClick={resetModelFilters}
                class="text-fg font-medium hover:opacity-80 transition-opacity shrink-0"
              >
                Reset filters
              </button>
            </div>
          }
        >
          <div ref={modelListRef} class="flex-1 min-h-0 overflow-y-auto flex flex-col gap-2 pt-0.5">
            <ModelEffortRoleTopRows
              pickTarget={effectivePickTarget()}
              showSmartOption={showSmartOption()}
              showCrossCheckOption={showCrossCheckOption()}
              activeFlyoutMode={props.activeFlyoutMode}
              autoCandidateLabel={props.autoCandidateLabel}
              onSelectSmartMode={props.onSelectSmartMode}
              onToggleCrossCheck={props.onToggleCrossCheck}
              onSelectAutoForRole={props.onSelectAutoForRole}
              onHoverFlyout={props.onHoverFlyout}
              onLeaveFlyout={props.onLeaveFlyout}
            />
            <Show when={effectivePickTarget() === "session" && quickSwitchModels().length > 0}>
              <div data-model-recent-group="true" class="flex flex-col gap-0.5 pb-1">
                <div class="px-2 py-1 flex items-center gap-2">
                  <ClockIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                  <span class="text-[11.5px] font-medium text-muted">Recent</span>
                </div>
                <For each={quickSwitchModels()}>
                  {(choice) => (
                    <button
                      type="button"
                      data-recent-model={`${choice.profileId}:${choice.model}`}
                      onClick={() => props.onSelectModel(choice)}
                      class="w-full pl-[30px] pr-2.5 py-1.5 rounded-control flex items-center justify-between gap-2 text-left text-fg hover:bg-surface-2 transition-colors"
                    >
                      <span class="text-[12.5px] truncate min-w-0">{choice.modelName}</span>
                      <span class="inline-flex items-center gap-1 text-[11px] text-muted shrink-0">
                        <ProviderLogo
                          profile={choice.profile}
                          class="w-3 h-3 text-muted shrink-0"
                        />
                        <span>{choice.label}</span>
                      </span>
                    </button>
                  )}
                </For>
              </div>
            </Show>
            <For each={filteredModelGroups()}>
              {(group) => (
                <div data-provider-group={group.profileId} class="flex flex-col gap-0.5">
                  <div class="px-2 py-1 flex items-center justify-between gap-2">
                    <span class="flex items-center gap-2 min-w-0">
                      <ProviderLogo
                        profile={group.profile}
                        class="w-3.5 h-3.5 text-muted shrink-0"
                      />
                      <span class="text-[11.5px] font-medium text-muted truncate">
                        {group.providerName}
                      </span>
                    </span>
                    <div class="flex items-center gap-1.5 shrink-0">
                      <Show
                        when={(() => {
                          const summary = resolveProviderQuotaSummary(
                            battenStore.state.usageReport,
                            group.profileId,
                          );
                          return summary?.status === "available" && summary.lowestPercent !== null
                            ? summary
                            : null;
                        })()}
                        fallback={
                          <Show
                            when={
                              !battenStore.state.usageReport &&
                              battenStore.state.usageLoading &&
                              (group.profile.driver === "acp" ||
                                group.profile.driver === "codex-rpc" ||
                                group.profile.id.toLowerCase().includes("openmath"))
                            }
                          >
                            <span
                              aria-hidden="true"
                              data-quota-skeleton="true"
                              class="h-3.5 w-9 rounded-pill bg-surface-2 animate-pulse shrink-0"
                            />
                          </Show>
                        }
                      >
                        {(summary) => (
                          <button
                            type="button"
                            aria-label={`View ${group.providerName} usage`}
                            title={`${summary().lowestPercent}% left (${group.providerName})`}
                            onClick={(event) => {
                              event.stopPropagation();
                              props.onOpenUsage(group.profileId);
                            }}
                            class={`rounded-pill px-1.5 py-0.5 hover:bg-surface-2 inline-flex items-center gap-1 font-mono text-[10.5px] tabular-nums transition-colors ${
                              summary().tone === "bad"
                                ? "text-bad font-medium"
                                : summary().tone === "warn"
                                  ? "text-warn font-medium"
                                  : "text-muted"
                            }`}
                          >
                            <QuotaRing
                              percent={summary().lowestPercent!}
                              tone={summary().tone}
                              size={12}
                            />
                            <span>{summary().lowestPercent}%</span>
                          </button>
                        )}
                      </Show>
                    </div>
                  </div>
                  <For each={group.models}>
                    {(choice) => {
                      const isSelected = () =>
                        battenStore.state.selectedProfileId === choice.profileId &&
                        battenStore.state.selectedModel === choice.model;
                      return (
                        <button
                          type="button"
                          data-selected-model={isSelected() ? "true" : undefined}
                          onClick={() => props.onSelectModel(choice)}
                          class={`w-full pl-[30px] pr-2.5 py-1.5 rounded-control flex items-center justify-between gap-2 text-left transition-colors ${
                            isSelected()
                              ? "bg-surface-hover text-fg"
                              : "text-fg hover:bg-surface-2"
                          }`}
                        >
                          <span
                            class={`text-[12.5px] truncate min-w-0 ${
                              isSelected() ? "font-medium" : ""
                            }`}
                          >
                            {choice.modelName}
                          </span>
                          <span class="w-3.5 h-3.5 flex items-center justify-center shrink-0">
                            <Show when={isSelected()}>
                              <CheckIcon class="w-3.5 h-3.5 text-fg shrink-0" />
                            </Show>
                          </span>
                        </button>
                      );
                    }}
                  </For>
                </div>
              )}
            </For>
          </div>
          <div class="pt-1 mt-0.5">
            <button
              type="button"
              onClick={() => props.onOpenUsage("all")}
              class="w-full px-2.5 py-1.5 rounded-control hover:bg-surface-2 flex items-center justify-between gap-2 text-[12px] font-medium text-muted hover:text-fg transition-colors"
            >
              <span class="flex items-center gap-2">
                <GaugeIcon class="w-3.5 h-3.5 shrink-0" />
                <span>View Usage</span>
              </span>
              <ChevronRightIcon class="w-3.5 h-3.5 shrink-0" />
            </button>
          </div>
        </Show>
      </Show>
    </div>
  );
}
