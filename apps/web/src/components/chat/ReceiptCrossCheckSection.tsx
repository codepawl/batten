import { For, Show } from "solid-js";
import type { TurnReceiptCrossCheckView } from "../../lib/types";

export function ReceiptCrossCheckSection(props: {
  crossCheck: TurnReceiptCrossCheckView;
  escalation?: { fromModel: string; toModel: string; reason: string };
}) {
  return (
    <div class="pt-2 mt-0.5 flex flex-col gap-1">
      <Show when={props.escalation}>
        {(esc) => (
          <div class="text-[11px] font-sans text-warn">
            Escalated from <span class="font-mono">{esc().fromModel}</span> to{" "}
            <span class="font-mono">{esc().toModel}</span> ({esc().reason.replaceAll("_", " ")})
          </div>
        )}
      </Show>
      <div class="flex items-center justify-between gap-2 font-sans">
        <span class="text-subtle font-medium">Cross-Check</span>
        <span
          class={`text-[11px] font-medium ${
            props.crossCheck.verdict === "clean"
              ? "text-ok"
              : props.crossCheck.verdict === "bug"
                ? props.crossCheck.autoFixed
                  ? "text-ok"
                  : "text-warn"
                : "text-muted"
          }`}
        >
          {props.crossCheck.checkerModel} ({props.crossCheck.verdict}
          {props.crossCheck.autoFixed ? ", fixed" : ""})
        </span>
      </div>
      <span class="text-muted font-sans">{props.crossCheck.summary}</span>
      <Show when={(props.crossCheck.findings ?? []).length > 0}>
        <div class="flex flex-col gap-0.5">
          <For each={props.crossCheck.findings ?? []}>
            {(finding) => (
              <span
                class={
                  finding.severity === "high"
                    ? "text-bad"
                    : finding.severity === "medium"
                      ? "text-warn"
                      : "text-muted"
                }
              >
                [{finding.severity}] {finding.file ?? "diff"}
                {finding.line ? `:${finding.line}` : ""}: {finding.summary}
              </span>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}
