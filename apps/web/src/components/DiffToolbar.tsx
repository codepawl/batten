import { Show } from "solid-js";
import { SplitColumnsIcon, UnifiedDiffIcon, WrapTextIcon } from "./Icons";

export type DiffViewMode = "unified" | "split";

interface DiffToolbarProps {
  viewMode: DiffViewMode;
  splitTooNarrow?: boolean;
  splitAutoUnified?: boolean;
  hasFormattingNoise: boolean;
  hideFormatting: boolean;
  effectiveWrapLines: boolean;
  onChangeViewMode: (nextMode: DiffViewMode) => void;
  onToggleHideFormatting: () => void;
  onToggleWrapLines: () => void;
}

export function DiffToolbar(props: DiffToolbarProps) {
  return (
    <div class="flex items-center justify-between gap-2 px-0.5 text-[11px] select-none">
      <div class="flex items-center gap-0.5 p-0.5 rounded-pill bg-surface-2/80">
        <button
          type="button"
          aria-pressed={props.viewMode === "unified" || Boolean(props.splitTooNarrow)}
          title="Show unified single-column diff"
          onClick={() => props.onChangeViewMode("unified")}
          class={`px-2 py-0.5 rounded-pill font-medium inline-flex items-center gap-1 transition-colors ${
            props.viewMode === "unified" || props.splitTooNarrow
              ? "bg-surface text-fg shadow-viewport"
              : "text-muted hover:text-fg"
          }`}
        >
          <UnifiedDiffIcon class="w-3 h-3 shrink-0" />
          <span>Unified</span>
        </button>
        <button
          type="button"
          disabled={Boolean(props.splitTooNarrow)}
          aria-pressed={props.viewMode === "split" && !props.splitTooNarrow}
          title={
            props.splitTooNarrow
              ? "Widen panel past 520px to enable side-by-side split diff"
              : "Show side-by-side split diff"
          }
          onClick={() => props.onChangeViewMode("split")}
          class={`px-2 py-0.5 rounded-pill font-medium inline-flex items-center gap-1 transition-colors disabled:opacity-45 disabled:cursor-not-allowed ${
            props.viewMode === "split" && !props.splitTooNarrow
              ? "bg-surface text-fg shadow-viewport"
              : "text-muted hover:text-fg"
          }`}
        >
          <SplitColumnsIcon class="w-3 h-3 shrink-0" />
          <span>Split</span>
        </button>
      </div>
      <div class="flex items-center gap-1.5">
        <Show when={props.hasFormattingNoise}>
          <button
            type="button"
            aria-pressed={props.hideFormatting}
            title={
              props.hideFormatting
                ? "Show formatting-only and import-reorder hunks"
                : "Hide formatting-only and import-reorder hunks"
            }
            onClick={props.onToggleHideFormatting}
            class={`h-6 px-2 rounded-control text-[11px] transition-colors ${
              props.hideFormatting
                ? "bg-surface-hover text-fg font-medium"
                : "text-muted hover:text-fg hover:bg-surface-2"
            }`}
          >
            {props.hideFormatting ? "Show formatting" : "Hide formatting"}
          </button>
        </Show>
        <button
          type="button"
          aria-pressed={props.effectiveWrapLines}
          title={props.effectiveWrapLines ? "Disable line wrapping" : "Wrap long lines"}
          onClick={props.onToggleWrapLines}
          class={`h-6 px-2 rounded-control text-[11px] inline-flex items-center gap-1 transition-colors ${
            props.effectiveWrapLines
              ? "bg-surface-hover text-fg font-medium"
              : "text-muted hover:text-fg hover:bg-surface-2"
          }`}
        >
          <WrapTextIcon class="w-3 h-3 shrink-0" />
          <span>Wrap</span>
        </button>
      </div>
    </div>
  );
}
