import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";
import { attachDismissHandlers } from "../../lib/dismiss";
import { formatReviewCommentRef } from "../../lib/review-comments";
import { battenStore } from "../../state/store";
import { FileTypeIcon } from "../FileTypeIcon";
import { CloseIcon, CommentIcon, CornerDownRightIcon } from "../Icons";
import { formatFileSize } from "./composer-actions";

export function AttachmentStrip() {
  let commentsPopoverContainerRef: HTMLDivElement | undefined;
  const [commentsPopoverOpen, setCommentsPopoverOpen] = createSignal(false);

  createEffect(() => {
    if (battenStore.state.composerAnnotations.length === 0 && commentsPopoverOpen()) {
      setCommentsPopoverOpen(false);
    }
  });

  createEffect(() => {
    if (!commentsPopoverOpen()) {
      return;
    }
    const dispose = attachDismissHandlers(
      () => [commentsPopoverContainerRef],
      () => setCommentsPopoverOpen(false),
    );
    onCleanup(dispose);
  });

  return (
    <>
      <Show when={battenStore.state.diffComments.length > 0}>
        <div class="mx-2 mt-2 flex flex-wrap items-center gap-1.5">
          <For each={battenStore.state.diffComments}>
            {(commentItem) => {
              const compactRef = () => formatReviewCommentRef(commentItem, { basename: true });
              const fullTitle = () =>
                [
                  formatReviewCommentRef(commentItem),
                  commentItem.selectedText ? `"${commentItem.selectedText.slice(0, 80)}"` : "",
                  commentItem.comment,
                ]
                  .filter(Boolean)
                  .join(" - ");
              return (
                <span
                  title={fullTitle()}
                  class="inline-flex items-center gap-1.5 rounded-pill bg-surface-2 border border-line px-2.5 py-0.5 text-[11px] text-fg max-w-full"
                >
                  <span class="font-mono text-muted shrink-0">{compactRef()}</span>
                  <span class="truncate max-w-[180px]">{commentItem.comment}</span>
                  <button
                    type="button"
                    aria-label={`Remove comment on ${compactRef()}`}
                    title="Remove review comment"
                    onClick={() => battenStore.removeDiffComment(commentItem.id)}
                    class="text-muted hover:text-fg shrink-0"
                  >
                    <CloseIcon class="w-3 h-3" />
                  </button>
                </span>
              );
            }}
          </For>
        </div>
      </Show>

      <Show when={battenStore.state.quotedSnippets.length > 0}>
        <div class="mx-2 mt-2 flex flex-col gap-1.5">
          <For each={battenStore.state.quotedSnippets}>
            {(snippet) => (
              <div class="rounded-control bg-surface-2/75 px-3 py-1.5 flex items-start justify-between gap-2 text-[12px]">
                <div class="flex items-start gap-2 min-w-0 flex-1">
                  <CornerDownRightIcon class="w-3.5 h-3.5 text-muted shrink-0 mt-0.5" />
                  <div class="min-w-0 flex-1 flex flex-col gap-0.5">
                    <Show when={snippet.sourceLabel}>
                      <span class="font-mono text-[10.5px] text-info truncate">
                        {snippet.sourceLabel}
                      </span>
                    </Show>
                    <span class="text-muted line-clamp-2 break-words leading-snug">
                      {snippet.preview}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  aria-label={`Remove quote ${snippet.sourceLabel ?? ""}`.trim()}
                  title="Remove quote"
                  onClick={() => {
                    if (snippet.id) {
                      battenStore.removeQuotedSnippet(snippet.id);
                    }
                  }}
                  class="w-5 h-5 rounded-control text-muted hover:text-fg hover:bg-surface-hover flex items-center justify-center shrink-0 transition-colors"
                >
                  <CloseIcon class="w-3 h-3" />
                </button>
              </div>
            )}
          </For>
        </div>
      </Show>

      <Show when={battenStore.state.quotedReply}>
        {(quote) => (
          <div class="mx-2 mt-2 rounded-control bg-surface-2/75 px-3 py-2 flex items-start justify-between gap-2.5 text-[12px]">
            <div class="flex items-start gap-2 min-w-0 flex-1">
              <CornerDownRightIcon class="w-3.5 h-3.5 text-muted shrink-0 mt-0.5" />
              <span class="text-muted line-clamp-2 break-words leading-snug">
                {quote().preview}
              </span>
            </div>
            <button
              type="button"
              aria-label="Remove quote"
              title="Remove quote"
              onClick={() => battenStore.setState("quotedReply", null)}
              class="w-5 h-5 rounded-control text-muted hover:text-fg hover:bg-surface-hover flex items-center justify-center shrink-0 transition-colors"
            >
              <CloseIcon class="w-3 h-3" />
            </button>
          </div>
        )}
      </Show>

      <Show when={battenStore.state.composerAttachments.length > 0 || battenStore.state.composerAnnotations.length > 0}>
        <div class="px-3.5 pt-3 pb-1 flex flex-wrap items-center gap-2 relative">
          <For each={battenStore.state.composerAttachments}>
            {(attachment) => (
              <Show
                when={attachment.isImage && attachment.previewUrl}
                fallback={
                  <div
                    title={attachment.error ?? attachment.name}
                    class={`relative h-11 rounded-control border px-2.5 pr-6 flex items-center gap-2 text-[12px] max-w-[200px] ${
                      attachment.error
                        ? "border-bad/50 bg-bad/10 text-bad"
                        : "border-line bg-surface-2 text-fg"
                    }`}
                  >
                    <FileTypeIcon path={attachment.name} class="w-3.5 h-3.5 shrink-0" />
                    <div class="flex flex-col min-w-0 leading-tight">
                      <span class="truncate font-medium">{attachment.name}</span>
                      <span class="text-[11px] text-subtle">
                        {attachment.staging ? "Staging..." : formatFileSize(attachment.sizeBytes)}
                      </span>
                    </div>
                    <button
                      type="button"
                      aria-label={`Remove ${attachment.name}`}
                      title={`Remove ${attachment.name}`}
                      onClick={() => battenStore.removeComposerAttachment(attachment.id)}
                      class="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-pill bg-fg text-bg flex items-center justify-center hover:opacity-85 transition-opacity"
                    >
                      <CloseIcon class="w-2.5 h-2.5" />
                    </button>
                  </div>
                }
              >
                <div
                  title={attachment.error ?? `Click to annotate ${attachment.name}`}
                  class={`relative w-11 h-11 rounded-control border shrink-0 transition-colors hover:border-fg/45 ${
                    attachment.error ? "border-bad" : "border-line"
                  }`}
                >
                  <button
                    type="button"
                    aria-label={`Annotate ${attachment.name}`}
                    title={`Annotate ${attachment.name}`}
                    onClick={() =>
                      battenStore.openImageAnnotator({
                        sourceKey: attachment.id,
                        sourceAttachmentId: attachment.id,
                        src: attachment.previewUrl!,
                        name: attachment.name,
                      })
                    }
                    class="w-full h-full block rounded-[inherit] overflow-hidden cursor-zoom-in"
                  >
                    <img
                      src={attachment.previewUrl!}
                      alt={attachment.name}
                      class="w-full h-full object-cover"
                    />
                  </button>
                  <Show when={attachment.staging}>
                    <div class="absolute inset-0 rounded-[inherit] bg-bg/55 flex items-center justify-center text-[10px] font-medium text-fg pointer-events-none">
                      ...
                    </div>
                  </Show>
                  <button
                    type="button"
                    aria-label={`Remove ${attachment.name}`}
                    title={`Remove ${attachment.name}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      battenStore.removeComposerAttachment(attachment.id);
                    }}
                    class="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-pill bg-fg text-bg flex items-center justify-center hover:opacity-85 transition-opacity"
                  >
                    <CloseIcon class="w-2.5 h-2.5" />
                  </button>
                </div>
              </Show>
            )}
          </For>
          <Show when={battenStore.state.composerAnnotations.length > 0}>
            <div ref={commentsPopoverContainerRef} class="relative">
              <button
                type="button"
                aria-expanded={commentsPopoverOpen()}
                title="View queued image comments"
                onClick={() => setCommentsPopoverOpen((previous) => !previous)}
                class="inline-flex items-center gap-1.5 rounded-control px-2 py-1 text-[12.5px] font-medium text-info hover:bg-surface-2 transition-colors tabular-nums"
              >
                <CommentIcon class="w-3.5 h-3.5 shrink-0" />
                <span>
                  {battenStore.state.composerAnnotations.length}{" "}
                  {battenStore.state.composerAnnotations.length === 1 ? "Comment" : "Comments"}
                </span>
              </button>
              <Show when={commentsPopoverOpen()}>
                <div
                  role="dialog"
                  aria-label="Image comments"
                  class="absolute bottom-full left-0 mb-2 z-40 w-[328px] rounded-card border border-line bg-surface shadow-glass p-2 flex flex-col gap-1.5"
                >
                  <div class="px-1.5 py-0.5 flex items-center justify-between text-[11.5px] text-fg/80">
                    <span class="font-medium">Queued comments</span>
                    <button
                      type="button"
                      title="Clear all queued image comments"
                      onClick={() => {
                        battenStore.clearImageAnnotations();
                        setCommentsPopoverOpen(false);
                      }}
                      class="text-muted hover:text-fg transition-colors whitespace-nowrap"
                    >
                      Clear all
                    </button>
                  </div>
                  <div class="flex flex-col gap-1 max-h-60 overflow-y-auto">
                    <For each={battenStore.state.composerAnnotations}>
                      {(annotation) => (
                        <div class="rounded-control bg-surface-2/65 p-1.5 flex items-start gap-2 text-[12px]">
                          <Show when={annotation.cropPreviewUrl}>
                            <img
                              src={annotation.cropPreviewUrl!}
                              alt={annotation.imageName}
                              class="w-9 h-9 rounded-[4px] border border-line ring-1 ring-line/40 object-cover shrink-0 bg-bg"
                            />
                          </Show>
                          <button
                            type="button"
                            title={`Edit comment on ${annotation.imageName}`}
                            onClick={() => {
                              setCommentsPopoverOpen(false);
                              battenStore.openImageAnnotator({
                                sourceKey: annotation.sourceKey,
                                sourceAttachmentId: annotation.sourceAttachmentId,
                                src: annotation.imageSrc,
                                name: annotation.imageName,
                              });
                            }}
                            class="flex-1 min-w-0 text-left flex flex-col gap-0.5 hover:opacity-85 transition-opacity"
                          >
                            <span class="text-[11px] text-muted truncate">
                              {annotation.imageName}
                            </span>
                            <span class="text-fg leading-snug line-clamp-2 break-words">
                              {annotation.comment}
                            </span>
                          </button>
                          <button
                            type="button"
                            aria-label={`Remove comment on ${annotation.imageName}`}
                            title={`Remove comment on ${annotation.imageName}`}
                            onClick={() => {
                              battenStore.removeImageAnnotation(annotation.id);
                              if (battenStore.state.composerAnnotations.length === 0) {
                                setCommentsPopoverOpen(false);
                              }
                            }}
                            class="w-5 h-5 rounded-control text-muted hover:text-fg hover:bg-surface-hover flex items-center justify-center shrink-0 transition-colors"
                          >
                            <CloseIcon class="w-3 h-3" />
                          </button>
                        </div>
                      )}
                    </For>
                  </div>
                </div>
              </Show>
            </div>
          </Show>
        </div>
      </Show>
    </>
  );
}
