import { Show } from "solid-js";
import type { Tier1Primitive } from "@batten/protocol";
import { BarLineChartView } from "./BarLineChartView";
import { ChecklistCardView } from "./ChecklistCardView";
import { ComparisonTableView, DecisionMatrixView, KpiStripView } from "./TableViews";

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
