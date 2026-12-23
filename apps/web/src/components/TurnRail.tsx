import { createMemo, createSignal, For, Show } from "solid-js";
import { ArrowDownIcon, ArrowUpIcon } from "./Icons";

export interface TurnRailEntry {
  turnNumber: number;
  timelineIndex: number;
  nodeId: string;
  preview: string;
  hasDiff: boolean;
  diffCount: number;
  toolCount: number;
}

export function TurnRail(props: {
  entries: () => TurnRailEntry[];
  activeTurnIndex: () => number;
  onJumpToTurn: (timelineIndex: number, nodeId: string) => void;
  onJumpTop: () => void;
  onJumpBottom: () => void;
}) {
  const [hovered, setHovered] = createSignal(false);
  const [filterMode, setFilterMode] = createSignal<"all" | "edits">("all");

  const hasAnyDiff = createMemo(() => props.entries().some((entry) => entry.hasDiff));

  const visibleEntries = createMemo(() => {
    if (filterMode() === "edits" && hasAnyDiff()) {
      return props.entries().filter((entry) => entry.hasDiff);
    }
    return props.entries();
  });

  return (
    <Show when={props.entries().length >= 2}>
      <div
        class="hidden sm:flex absolute left-1.5 top-5 z-20 flex-col items-start"
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
      >
        <div
          role="navigation"
          aria-label="Conversation turns"
          class="py-1.5 px-1 flex flex-col items-start gap-1.5 cursor-pointer max-h-[calc(100%-32px)]"
        >
          <For each={props.entries()}>
            {(entry, index) => {
              const isActive = () => props.activeTurnIndex() === index();
              return (
                <button
                  type="button"
                  aria-label={`Jump to turn ${entry.turnNumber}`}
                  title={entry.preview || `Turn ${entry.turnNumber}`}
                  onClick={() => props.onJumpToTurn(entry.timelineIndex, entry.nodeId)}
                  class="group/tick py-0.5 pr-2 flex items-center justify-start focus:outline-none"
                >
                  <span
                    class={`h-[4px] rounded-pill transition-all duration-150 ${
                      isActive()
                        ? entry.hasDiff
                          ? "w-4 bg-info"
                          : "w-4 bg-fg/70"
                        : entry.hasDiff
                          ? "w-2 bg-info/45 group-hover/tick:w-3.5 group-hover/tick:bg-info/80"
                          : "w-2 bg-fg/22 group-hover/tick:w-3.5 group-hover/tick:bg-fg/55"
                    }`}
                  />
                </button>
              );
            }}
          </For>
        </div>

        <Show when={hovered()}>
          <div class="absolute left-full top-0 pl-2 z-30">
            <div class="w-[272px] rounded-card bg-surface border border-glass-border ring-1 ring-glass-ring shadow-glass p-1.5 flex flex-col gap-1">
              <div class="px-2 py-1 flex items-center justify-between gap-2">
                <span class="text-[11.5px] font-medium text-muted tabular-nums">
                  Turns ({props.entries().length})
                </span>
                <div class="flex items-center gap-1">
                  <Show when={hasAnyDiff()}>
                    <div class="flex items-center gap-0.5 p-0.5 rounded-pill bg-surface-2/80">
                      <button
                        type="button"
                        aria-pressed={filterMode() === "all"}
                        onClick={() => setFilterMode("all")}
                        class={`px-2 py-0.5 rounded-pill text-[11px] font-medium transition-colors ${
                          filterMode() === "all"
                            ? "bg-surface text-fg shadow-viewport"
                            : "text-muted hover:text-fg"
                        }`}
                      >
                        All
                      </button>
                      <button
                        type="button"
                        aria-pressed={filterMode() === "edits"}
                        onClick={() => setFilterMode("edits")}
                        class={`px-2 py-0.5 rounded-pill text-[11px] font-medium transition-colors ${
                          filterMode() === "edits"
                            ? "bg-surface text-fg shadow-viewport"
                            : "text-muted hover:text-fg"
                        }`}
                      >
                        Edits
                      </button>
                    </div>
                  </Show>
                  <button
                    type="button"
                    aria-label="Jump to top"
                    title="Top"
                    onClick={() => props.onJumpTop()}
                    class="w-6 h-6 rounded-pill text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
                  >
                    <ArrowUpIcon class="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    aria-label="Jump to latest"
                    title="Latest"
                    onClick={() => props.onJumpBottom()}
                    class="w-6 h-6 rounded-pill text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
                  >
                    <ArrowDownIcon class="w-3 h-3" />
                  </button>
                </div>
              </div>

              <div class="max-h-[264px] overflow-y-auto flex flex-col gap-0.5">
                <For each={visibleEntries()}>
                  {(entry) => {
                    const isActive = () =>
                      props.entries()[props.activeTurnIndex()]?.nodeId === entry.nodeId;
                    return (
                      <button
                        type="button"
                        onClick={() => props.onJumpToTurn(entry.timelineIndex, entry.nodeId)}
                        class={`w-full px-2 py-1.5 rounded-control flex items-center gap-2 text-left transition-colors ${
                          isActive()
                            ? "bg-surface-hover text-fg font-medium"
                            : "text-fg hover:bg-surface-2"
                        }`}
                      >
                        <span
                          class={`w-4 h-4 rounded-[4px] font-mono text-[10.5px] flex items-center justify-center shrink-0 ${
                            entry.hasDiff
                              ? "bg-info/15 text-info"
                              : "bg-surface-2 text-muted"
                          }`}
                        >
                          {entry.turnNumber}
                        </span>
                        <span class="flex-1 min-w-0 truncate text-[12px]">
                          {entry.preview || `Turn ${entry.turnNumber}`}
                        </span>
                        <Show when={entry.diffCount > 0}>
                          <span class="text-[10.5px] font-mono text-info shrink-0 tabular-nums">
                            {entry.diffCount} {entry.diffCount === 1 ? "file" : "files"}
                          </span>
                        </Show>
                        <Show when={entry.diffCount === 0 && entry.toolCount > 0}>
                          <span class="text-[10.5px] font-mono text-subtle shrink-0 tabular-nums">
                            {entry.toolCount} {entry.toolCount === 1 ? "tool" : "tools"}
                          </span>
                        </Show>
                      </button>
                    );
                  }}
                </For>
              </div>
            </div>
          </div>
        </Show>
      </div>
    </Show>
  );
}
