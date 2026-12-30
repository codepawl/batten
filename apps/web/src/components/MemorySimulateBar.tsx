import { For, Show } from "solid-js";
import type { MemoryGraphNodeId } from "../lib/memory-graph";
import type { MemorySimulationResult } from "../lib/memory-simulate";
import { CloseIcon, RetryIcon } from "./Icons";

export interface MemorySimulateBarProps {
  prompt: string;
  suggestions: string[];
  result: MemorySimulationResult | null;
  animatingStage: number;
  onPromptChange: (value: string) => void;
  onRun: (promptOverride?: string) => void;
  onReplay: () => void;
  onClear: () => void;
  onClose: () => void;
  onSelectNode: (id: MemoryGraphNodeId) => void;
}

export function MemorySimulateBar(props: MemorySimulateBarProps) {
  return (
    <div
      data-memory-simulate-bar="true"
      class="px-3.5 py-2.5 bg-surface-2/40 flex flex-col gap-2"
    >
      <div class="flex flex-wrap items-center gap-2">
        <input
          type="text"
          value={props.prompt}
          data-sim-input="true"
          placeholder="Try a sample message to trace memory flow..."
          onInput={(event) => props.onPromptChange(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              props.onRun();
            } else if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              props.onClose();
            }
          }}
          class="flex-1 min-w-[180px] h-8 rounded-pill border border-line bg-surface px-3.5 text-[12.5px] text-fg placeholder:text-subtle focus:outline-none focus:border-fg"
        />
        <button
          type="button"
          data-sim-run="true"
          onClick={() => props.onRun()}
          class="h-8 rounded-pill bg-action text-action-fg px-3.5 text-[12px] font-medium hover:opacity-90 transition-opacity shrink-0"
        >
          Run
        </button>
        <Show when={props.result}>
          <button
            type="button"
            title="Replay flow animation"
            onClick={() => props.onReplay()}
            class="h-8 rounded-pill bg-surface border border-line hover:bg-surface-hover px-2.5 text-[12px] font-medium text-fg flex items-center gap-1 transition-colors shrink-0"
          >
            <RetryIcon class="w-3.5 h-3.5" />
            <span class="hidden sm:inline">Replay</span>
          </button>
          <button
            type="button"
            onClick={() => props.onClear()}
            class="h-8 rounded-pill px-2.5 text-[12px] text-muted hover:text-fg hover:bg-surface-2 transition-colors shrink-0"
          >
            Clear
          </button>
        </Show>
        <button
          type="button"
          aria-label="Close simulator"
          title="Close simulator"
          onClick={() => props.onClose()}
          class="w-7 h-7 rounded-pill text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors shrink-0"
        >
          <CloseIcon class="w-3.5 h-3.5" />
        </button>
      </div>

      <Show when={!props.result && props.suggestions.length > 0}>
        <div class="flex flex-wrap items-center gap-1.5">
          <span class="text-[11px] text-subtle mr-0.5">Try:</span>
          <For each={props.suggestions}>
            {(suggestion) => (
              <button
                type="button"
                onClick={() => {
                  props.onPromptChange(suggestion);
                  props.onRun(suggestion);
                }}
                class="h-6 rounded-pill bg-surface border border-line hover:border-fg/35 hover:bg-surface-hover px-2.5 text-[11px] text-muted hover:text-fg transition-colors truncate max-w-[260px]"
              >
                {suggestion}
              </button>
            )}
          </For>
        </div>
      </Show>

      <Show when={props.result}>
        {(res) => (
          <div data-sim-summary="true" class="flex flex-wrap items-center gap-1.5">
            <For each={res().steps}>
              {(step, idx) => {
                const reached = () => step.stage <= props.animatingStage;
                const active = () => step.status !== "skipped" && reached();
                return (
                  <>
                    <Show when={idx() > 0}>
                      <span class="text-[11px] text-subtle select-none" aria-hidden="true">
                        →
                      </span>
                    </Show>
                    <button
                      type="button"
                      title={step.detail}
                      onClick={() => props.onSelectNode(step.nodeId)}
                      class={`h-6 rounded-pill px-2.5 text-[11px] font-medium flex items-center gap-1.5 transition-colors ${
                        active()
                          ? step.status === "cached"
                            ? "bg-info/15 text-info"
                            : "bg-ok/15 text-ok"
                          : "bg-surface text-subtle"
                      }`}
                    >
                      <span>{step.stage}. {step.label}</span>
                      <span class="font-mono tabular-nums opacity-85">
                        {step.status === "skipped" ? "skip" : `~${step.tokens} tok`}
                      </span>
                    </button>
                  </>
                );
              }}
            </For>
            <Show when={res().candidateMatches.length > 0}>
              <span class="text-[11px] text-warn ml-1">
                {res().candidateMatches.length} pending match (not injected yet)
              </span>
            </Show>
          </div>
        )}
      </Show>
    </div>
  );
}
