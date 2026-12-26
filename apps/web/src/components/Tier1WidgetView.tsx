import { createEffect, createMemo, createSignal, For, type JSX, Show } from "solid-js";
import type { Tier1Primitive } from "@batten/protocol";
import { mapWidgetIconName, type WidgetIconKey } from "../lib/widget-sanitizer";
import {
  ActivityIcon,
  AlertTriangleIcon,
  BellIcon,
  BoltIcon,
  CheckCircleIcon,
  CheckIcon,
  ChecklistIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  CodeIcon,
  CopyIcon,
  DatabaseIcon,
  DiffIcon,
  EditIcon,
  ExternalIcon,
  EyeIcon,
  FileIcon,
  FolderIcon,
  FolderOpenIcon,
  ForkIcon,
  GaugeIcon,
  GitBranchIcon,
  GlobeIcon,
  GridIcon,
  HelpCircleIcon,
  ImageIcon,
  KeyboardIcon,
  LayersIcon,
  LinkIcon,
  LockIcon,
  MonitorIcon,
  MoonIcon,
  PinIcon,
  PlayIcon,
  PlugIcon,
  PlusIcon,
  RetryIcon,
  SearchIcon,
  ServerIcon,
  SettingsIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  SlidersIcon,
  SparkleIcon,
  SunIcon,
  TerminalIcon,
  TrashIcon,
  UndoIcon,
} from "./Icons";
import { CHART_SERIES_COLORS } from "./UsageChart";

const WIDGET_ICON_MAP: Record<WidgetIconKey, (props: { class?: string }) => JSX.Element> = {
  check: CheckIcon,
  "check-circle": CheckCircleIcon,
  "alert-triangle": AlertTriangleIcon,
  close: CloseIcon,
  settings: SettingsIcon,
  "chevron-down": ChevronDownIcon,
  "chevron-right": ChevronRightIcon,
  "chevron-left": ChevronLeftIcon,
  folder: FolderIcon,
  "folder-open": FolderOpenIcon,
  terminal: TerminalIcon,
  plus: PlusIcon,
  copy: CopyIcon,
  edit: EditIcon,
  retry: RetryIcon,
  fork: ForkIcon,
  undo: UndoIcon,
  file: FileIcon,
  diff: DiffIcon,
  activity: ActivityIcon,
  search: SearchIcon,
  external: ExternalIcon,
  layers: LayersIcon,
  plug: PlugIcon,
  "shield-check": ShieldCheckIcon,
  "shield-alert": ShieldAlertIcon,
  lock: LockIcon,
  sliders: SlidersIcon,
  sun: SunIcon,
  moon: MoonIcon,
  monitor: MonitorIcon,
  bell: BellIcon,
  keyboard: KeyboardIcon,
  link: LinkIcon,
  "help-circle": HelpCircleIcon,
  database: DatabaseIcon,
  sparkle: SparkleIcon,
  bolt: BoltIcon,
  eye: EyeIcon,
  pin: PinIcon,
  trash: TrashIcon,
  code: CodeIcon,
  checklist: ChecklistIcon,
  gauge: GaugeIcon,
  "git-branch": GitBranchIcon,
  globe: GlobeIcon,
  grid: GridIcon,
  image: ImageIcon,
  play: PlayIcon,
  server: ServerIcon,
};

export function WidgetIcon(props: { name?: string | null; class?: string }) {
  const mappedKey = createMemo(() => mapWidgetIconName(props.name));
  const IconComponent = () => WIDGET_ICON_MAP[mappedKey()] ?? FileIcon;
  return <>{IconComponent()({ class: props.class ?? "w-4 h-4 shrink-0" })}</>;
}

function formatCellValue(cell: string | number | boolean | null | undefined): string {
  if (cell === null || cell === undefined) {
    return "None";
  }
  if (typeof cell === "boolean") {
    return cell ? "Yes" : "No";
  }
  return String(cell);
}

function normalizeTableRow(
  row: ReadonlyArray<string | number | boolean | null>,
  columnCount: number,
): Array<string | number | boolean | null> {
  const normalized: Array<string | number | boolean | null> = [];
  for (let index = 0; index < columnCount; index += 1) {
    normalized.push(index < row.length ? (row[index] ?? null) : null);
  }
  return normalized;
}

function normalizeMatrixScores(
  scores: ReadonlyArray<number | string>,
  optionCount: number,
): Array<number | string> {
  const normalized: Array<number | string> = [];
  for (let index = 0; index < optionCount; index += 1) {
    normalized.push(index < scores.length ? (scores[index] ?? "None") : "None");
  }
  return normalized;
}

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

function toneTextClass(tone?: "neutral" | "ok" | "warn" | "bad" | "info"): string {
  if (tone === "ok") {
    return "text-ok";
  }
  if (tone === "warn") {
    return "text-warn";
  }
  if (tone === "bad") {
    return "text-bad";
  }
  if (tone === "info") {
    return "text-info";
  }
  return "text-muted";
}

