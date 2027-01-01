import { createMemo, createSignal, For, Show } from "solid-js";
import {
  computeLogBarWidthPercent,
  formatTraceRow,
  matchesTraceFilter,
  type TraceFilterMode,
  type TraceStatus,
} from "../lib/trace-format";
import { battenStore } from "../state/store";
import { ChevronDownIcon, RetryIcon } from "./Icons";
import { LatencyPlot } from "./UsageChart";

function formatUsdCompact(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value <= 0) {
    return "$0";
  }
  if (value < 0.001) {
    return "<$0.001";
  }
  if (value < 0.1) {
    return `$${value.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")}`;
  }
  return `$${value.toFixed(2)}`;
}

function statusDotClass(status: TraceStatus): string {
  if (status === "ok") return "bg-ok";
  if (status === "warn") return "bg-warn";
  if (status === "bad") return "bg-bad";
  return "bg-subtle";
}

function statusTextClass(status: TraceStatus): string {
  if (status === "ok") return "text-ok";
  if (status === "warn") return "text-warn";
  if (status === "bad") return "text-bad";
  return "text-muted";
}

function formatTraceTimestamp(timestamp: string): string {
  const parsed = new Date(timestamp);
  if (Number.isNaN(parsed.getTime())) {
    return timestamp;
  }
  return parsed.toLocaleTimeString([], {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function formatJudgeFooterLabel(label: string | null | undefined): string {
  const cleaned = (label ?? "").trim();
  if (!cleaned) {
    return "Safety judge";
  }
  return cleaned
    .replace(/\s*\([^()]*\)\s*$/, "")
    .replace(/^Mistralai\s+/i, "")
    .trim() || cleaned;
}

const FILTER_OPTIONS: Array<{ id: TraceFilterMode; label: string }> = [
  { id: "all", label: "All" },
  { id: "slow", label: "Slow" },
  { id: "issues", label: "Issues" },
];

export function TracePanel() {
  const [filterMode, setFilterMode] = createSignal<TraceFilterMode>("all");
  const [expandedKey, setExpandedKey] = createSignal<string | null>(null);

  const isInitialLoading = createMemo(
    () => battenStore.state.tracesLoading && battenStore.state.traces.length === 0,
  );

  const recentTraces = createMemo(() =>
    [...battenStore.state.traces].reverse().slice(0, 60),
  );

  const filteredTraces = createMemo(() => {
    const mode = filterMode();
    return recentTraces().filter((entry) => matchesTraceFilter(entry, mode));
  });

  const maxTraceMs = createMemo(() =>
    Math.max(
      1,
      ...recentTraces().map((trace) =>
        typeof trace.durationMs === "number" ? trace.durationMs : 0,
      ),
    ),
  );

  return (
    <div class="flex-1 overflow-y-auto p-3 flex flex-col gap-2 batten-scroll-contain min-h-0 select-text">
      <div class="flex items-center justify-between gap-2 shrink-0">
        <div class="flex items-center gap-0.5 p-0.5 rounded-pill bg-surface-2/80">
          <button
            type="button"
            aria-pressed={battenStore.state.traceScope === "thread"}
            title="Show traces for the current thread only"
            onClick={() => battenStore.setTraceScope("thread")}
            class={`px-2.5 py-1 rounded-pill text-[11.5px] font-medium transition-colors whitespace-nowrap ${
              battenStore.state.traceScope === "thread"
                ? "bg-surface text-fg shadow-viewport"
                : "text-muted hover:text-fg"
            }`}
          >
            This thread
          </button>
          <button
            type="button"
            aria-pressed={battenStore.state.traceScope === "all"}
            title="Show traces across all threads"
            onClick={() => battenStore.setTraceScope("all")}
            class={`px-2.5 py-1 rounded-pill text-[11.5px] font-medium transition-colors whitespace-nowrap ${
              battenStore.state.traceScope === "all"
                ? "bg-surface text-fg shadow-viewport"
                : "text-muted hover:text-fg"
            }`}
          >
            All
          </button>
        </div>
        <button
          type="button"
          aria-label="Refresh traces"
          title="Refresh traces"
          onClick={() => void battenStore.refreshTraces(battenStore.state.activeThreadId ?? undefined)}
          class="w-7 h-7 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors shrink-0"
        >
          <RetryIcon class={`w-3.5 h-3.5 ${battenStore.state.tracesLoading ? "animate-spin" : ""}`} />
        </button>
      </div>

      <Show
        when={!isInitialLoading()}
        fallback={
          <div class="flex flex-col gap-2" aria-busy="true" aria-label="Loading traces">
            <div class="h-14 rounded-card batten-skeleton-bar shrink-0" />
            <For each={["58%", "74%", "48%", "66%"]}>
              {(nameWidth) => (
                <div class="rounded-control bg-surface-2/60 px-2 py-2 flex flex-col gap-1.5">
                  <div class="flex items-center justify-between gap-3">
                    <div class="h-2.5 rounded-[4px] batten-skeleton-bar" style={{ width: nameWidth }} />
                    <div class="h-2.5 w-9 rounded-[4px] batten-skeleton-bar shrink-0" />
                  </div>
                  <div class="h-2 w-2/5 rounded-[4px] batten-skeleton-bar" />
                </div>
              )}
            </For>
          </div>
        }
      >
        <div class="flex flex-col gap-2 batten-fade-in">
          <Show
            when={
              battenStore.state.traceSummary &&
              (battenStore.state.traceSummary.totalDecisions > 0 ||
                battenStore.state.traceSummary.judge.calls > 0)
            }
          >
            {(() => {
              const summary = () => battenStore.state.traceSummary!;
              const total = () => Math.max(1, summary().totalDecisions);
              const pct = (count: number) => `${(count / total()) * 100}%`;
              return (
                <div class="rounded-card border border-line bg-surface p-2.5 flex flex-col gap-2">
                  <div class="flex items-center justify-between gap-2">
                    <span class="text-[12px] font-medium text-fg">Safety funnel</span>
                    <span class="text-[11.5px] font-mono tabular-nums text-ok">
                      {summary().autoHandledPercent}% auto
                    </span>
                  </div>
                  <div class="grid grid-cols-4 gap-1.5">
                    <div class="rounded-control bg-surface-2/60 px-2 py-1.5 flex flex-col gap-0.5 min-w-0">
                      <span class="text-[10.5px] text-muted truncate">L1 fast</span>
                      <span class="text-[13px] font-semibold font-mono tabular-nums text-fg leading-none">
                        {summary().layer1Count}
                      </span>
                      <span class="text-[11px] font-mono tabular-nums text-subtle">
                        {summary().avgLayer1Ms !== null ? `${summary().avgLayer1Ms}ms` : "0ms"}
                      </span>
                    </div>
                    <div class="rounded-control bg-surface-2/60 px-2 py-1.5 flex flex-col gap-0.5 min-w-0">
                      <span class="text-[10.5px] text-muted truncate">L2 nudge</span>
                      <span class="text-[13px] font-semibold font-mono tabular-nums text-fg leading-none">
                        {summary().layer2Count}
                      </span>
                      <span class="text-[11px] font-mono tabular-nums text-subtle">self-fix</span>
                    </div>
                    <div class="rounded-control bg-surface-2/60 px-2 py-1.5 flex flex-col gap-0.5 min-w-0">
                      <span class="text-[10.5px] text-muted truncate">Judge</span>
                      <span class="text-[13px] font-semibold font-mono tabular-nums text-fg leading-none">
                        {summary().judge.calls}
                      </span>
                      <span class="text-[11px] font-mono tabular-nums text-subtle truncate">
                        {summary().judge.cacheHits > 0
                          ? `${summary().judge.cacheHits} cached`
                          : summary().judge.avgLatencyMs !== null
                            ? `${summary().judge.avgLatencyMs}ms`
                            : "idle"}
                      </span>
                    </div>
                    <div class="rounded-control bg-surface-2/60 px-2 py-1.5 flex flex-col gap-0.5 min-w-0">
                      <span class="text-[10.5px] text-muted truncate">Manual</span>
                      <span class="text-[13px] font-semibold font-mono tabular-nums text-fg leading-none">
                        {summary().layer3ManualCount}
                      </span>
                      <span class="text-[11px] font-mono tabular-nums text-subtle">asked</span>
                    </div>
                  </div>
                  <Show when={summary().totalDecisions > 0}>
                    <div class="h-1.5 w-full rounded-pill bg-surface-2 overflow-hidden flex">
                      <div class="h-full bg-ok/75" style={{ width: pct(summary().layer1Count) }} />
                      <div class="h-full bg-warn/75" style={{ width: pct(summary().layer2Count) }} />
                      <div class="h-full bg-fg/45" style={{ width: pct(summary().layer3JudgeCount) }} />
                      <div class="h-full bg-bad/65" style={{ width: pct(summary().layer3ManualCount) }} />
                    </div>
                  </Show>
                  <Show when={summary().judge.calls > 0}>
                    <div
                      class="flex items-center justify-between gap-2 text-[10.5px] text-muted min-w-0 overflow-hidden"
                      title={`Background safety classifier (${summary().judge.lastModelLabel ?? "Safety judge"}). Your main chat model is unchanged.`}
                    >
                      <div class="flex flex-1 items-center gap-1.5 min-w-0 overflow-hidden">
                        <span class="rounded-chip bg-surface-2 px-1.5 py-0.5 text-[11px] font-sans font-medium text-muted shrink-0">
                          Auto-judge
                        </span>
                        <span class="font-mono truncate min-w-0">
                          {formatJudgeFooterLabel(summary().judge.lastModelLabel)}
                        </span>
                      </div>
                      <span class="font-mono tabular-nums shrink-0 whitespace-nowrap">
                        {summary().judge.inputTokens + summary().judge.outputTokens} tok
                        {", "}
                        {summary().judge.apiCalls > 0
                          ? formatUsdCompact(summary().judge.estimatedCostUsd)
                          : "local $0"}
                        {summary().judge.errors > 0 ? `, ${summary().judge.errors} err` : ""}
                      </span>
                    </div>
                  </Show>
                </div>
              );
            })()}
          </Show>

          <LatencyPlot traces={battenStore.state.traces} />

          <Show
            when={recentTraces().length > 0}
            fallback={<div class="text-[12.5px] text-subtle p-2">No trace events yet</div>}
          >
            <div class="flex items-center justify-between gap-2 pt-0.5">
              <div class="flex items-center gap-1" role="group" aria-label="Filter trace events">
                <For each={FILTER_OPTIONS}>
                  {(option) => (
                    <button
                      type="button"
                      aria-pressed={filterMode() === option.id}
                      onClick={() => {
                        setFilterMode(option.id);
                        setExpandedKey(null);
                      }}
                      class={`h-6 px-2.5 rounded-pill text-[11px] font-medium transition-colors whitespace-nowrap ${
                        filterMode() === option.id
                          ? "bg-action text-action-fg"
                          : "bg-surface-2/80 text-muted hover:text-fg"
                      }`}
                    >
                      {option.label}
                    </button>
                  )}
                </For>
              </div>
              <span class="text-[11px] font-mono tabular-nums text-subtle whitespace-nowrap">
                {filteredTraces().length} {filteredTraces().length === 1 ? "event" : "events"}
              </span>
            </div>

            <Show
              when={filteredTraces().length > 0}
              fallback={<div class="text-[12px] text-subtle px-2 py-3">No matching trace events</div>}
            >
              <div class="flex flex-col gap-0.5">
                <For each={filteredTraces()}>
                  {(entry, index) => {
                    const rowKey = () => `${entry.timestamp}-${index()}`;
                    const formatted = () => formatTraceRow(entry);
                    const isExpanded = () => expandedKey() === rowKey();
                    const barWidth = () => computeLogBarWidthPercent(entry.durationMs, maxTraceMs());
                    return (
                      <div class="min-w-0">
                        <button
                          type="button"
                          aria-expanded={isExpanded()}
                          onClick={() =>
                            setExpandedKey((current) => (current === rowKey() ? null : rowKey()))
                          }
                          class={`w-full text-left rounded-control px-2 py-1.5 flex flex-col gap-0.5 transition-colors ${
                            isExpanded() ? "bg-surface-2/80" : "hover:bg-surface-2/60"
                          }`}
                        >
                          <div class="flex items-center justify-between gap-2 min-w-0">
                            <div class="flex items-center gap-1.5 min-w-0">
                              <span
                                class={`w-1.5 h-1.5 rounded-pill shrink-0 ${statusDotClass(formatted().status)}`}
                                aria-hidden="true"
                              />
                              <span
                                class={`text-[11px] font-semibold shrink-0 ${statusTextClass(formatted().status)}`}
                              >
                                {formatted().outcomeLabel}
                              </span>
                              <span class="text-[11.5px] font-medium text-fg truncate">
                                {formatted().title}
                              </span>
                            </div>
                            <div class="flex items-center gap-1 shrink-0">
                              <span class="text-[11px] font-mono tabular-nums text-subtle">
                                {formatted().durationLabel}
                              </span>
                              <ChevronDownIcon
                                class={`w-3 h-3 text-subtle transition-transform ${
                                  isExpanded() ? "rotate-180" : ""
                                }`}
                              />
                            </div>
                          </div>
                          <Show when={formatted().subtitle || barWidth() > 0}>
                            <div class="pl-3 flex items-center justify-between gap-2 min-w-0">
                              <span
                                class="text-[11px] text-muted truncate"
                                title={formatted().subtitle}
                              >
                                {formatted().subtitle}
                              </span>
                              <Show when={barWidth() > 0}>
                                <span
                                  class="w-12 h-0.5 rounded-pill bg-surface-2 overflow-hidden shrink-0"
                                  aria-hidden="true"
                                >
                                  <span
                                    class={`block h-full rounded-pill ${statusDotClass(formatted().status)}`}
                                    style={{ width: `${barWidth()}%` }}
                                  />
                                </span>
                              </Show>
                            </div>
                          </Show>
                        </button>
                        <Show when={isExpanded()}>
                          <div class="ml-3 mr-1 mt-1 mb-1.5 rounded-control border border-line bg-code-bg px-2.5 py-2 font-mono text-[10.5px] flex flex-col gap-1">
                            <div class="flex gap-2 min-w-0">
                              <span class="text-subtle w-14 shrink-0">kind</span>
                              <span class="text-fg break-all">{entry.kind}</span>
                            </div>
                            <Show when={entry.outcome}>
                              <div class="flex gap-2 min-w-0">
                                <span class="text-subtle w-14 shrink-0">outcome</span>
                                <span class="text-fg break-all">{entry.outcome}</span>
                              </div>
                            </Show>
                            <Show when={entry.rule}>
                              <div class="flex gap-2 min-w-0">
                                <span class="text-subtle w-14 shrink-0">rule</span>
                                <span class="text-fg break-all">{entry.rule}</span>
                              </div>
                            </Show>
                            <Show when={entry.detail}>
                              <div class="flex gap-2 min-w-0">
                                <span class="text-subtle w-14 shrink-0">detail</span>
                                <span class="text-fg break-words">{entry.detail}</span>
                              </div>
                            </Show>
                            <Show when={entry.error}>
                              <div class="flex gap-2 min-w-0">
                                <span class="text-subtle w-14 shrink-0">error</span>
                                <span class="text-bad break-words">{entry.error}</span>
                              </div>
                            </Show>
                            <Show when={entry.durationMs !== undefined}>
                              <div class="flex gap-2 min-w-0">
                                <span class="text-subtle w-14 shrink-0">duration</span>
                                <span class="text-fg tabular-nums">{entry.durationMs}ms</span>
                              </div>
                            </Show>
                            <div class="flex gap-2 min-w-0">
                              <span class="text-subtle w-14 shrink-0">time</span>
                              <span class="text-muted tabular-nums">
                                {formatTraceTimestamp(entry.timestamp)}
                              </span>
                            </div>
                          </div>
                        </Show>
                      </div>
                    );
                  }}
                </For>
              </div>
            </Show>
          </Show>
        </div>
      </Show>
    </div>
  );
}
