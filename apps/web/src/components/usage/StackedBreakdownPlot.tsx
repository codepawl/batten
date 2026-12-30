import { createMemo, createSignal, For, Show } from "solid-js";
import type { UsageTimeBucket, UsageWindow } from "../../lib/types";
import { ChevronLeftIcon, ChevronRightIcon } from "../Icons";
import {
  CHART_SERIES_COLORS,
  chooseSparseTicks,
  formatPercentShare,
  formatShortDate,
  useMeasuredWidth,
} from "./usage-chart-helpers";

export function StackedBreakdownPlot(props: {
  series: UsageTimeBucket[];
  window: UsageWindow;
  dimension: "provider" | "model";
  providerLabels: Map<string, string>;
  formatModelLabel: (model: string) => string;
}) {
  const [selectedIndex, setSelectedIndex] = createSignal<number | null>(null);
  const [hoveredIndex, setHoveredIndex] = createSignal<number | null>(null);
  const [isolatedSeries, setIsolatedSeries] = createSignal<string | null>(null);
  const measured = useMeasuredWidth(640);

  const labelForKey = (key: string): string => {
    if (key === "Other") {
      return "Other";
    }
    if (props.dimension === "provider") {
      return props.providerLabels.get(key) ?? key;
    }
    return props.formatModelLabel(key);
  };

  const bucketBreakdownMap = (bucket: UsageTimeBucket): Record<string, number> => {
    const source = props.dimension === "provider" ? bucket.byProvider : bucket.byModel;
    const result: Record<string, number> = {};
    if (!source) {
      return result;
    }
    for (const [key, entry] of Object.entries(source)) {
      result[key] = entry.tokens > 0 ? entry.tokens : entry.turns;
    }
    return result;
  };

  const allSeriesKeys = createMemo(() => {
    const totals = new Map<string, number>();
    for (const bucket of props.series) {
      const map = bucketBreakdownMap(bucket);
      for (const [key, value] of Object.entries(map)) {
        totals.set(key, (totals.get(key) ?? 0) + value);
      }
    }
    const sorted = Array.from(totals.entries()).sort((left, right) => right[1] - left[1]);
    const primary = sorted.slice(0, 4).map(([key]) => key);
    const hasOther = sorted.length > 4;
    return hasOther ? [...primary, "Other"] : primary;
  });

  const colorByKey = createMemo(() => {
    const map = new Map<string, string>();
    allSeriesKeys().forEach((key, index) => {
      map.set(key, CHART_SERIES_COLORS[index % CHART_SERIES_COLORS.length]!);
    });
    return map;
  });

  const normalizedBuckets = createMemo(() => {
    const primarySet = new Set(allSeriesKeys().filter((key) => key !== "Other"));
    return props.series.map((bucket) => {
      const raw = bucketBreakdownMap(bucket);
      const values: Record<string, number> = {};
      let total = 0;
      for (const [key, value] of Object.entries(raw)) {
        const mappedKey = primarySet.has(key) ? key : "Other";
        values[mappedKey] = (values[mappedKey] ?? 0) + value;
        total += value;
      }
      return { bucketStartIso: bucket.bucketStartIso, total, values };
    });
  });

  const activeBucketIndex = createMemo(() => {
    const hovered = hoveredIndex();
    if (hovered !== null) {
      return hovered;
    }
    return selectedIndex();
  });

  const legendStats = createMemo(() => {
    const index = activeBucketIndex();
    const keys = allSeriesKeys();
    const sourceTotals: Record<string, number> = {};
    let grandTotal = 0;
    if (index !== null && normalizedBuckets()[index]) {
      const bucket = normalizedBuckets()[index]!;
      grandTotal = bucket.total;
      for (const key of keys) {
        sourceTotals[key] = bucket.values[key] ?? 0;
      }
    } else {
      for (const bucket of normalizedBuckets()) {
        grandTotal += bucket.total;
        for (const key of keys) {
          sourceTotals[key] = (sourceTotals[key] ?? 0) + (bucket.values[key] ?? 0);
        }
      }
    }
    return keys.map((key) => ({
      key,
      label: labelForKey(key),
      color: colorByKey().get(key) ?? CHART_SERIES_COLORS[0]!,
      value: sourceTotals[key] ?? 0,
      percentText: formatPercentShare(sourceTotals[key] ?? 0, grandTotal),
    }));
  });

  const stepBucket = (direction: -1 | 1) => {
    const buckets = normalizedBuckets();
    if (buckets.length === 0) {
      return;
    }
    const current = selectedIndex();
    if (current === null) {
      const fallbackIndex = direction === 1 ? 0 : buckets.length - 1;
      setSelectedIndex(fallbackIndex);
      return;
    }
    const nextIndex = (current + direction + buckets.length) % buckets.length;
    setSelectedIndex(nextIndex);
  };

  const chartWidth = measured.width;
  const chartHeight = 166;
  const padLeft = 8;
  const padRight = 8;
  const padTop = 16;
  const plotBottom = 132;
  const plotWidth = createMemo(() => Math.max(100, chartWidth() - padLeft - padRight));
  const plotHeight = plotBottom - padTop;

  const maxBucketTotal = createMemo(() => {
    let highest = 0;
    for (const bucket of normalizedBuckets()) {
      if (bucket.total > highest) {
        highest = bucket.total;
      }
    }
    return highest > 0 ? highest * 1.12 : 1;
  });

  const bucketStep = createMemo(() =>
    normalizedBuckets().length > 0 ? plotWidth() / normalizedBuckets().length : plotWidth(),
  );

  const barWidth = createMemo(() => Math.max(10, Math.min(36, bucketStep() * 0.56)));
  const centerXOf = (index: number): number => padLeft + (index + 0.5) * bucketStep();
  const tickIndices = createMemo(() => chooseSparseTicks(normalizedBuckets().length));

  const headerDateLabel = createMemo(() => {
    const index = activeBucketIndex();
    if (index !== null && normalizedBuckets()[index]) {
      return formatShortDate(normalizedBuckets()[index]!.bucketStartIso, props.window);
    }
    return props.window === "24h"
      ? "Last 24 hours"
      : props.window === "7d"
        ? "Last 7 days"
        : props.window === "30d"
          ? "Last 30 days"
          : "All recorded time";
  });

  return (
    <div class="rounded-card border border-line bg-surface p-4 flex flex-col gap-4">
      <div class="flex items-center justify-between gap-2">
        <span class="text-[13px] font-medium text-fg tabular-nums">{headerDateLabel()}</span>
        <div class="flex items-center gap-1 shrink-0">
          <button
            type="button"
            aria-label="Previous bucket"
            onClick={() => stepBucket(-1)}
            class="w-7 h-7 rounded-pill text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
          >
            <ChevronLeftIcon class="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            aria-label="Next bucket"
            onClick={() => stepBucket(1)}
            class="w-7 h-7 rounded-pill text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
          >
            <ChevronRightIcon class="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <Show
        when={allSeriesKeys().length > 0}
        fallback={
          <div class="h-[140px] flex items-center justify-center text-[12.5px] text-subtle">
            No usage breakdown recorded in this window yet.
          </div>
        }
      >
        <div ref={measured.setContainer} class="w-full relative">
          <svg
            viewBox={`0 0 ${chartWidth()} ${chartHeight}`}
            class="w-full h-[166px] block text-fg overflow-visible"
            role="img"
            aria-label={`Usage history breakdown for ${headerDateLabel()}`}
          >
            <line
              x1={padLeft}
              y1={padTop}
              x2={chartWidth() - padRight}
              y2={padTop}
              stroke="currentColor"
              stroke-opacity="0.06"
              stroke-width="1"
            />
            <line
              x1={padLeft}
              y1={padTop + plotHeight / 2}
              x2={chartWidth() - padRight}
              y2={padTop + plotHeight / 2}
              stroke="currentColor"
              stroke-opacity="0.06"
              stroke-width="1"
            />
            <line
              x1={padLeft}
              y1={plotBottom}
              x2={chartWidth() - padRight}
              y2={plotBottom}
              stroke="currentColor"
              stroke-opacity="0.14"
              stroke-width="1"
            />

            <For each={normalizedBuckets()}>
              {(bucket, index) => {
                const stackedSegments = createMemo(() => {
                  const segments: Array<{
                    key: string;
                    color: string;
                    y: number;
                    height: number;
                    isTop: boolean;
                  }> = [];
                  let cursorY = plotBottom;
                  const keys = allSeriesKeys().filter((key) => (bucket.values[key] ?? 0) > 0);
                  keys.forEach((key, segmentIndex) => {
                    const value = bucket.values[key] ?? 0;
                    const rawHeight = (value / maxBucketTotal()) * plotHeight;
                    const height = Math.max(4, rawHeight);
                    cursorY -= height;
                    segments.push({
                      key,
                      color: colorByKey().get(key) ?? CHART_SERIES_COLORS[0]!,
                      y: Math.max(padTop, cursorY),
                      height,
                      isTop: segmentIndex === keys.length - 1,
                    });
                  });
                  return segments;
                });

                const bucketDimmed = () => {
                  const active = activeBucketIndex();
                  return active !== null && active !== index();
                };

                return (
                  <g>
                    <For each={stackedSegments()}>
                      {(segment) => {
                        const seriesDimmed = () => {
                          const isolated = isolatedSeries();
                          return isolated !== null && isolated !== segment.key;
                        };
                        const opacity = () =>
                          bucketDimmed() || seriesDimmed() ? 0.28 : 0.96;
                        return (
                          <rect
                            x={centerXOf(index()) - barWidth() / 2}
                            y={segment.y}
                            width={barWidth()}
                            height={segment.height}
                            rx={segment.isTop ? 4 : 1}
                            style={{ fill: segment.color }}
                            fill-opacity={opacity()}
                            class="transition-opacity duration-150"
                          />
                        );
                      }}
                    </For>
                    <rect
                      x={padLeft + index() * bucketStep()}
                      y={padTop}
                      width={bucketStep()}
                      height={plotHeight}
                      fill="transparent"
                      onMouseEnter={() => setHoveredIndex(index())}
                      onMouseLeave={() => setHoveredIndex(null)}
                    />
                  </g>
                );
              }}
            </For>

            <For each={tickIndices()}>
              {(index) => (
                <text
                  x={centerXOf(index)}
                  y={154}
                  text-anchor={
                    index === 0
                      ? "start"
                      : index === normalizedBuckets().length - 1
                        ? "end"
                        : "middle"
                  }
                  fill="currentColor"
                  fill-opacity="0.52"
                  class="text-[11px] font-mono"
                >
                  {formatShortDate(normalizedBuckets()[index]!.bucketStartIso, props.window)}
                </text>
              )}
            </For>
          </svg>
        </div>

        <div class="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-3 pt-1">
          <For each={legendStats()}>
            {(item) => {
              const isIsolated = () => isolatedSeries() === item.key;
              const isDimmed = () => isolatedSeries() !== null && !isIsolated();
              return (
                <div
                  onMouseEnter={() => setIsolatedSeries(item.key)}
                  onMouseLeave={() => setIsolatedSeries(null)}
                  class={`flex items-center gap-2.5 text-left transition-opacity ${
                    isDimmed() ? "opacity-35" : "opacity-100"
                  }`}
                >
                  <span
                    class="w-[3px] h-7 rounded-pill shrink-0"
                    style={{ background: item.color }}
                  />
                  <span class="flex flex-col min-w-0">
                    <span class="text-[12px] text-muted truncate">{item.label}</span>
                    <span class="text-[13.5px] font-medium text-fg tabular-nums leading-tight">
                      {item.percentText}
                    </span>
                  </span>
                </div>
              );
            }}
          </For>
        </div>
      </Show>
    </div>
  );
}
