import { formatModelDisplayName, formatProviderDisplayName } from "@batten/protocol";
import { createMemo, createSignal, For, lazy, Show, Suspense } from "solid-js";
import type { RuntimeProfile } from "../../lib/types";
import { battenStore } from "../../state/store";
import { RetryIcon } from "../Icons";
import { ProviderLogo } from "../ProviderLogo";
import { SelectControl } from "../SelectControl";

const ActivityPlot = lazy(() =>
  import("../UsageChart").then((m) => ({ default: m.ActivityPlot })),
);
import {
  asProfileDriver,
  formatCompactTokens,
  formatRelativeTime,
  SettingsSection,
  USAGE_WINDOW_CHOICES,
} from "./SettingsPrimitives";
import { UsageAnalyticsSection } from "./UsageAnalyticsSection";
import { UsageQuotasSection } from "./UsageQuotasSection";

export function UsageTab(props: {
  onConfigureProvider: (profileId: string) => void;
}) {
  const [usageProviderFilter, setUsageProviderFilter] = createSignal<string>("all");
  const [usageSubTab, setUsageSubTab] = createSignal<"overview" | "analytics">("overview");
  const [analyticsBreakdown, setAnalyticsBreakdown] = createSignal<"provider" | "model">("provider");
  const [messagesBreakdown, setMessagesBreakdown] = createSignal<"model" | "provider">("model");

  const statuses = createMemo(() => battenStore.state.providers?.statuses ?? []);

  const providerNameById = createMemo(() => {
    const names = new Map<string, string>();
    for (const entry of statuses()) {
      names.set(entry.profile.id, formatProviderDisplayName(entry.profile));
    }
    for (const entry of battenStore.state.usageReport?.providers ?? []) {
      names.set(entry.profileId, entry.displayName);
    }
    return names;
  });

  const providerDriverById = createMemo(() => {
    const drivers = new Map<string, RuntimeProfile["driver"]>();
    for (const entry of statuses()) {
      drivers.set(entry.profile.id, entry.profile.driver);
    }
    for (const entry of battenStore.state.usageReport?.providers ?? []) {
      if (
        entry.driver === "acp" ||
        entry.driver === "codex-rpc" ||
        entry.driver === "stream-cli" ||
        entry.driver === "native-llm"
      ) {
        drivers.set(entry.profileId, entry.driver);
      }
    }
    return drivers;
  });

  const filteredUsageRecent = createMemo(() => {
    const report = battenStore.state.usageReport;
    if (!report) {
      return [];
    }
    const filterId = usageProviderFilter();
    if (filterId === "all") {
      return report.recent;
    }
    return report.recent.filter((entry) => entry.profileId === filterId);
  });

  return (
    <>
      <div class="flex items-start justify-between gap-4">
        <div class="flex flex-col gap-1 min-w-0">
          <h1 class="text-[22px] font-medium tracking-tight text-fg">Usage</h1>
          <p class="text-[13px] text-muted">
            Plan quotas across connected providers and recent local activity.
          </p>
        </div>
        <button
          type="button"
          aria-label="Refresh usage"
          title="Refresh plan limits"
          onClick={() => void battenStore.refreshUsage(battenStore.state.usageWindow, true)}
          class="w-7 h-7 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors shrink-0"
        >
          <RetryIcon class={`w-3.5 h-3.5 ${battenStore.state.usageLoading ? "animate-spin" : ""}`} />
        </button>
      </div>

      <div class="flex items-center gap-1 p-0.5 rounded-pill bg-surface-2/70 w-fit -mt-2">
        {(
          [
            { value: "overview", label: "Overview" },
            { value: "analytics", label: "Analytics" },
          ] as const
        ).map((tabOption) => {
          const isSelected = () => usageSubTab() === tabOption.value;
          return (
            <button
              type="button"
              aria-pressed={isSelected()}
              onClick={() => setUsageSubTab(tabOption.value)}
              class={`h-7 px-3.5 rounded-pill text-[12.5px] font-medium transition-colors whitespace-nowrap ${
                isSelected()
                  ? "bg-surface text-fg shadow-viewport"
                  : "text-muted hover:text-fg"
              }`}
            >
              {tabOption.label}
            </button>
          );
        })}
      </div>

      <Show
        when={battenStore.state.usageReport}
        fallback={
          <div class="rounded-card border border-line p-5 flex flex-col gap-4" aria-busy="true" aria-label="Checking plan quotas">
            <span class="text-[13px] batten-shimmer-text self-start">Checking plan quotas</span>
            <div class="flex flex-col gap-3 max-w-[460px]">
              <For each={["82%", "64%"]}>
                {(trackWidth) => (
                  <div class="flex flex-col gap-1.5">
                    <div class="flex items-center justify-between gap-4">
                      <div class="h-2.5 w-28 rounded-[4px] batten-skeleton-bar" />
                      <div class="h-2.5 w-14 rounded-[4px] batten-skeleton-bar" />
                    </div>
                    <div class="h-2 rounded-pill batten-skeleton-bar" style={{ width: trackWidth }} />
                  </div>
                )}
              </For>
            </div>
          </div>
        }
      >
        {(report) => (
          <div class="flex flex-col gap-8">
            <Show when={usageSubTab() === "overview"}>
              <UsageQuotasSection
                quotas={report().quotas ?? []}
                onConfigureProvider={props.onConfigureProvider}
              />

              <SettingsSection
                title="Recent activity"
                subtitle={
                  report().totals.turns > 0
                    ? `${formatCompactTokens(report().totals.totalTokens)} tokens across ${report().totals.turns} ${report().totals.turns === 1 ? "turn" : "turns"} in ${report().totals.threadsCount} ${report().totals.threadsCount === 1 ? "thread" : "threads"}.`
                    : "Completed local turns appear here."
                }
                action={
                  <div class="flex flex-wrap sm:flex-nowrap items-center justify-end gap-2 shrink-0">
                    <div class="flex items-center gap-0.5 shrink-0 flex-nowrap">
                      <For each={USAGE_WINDOW_CHOICES}>
                        {(choice) => {
                          const isActive = () => battenStore.state.usageWindow === choice.value;
                          return (
                            <button
                              type="button"
                              onClick={() => void battenStore.refreshUsage(choice.value)}
                              class={`h-7 px-2.5 rounded-pill text-[12px] font-medium whitespace-nowrap transition-colors ${
                                isActive()
                                  ? "bg-action text-action-fg"
                                  : "text-muted hover:text-fg hover:bg-surface-2"
                              }`}
                            >
                              {choice.label}
                            </button>
                          );
                        }}
                      </For>
                    </div>
                    <Show when={report().recent.length > 0}>
                      <SelectControl
                        ariaLabel="Filter recent usage by provider"
                        value={usageProviderFilter()}
                        onChange={(value) => setUsageProviderFilter(value)}
                        options={[
                          { value: "all", label: "All providers" },
                          ...report()
                            .providers.filter((entry) => entry.turns > 0)
                            .map((entry) => ({
                              value: entry.profileId,
                              label: entry.displayName,
                            })),
                        ]}
                      />
                    </Show>
                  </div>
                }
              >
                <Show when={(report().series ?? []).length > 0}>
                  <Suspense fallback={null}>
                    <ActivityPlot
                      series={report().series!}
                      window={battenStore.state.usageWindow}
                    />
                  </Suspense>
                </Show>
                <Show
                  when={filteredUsageRecent().length > 0}
                  fallback={
                    <div class="rounded-card border border-dashed border-line p-4 text-[13px] text-subtle">
                      No turns recorded in this window yet.
                    </div>
                  }
                >
                  <For each={filteredUsageRecent()}>
                    {(entry) => (
                      <button
                        type="button"
                        onClick={() => void battenStore.openThread(entry.threadId)}
                        class="py-2.5 px-3 -mx-3 rounded-card hover:bg-surface-2/60 flex items-center justify-between gap-4 text-left transition-colors"
                      >
                        <div class="flex items-center gap-2.5 min-w-0 flex-1">
                          <ProviderLogo
                            profile={{
                              id: entry.profileId,
                              label: providerNameById().get(entry.profileId) ?? entry.profileId,
                              driver: asProfileDriver(providerDriverById().get(entry.profileId)),
                            }}
                            class="w-4 h-4 text-fg shrink-0"
                          />
                          <div class="flex flex-col gap-0.5 min-w-0">
                            <span class="text-[13px] font-medium text-fg truncate">
                              {entry.threadTitle}
                            </span>
                            <span class="text-[12px] text-muted truncate">
                              {providerNameById().get(entry.profileId) ?? entry.profileId}, {formatModelDisplayName(entry.model)}, {formatRelativeTime(entry.createdAt)}
                            </span>
                          </div>
                        </div>
                        <div class="flex flex-col items-end gap-0.5 shrink-0 font-mono">
                          <span class="text-[12.5px] font-medium text-fg">
                            {formatCompactTokens(entry.totalTokens)}
                          </span>
                          <span class="text-[11px] text-subtle">
                            {formatCompactTokens(entry.inputTokens)} in / {formatCompactTokens(entry.outputTokens)} out
                          </span>
                        </div>
                      </button>
                    )}
                  </For>
                </Show>
              </SettingsSection>
            </Show>

            <Show when={usageSubTab() === "analytics"}>
              <UsageAnalyticsSection
                report={report()}
                analyticsBreakdown={analyticsBreakdown()}
                onAnalyticsBreakdownChange={setAnalyticsBreakdown}
                messagesBreakdown={messagesBreakdown()}
                onMessagesBreakdownChange={setMessagesBreakdown}
                providerNameById={providerNameById()}
              />
            </Show>
          </div>
        )}
      </Show>
    </>
  );
}
