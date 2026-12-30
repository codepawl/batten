import { createMemo, createSignal, For, Show } from "solid-js";
import type { TraceEvent } from "../../lib/types";
import { formatDurationCompact } from "./usage-chart-helpers";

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
