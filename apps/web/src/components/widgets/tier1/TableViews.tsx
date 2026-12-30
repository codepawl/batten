import { createMemo, For, Show } from "solid-js";
import type { Tier1Primitive } from "@batten/protocol";
import { CheckCircleIcon } from "../../Icons";
import { WidgetIcon } from "./WidgetIcon";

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

export function KpiStripView(props: {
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

export function ComparisonTableView(props: {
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

export function DecisionMatrixView(props: {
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