function KpiStripView(props: {
  primitive: Extract<Tier1Primitive, { kind: "kpi_strip" }>;
}) {
  return (
    <div class="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2">
      <For each={props.primitive.items}>
        {(item) => (
          <div class="rounded-control border border-line bg-surface-2/40 px-3 py-2.5 flex flex-col gap-1 min-w-0">
            <div class="flex items-center gap-1.5 min-w-0 text-muted">
              <Show when={Boolean(item.icon)}>
                <WidgetIcon name={item.icon} class="w-3.5 h-3.5 shrink-0" />
              </Show>
              <span class="text-[11.5px] font-medium truncate">{item.label}</span>
            </div>
            <div class="flex items-baseline justify-between gap-2 min-w-0">
              <span class="text-[20px] leading-tight font-medium tracking-tight text-fg tabular-nums truncate">
                {String(item.value)}
              </span>
              <Show when={Boolean(item.delta)}>
                <span class={`text-[11.5px] font-medium tabular-nums shrink-0 ${toneTextClass(item.tone)}`}>
                  {item.delta}
                </span>
              </Show>
            </div>
          </div>
        )}
      </For>
    </div>
  );
}

function ComparisonTableView(props: {
  primitive: Extract<Tier1Primitive, { kind: "comparison_table" }>;
}) {
  const columnCount = createMemo(() => props.primitive.columns.length);
  const highlightIndex = createMemo(() => {
    const rawIndex = props.primitive.highlightColumn;
    if (typeof rawIndex !== "number" || rawIndex < 0 || rawIndex >= columnCount()) {
      return -1;
    }
    return rawIndex;
  });

  const normalizedRows = createMemo(() =>
    props.primitive.rows.map((row) => normalizeTableRow(row, columnCount())),
  );

  return (
    <div class="batten-widget-table-wrap">
      <table class="batten-widget-table">
        <thead>
          <tr>
            <For each={props.primitive.columns}>
              {(columnLabel, columnIndex) => (
                <th
                  class={
                    highlightIndex() === columnIndex()
                      ? "batten-widget-table-highlight"
                      : undefined
                  }
                >
                  {columnLabel}
                </th>
              )}
            </For>
          </tr>
        </thead>
        <tbody>
          <For each={normalizedRows()}>
            {(rowCells) => (
              <tr>
                <For each={rowCells}>
                  {(cellValue, columnIndex) => (
                    <td
                      class={`${
                        highlightIndex() === columnIndex()
                          ? "batten-widget-table-highlight font-medium "
                          : ""
                      }${typeof cellValue === "number" ? "tabular-nums" : ""}`}
                    >
                      {formatCellValue(cellValue)}
                    </td>
                  )}
                </For>
              </tr>
            )}
          </For>
        </tbody>
      </table>
    </div>
  );
}

function DecisionMatrixView(props: {
  primitive: Extract<Tier1Primitive, { kind: "decision_matrix" }>;
}) {
  const optionCount = createMemo(() => props.primitive.options.length);
  const recommendedIndex = createMemo(() => {
    const rawIndex = props.primitive.recommendedOptionIndex;
    if (typeof rawIndex !== "number" || rawIndex < 0 || rawIndex >= optionCount()) {
      return -1;
    }
    return rawIndex;
  });

  const normalizedCriteria = createMemo(() =>
    props.primitive.criteria.map((criterion) => ({
      name: criterion.name,
      weight: criterion.weight,
      scores: normalizeMatrixScores(criterion.scores, optionCount()),
    })),
  );

  return (
    <div class="batten-widget-table-wrap">
      <table class="batten-widget-table">
        <thead>
          <tr>
            <th>Criterion</th>
            <For each={props.primitive.options}>
              {(optionLabel, optionIndex) => (
                <th
                  class={
                    recommendedIndex() === optionIndex()
                      ? "batten-widget-table-highlight"
                      : undefined
                  }
                >
                  <div class="flex items-center gap-1.5">
                    <span>{optionLabel}</span>
                    <Show when={recommendedIndex() === optionIndex()}>
                      <CheckCircleIcon class="w-3.5 h-3.5 text-ok shrink-0" />
                    </Show>
                  </div>
                </th>
              )}
            </For>
          </tr>
        </thead>
        <tbody>
          <For each={normalizedCriteria()}>
            {(criterion) => (
              <tr>
                <td>
                  <div class="flex items-baseline justify-between gap-2">
                    <span class="font-medium text-fg">{criterion.name}</span>
                    <Show when={typeof criterion.weight === "number"}>
                      <span class="text-[11px] font-mono text-muted tabular-nums shrink-0">
                        w={criterion.weight}
                      </span>
                    </Show>
                  </div>
                </td>
                <For each={criterion.scores}>
                  {(scoreValue, optionIndex) => (
                    <td
                      class={`${
                        recommendedIndex() === optionIndex()
                          ? "batten-widget-table-highlight font-medium "
                          : ""
                      }${typeof scoreValue === "number" ? "tabular-nums" : ""}`}
                    >
                      {String(scoreValue)}
                    </td>
                  )}
                </For>
              </tr>
            )}
          </For>
        </tbody>
      </table>
    </div>
  );
}

