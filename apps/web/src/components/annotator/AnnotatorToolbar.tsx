import { Show } from "solid-js";
import { CloseIcon, GridIcon, HandIcon, ImageIcon } from "../Icons";
import type { AnnotatorTool } from "./helpers";

export function AnnotatorHeader(props: {
  name: string;
  annotationCount: number;
  onClose: () => void;
}) {
  return (
    <div class="h-11 px-4 flex items-center justify-between gap-3 shrink-0">
      <div class="flex items-center gap-2 min-w-0">
        <ImageIcon class="w-4 h-4 text-info shrink-0" />
        <span class="text-[13px] font-medium truncate" title={props.name}>
          {props.name}
        </span>
        <Show when={props.annotationCount > 0}>
          <span class="text-[12px] text-info tabular-nums shrink-0 pl-1">
            {props.annotationCount}{" "}
            {props.annotationCount === 1 ? "Comment" : "Comments"}
          </span>
        </Show>
      </div>
      <button
        type="button"
        aria-label="Close annotator"
        title="Close (Esc)"
        onClick={() => props.onClose()}
        class="w-7 h-7 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors shrink-0"
      >
        <CloseIcon class="w-4 h-4" />
      </button>
    </div>
  );
}

export function AnnotatorToolbar(props: {
  tool: AnnotatorTool;
  showGrid: boolean;
  zoom: number;
  displayDimensions: string;
  onSetTool: (tool: AnnotatorTool) => void;
  onToggleGrid: () => void;
  onAdjustZoom: (delta: number) => void;
  onFit: () => void;
  onResetZoom: () => void;
}) {
  return (
    <div class="h-10 px-4 bg-surface-2/55 flex items-center justify-between gap-3 shrink-0">
      <div class="flex items-center gap-1">
        <button
          type="button"
          onClick={() => props.onSetTool("annotate")}
          class={`rounded-control px-2.5 py-1 text-[12px] font-medium transition-colors ${
            props.tool === "annotate"
              ? "bg-surface text-fg border border-line"
              : "text-muted hover:text-fg hover:bg-surface-2"
          }`}
        >
          Annotate
        </button>
        <button
          type="button"
          onClick={() => props.onSetTool("pan")}
          class={`rounded-control px-2.5 py-1 text-[12px] font-medium inline-flex items-center gap-1.5 transition-colors ${
            props.tool === "pan"
              ? "bg-surface text-fg border border-line"
              : "text-muted hover:text-fg hover:bg-surface-2"
          }`}
        >
          <HandIcon class="w-3.5 h-3.5" />
          <span>Pan</span>
        </button>
        <button
          type="button"
          aria-pressed={props.showGrid}
          onClick={() => props.onToggleGrid()}
          class={`rounded-control px-2.5 py-1 text-[12px] font-medium inline-flex items-center gap-1.5 transition-colors ${
            props.showGrid
              ? "bg-surface text-fg border border-line"
              : "text-muted hover:text-fg hover:bg-surface-2"
          }`}
        >
          <GridIcon class="w-3.5 h-3.5" />
          <span>Grid</span>
        </button>
      </div>

      <div class="flex items-center gap-1 text-[12px] tabular-nums">
        <button
          type="button"
          aria-label="Zoom out"
          onClick={() => props.onAdjustZoom(-0.2)}
          class="w-6 h-6 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
        >
          -
        </button>
        <span class="min-w-[44px] text-center font-mono text-[11.5px] text-fg">
          {Math.round(props.zoom * 100)}%
        </span>
        <button
          type="button"
          aria-label="Zoom in"
          onClick={() => props.onAdjustZoom(0.2)}
          class="w-6 h-6 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
        >
          +
        </button>
        <button
          type="button"
          onClick={() => props.onFit()}
          class="rounded-control px-2 py-0.5 text-[11.5px] text-muted hover:text-fg hover:bg-surface-2 transition-colors ml-1"
        >
          Fit
        </button>
        <button
          type="button"
          onClick={() => props.onResetZoom()}
          class="rounded-control px-2 py-0.5 text-[11.5px] text-muted hover:text-fg hover:bg-surface-2 transition-colors"
        >
          1:1
        </button>
      </div>

      <span class="font-mono text-[11.5px] text-subtle tabular-nums min-w-[90px] text-right">
        {props.displayDimensions}
      </span>
    </div>
  );
}
