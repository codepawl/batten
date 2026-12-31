import { For, Show } from "solid-js";
import type { DiffCommentItem, ReviewCommentScope } from "../../lib/types";
import { CloseIcon, CommentIcon } from "../Icons";

export interface InlineCommentComposerProps {
  targetLabel: string;
  scope: ReviewCommentScope;
  selectedText?: string;
  alternateLabel?: string;
  onToggleScope?: () => void;
  draft: string;
  onInput: (next: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}

function truncateExcerpt(text: string, maxChars = 64): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxChars) {
    return collapsed;
  }
  return `${collapsed.slice(0, maxChars - 1).trimEnd()}…`;
}

export function InlineCommentComposer(props: InlineCommentComposerProps) {
  return (
    <form
      data-inline-comment-composer="true"
      onSubmit={(event) => {
        event.preventDefault();
        props.onSubmit();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          props.onCancel();
        }
      }}
      onClick={(event) => event.stopPropagation()}
      class="mx-2 my-1.5 rounded-control border border-line bg-surface p-2 flex flex-col gap-1.5 font-sans shadow-viewport"
    >
      <div class="flex items-center justify-between gap-2 min-w-0">
        <div class="flex items-center gap-1.5 min-w-0">
          <span class="inline-flex items-center gap-1 rounded-chip bg-info/12 text-info px-1.5 py-0.5 text-[10.5px] font-medium shrink-0">
            <CommentIcon class="w-2.5 h-2.5 shrink-0" />
            <span>{props.targetLabel}</span>
          </span>
          <Show when={props.scope === "selection" && props.selectedText}>
            <span
              class="font-mono text-[10.5px] text-muted truncate"
              title={props.selectedText}
            >
              "{truncateExcerpt(props.selectedText!)}"
            </span>
          </Show>
        </div>
        <Show when={props.alternateLabel && props.onToggleScope}>
          <button
            type="button"
            data-toggle-comment-scope="true"
            onClick={props.onToggleScope}
            class="px-2 py-0.5 rounded-pill bg-surface-2 hover:bg-surface-hover text-[10.5px] font-medium text-muted hover:text-fg transition-colors whitespace-nowrap shrink-0"
          >
            {props.alternateLabel}
          </button>
        </Show>
      </div>
      <div class="flex items-center gap-1.5">
        <input
          type="text"
          autofocus
          value={props.draft}
          onInput={(event) => props.onInput(event.currentTarget.value)}
          placeholder={`Comment on ${props.targetLabel}...`}
          class="flex-1 min-w-0 h-7 rounded-control border border-line bg-surface-2/50 px-2.5 text-[12px] text-fg placeholder:text-subtle outline-none focus:border-fg/40"
        />
        <button
          type="submit"
          disabled={!props.draft.trim()}
          class="h-7 px-3 rounded-pill bg-action text-action-fg text-[11.5px] font-medium disabled:opacity-40 shrink-0 hover:opacity-90 transition-opacity"
        >
          Add
        </button>
        <button
          type="button"
          onClick={props.onCancel}
          class="h-7 px-2.5 rounded-pill bg-surface-2 hover:bg-surface-hover text-muted hover:text-fg text-[11.5px] shrink-0 transition-colors"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

export function InlineSavedCommentsList(props: {
  comments: DiffCommentItem[];
  onRemove: (id: string) => void;
}) {
  return (
    <Show when={props.comments.length > 0}>
      <div class="mx-2 my-1 flex flex-col gap-1 font-sans">
        <For each={props.comments}>
          {(item) => {
            const rangeText = () =>
              item.lineNumber > 0
                ? item.lineEnd && item.lineEnd > item.lineNumber
                  ? `L${item.lineNumber}-${item.lineEnd}`
                  : `L${item.lineNumber}`
                : item.blockLabel || "Block";
            return (
              <div
                data-inline-saved-comment="true"
                class="rounded-control bg-info/8 px-2.5 py-1.5 flex items-start justify-between gap-2 text-[11.5px] text-fg"
                style={{ "box-shadow": "inset 2px 0 0 var(--info)" }}
              >
                <div class="min-w-0 flex-1 flex flex-col gap-0.5">
                  <div class="flex items-center gap-1.5 min-w-0">
                    <span class="font-mono text-[10.5px] font-medium text-info shrink-0">
                      {rangeText()}
                    </span>
                    <Show when={item.scope === "block" && item.blockLabel && item.blockLabel !== rangeText()}>
                      <span class="text-[10.5px] text-muted truncate">{item.blockLabel}</span>
                    </Show>
                    <Show when={item.scope === "selection" && item.selectedText}>
                      <span class="font-mono text-[10.5px] text-muted truncate">
                        "{truncateExcerpt(item.selectedText!, 48)}"
                      </span>
                    </Show>
                  </div>
                  <p class="m-0 text-[12px] text-fg leading-snug break-words">{item.comment}</p>
                </div>
                <button
                  type="button"
                  aria-label="Remove comment"
                  title="Remove comment"
                  onClick={() => props.onRemove(item.id)}
                  class="w-5 h-5 rounded-control text-muted hover:text-bad hover:bg-surface-hover flex items-center justify-center shrink-0 transition-colors"
                >
                  <CloseIcon class="w-3 h-3" />
                </button>
              </div>
            );
          }}
        </For>
      </div>
    </Show>
  );
}