function BarLineChartView(props: {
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

function ChecklistCardView(props: {
  primitive: Extract<Tier1Primitive, { kind: "checklist_card" }>;
  onChecklistChange?: (items: Array<{ id: string; checked: boolean }>) => void;
}) {
  const [checkedById, setCheckedById] = createSignal<Record<string, boolean>>({});

  createEffect(() => {
    const initialMap: Record<string, boolean> = {};
    for (const item of props.primitive.items) {
      initialMap[item.id] = Boolean(item.checked);
    }
    setCheckedById(initialMap);
  });

  const completedCount = createMemo(() => {
    const map = checkedById();
    return props.primitive.items.filter((item) => Boolean(map[item.id])).length;
  });

  const isInteractive = () => props.primitive.interactive !== false;

  const toggleItem = (itemId: string) => {
    if (!isInteractive()) {
      return;
    }
    setCheckedById((previous) => {
      const nextMap = {
        ...previous,
        [itemId]: !Boolean(previous[itemId]),
      };
      props.onChecklistChange?.(
        props.primitive.items.map((item) => ({
          id: item.id,
          checked: Boolean(nextMap[item.id]),
        })),
      );
      return nextMap;
    });
  };

  return (
    <div class="flex flex-col gap-2">
      <div class="flex items-center justify-between gap-2 text-[11.5px] text-muted">
        <span>
          {completedCount()}/{props.primitive.items.length} completed
        </span>
      </div>
      <div class="flex flex-col gap-1">
        <For each={props.primitive.items}>
          {(item) => {
            const isChecked = () => Boolean(checkedById()[item.id]);
            return (
              <button
                type="button"
                role="checkbox"
                aria-checked={isChecked()}
                disabled={!isInteractive()}
                onClick={() => toggleItem(item.id)}
                class={`w-full px-2.5 py-2 rounded-control flex items-start gap-2.5 text-left transition-colors ${
                  isInteractive()
                    ? "hover:bg-surface-2/70 cursor-pointer"
                    : "cursor-default"
                }`}
              >
                <span
                  class={`w-4 h-4 rounded-[4px] border flex items-center justify-center shrink-0 mt-0.5 transition-colors ${
                    isChecked()
                      ? "bg-action text-action-fg border-action"
                      : "bg-surface border-line text-transparent"
                  }`}
                >
                  <CheckIcon class="w-3 h-3" />
                </span>
                <div class="flex-1 min-w-0 flex flex-col gap-0.5">
                  <div class="flex items-center gap-1.5 min-w-0">
                    <Show when={Boolean(item.icon)}>
                      <WidgetIcon name={item.icon} class="w-3.5 h-3.5 text-muted shrink-0" />
                    </Show>
                    <span
                      class={`text-[12.5px] leading-snug ${
                        isChecked() ? "text-muted line-through" : "text-fg"
                      }`}
                    >
                      {item.label}
                    </span>
                  </div>
                  <Show when={Boolean(item.detail)}>
                    <span class="text-[11.5px] text-muted leading-snug">{item.detail}</span>
                  </Show>
                </div>
              </button>
            );
          }}
        </For>
      </div>
    </div>
  );
}

export function Tier1WidgetView(props: {
  primitive: Tier1Primitive;
  mode?: "inline" | "inspector";
  onChecklistChange?: (items: Array<{ id: string; checked: boolean }>) => void;
}) {
  return (
    <div class="w-full min-w-0">
      <Show when={props.primitive.kind === "kpi_strip"}>
        <KpiStripView
          primitive={props.primitive as Extract<Tier1Primitive, { kind: "kpi_strip" }>}
        />
      </Show>
      <Show when={props.primitive.kind === "comparison_table"}>
        <ComparisonTableView
          primitive={props.primitive as Extract<Tier1Primitive, { kind: "comparison_table" }>}
        />
      </Show>
      <Show when={props.primitive.kind === "decision_matrix"}>
        <DecisionMatrixView
          primitive={props.primitive as Extract<Tier1Primitive, { kind: "decision_matrix" }>}
        />
      </Show>
      <Show when={props.primitive.kind === "bar_line_chart"}>
        <BarLineChartView
          primitive={props.primitive as Extract<Tier1Primitive, { kind: "bar_line_chart" }>}
        />
      </Show>
      <Show when={props.primitive.kind === "checklist_card"}>
        <ChecklistCardView
          primitive={props.primitive as Extract<Tier1Primitive, { kind: "checklist_card" }>}
          onChecklistChange={props.onChecklistChange}
        />
      </Show>
    </div>
  );
}
