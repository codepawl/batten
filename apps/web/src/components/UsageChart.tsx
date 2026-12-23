import { createMemo, createSignal, For, type JSX, onCleanup, onMount, Show } from "solid-js";
import type { TraceEvent, UsageTimeBucket, UsageWindow } from "../lib/types";
import { ChevronLeftIcon, ChevronRightIcon } from "./Icons";

type PlotMetric = "tokens" | "turns" | "latency";

const METRIC_CHOICES: Array<{ value: PlotMetric; label: string }> = [
  { value: "tokens", label: "Tokens" },
  { value: "turns", label: "Turns" },
  { value: "latency", label: "Latency" },
];

export const CHART_SERIES_COLORS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
];

function formatCompactNumber(value: number): string {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  }
  return `${Math.round(value).toLocaleString()}`;
}

function formatDurationCompact(durationMs: number): string {
  if (durationMs < 1_000) {
    return `${Math.round(durationMs)}ms`;
  }
  return `${(durationMs / 1_000).toFixed(1).replace(/\.0$/, "")}s`;
}

function formatShortDate(iso: string, windowKind: UsageWindow): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  if (windowKind === "24h") {
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  }
  return date.toLocaleDateString([], { month: "short", day: "numeric", timeZone: "UTC" });
}

function formatFullDate(iso: string, windowKind: UsageWindow): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  if (windowKind === "24h") {
    return date.toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  }
  return date.toLocaleDateString([], {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

function formatPercentShare(value: number, total: number): string {
  if (total <= 0 || value <= 0) {
    return "0%";
  }
  const percent = (value / total) * 100;
  if (percent < 0.1) {
    return "<0.1%";
  }
  return `${percent.toFixed(1).replace(/\.0$/, "")}%`;
}

function chooseSparseTicks(count: number): number[] {
  if (count <= 0) {
    return [];
  }
  if (count === 1) {
    return [0];
  }
  if (count === 2) {
    return [0, 1];
  }
  return [0, Math.floor((count - 1) / 2), count - 1];
}

function computeNiceMax(rawMax: number, minimum = 3): number {
  if (rawMax <= minimum) {
    return minimum;
  }
  const stepCount = 3;
  const roughStep = rawMax / stepCount;
  const magnitude = 10 ** Math.floor(Math.log10(roughStep));
  const normalized = roughStep / magnitude;
  let niceUnit = 1;
  if (normalized > 5) {
    niceUnit = 10;
  } else if (normalized > 2) {
    niceUnit = 5;
  } else if (normalized > 1.5) {
    niceUnit = 2;
  } else if (normalized > 1) {
    niceUnit = 1.5;
  }
  return Math.ceil(niceUnit * magnitude) * stepCount;
}

function useMeasuredWidth(defaultWidth = 640): {
  width: () => number;
  setContainer: (element: HTMLDivElement | undefined) => void;
} {
  const [measuredWidth, setMeasuredWidth] = createSignal(defaultWidth);
  let observer: ResizeObserver | null = null;
  let currentElement: HTMLDivElement | undefined;

  const updateWidth = () => {
    if (!currentElement) {
      return;
    }
    const nextWidth = Math.round(currentElement.clientWidth);
    if (nextWidth > 120) {
      setMeasuredWidth(nextWidth);
    }
  };

  onMount(() => {
    updateWidth();
  });

  onCleanup(() => {
    observer?.disconnect();
    observer = null;
  });

  const setContainer = (element: HTMLDivElement | undefined) => {
    observer?.disconnect();
    currentElement = element;
    if (!element) {
      return;
    }
    updateWidth();
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(updateWidth);
      observer.observe(element);
    }
  };

  return { width: measuredWidth, setContainer };
}

export function ActivityPlot(props: { series: UsageTimeBucket[]; window: UsageWindow }) {
  const [metric, setMetric] = createSignal<PlotMetric>("tokens");
  const [hoveredIndex, setHoveredIndex] = createSignal<number | null>(null);
  const measured = useMeasuredWidth(640);

  const chartWidth = measured.width;
  const chartHeight = 166;
  const padLeft = 8;
  const padRight = 46;
  const padTop = 16;
  const plotBottom = 132;
  const plotWidth = createMemo(() => Math.max(100, chartWidth() - padLeft - padRight));
  const plotHeight = plotBottom - padTop;

  const metricValue = (bucket: UsageTimeBucket, kind: PlotMetric): number | null => {
    if (kind === "tokens") {
      return bucket.totalTokens;
    }
    if (kind === "turns") {
      return bucket.turns;
    }
    return bucket.avgDurationMs;
  };

  const maxValue = createMemo(() => {
    const kind = metric();
    let highest = 0;
    for (const bucket of props.series) {
      const value = metricValue(bucket, kind);
      if (value !== null && value > highest) {
        highest = value;
      }
    }
    if (kind === "turns") {
      return computeNiceMax(highest, 3);
    }
    if (kind === "latency") {
      return highest > 0 ? computeNiceMax(highest, 1_000) : 1_000;
    }
    return highest > 0 ? computeNiceMax(highest, 1_000) : 1_000;
  });

  const windowTotal = createMemo(() => {
    const kind = metric();
    if (kind === "tokens") {
      return props.series.reduce((sum, bucket) => sum + bucket.totalTokens, 0);
    }
    if (kind === "turns") {
      return props.series.reduce((sum, bucket) => sum + bucket.turns, 0);
    }
    const timed = props.series.filter((bucket) => bucket.avgDurationMs !== null);
    if (timed.length === 0) {
      return 0;
    }
    return Math.round(
      timed.reduce((sum, bucket) => sum + (bucket.avgDurationMs ?? 0), 0) / timed.length,
    );
  });

  const hasLatencyData = createMemo(() =>
    props.series.some((bucket) => bucket.avgDurationMs !== null),
  );

  const lastIndex = createMemo(() => Math.max(0, props.series.length - 1));
  const hasEmptyNowSlot = createMemo(() => {
    const lastBucket = props.series[lastIndex()];
    return Boolean(lastBucket && lastBucket.turns === 0);
  });

  const bucketStep = createMemo(() =>
    props.series.length > 0 ? plotWidth() / props.series.length : plotWidth(),
  );

  const barWidth = createMemo(() =>
    Math.max(6, Math.min(34, bucketStep() * 0.62)),
  );

  const centerXOf = (index: number): number => padLeft + (index + 0.5) * bucketStep();

  const yPositionOf = (value: number): number => {
    const clamped = Math.max(0, Math.min(maxValue(), value));
    return plotBottom - (clamped / maxValue()) * plotHeight;
  };

  const latencyPoints = createMemo(() => {
    const points: Array<{ index: number; x: number; y: number; durationMs: number }> = [];
    props.series.forEach((bucket, index) => {
      if (bucket.avgDurationMs !== null) {
        points.push({
          index,
          x: centerXOf(index),
          y: yPositionOf(bucket.avgDurationMs),
          durationMs: bucket.avgDurationMs,
        });
      }
    });
    return points;
  });

  const latencyLinePath = createMemo(() =>
    latencyPoints()
      .map((point, index) => `${index === 0 ? "M" : "L"}${point.x.toFixed(1)},${point.y.toFixed(1)}`)
      .join(" "),
  );

  const latencyAreaPath = createMemo(() => {
    const points = latencyPoints();
    if (points.length === 0) {
      return "";
    }
    const firstPoint = points[0]!;
    const lastPoint = points[points.length - 1]!;
    return `${latencyLinePath()} L${lastPoint.x.toFixed(1)},${plotBottom} L${firstPoint.x.toFixed(1)},${plotBottom} Z`;
  });

  const tickIndices = createMemo(() => chooseSparseTicks(props.series.length));

  const formatYAxis = (value: number): string => {
    if (metric() === "latency") {
      return formatDurationCompact(value);
    }
    return formatCompactNumber(value);
  };

  const heroValueText = createMemo(() => {
    const index = hoveredIndex();
    const kind = metric();
    if (index !== null && props.series[index]) {
      const bucket = props.series[index]!;
      if (kind === "tokens") {
        return formatCompactNumber(bucket.totalTokens);
      }
      if (kind === "turns") {
        return `${bucket.turns.toLocaleString()}`;
      }
      return bucket.avgDurationMs !== null ? formatDurationCompact(bucket.avgDurationMs) : "0ms";
    }
    if (kind === "tokens") {
      return formatCompactNumber(windowTotal());
    }
    if (kind === "turns") {
      return `${windowTotal().toLocaleString()}`;
    }
    return hasLatencyData() ? formatDurationCompact(windowTotal()) : "0ms";
  });

  const heroSubtitleText = createMemo(() => {
    const index = hoveredIndex();
    const kind = metric();
    const unit =
      kind === "tokens"
        ? "tokens"
        : kind === "turns"
          ? "turns"
          : "avg latency";
    if (index !== null && props.series[index]) {
      const bucket = props.series[index]!;
      if (index === lastIndex() && hasEmptyNowSlot()) {
        return `Current ${props.window === "24h" ? "hour" : "day"}, no activity yet`;
      }
      return `${unit}, ${formatFullDate(bucket.bucketStartIso, props.window)}`;
    }
    const windowLabel =
      props.window === "24h"
        ? "Last 24 hours"
        : props.window === "7d"
          ? "Last 7 days"
          : props.window === "30d"
            ? "Last 30 days"
            : "All recorded time";
    return `${unit}, ${windowLabel}`;
  });

  const isHoveringNowEmpty = createMemo(
    () => hasEmptyNowSlot() && hoveredIndex() === lastIndex(),
  );

  return (
    <div class="rounded-card border border-line bg-surface p-4 flex flex-col gap-3">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div class="flex flex-col gap-0.5 min-w-0">
          <span class="text-[28px] leading-tight font-medium tracking-tight text-fg tabular-nums">
            {heroValueText()}
          </span>
          <span class="text-[12px] text-muted tabular-nums truncate">
            {heroSubtitleText()}
          </span>
        </div>
        <div class="flex items-center gap-0.5 p-0.5 rounded-pill bg-surface-2/75 shrink-0">
          <For each={METRIC_CHOICES}>
            {(choice) => {
              const isSelected = () => metric() === choice.value;
              return (
                <button
                  type="button"
                  aria-pressed={isSelected()}
                  onClick={() => setMetric(choice.value)}
                  class={`h-7 px-3 rounded-pill text-[12px] font-medium whitespace-nowrap transition-colors ${
                    isSelected()
                      ? "bg-surface text-fg shadow-viewport"
                      : "text-muted hover:text-fg"
                  }`}
                >
                  {choice.label}
                </button>
              );
            }}
          </For>
        </div>
      </div>

      <div ref={measured.setContainer} class="w-full relative">
        <Show when={isHoveringNowEmpty()}>
          <div class="absolute right-10 -top-4 z-10 pointer-events-none rounded-pill bg-fg text-bg px-3 py-1 text-[11.5px] font-medium shadow-glass whitespace-nowrap">
            Current window, no activity yet
          </div>
        </Show>

        <svg
          viewBox={`0 0 ${chartWidth()} ${chartHeight}`}
          class="w-full h-[166px] block text-fg overflow-visible"
          role="img"
          aria-label={`${heroValueText()} ${heroSubtitleText()}`}
        >
          <defs>
            <pattern
              id="batten-hatch-pattern"
              width="7"
              height="7"
              patternTransform="rotate(45 0 0)"
              patternUnits="userSpaceOnUse"
            >
              <line
                x1="0"
                y1="0"
                x2="0"
                y2="7"
                stroke="currentColor"
                stroke-opacity="0.18"
                stroke-width="2"
              />
            </pattern>
          </defs>

          <line
            x1={padLeft}
            y1={padTop}
            x2={chartWidth() - padRight}
            y2={padTop}
            stroke="currentColor"
            stroke-opacity="0.08"
            stroke-width="1"
          />
          <line
            x1={padLeft}
            y1={padTop + plotHeight / 2}
            x2={chartWidth() - padRight}
            y2={padTop + plotHeight / 2}
            stroke="currentColor"
            stroke-opacity="0.08"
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

          <text
            x={chartWidth() - padRight + 8}
            y={padTop + 4}
            text-anchor="start"
            fill="currentColor"
            fill-opacity="0.52"
            class="text-[11px] font-mono"
          >
            {formatYAxis(maxValue())}
          </text>
          <text
            x={chartWidth() - padRight + 8}
            y={padTop + plotHeight / 2 + 4}
            text-anchor="start"
            fill="currentColor"
            fill-opacity="0.52"
            class="text-[11px] font-mono"
          >
            {formatYAxis(maxValue() / 2)}
          </text>
          <text
            x={chartWidth() - padRight + 8}
            y={plotBottom + 3}
            text-anchor="start"
            fill="currentColor"
            fill-opacity="0.52"
            class="text-[11px] font-mono"
          >
            0
          </text>

          <Show
            when={metric() !== "latency"}
            fallback={
              <Show
                when={hasLatencyData()}
                fallback={
                  <text
                    x={padLeft + plotWidth() / 2}
                    y={padTop + plotHeight / 2}
                    text-anchor="middle"
                    fill="currentColor"
                    fill-opacity="0.45"
                    class="text-[12px]"
                  >
                    No timed turns in this window yet
                  </text>
                }
              >
                <path
                  d={latencyAreaPath()}
                  style={{ fill: "var(--chart-1)" }}
                  fill-opacity="0.12"
                />
                <Show when={latencyPoints().length > 1}>
                  <path
                    d={latencyLinePath()}
                    fill="none"
                    style={{ stroke: "var(--chart-1)" }}
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  />
                </Show>
                <For each={latencyPoints()}>
                  {(point) => (
                    <circle
                      cx={point.x}
                      cy={point.y}
                      r={hoveredIndex() === point.index ? 5 : 3.5}
                      style={{
                        fill: "var(--chart-1)",
                        stroke: "var(--surface)",
                      }}
                      stroke-width="2"
                      class="transition-[r,opacity] duration-150"
                    />
                  )}
                </For>
              </Show>
            }
          >
            <For each={props.series}>
              {(bucket, index) => {
                const value = () => metricValue(bucket, metric()) ?? 0;
                const isNowPending = () => index() === lastIndex() && hasEmptyNowSlot();
                const barHeight = () =>
                  value() > 0 ? Math.max(5, plotBottom - yPositionOf(value())) : 0;
                const activeHover = () => hoveredIndex();
                const barOpacity = () => {
                  const hover = activeHover();
                  if (hover === null) {
                    return 0.92;
                  }
                  return hover === index() ? 1 : 0.3;
                };
                return (
                  <Show
                    when={!isNowPending()}
                    fallback={
                      <rect
                        x={centerXOf(index()) - barWidth() / 2}
                        y={padTop}
                        width={barWidth()}
                        height={plotHeight}
                        rx="4"
                        fill="url(#batten-hatch-pattern)"
                        stroke="currentColor"
                        stroke-opacity={activeHover() === index() ? 0.25 : 0.1}
                        stroke-width="1"
                        class="transition-opacity duration-150"
                      />
                    }
                  >
                    <Show when={value() > 0}>
                      <rect
                        x={centerXOf(index()) - barWidth() / 2}
                        y={plotBottom - barHeight()}
                        width={barWidth()}
                        height={barHeight()}
                        rx="4"
                        style={{ fill: "var(--chart-1)" }}
                        fill-opacity={barOpacity()}
                        class="transition-opacity duration-150"
                      />
                    </Show>
                  </Show>
                );
              }}
            </For>
          </Show>

          <For each={props.series}>
            {(bucket, index) => (
              <rect
                x={padLeft + index() * bucketStep()}
                y={padTop}
                width={bucketStep()}
                height={plotHeight}
                fill="transparent"
                tabIndex={0}
                aria-label={`${formatFullDate(bucket.bucketStartIso, props.window)}: ${formatCompactNumber(bucket.totalTokens)} tokens, ${bucket.turns} turns`}
                onMouseEnter={() => setHoveredIndex(index())}
                onMouseLeave={() => setHoveredIndex(null)}
                onFocus={() => setHoveredIndex(index())}
                onBlur={() => setHoveredIndex(null)}
              />
            )}
          </For>

          <For each={tickIndices()}>
            {(index) => (
              <text
                x={centerXOf(index)}
                y={154}
                text-anchor={
                  index === 0
                    ? "start"
                    : index === lastIndex()
                      ? "end"
                      : "middle"
                }
                fill="currentColor"
                fill-opacity="0.52"
                class="text-[11px] font-mono"
              >
                {index === lastIndex()
                  ? "Now"
                  : formatShortDate(props.series[index]!.bucketStartIso, props.window)}
              </text>
            )}
          </For>
        </svg>
      </div>
    </div>
  );
}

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
                      tabIndex={0}
                      onMouseEnter={() => setHoveredIndex(index())}
                      onMouseLeave={() => setHoveredIndex(null)}
                      onClick={() =>
                        setSelectedIndex((previous) => (previous === index() ? null : index()))
                      }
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
                <button
                  type="button"
                  onMouseEnter={() => setIsolatedSeries(item.key)}
                  onMouseLeave={() => setIsolatedSeries(null)}
                  onClick={() =>
                    setIsolatedSeries((previous) => (previous === item.key ? null : item.key))
                  }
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
                </button>
              );
            }}
          </For>
        </div>
      </Show>
    </div>
  );
}

