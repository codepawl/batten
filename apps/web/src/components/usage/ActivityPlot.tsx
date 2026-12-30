import { createMemo, createSignal, For, Show } from "solid-js";
import type { UsageTimeBucket, UsageWindow } from "../../lib/types";
import {
  chooseSparseTicks,
  computeNiceMax,
  formatCompactNumber,
  formatDurationCompact,
  formatFullDate,
  formatShortDate,
  METRIC_CHOICES,
  type PlotMetric,
  useMeasuredWidth,
} from "./usage-chart-helpers";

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
                aria-label={`${formatFullDate(bucket.bucketStartIso, props.window)}: ${formatCompactNumber(bucket.totalTokens)} tokens, ${bucket.turns} turns`}
                onMouseEnter={() => setHoveredIndex(index())}
                onMouseLeave={() => setHoveredIndex(null)}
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
