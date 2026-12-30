import { createMemo, createSignal, For, Show } from "solid-js";
import type { Tier1Primitive } from "@batten/protocol";
import { CHART_SERIES_COLORS } from "../../UsageChart";

function normalizeChartValues(values: ReadonlyArray<number>, labelCount: number): number[] {
  const normalized: number[] = [];
  for (let index = 0; index < labelCount; index += 1) {
    const rawValue = index < values.length ? values[index] : 0;
    normalized.push(typeof rawValue === "number" && Number.isFinite(rawValue) ? rawValue : 0);
  }
  return normalized;
}

function formatChartNumber(value: number, unit?: string): string {
  const abs = Math.abs(value);
  let formatted: string;
  if (abs >= 1_000_000) {
    formatted = `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  } else if (abs >= 1_000) {
    formatted = `${(value / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  } else if (Number.isInteger(value)) {
    formatted = value.toLocaleString();
  } else {
    formatted = value.toFixed(2).replace(/\.?0+$/, "");
  }
  return unit ? `${formatted} ${unit}` : formatted;
}

export function BarLineChartView(props: {
  primitive: Extract<Tier1Primitive, { kind: "bar_line_chart" }>;
}) {
  const [hoveredIndex, setHoveredIndex] = createSignal<number | null>(null);
  const labelCount = createMemo(() => props.primitive.labels.length);
  const normalizedSeries = createMemo(() =>
    props.primitive.series.map((seriesEntry, seriesIndex) => ({
      name: seriesEntry.name,
      kind: seriesEntry.kind ?? props.primitive.chartType ?? "bar",
      color: CHART_SERIES_COLORS[seriesIndex % CHART_SERIES_COLORS.length]!,
      values: normalizeChartValues(seriesEntry.values, labelCount()),
    })),
  );

  const valueBounds = createMemo(() => {
    let minValue = 0;
    let maxValue = 0;
    for (const seriesEntry of normalizedSeries()) {
      for (const numericValue of seriesEntry.values) {
        if (numericValue < minValue) {
          minValue = numericValue;
        }
        if (numericValue > maxValue) {
          maxValue = numericValue;
        }
      }
    }
    if (minValue === maxValue) {
      maxValue = minValue + 1;
    }
    const span = maxValue - minValue;
    return {
      min: minValue < 0 ? minValue - span * 0.08 : 0,
      max: maxValue + span * 0.1,
    };
  });

  const chartWidth = 560;
  const chartHeight = 190;
  const padLeft = 10;
  const padRight = 56;
  const padTop = 14;
  const plotBottom = 152;
  const plotWidth = chartWidth - padLeft - padRight;
  const plotHeight = plotBottom - padTop;

  const yPositionOf = (value: number): number => {
    const bounds = valueBounds();
    const span = Math.max(1e-6, bounds.max - bounds.min);
    const ratio = (value - bounds.min) / span;
    return plotBottom - ratio * plotHeight;
  };

  const zeroLineY = createMemo(() => yPositionOf(0));
  const stepWidth = createMemo(() =>
    labelCount() > 0 ? plotWidth / labelCount() : plotWidth,
  );
  const centerXOf = (index: number): number => padLeft + (index + 0.5) * stepWidth();

  const barSeriesList = createMemo(() =>
    normalizedSeries().filter((seriesEntry) => seriesEntry.kind === "bar"),
  );
  const lineSeriesList = createMemo(() =>
    normalizedSeries().filter((seriesEntry) => seriesEntry.kind === "line"),
  );

  const barSlotWidth = createMemo(() => {
    const barCount = Math.max(1, barSeriesList().length);
    const groupWidth = Math.min(44, stepWidth() * 0.68);
    return Math.max(4, (groupWidth - (barCount - 1) * 3) / barCount);
  });

  const activeLabel = createMemo(() => {
    const index = hoveredIndex();
    if (index === null) {
      return null;
    }
    return props.primitive.labels[index] ?? null;
  });

  return (
    <div class="flex flex-col gap-2.5">
      <div class="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-muted">
        <div class="flex flex-wrap items-center gap-3 min-w-0">
          <For each={normalizedSeries()}>
            {(seriesEntry) => {
              const hoveredValue = () => {
                const index = hoveredIndex();
                if (index === null) {
                  return null;
                }
                return seriesEntry.values[index] ?? null;
              };
              return (
                <span class="inline-flex items-center gap-1.5 min-w-0">
                  <span
                    class="w-2.5 h-2.5 rounded-[2px] shrink-0"
                    style={{ background: seriesEntry.color }}
                  />
                  <span class="text-fg truncate">{seriesEntry.name}</span>
                  <Show when={hoveredValue() !== null}>
                    <span class="font-mono text-fg tabular-nums">
                      {formatChartNumber(hoveredValue()!, props.primitive.unit)}
                    </span>
                  </Show>
                </span>
              );
            }}
          </For>
        </div>
        <Show when={activeLabel() !== null}>
          <span class="font-mono text-fg shrink-0">{activeLabel()}</span>
        </Show>
      </div>

      <svg
        viewBox={`0 0 ${chartWidth} ${chartHeight}`}
        class="w-full h-[180px] block text-fg overflow-visible"
        role="img"
        aria-label={props.primitive.title ?? "Bar and line chart"}
      >
        <line
          x1={padLeft}
          y1={padTop}
          x2={chartWidth - padRight}
          y2={padTop}
          stroke="currentColor"
          stroke-opacity="0.08"
          stroke-width="1"
        />
        <line
          x1={padLeft}
          y1={padTop + plotHeight / 2}
          x2={chartWidth - padRight}
          y2={padTop + plotHeight / 2}
          stroke="currentColor"
          stroke-opacity="0.08"
          stroke-width="1"
        />
        <line
          x1={padLeft}
          y1={zeroLineY()}
          x2={chartWidth - padRight}
          y2={zeroLineY()}
          stroke="currentColor"
          stroke-opacity="0.16"
          stroke-width="1"
        />

        <text
          x={chartWidth - padRight + 8}
          y={padTop + 4}
          text-anchor="start"
          fill="currentColor"
          fill-opacity="0.54"
          class="text-[10.5px] font-mono"
        >
          {formatChartNumber(valueBounds().max, props.primitive.unit)}
        </text>
        <text
          x={chartWidth - padRight + 8}
          y={zeroLineY() + 3}
          text-anchor="start"
          fill="currentColor"
          fill-opacity="0.54"
          class="text-[10.5px] font-mono"
        >
          {formatChartNumber(0, props.primitive.unit)}
        </text>

        <For each={props.primitive.labels}>
          {(_label, labelIndex) => {
            const barCount = Math.max(1, barSeriesList().length);
            const totalGroupWidth = barCount * barSlotWidth() + (barCount - 1) * 3;
            const groupStartX = centerXOf(labelIndex()) - totalGroupWidth / 2;
            const isDimmed = () => hoveredIndex() !== null && hoveredIndex() !== labelIndex();

            return (
              <For each={barSeriesList()}>
                {(seriesEntry, barIndex) => {
                  const numericValue = () => seriesEntry.values[labelIndex()] ?? 0;
                  const topY = () => Math.min(zeroLineY(), yPositionOf(numericValue()));
                  const barHeight = () => Math.max(2, Math.abs(zeroLineY() - yPositionOf(numericValue())));
                  const barX = () => groupStartX + barIndex() * (barSlotWidth() + 3);
                  return (
                    <rect
                      x={barX()}
                      y={topY()}
                      width={barSlotWidth()}
                      height={barHeight()}
                      rx="3"
                      style={{ fill: seriesEntry.color }}
                      fill-opacity={isDimmed() ? 0.32 : 0.92}
                      class="transition-opacity duration-150"
                    />
                  );
                }}
              </For>
            );
          }}
        </For>

        <For each={lineSeriesList()}>
          {(seriesEntry) => {
            const pathData = createMemo(() =>
              seriesEntry.values
                .map((numericValue, pointIndex) => {
                  const command = pointIndex === 0 ? "M" : "L";
                  return `${command}${centerXOf(pointIndex).toFixed(1)},${yPositionOf(numericValue).toFixed(1)}`;
                })
                .join(" "),
            );

            return (
              <>
                <Show when={seriesEntry.values.length > 1}>
                  <path
                    d={pathData()}
                    fill="none"
                    style={{ stroke: seriesEntry.color }}
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  />
                </Show>
                <For each={seriesEntry.values}>
                  {(numericValue, pointIndex) => (
                    <circle
                      cx={centerXOf(pointIndex())}
                      cy={yPositionOf(numericValue)}
                      r={hoveredIndex() === pointIndex() ? 4.5 : 3}
                      style={{
                        fill: seriesEntry.color,
                        stroke: "var(--surface)",
                      }}
                      stroke-width="1.75"
                    />
                  )}
                </For>
              </>
            );
          }}
        </For>

        <For each={props.primitive.labels}>
          {(labelText, labelIndex) => {
            const showTickLabel = () => {
              const total = labelCount();
              if (total <= 8) {
                return true;
              }
              const step = Math.ceil(total / 6);
              return labelIndex() === 0 || labelIndex() === total - 1 || labelIndex() % step === 0;
            };
            return (
              <>
                <rect
                  x={padLeft + labelIndex() * stepWidth()}
                  y={padTop}
                  width={stepWidth()}
                  height={plotHeight}
                  fill="transparent"
                  onMouseEnter={() => setHoveredIndex(labelIndex())}
                  onMouseLeave={() => setHoveredIndex(null)}
                />
                <Show when={showTickLabel()}>
                  <text
                    x={centerXOf(labelIndex())}
                    y={174}
                    text-anchor="middle"
                    fill="currentColor"
                    fill-opacity={hoveredIndex() === labelIndex() ? 0.92 : 0.54}
                    class="text-[10.5px] font-mono"
                  >
                    {labelText.length > 12 ? `${labelText.slice(0, 11)}...` : labelText}
                  </text>
                </Show>
              </>
            );
          }}
        </For>
      </svg>
    </div>
  );
}
