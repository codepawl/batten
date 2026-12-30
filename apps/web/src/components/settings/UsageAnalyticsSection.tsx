import { formatModelDisplayName } from "@batten/protocol";
import { createMemo, For, lazy, Show, Suspense } from "solid-js";
import type { UsageReport } from "../../lib/types";
import { battenStore } from "../../state/store";
import { SelectControl } from "../SelectControl";

const MultiSeriesLinePlot = lazy(() =>
  import("../UsageChart").then((m) => ({ default: m.MultiSeriesLinePlot })),
);
const StackedBreakdownPlot = lazy(() =>
  import("../UsageChart").then((m) => ({ default: m.StackedBreakdownPlot })),
);
import {
  formatCompactTokens,
  formatUsdEstimate,
  SettingsSection,
  USAGE_WINDOW_CHOICES,
} from "./SettingsPrimitives";

export function UsageAnalyticsSection(props: {
  report: UsageReport;
  analyticsBreakdown: "provider" | "model";
  onAnalyticsBreakdownChange: (value: "provider" | "model") => void;
  messagesBreakdown: "model" | "provider";
  onMessagesBreakdownChange: (value: "model" | "provider") => void;
  providerNameById: Map<string, string>;
}) {
  const turnsSeriesMeta = createMemo(() => {
    const mode = props.messagesBreakdown;
    const totals = new Map<string, number>();
    for (const bucket of props.report.series ?? []) {
      const source = mode === "provider" ? bucket.byProvider : bucket.byModel;
      if (!source) {
        continue;
      }
      for (const [key, entry] of Object.entries(source)) {
        totals.set(key, (totals.get(key) ?? 0) + entry.turns);
      }
    }
    const sorted = Array.from(totals.entries())
      .sort((left, right) => right[1] - left[1])
      .slice(0, 4);
    return sorted.map(([key]) => ({
      key,
      label:
        mode === "provider"
          ? (props.providerNameById.get(key) ?? key)
          : formatModelDisplayName(key),
    }));
  });

  const turnsLineBuckets = createMemo(() => {
    const mode = props.messagesBreakdown;
    const keys = turnsSeriesMeta().map((entry) => entry.key);
    return (props.report.series ?? []).map((bucket) => {
      const source = mode === "provider" ? bucket.byProvider : bucket.byModel;
      const values: Record<string, number> = {};
      for (const key of keys) {
        values[key] = source?.[key]?.turns ?? 0;
      }
      return {
        bucketStartIso: bucket.bucketStartIso,
        total: bucket.turns,
        values,
      };
    });
  });

  const toolSeriesMeta = createMemo(() =>
    (props.report.toolActivity?.topTools ?? []).map((entry) => ({
      key: entry.name,
      label: entry.name,
    })),
  );

  const toolLineBuckets = createMemo(() =>
    (props.report.toolActivity?.series ?? []).map((bucket) => ({
      bucketStartIso: bucket.bucketStartIso,
      total: bucket.total,
      values: bucket.byTool,
    })),
  );

  const topThreads = createMemo(() => props.report.topThreads ?? []);

  return (
    <>
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <div class="rounded-card border border-line bg-surface px-3.5 py-2.5 flex flex-col gap-0.5 min-w-0">
          <span class="text-[11.5px] text-muted">Est. spend</span>
          <span class="text-[16px] font-semibold font-mono tabular-nums text-fg">
            {formatUsdEstimate(props.report.totals.estimatedCostUsd)}
          </span>
          <span class="text-[11px] text-subtle truncate tabular-nums">
            {(props.report.totals.unpricedTurns ?? 0) > 0
              ? `${props.report.totals.pricedTurns ?? 0}/${props.report.totals.turns} priced`
              : `${props.report.totals.turns} turns`}
          </span>
        </div>
        <div class="rounded-card border border-line bg-surface px-3.5 py-2.5 flex flex-col gap-0.5 min-w-0">
          <span class="text-[11.5px] text-muted">Cache savings</span>
          <span class="text-[16px] font-semibold font-mono tabular-nums text-ok">
            {formatUsdEstimate(props.report.totals.cacheSavingsUsd)}
          </span>
          <span class="text-[11px] text-subtle truncate tabular-nums">
            {formatCompactTokens(props.report.totals.cachedTokens)} cached
          </span>
        </div>
        <div class="rounded-card border border-line bg-surface px-3.5 py-2.5 flex flex-col gap-0.5 min-w-0">
          <span class="text-[11.5px] text-muted">Auto-handled</span>
          <span class="text-[16px] font-semibold font-mono tabular-nums text-fg">
            {(props.report.approvalTelemetry?.totalDecisions ?? 0) > 0
              ? `${props.report.approvalTelemetry!.autoHandledPercent}%`
              : "n/a"}
          </span>
          <span class="text-[11px] text-subtle truncate tabular-nums">
            {props.report.approvalTelemetry?.totalDecisions ?? 0} checks
          </span>
        </div>
        <div class="rounded-card border border-line bg-surface px-3.5 py-2.5 flex flex-col gap-0.5 min-w-0">
          <span class="text-[11.5px] text-muted">Judge spend</span>
          <span class="text-[16px] font-semibold font-mono tabular-nums text-fg">
            {formatUsdEstimate(props.report.approvalTelemetry?.judge.estimatedCostUsd)}
          </span>
          <span class="text-[11px] text-subtle truncate tabular-nums">
            {props.report.approvalTelemetry?.judge.calls ?? 0} calls
            {(props.report.approvalTelemetry?.judge.cacheHits ?? 0) > 0
              ? `, ${props.report.approvalTelemetry!.judge.cacheHits} cached`
              : ""}
          </span>
        </div>
      </div>

      <SettingsSection
        title="Usage history"
        subtitle="Compare token and turn share across providers or models."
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
            <SelectControl
              ariaLabel="Usage history breakdown"
              value={props.analyticsBreakdown}
              onChange={(value) =>
                props.onAnalyticsBreakdownChange(value === "model" ? "model" : "provider")
              }
              options={[
                { value: "provider", label: "By provider" },
                { value: "model", label: "By model" },
              ]}
            />
          </div>
        }
      >
        <Suspense fallback={null}>
          <StackedBreakdownPlot
            series={props.report.series ?? []}
            window={battenStore.state.usageWindow}
            dimension={props.analyticsBreakdown}
            providerLabels={props.providerNameById}
            formatModelLabel={formatModelDisplayName}
          />
        </Suspense>
      </SettingsSection>

      <SettingsSection
        title="Tool activity"
        subtitle="Which tools were called most often over this window."
      >
        <Suspense fallback={null}>
          <MultiSeriesLinePlot
            heroLabel="Tools called"
            heroTotal={props.report.toolActivity?.totalCalls ?? 0}
            unitSingular="call"
            unitPlural="calls"
            window={battenStore.state.usageWindow}
            buckets={toolLineBuckets()}
            seriesMeta={toolSeriesMeta()}
            emptyMessage="No tool calls recorded in this window yet."
          />
        </Suspense>
      </SettingsSection>

      <SettingsSection
        title="Messages & turns"
        subtitle="Track completed assistant turns over time."
        action={
          <div class="flex items-center gap-0.5 p-0.5 rounded-pill bg-surface-2/75 shrink-0">
            {(
              [
                { value: "model", label: "By model" },
                { value: "provider", label: "By provider" },
              ] as const
            ).map((option) => {
              const isSelected = () => props.messagesBreakdown === option.value;
              return (
                <button
                  type="button"
                  aria-pressed={isSelected()}
                  onClick={() => props.onMessagesBreakdownChange(option.value)}
                  class={`h-7 px-3 rounded-pill text-[12px] font-medium whitespace-nowrap transition-colors ${
                    isSelected()
                      ? "bg-surface text-fg shadow-viewport"
                      : "text-muted hover:text-fg"
                  }`}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        }
      >
        <Suspense fallback={null}>
          <MultiSeriesLinePlot
            heroLabel="Turns completed"
            heroTotal={props.report.totals.turns}
            unitSingular="turn"
            unitPlural="turns"
            window={battenStore.state.usageWindow}
            buckets={turnsLineBuckets()}
            seriesMeta={turnsSeriesMeta()}
            emptyMessage="No turns recorded in this window yet."
          />
        </Suspense>
      </SettingsSection>

      <SettingsSection
        title="Top threads"
        subtitle="Compare each conversation's share of total usage."
      >
        <Show
          when={topThreads().length > 0}
          fallback={
            <div class="rounded-card border border-dashed border-line p-4 text-[13px] text-subtle">
              No thread activity recorded in this window yet.
            </div>
          }
        >
          <div class="rounded-card border border-line bg-surface overflow-hidden">
            <div class="grid grid-cols-[minmax(0,1fr)_72px_72px_76px_52px] gap-3 px-4 py-2 bg-surface-2/55 text-[11.5px] font-medium text-muted">
              <span>Thread</span>
              <span class="text-right">% of total</span>
              <span class="text-right">Tokens</span>
              <span class="text-right">Est. cost</span>
              <span class="text-right">Turns</span>
            </div>
            <For each={topThreads()}>
              {(thread) => (
                <button
                  type="button"
                  onClick={() => void battenStore.openThread(thread.threadId)}
                  class="w-full grid grid-cols-[minmax(0,1fr)_72px_72px_76px_52px] gap-3 px-4 py-2.5 text-left text-[12.5px] hover:bg-surface-2/60 transition-colors items-center"
                >
                  <span class="font-medium text-fg truncate">{thread.title}</span>
                  <span class="text-right font-mono tabular-nums text-muted">
                    {thread.sharePercent.toFixed(1).replace(/\.0$/, "")}%
                  </span>
                  <span class="text-right font-mono tabular-nums text-fg">
                    {formatCompactTokens(thread.totalTokens)}
                  </span>
                  <span class="text-right font-mono tabular-nums text-muted">
                    {formatUsdEstimate(thread.estimatedCostUsd)}
                  </span>
                  <span class="text-right font-mono tabular-nums text-muted">
                    {thread.turns}
                  </span>
                </button>
              )}
            </For>
          </div>
        </Show>
      </SettingsSection>
    </>
  );
}
