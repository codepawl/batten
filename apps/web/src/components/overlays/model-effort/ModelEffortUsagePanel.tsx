import { formatModelDisplayName } from "@batten/protocol";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import type { resolveProviderQuotaSummary } from "../../../lib/quota-indicator";
import { battenStore } from "../../../state/store";
import { ChevronLeftIcon, RetryIcon } from "../../Icons";
import { ProviderLogo, resolveBrandFromId } from "../../ProviderLogo";
import {
  formatAverageDuration,
  formatCompactCount,
  formatShortProviderLabel,
  syncScrollStripFade,
} from "../shared";
import { QuotaRing } from "./QuotaRing";

export type ProviderQuotaSummary = NonNullable<ReturnType<typeof resolveProviderQuotaSummary>>;

export function ModelEffortUsagePanel(props: {
  usageSummaries: ProviderQuotaSummary[];
  usageFocusProfileId: string;
  onChangeFocusProfileId: (profileId: string) => void;
  onBack: () => void;
}) {
  let usageTabsContainer: HTMLDivElement | undefined;
  const [usageTabsFadeLeft, setUsageTabsFadeLeft] = createSignal(false);
  const [usageTabsFadeRight, setUsageTabsFadeRight] = createSignal(false);

  const syncUsageTabsFade = () => {
    syncScrollStripFade(usageTabsContainer, setUsageTabsFadeLeft, setUsageTabsFadeRight);
  };

  createEffect(() => {
    void props.usageSummaries.length;
    queueMicrotask(syncUsageTabsFade);
  });

  const visibleUsageSummaries = createMemo(() => {
    const focus = props.usageFocusProfileId;
    const all = props.usageSummaries;
    if (focus === "all") {
      return all.filter((entry) => entry.status === "available" || entry.turns > 0);
    }
    return all.filter((entry) => entry.profileId === focus);
  });

  return (
    <div class="p-3 flex flex-col gap-3 flex-1 min-h-0 overflow-hidden">
      <div class="flex items-center justify-between gap-2 px-1">
        <button
          type="button"
          onClick={() => props.onBack()}
          class="flex items-center gap-1 text-[12px] font-medium text-muted hover:text-fg transition-colors"
        >
          <ChevronLeftIcon class="w-3.5 h-3.5 shrink-0" />
          <span>Usage</span>
        </button>
        <div class="flex items-center gap-1">
          <button
            type="button"
            aria-label="Refresh usage"
            title="Refresh usage"
            onClick={() => void battenStore.refreshUsage(battenStore.state.usageWindow, true)}
            class="w-6 h-6 rounded-pill text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
          >
            <RetryIcon
              class={`w-3.5 h-3.5 ${battenStore.state.usageLoading ? "animate-spin" : ""}`}
            />
          </button>
          <button
            type="button"
            onClick={() => {
              battenStore.setState("modelPopoverOpen", false);
              battenStore.openSettings("usage");
            }}
            class="text-[11px] font-medium text-fg/80 hover:text-fg hover:bg-surface-2 rounded-control px-1.5 py-0.5 transition-colors whitespace-nowrap"
          >
            Details
          </button>
        </div>
      </div>

      <Show when={props.usageSummaries.length > 1}>
        <div
          ref={(node) => {
            usageTabsContainer = node;
            queueMicrotask(syncUsageTabsFade);
          }}
          onScroll={syncUsageTabsFade}
          data-fade-left={usageTabsFadeLeft() ? "true" : "false"}
          data-fade-right={usageTabsFadeRight() ? "true" : "false"}
          class="batten-scroll-strip flex flex-nowrap overflow-x-auto items-center gap-1 px-1 pb-0.5 shrink-0"
        >
          <button
            type="button"
            aria-pressed={props.usageFocusProfileId === "all"}
            onClick={(event) => {
              props.onChangeFocusProfileId("all");
              event.currentTarget.scrollIntoView({
                behavior: "smooth",
                inline: "nearest",
                block: "nearest",
              });
            }}
            class={`h-6 px-2.5 rounded-pill text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
              props.usageFocusProfileId === "all"
                ? "bg-action text-action-fg"
                : "bg-surface-2 hover:bg-surface-hover text-muted hover:text-fg"
            }`}
          >
            All
          </button>
          <For each={props.usageSummaries}>
            {(summary) => {
              const isFocused = () => props.usageFocusProfileId === summary.profileId;
              return (
                <button
                  type="button"
                  aria-pressed={isFocused()}
                  onClick={(event) => {
                    props.onChangeFocusProfileId(summary.profileId);
                    event.currentTarget.scrollIntoView({
                      behavior: "smooth",
                      inline: "nearest",
                      block: "nearest",
                    });
                  }}
                  class={`h-6 px-2 rounded-pill text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                    isFocused()
                      ? "bg-action text-action-fg"
                      : "bg-surface-2 hover:bg-surface-hover text-muted hover:text-fg"
                  }`}
                >
                  {formatShortProviderLabel(summary.displayName)}
                </button>
              );
            }}
          </For>
        </div>
      </Show>

      <div class="flex-1 min-h-0 overflow-y-auto flex flex-col gap-4 px-0.5 pb-0.5">
        <Show
          when={visibleUsageSummaries().length > 0}
          fallback={
            <Show
              when={battenStore.state.usageLoading || !battenStore.state.usageReport}
              fallback={
                <div class="rounded-control bg-surface-2/60 p-3 flex flex-col gap-2 text-[12px]">
                  <span class="text-muted">No usage recorded yet.</span>
                  <button
                    type="button"
                    onClick={() => {
                      battenStore.setState("modelPopoverOpen", false);
                      battenStore.openSettings("usage");
                    }}
                    class="self-start text-fg font-medium hover:opacity-80 transition-opacity"
                  >
                    Open Usage in Settings
                  </button>
                </div>
              }
            >
              <div
                data-usage-loading="true"
                aria-busy="true"
                class="rounded-control bg-surface-2/50 p-3 flex flex-col gap-3"
              >
                <span class="batten-shimmer-text text-[12px] font-medium">Loading usage</span>
                <div class="flex flex-col gap-2.5">
                  <div class="flex items-center justify-between gap-3">
                    <div class="flex flex-col gap-1.5 flex-1 min-w-0">
                      <div class="h-3 w-24 rounded-pill bg-surface-hover animate-pulse" />
                      <div class="h-2.5 w-16 rounded-pill bg-surface-hover/80 animate-pulse" />
                    </div>
                    <div class="flex items-center gap-2 shrink-0">
                      <div class="h-3 w-12 rounded-pill bg-surface-hover animate-pulse" />
                      <div class="w-[18px] h-[18px] rounded-pill bg-surface-hover animate-pulse" />
                    </div>
                  </div>
                  <div class="flex items-center justify-between gap-3">
                    <div class="flex flex-col gap-1.5 flex-1 min-w-0">
                      <div class="h-3 w-28 rounded-pill bg-surface-hover animate-pulse" />
                      <div class="h-2.5 w-20 rounded-pill bg-surface-hover/80 animate-pulse" />
                    </div>
                    <div class="flex items-center gap-2 shrink-0">
                      <div class="h-3 w-12 rounded-pill bg-surface-hover animate-pulse" />
                      <div class="w-[18px] h-[18px] rounded-pill bg-surface-hover animate-pulse" />
                    </div>
                  </div>
                </div>
              </div>
            </Show>
          }
        >
          <For each={visibleUsageSummaries()}>
            {(summary) => {
              const matchedProfile = () =>
                (battenStore.state.providers?.profiles ?? []).find(
                  (entry) => entry.id === summary.profileId,
                ) ?? null;
              return (
                <div class="flex flex-col gap-3">
                  <div class="flex items-center justify-between gap-2">
                    <span class="flex items-center gap-1.5 min-w-0">
                      <ProviderLogo
                        profile={matchedProfile() ?? undefined}
                        brand={matchedProfile() ? undefined : resolveBrandFromId(summary.profileId)}
                        class="w-3.5 h-3.5 text-fg shrink-0"
                      />
                      <span class="text-[12px] font-semibold text-fg truncate">
                        {summary.displayName}
                      </span>
                    </span>
                    <Show when={summary.planLabel}>
                      <span class="text-[10.5px] text-subtle truncate max-w-[120px]">
                        {summary.planLabel}
                      </span>
                    </Show>
                  </div>

                  <Show
                    when={summary.status === "available" && summary.groups.length > 0}
                    fallback={
                      <Show
                        when={summary.turns > 0}
                        fallback={
                          <div class="rounded-control bg-surface-2/60 px-3 py-2.5 flex flex-col gap-1.5 text-[11.5px]">
                            <span class="text-muted">
                              {summary.reason || "No usage recorded yet."}
                            </span>
                            <Show when={summary.reason?.includes("OPENMATHOS_PLATFORM_KEY")}>
                              <button
                                type="button"
                                onClick={() => {
                                  battenStore.setState("modelPopoverOpen", false);
                                  battenStore.openSettings("providers");
                                }}
                                class="self-start text-fg font-medium hover:opacity-80 transition-opacity"
                              >
                                Add platform key
                              </button>
                            </Show>
                            <Show when={!summary.reason?.includes("OPENMATHOS_PLATFORM_KEY")}>
                              <button
                                type="button"
                                onClick={() => {
                                  battenStore.setState("modelPopoverOpen", false);
                                  battenStore.openSettings("usage");
                                }}
                                class="self-start text-fg font-medium hover:opacity-80 transition-opacity"
                              >
                                Open Usage
                              </button>
                            </Show>
                          </div>
                        }
                      >
                        <div class="flex flex-col gap-2">
                          <div class="grid grid-cols-2 gap-1.5">
                            <div class="rounded-control bg-surface-2/60 px-2.5 py-1.5 flex flex-col gap-0.5 min-w-0">
                              <span class="text-[10.5px] text-subtle">Tokens</span>
                              <span class="font-mono text-[12px] font-medium text-fg tabular-nums truncate">
                                {formatCompactCount(summary.totalTokens)}
                              </span>
                              <span class="font-mono text-[11px] text-muted tabular-nums truncate">
                                {formatCompactCount(summary.inputTokens)} in, {formatCompactCount(summary.outputTokens)} out
                              </span>
                            </div>
                            <div class="rounded-control bg-surface-2/60 px-2.5 py-1.5 flex flex-col gap-0.5 min-w-0">
                              <span class="text-[10.5px] text-subtle">Turns</span>
                              <span class="font-mono text-[12px] font-medium text-fg tabular-nums">
                                {summary.turns}
                              </span>
                            </div>
                            <div class="rounded-control bg-surface-2/60 px-2.5 py-1.5 flex flex-col gap-0.5 min-w-0">
                              <span class="text-[10.5px] text-subtle">Share</span>
                              <span class="font-mono text-[12px] font-medium text-fg tabular-nums">
                                {summary.sharePercent > 0 && summary.sharePercent < 0.1
                                  ? "<0.1%"
                                  : `${summary.sharePercent.toFixed(1).replace(/\.0$/, "")}%`}
                              </span>
                            </div>
                            <div class="rounded-control bg-surface-2/60 px-2.5 py-1.5 flex flex-col gap-0.5 min-w-0">
                              <span class="text-[10.5px] text-subtle">Avg latency</span>
                              <span class="font-mono text-[12px] font-medium text-fg tabular-nums">
                                {summary.totalTokens > 0
                                  ? formatAverageDuration(summary.avgDurationMs)
                                  : "n/a"}
                              </span>
                            </div>
                          </div>
                          <Show when={summary.topModels.length > 0}>
                            <div class="flex flex-col gap-1.5 px-0.5">
                              <span class="text-[10.5px] font-medium text-subtle">Top models</span>
                              <For each={summary.topModels}>
                                {(modelEntry) => (
                                  <div class="flex items-center justify-between gap-2 text-[11.5px]">
                                    <span class="text-muted truncate min-w-0">
                                      {formatModelDisplayName(modelEntry.model)}
                                    </span>
                                    <span class="font-mono text-[11px] text-subtle tabular-nums shrink-0">
                                      {formatCompactCount(modelEntry.totalTokens)}
                                    </span>
                                  </div>
                                )}
                              </For>
                            </div>
                          </Show>
                          <Show when={summary.reason}>
                            <div class="flex items-baseline justify-between gap-2 px-0.5 pt-0.5 text-[11px] leading-snug">
                              <span class="text-subtle min-w-0">{summary.reason}</span>
                              <Show when={summary.reason?.includes("OPENMATHOS_PLATFORM_KEY")}>
                                <button
                                  type="button"
                                  onClick={() => {
                                    battenStore.setState("modelPopoverOpen", false);
                                    battenStore.openSettings("providers");
                                  }}
                                  class="text-fg font-medium hover:opacity-80 transition-opacity shrink-0 whitespace-nowrap"
                                >
                                  Add key
                                </button>
                              </Show>
                            </div>
                          </Show>
                        </div>
                      </Show>
                    }
                  >
                    <div class="flex flex-col gap-3.5">
                      <For each={summary.groups}>
                        {(group) => (
                          <div class="flex flex-col gap-2">
                            <Show when={group.groupLabel}>
                              <span class="text-[12px] font-medium text-fg">
                                {group.groupLabel}
                              </span>
                            </Show>
                            <div class="flex flex-col gap-2.5">
                              <For each={group.buckets}>
                                {(bucket) => (
                                  <div class="flex items-center justify-between gap-3">
                                    <div class="flex flex-col min-w-0 leading-snug gap-1">
                                      <span class="text-[12px] text-muted truncate">
                                        {bucket.label}
                                      </span>
                                      <Show when={bucket.resetText}>
                                        <span class="text-[11px] text-subtle">
                                          {bucket.resetText}
                                        </span>
                                      </Show>
                                    </div>
                                    <div class="flex items-center gap-2 shrink-0">
                                      <span
                                        class={`text-[12px] font-mono tabular-nums whitespace-nowrap ${
                                          bucket.tone === "bad"
                                            ? "text-bad font-medium"
                                            : bucket.tone === "warn"
                                              ? "text-warn font-medium"
                                              : "text-muted"
                                        }`}
                                      >
                                        {bucket.remainingPercent}% left
                                      </span>
                                      <QuotaRing
                                        percent={bucket.remainingPercent}
                                        tone={bucket.tone}
                                        size={18}
                                      />
                                    </div>
                                  </div>
                                )}
                              </For>
                            </div>
                          </div>
                        )}
                      </For>
                    </div>
                  </Show>
                </div>
              );
            }}
          </For>
        </Show>
      </div>
    </div>
  );
}