export function MultiSeriesLinePlot(props: {
  heroLabel: string;
  heroTotal: number;
  unitSingular: string;
  unitPlural: string;
  window: UsageWindow;
  buckets: Array<{ bucketStartIso: string; total: number; values: Record<string, number> }>;
  seriesMeta: Array<{ key: string; label: string }>;
  emptyMessage?: string;
  headerRight?: JSX.Element;
}) {
  const [hoveredIndex, setHoveredIndex] = createSignal<number | null>(null);
  const [isolatedKey, setIsolatedKey] = createSignal<string | null>(null);
  const measured = useMeasuredWidth(640);

  const coloredSeries = createMemo(() =>
    props.seriesMeta.map((entry, index) => ({
      ...entry,
      color: CHART_SERIES_COLORS[index % CHART_SERIES_COLORS.length]!,
    })),
  );

  const chartWidth = measured.width;
  const chartHeight = 176;
  const padLeft = 40;
  const padRight = 12;
  const padTop = 16;
  const plotBottom = 142;
  const plotWidth = createMemo(() => Math.max(100, chartWidth() - padLeft - padRight));
  const plotHeight = plotBottom - padTop;

  const maxSeriesValue = createMemo(() => {
    let highest = 0;
    for (const bucket of props.buckets) {
      for (const entry of coloredSeries()) {
        const value = bucket.values[entry.key] ?? 0;
        if (value > highest) {
          highest = value;
        }
      }
    }
    return computeNiceMax(highest, 3);
  });

  const yTicks = createMemo(() => {
    const max = maxSeriesValue();
    return [0, Math.round(max / 3), Math.round((max * 2) / 3), max];
  });

  const stepWidth = createMemo(() =>
    props.buckets.length > 1 ? plotWidth() / (props.buckets.length - 1) : plotWidth(),
  );

  const xOf = (index: number): number =>
    props.buckets.length > 1 ? padLeft + index * stepWidth() : padLeft + plotWidth() / 2;

  const yOf = (value: number): number => {
    const clamped = Math.max(0, Math.min(maxSeriesValue(), value));
    return plotBottom - (clamped / maxSeriesValue()) * plotHeight;
  };

  const linePathForKey = (key: string): string =>
    props.buckets
      .map((bucket, index) => {
        const value = bucket.values[key] ?? 0;
        return `${index === 0 ? "M" : "L"}${xOf(index).toFixed(1)},${yOf(value).toFixed(1)}`;
      })
      .join(" ");

  const tickIndices = createMemo(() => chooseSparseTicks(props.buckets.length));

  const hoveredBucket = createMemo(() => {
    const index = hoveredIndex();
    if (index === null) {
      return null;
    }
    return props.buckets[index] ?? null;
  });

  const tooltipFlipLeft = createMemo(() => {
    const index = hoveredIndex();
    if (index === null) {
      return false;
    }
    return xOf(index) > chartWidth() * 0.56;
  });

  const tooltipStyle = createMemo(() => {
    const index = hoveredIndex();
    if (index === null) {
      return {};
    }
    const pointX = xOf(index);
    if (tooltipFlipLeft()) {
      return {
        right: `${Math.max(8, chartWidth() - pointX + 12)}px`,
        top: "14px",
      };
    }
    return {
      left: `${Math.min(chartWidth() - 208, Math.max(8, pointX + 12))}px`,
      top: "14px",
    };
  });

  const topSeriesKeyForHovered = createMemo(() => {
    const bucket = hoveredBucket();
    if (!bucket) {
      return null;
    }
    let bestKey: string | null = null;
    let bestValue = 0;
    for (const entry of coloredSeries()) {
      const value = bucket.values[entry.key] ?? 0;
      if (value > bestValue) {
        bestValue = value;
        bestKey = entry.key;
      }
    }
    return bestKey;
  });

  return (
    <div class="rounded-card border border-line bg-surface p-4 flex flex-col gap-3">
      <div class="flex flex-wrap items-start justify-between gap-2">
        <div class="flex flex-col gap-0.5">
          <span class="text-[12px] text-muted">{props.heroLabel}</span>
          <span class="text-[26px] leading-tight font-medium tracking-tight text-fg tabular-nums">
            {props.heroTotal.toLocaleString()}
          </span>
        </div>
        {props.headerRight}
      </div>

      <Show
        when={coloredSeries().length > 0 && props.buckets.length > 0}
        fallback={
          <div class="h-[140px] flex items-center justify-center text-[12.5px] text-subtle">
            {props.emptyMessage ?? "No activity recorded in this window yet."}
          </div>
        }
      >
        <div ref={measured.setContainer} class="w-full relative">
          <svg
            viewBox={`0 0 ${chartWidth()} ${chartHeight}`}
            class="w-full h-[176px] block text-fg overflow-visible"
            role="img"
            aria-label={`${props.heroLabel}: ${props.heroTotal}`}
          >
            <For each={yTicks()}>
              {(tick) => (
                <g>
                  <line
                    x1={padLeft}
                    y1={yOf(tick)}
                    x2={chartWidth() - padRight}
                    y2={yOf(tick)}
                    stroke="currentColor"
                    stroke-opacity={tick === 0 ? 0.14 : 0.07}
                    stroke-width="1"
                  />
                  <text
                    x={padLeft - 8}
                    y={yOf(tick) + 4}
                    text-anchor="end"
                    fill="currentColor"
                    fill-opacity="0.52"
                    class="text-[11px] font-mono"
                  >
                    {formatCompactNumber(tick)}
                  </text>
                </g>
              )}
            </For>

            <Show when={hoveredIndex() !== null}>
              <line
                x1={xOf(hoveredIndex()!)}
                y1={padTop}
                x2={xOf(hoveredIndex()!)}
                y2={plotBottom}
                stroke="currentColor"
                stroke-opacity="0.18"
                stroke-width="1"
              />
            </Show>

            <For each={coloredSeries()}>
              {(entry) => {
                const dimmed = () => isolatedKey() !== null && isolatedKey() !== entry.key;
                return (
                  <path
                    d={linePathForKey(entry.key)}
                    fill="none"
                    style={{ stroke: entry.color }}
                    stroke-width="2"
                    stroke-opacity={dimmed() ? 0.22 : 0.96}
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    class="transition-opacity duration-150"
                  />
                );
              }}
            </For>

            <Show when={hoveredIndex() !== null && hoveredBucket()}>
              {(bucket) => (
                <For each={coloredSeries()}>
                  {(entry) => {
                    const value = () => bucket().values[entry.key] ?? 0;
                    const dimmed = () => isolatedKey() !== null && isolatedKey() !== entry.key;
                    return (
                      <circle
                        cx={xOf(hoveredIndex()!)}
                        cy={yOf(value())}
                        r={dimmed() ? 3 : 4}
                        style={{
                          fill: entry.color,
                          stroke: "var(--surface)",
                        }}
                        stroke-width="2"
                        fill-opacity={dimmed() ? 0.35 : 1}
                      />
                    );
                  }}
                </For>
              )}
            </Show>

            <For each={props.buckets}>
              {(_, index) => {
                const sliceWidth = () =>
                  props.buckets.length > 1 ? stepWidth() : plotWidth();
                const startX = () =>
                  props.buckets.length > 1
                    ? Math.max(padLeft, xOf(index()) - sliceWidth() / 2)
                    : padLeft;
                return (
                  <rect
                    x={startX()}
                    y={padTop}
                    width={sliceWidth()}
                    height={plotHeight}
                    fill="transparent"
                    onMouseEnter={() => setHoveredIndex(index())}
                    onMouseLeave={() => setHoveredIndex(null)}
                  />
                );
              }}
            </For>

            <For each={tickIndices()}>
              {(index) => (
                <text
                  x={xOf(index)}
                  y={164}
                  text-anchor={
                    index === 0
                      ? "start"
                      : index === props.buckets.length - 1
                        ? "end"
                        : "middle"
                  }
                  fill="currentColor"
                  fill-opacity="0.52"
                  class="text-[11px] font-mono"
                >
                  {formatShortDate(props.buckets[index]!.bucketStartIso, props.window)}
                </text>
              )}
            </For>
          </svg>

          <Show when={hoveredBucket()}>
            {(bucket) => (
              <div
                style={tooltipStyle()}
                class="absolute z-20 pointer-events-none min-w-[196px] max-w-[236px] rounded-card bg-surface border border-line shadow-glass p-2.5 flex flex-col gap-1.5"
              >
                <div class="flex flex-col gap-0.5">
                  <span class="text-[12.5px] font-medium text-fg tabular-nums">
                    {bucket().total.toLocaleString()}{" "}
                    {bucket().total === 1 ? props.unitSingular : props.unitPlural}
                  </span>
                  <span class="text-[11px] text-muted">
                    {formatFullDate(bucket().bucketStartIso, props.window)}
                  </span>
                </div>
                <div class="flex flex-col gap-0.5">
                  <For each={coloredSeries()}>
                    {(entry) => {
                      const count = () => bucket().values[entry.key] ?? 0;
                      const isTop = () => topSeriesKeyForHovered() === entry.key;
                      return (
                        <div
                          class={`px-1.5 py-0.5 rounded-control flex items-center justify-between gap-3 text-[11.5px] ${
                            isTop() ? "bg-surface-2 text-fg font-medium" : "text-muted"
                          }`}
                        >
                          <span class="flex items-center gap-1.5 min-w-0">
                            <span
                              class="w-2 h-2 rounded-pill shrink-0"
                              style={{ background: entry.color }}
                            />
                            <span class="truncate">{entry.label}</span>
                          </span>
                          <span class="font-mono tabular-nums shrink-0 text-fg">
                            {count().toLocaleString()}
                          </span>
                        </div>
                      );
                    }}
                  </For>
                </div>
              </div>
            )}
          </Show>
        </div>

        <div class="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-0.5">
          <For each={coloredSeries()}>
            {(entry) => {
              const isIsolated = () => isolatedKey() === entry.key;
              const isDimmed = () => isolatedKey() !== null && !isIsolated();
              return (
                <button
                  type="button"
                  onMouseEnter={() => setIsolatedKey(entry.key)}
                  onMouseLeave={() => setIsolatedKey(null)}
                  onClick={() =>
                    setIsolatedKey((previous) => (previous === entry.key ? null : entry.key))
                  }
                  class={`flex items-center gap-1.5 text-[12px] text-muted hover:text-fg transition-opacity ${
                    isDimmed() ? "opacity-30" : "opacity-100"
                  }`}
                >
                  <span
                    class="w-2 h-2 rounded-pill shrink-0"
                    style={{ background: entry.color }}
                  />
                  <span>{entry.label}</span>
                </button>
              );
            }}
          </For>
        </div>
      </Show>
    </div>
  );
}

