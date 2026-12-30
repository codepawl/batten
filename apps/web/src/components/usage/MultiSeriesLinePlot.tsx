import { createMemo, createSignal, For, type JSX, Show } from "solid-js";
import type { UsageWindow } from "../../lib/types";
import {
  CHART_SERIES_COLORS,
  chooseSparseTicks,
  computeNiceMax,
  formatCompactNumber,
  formatFullDate,
  formatShortDate,
  useMeasuredWidth,
} from "./usage-chart-helpers";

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
                <div
                  onMouseEnter={() => setIsolatedKey(entry.key)}
                  onMouseLeave={() => setIsolatedKey(null)}
                  class={`flex items-center gap-1.5 text-[12px] text-muted hover:text-fg transition-opacity ${
                    isDimmed() ? "opacity-30" : "opacity-100"
                  }`}
                >
                  <span
                    class="w-2 h-2 rounded-pill shrink-0"
                    style={{ background: entry.color }}
                  />
                  <span>{entry.label}</span>
                </div>
              );
            }}
          </For>
        </div>
      </Show>
    </div>
  );
}
