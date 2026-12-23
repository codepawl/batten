import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import type { TraceEvent, UsageTimeBucket, UsageWindow } from "../lib/types";

type PlotMetric = "tokens" | "turns" | "latency";

const METRIC_CHOICES: Array<{ value: PlotMetric; label: string }> = [
  { value: "tokens", label: "Tokens" },
  { value: "turns", label: "Turns" },
  { value: "latency", label: "Latency" },
];

function formatCompactNumber(value: number): string {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  }
  return `${Math.round(value)}`;
}

function formatDurationCompact(durationMs: number): string {
  if (durationMs < 1_000) {
    return `${Math.round(durationMs)}ms`;
  }
  return `${(durationMs / 1_000).toFixed(1).replace(/\.0$/, "")}s`;
}

function formatAxisLabel(iso: string, windowKind: UsageWindow): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  if (windowKind === "24h") {
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  }
  const now = new Date();
  if (
    date.getUTCFullYear() === now.getUTCFullYear() &&
    date.getUTCMonth() === now.getUTCMonth() &&
    date.getUTCDate() === now.getUTCDate()
  ) {
    return "Today";
  }
  return date.toLocaleDateString([], { month: "short", day: "numeric", timeZone: "UTC" });
}

function formatBucketFullLabel(iso: string, windowKind: UsageWindow): string {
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

function chooseTickIndices(count: number, maxTicks: number): number[] {
  if (count <= 0) {
    return [];
  }
  if (count <= maxTicks) {
    return Array.from({ length: count }, (_, index) => index);
  }
  const indices = new Set<number>([0, count - 1]);
  for (let step = 1; step < maxTicks - 1; step += 1) {
    indices.add(Math.round((step * (count - 1)) / (maxTicks - 1)));
  }
  return Array.from(indices).sort((first, second) => first - second);
}

export function ActivityPlot(props: { series: UsageTimeBucket[]; window: UsageWindow }) {
  const [metric, setMetric] = createSignal<PlotMetric>("tokens");
  const [hoveredIndex, setHoveredIndex] = createSignal<number | null>(null);
  const [measuredWidth, setMeasuredWidth] = createSignal(640);
  let containerRef: HTMLDivElement | undefined;

  onMount(() => {
    if (!containerRef) {
      return;
    }
    const updateWidth = () => {
      if (!containerRef) {
        return;
      }
      const nextWidth = Math.round(containerRef.clientWidth);
      if (nextWidth > 120) {
        setMeasuredWidth(nextWidth);
      }
    };
    updateWidth();
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(updateWidth);
      observer.observe(containerRef);
      onCleanup(() => observer.disconnect());
    }
  });

  const chartWidth = createMemo(() => measuredWidth());
  const chartHeight = 156;
  const padLeft = 44;
  const padRight = 10;
  const padTop = 16;
  const plotBottom = 124;
  const plotWidth = createMemo(() => Math.max(80, chartWidth() - padLeft - padRight));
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
      return Math.max(2, Math.ceil(highest));
    }
    if (kind === "latency") {
      return highest > 0 ? Math.ceil(highest * 1.15) : 1_000;
    }
    return highest > 0 ? Math.ceil(highest * 1.15) : 1_000;
  });

  const hasLatencyData = createMemo(() =>
    props.series.some((bucket) => bucket.avgDurationMs !== null),
  );

  const bucketStep = createMemo(() =>
    props.series.length > 0 ? plotWidth() / props.series.length : plotWidth(),
  );

  const barWidth = createMemo(() =>
    Math.max(4, Math.min(28, bucketStep() * 0.58)),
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

  const tickIndices = createMemo(() =>
    chooseTickIndices(props.series.length, chartWidth() < 420 ? 4 : 6),
  );

  const formatYAxis = (value: number): string => {
    if (metric() === "latency") {
      return formatDurationCompact(value);
    }
    if (metric() === "turns") {
      return `${Math.round(value)}`;
    }
    return formatCompactNumber(value);
  };

  const readoutText = createMemo(() => {
    const index = hoveredIndex();
    if (index !== null && props.series[index]) {
      const bucket = props.series[index]!;
      const label = formatBucketFullLabel(bucket.bucketStartIso, props.window);
      const tokenPart = `${formatCompactNumber(bucket.totalTokens)} tokens`;
      const turnPart = `${bucket.turns} ${bucket.turns === 1 ? "turn" : "turns"}`;
      const latencyPart =
        bucket.avgDurationMs !== null
          ? `, avg ${formatDurationCompact(bucket.avgDurationMs)}`
          : "";
      return `${label}, ${tokenPart}, ${turnPart}${latencyPart}`;
    }
    if (metric() === "tokens") {
      return "Tokens over time";
    }
    if (metric() === "turns") {
      return "Turns over time";
    }
    return "Average latency over time";
  });

  return (
    <div class="rounded-card border border-line bg-surface p-4 flex flex-col gap-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="text-[12.5px] font-medium text-muted tabular-nums min-w-0 truncate">
          {readoutText()}
        </span>
        <div class="flex items-center gap-1 shrink-0">
          <For each={METRIC_CHOICES}>
            {(choice) => {
              const isSelected = () => metric() === choice.value;
              return (
                <button
                  type="button"
                  aria-pressed={isSelected()}
                  onClick={() => setMetric(choice.value)}
                  class={`h-6 px-2.5 rounded-pill text-[11.5px] font-medium whitespace-nowrap transition-colors ${
                    isSelected()
                      ? "bg-surface-hover text-fg"
                      : "text-subtle hover:text-fg hover:bg-surface-2"
                  }`}
                >
                  {choice.label}
                </button>
              );
            }}
          </For>
        </div>
      </div>

      <div ref={containerRef} class="w-full relative">
        <svg
          viewBox={`0 0 ${chartWidth()} ${chartHeight}`}
          class="w-full h-[156px] block text-fg overflow-visible"
          role="img"
          aria-label={readoutText()}
        >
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
            stroke-opacity="0.16"
            stroke-width="1"
          />

          <text
            x={padLeft - 8}
            y={padTop + 4}
            text-anchor="end"
            fill="currentColor"
            fill-opacity="0.52"
            class="text-[11px] font-mono"
          >
            {formatYAxis(maxValue())}
          </text>
          <text
            x={padLeft - 8}
            y={padTop + plotHeight / 2 + 4}
            text-anchor="end"
            fill="currentColor"
            fill-opacity="0.52"
            class="text-[11px] font-mono"
          >
            {formatYAxis(maxValue() / 2)}
          </text>
          <text
            x={padLeft - 8}
            y={plotBottom + 3}
            text-anchor="end"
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
                <path d={latencyAreaPath()} fill="currentColor" fill-opacity="0.08" />
                <Show when={latencyPoints().length > 1}>
                  <path
                    d={latencyLinePath()}
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.75"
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
                      fill="currentColor"
                      class="transition-all duration-150"
                    />
                  )}
                </For>
              </Show>
            }
          >
            <For each={props.series}>
              {(bucket, index) => {
                const value = () => metricValue(bucket, metric()) ?? 0;
                const yPos = () => yPositionOf(value());
                const height = () => (value() > 0 ? Math.max(4, plotBottom - yPos()) : 2);
                const barY = () => (value() > 0 ? plotBottom - height() : plotBottom - 2);
                const isHovered = () => hoveredIndex() === index();
                return (
                  <rect
                    x={centerXOf(index()) - barWidth() / 2}
                    y={barY()}
                    width={barWidth()}
                    height={height()}
                    rx="3"
                    fill="currentColor"
                    fill-opacity={
                      value() === 0 ? (isHovered() ? 0.35 : 0.14) : isHovered() ? 1 : 0.78
                    }
                    class="transition-opacity duration-150"
                  />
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
                aria-label={`${formatBucketFullLabel(bucket.bucketStartIso, props.window)}: ${formatCompactNumber(bucket.totalTokens)} tokens, ${bucket.turns} turns`}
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
                y={146}
                text-anchor={
                  index === 0
                    ? "start"
                    : index === props.series.length - 1
                      ? "end"
                      : "middle"
                }
                fill="currentColor"
                fill-opacity="0.55"
                class="text-[11px] font-mono"
              >
                {formatAxisLabel(props.series[index]!.bucketStartIso, props.window)}
              </text>
            )}
          </For>
        </svg>
      </div>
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
                    fill="currentColor"
                    fill-opacity={isHovered() ? 1 : 0.65}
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