export function LatencyPlot(props: { traces: TraceEvent[] }) {
  const [hoveredIndex, setHoveredIndex] = createSignal<number | null>(null);

  const timedTraces = createMemo(() =>
    props.traces
      .filter((entry): entry is TraceEvent & { durationMs: number } => typeof entry.durationMs === "number")
      .slice(-24),
  );

  const maxDurationMs = createMemo(() =>
    Math.max(10, ...timedTraces().map((entry) => entry.durationMs)),
  );

  const averageDurationMs = createMemo(() => {
    const entries = timedTraces();
    if (entries.length === 0) {
      return 0;
    }
    const total = entries.reduce((sum, entry) => sum + entry.durationMs, 0);
    return total / entries.length;
  });

  const chartWidth = 360;
  const chartHeight = 64;
  const padTop = 6;
  const plotBottom = 56;
  const plotHeight = plotBottom - padTop;

  const stepWidth = createMemo(() =>
    timedTraces().length > 0 ? chartWidth / timedTraces().length : chartWidth,
  );

  const barWidth = createMemo(() => Math.max(4, Math.min(18, stepWidth() * 0.65)));

  const headerText = createMemo(() => {
    const index = hoveredIndex();
    const entries = timedTraces();
    if (index !== null && entries[index]) {
      const target = entries[index]!;
      return `${target.kind}, ${formatDurationCompact(target.durationMs)}`;
    }
    return `Trace latency (avg ${formatDurationCompact(averageDurationMs())}, max ${formatDurationCompact(maxDurationMs())})`;
  });

  return (
    <Show when={timedTraces().length > 0}>
      <div class="rounded-card border border-line bg-surface p-3 mb-2 flex flex-col gap-2">
        <div class="text-[11.5px] font-medium text-muted font-mono truncate tabular-nums">
          {headerText()}
        </div>
        <svg
          viewBox={`0 0 ${chartWidth} ${chartHeight}`}
          class="w-full h-auto block text-fg"
          role="img"
          aria-label={headerText()}
        >
          <line
            x1="0"
            y1={plotBottom}
            x2={chartWidth}
            y2={plotBottom}
            stroke="currentColor"
            stroke-opacity="0.16"
            stroke-width="1"
          />
          <For each={timedTraces()}>
            {(entry, index) => {
              const height = Math.max(4, (entry.durationMs / maxDurationMs()) * plotHeight);
              const isHovered = () => hoveredIndex() === index();
              const xCenter = (index() + 0.5) * stepWidth();
              return (
                <g>
                  <rect
                    x={xCenter - barWidth() / 2}
                    y={plotBottom - height}
                    width={barWidth()}
                    height={height}
                    rx="2"
                    style={{ fill: "var(--chart-1)" }}
                    fill-opacity={isHovered() ? 1 : 0.72}
                    class="transition-opacity duration-150"
                  />
                  <rect
                    x={index() * stepWidth()}
                    y={0}
                    width={stepWidth()}
                    height={chartHeight}
                    fill="transparent"
                    onMouseEnter={() => setHoveredIndex(index())}
                    onMouseLeave={() => setHoveredIndex(null)}
                  />
                </g>
              );
            }}
          </For>
        </svg>
      </div>
    </Show>
  );
}
