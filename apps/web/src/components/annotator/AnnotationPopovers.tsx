import type {
  ComposerImageAnnotation,
  ImageAnnotationRect,
} from "../../lib/image-annotations";
import { TrashIcon } from "../Icons";
import { MIN_ZOOM, popoverPositionStyle } from "./helpers";

export function DraftAnnotationPopover(props: {
  box: ImageAnnotationRect;
  badgeNumber: number;
  zoom: number;
  draftComment: string;
  saving: boolean;
  onInputRef: (element: HTMLTextAreaElement) => void;
  onCommentChange: (value: string) => void;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  return (
    <>
      <div
        class="absolute border-2 border-info bg-info/15 rounded-[4px] pointer-events-none"
        style={{
          left: `${props.box.x * 100}%`,
          top: `${props.box.y * 100}%`,
          width: `${props.box.width * 100}%`,
          height: `${props.box.height * 100}%`,
        }}
      >
        <span class="absolute -top-2.5 -left-2.5 w-5 h-5 rounded-pill bg-info text-action-fg text-[10.5px] font-semibold flex items-center justify-center shadow-sm">
          {props.badgeNumber}
        </span>
      </div>
      <div
        data-annotator-popover="true"
        onPointerDown={(event) => event.stopPropagation()}
        style={{
          ...popoverPositionStyle(props.box),
          transform: `scale(${1 / Math.max(MIN_ZOOM, props.zoom)})`,
          "transform-origin": "top left",
        }}
        class="absolute z-20 w-[348px] rounded-card border border-line bg-surface shadow-glass p-2.5 flex flex-col gap-2 cursor-default"
      >
        <textarea
          ref={props.onInputRef}
          rows={2}
          value={props.draftComment}
          placeholder="Leave a comment"
          onInput={(event) => props.onCommentChange(event.currentTarget.value)}
          onChange={(event) => props.onCommentChange(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              props.onSubmit();
            } else if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              props.onCancel();
            }
          }}
          class="w-full resize-none rounded-control bg-surface-2 px-2.5 py-2 text-[12.5px] text-fg placeholder:text-subtle focus:outline-none focus:ring-1 focus:ring-line"
        />
        <div class="flex items-center justify-between gap-3">
          <span class="font-mono text-[10.5px] text-muted whitespace-nowrap shrink-0 tabular-nums">
            {`${Math.round(props.box.x * 100)}%, ${Math.round(props.box.y * 100)}% (${Math.max(1, Math.round(props.box.width * 100))}% x ${Math.max(1, Math.round(props.box.height * 100))}%)`}
          </span>
          <div class="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => props.onCancel()}
              class="rounded-pill px-2.5 py-1 text-[12px] text-muted hover:text-fg hover:bg-surface-2 transition-colors whitespace-nowrap shrink-0"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!props.draftComment.trim() || props.saving}
              onClick={() => props.onSubmit()}
              class="rounded-pill bg-action text-action-fg px-3 py-1 text-[12px] font-medium hover:opacity-90 disabled:opacity-45 transition-opacity whitespace-nowrap shrink-0"
            >
              Add Comment
            </button>
          </div>
        </div>
      </div>
    </>
  );
}

export function SelectedAnnotationPopover(props: {
  entry: ComposerImageAnnotation;
  zoom: number;
  editingComment: string;
  onCommentChange: (value: string) => void;
  onDelete: () => void;
  onClose: () => void;
  onSave: () => void;
}) {
  return (
    <div
      data-annotator-popover="true"
      onPointerDown={(event) => event.stopPropagation()}
      style={{
        ...popoverPositionStyle(props.entry.rect),
        transform: `scale(${1 / Math.max(MIN_ZOOM, props.zoom)})`,
        "transform-origin": "top left",
      }}
      class="absolute z-20 w-[348px] rounded-card border border-line bg-surface shadow-glass p-2.5 flex flex-col gap-2 cursor-default"
    >
      <textarea
        rows={2}
        value={props.editingComment}
        onInput={(event) => props.onCommentChange(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            props.onSave();
          }
        }}
        class="w-full resize-none rounded-control bg-surface-2 px-2.5 py-2 text-[12.5px] text-fg focus:outline-none focus:ring-1 focus:ring-line"
      />
      <div class="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => props.onDelete()}
          class="rounded-pill px-2 py-1 text-[12px] text-bad hover:bg-bad/10 inline-flex items-center gap-1 transition-colors"
        >
          <TrashIcon class="w-3.5 h-3.5" />
          <span>Delete</span>
        </button>
        <div class="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => props.onClose()}
            class="rounded-pill px-2.5 py-1 text-[12px] text-muted hover:text-fg hover:bg-surface-2 transition-colors"
          >
            Close
          </button>
          <button
            type="button"
            disabled={!props.editingComment.trim()}
            onClick={() => props.onSave()}
            class="rounded-pill bg-action text-action-fg px-3 py-1 text-[12px] font-medium hover:opacity-90 disabled:opacity-45 transition-opacity"
          >
            Save
          </button>
        </div>
      </div>
    </div>
  );
}
