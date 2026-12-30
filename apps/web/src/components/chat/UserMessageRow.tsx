import { For, Show } from "solid-js";
import {
  attachmentUrlFromStagedPath,
  extractAttachedImagesFromUserText,
  fileNameFromPath,
} from "../../lib/image-annotations";
import { splitTextWithSessionMentions } from "../../lib/session-dnd";
import type { SessionNode } from "../../lib/types";
import { battenStore } from "../../state/store";
import { ChatIcon, CopyIcon, CornerDownRightIcon, EditIcon } from "../Icons";
import { formatTimeShort, splitLeadingQuote } from "./timeline-mapper";

export interface UserMessageRowProps {
  node: SessionNode;
  onCopy: (text: string) => void;
  onFocusComposer: () => void;
}

export function UserMessageRow(props: UserMessageRowProps) {
  const parsed = () => splitLeadingQuote(String(props.node.payload["text"] ?? ""));
  const extracted = () => extractAttachedImagesFromUserText(parsed().body);
  const crossSessionMeta = () =>
    props.node.payload["crossSession"] as
      | { fromThreadId?: string | null; fromTitle?: string; mode?: string }
      | undefined;
  const textSegments = () => splitTextWithSessionMentions(extracted().cleanText);

  return (
    <div class="group self-end max-w-[min(78%,520px)] flex flex-col items-end gap-1.5 ml-auto">
      <Show when={crossSessionMeta()?.fromTitle}>
        <button
          type="button"
          onClick={() => {
            const fromThreadId = crossSessionMeta()?.fromThreadId;
            if (fromThreadId) {
              void battenStore.openThread(fromThreadId);
            }
          }}
          class="inline-flex items-center gap-1.5 px-2 py-0.5 text-[11.5px] text-subtle hover:text-fg transition-colors"
          title={
            crossSessionMeta()?.fromThreadId
              ? `Open session ${crossSessionMeta()?.fromTitle}`
              : undefined
          }
        >
          <ChatIcon class="w-3 h-3 shrink-0" />
          <span class="truncate max-w-[260px]">From {crossSessionMeta()?.fromTitle}</span>
        </button>
      </Show>
      <Show when={parsed().quote}>
        <div class="flex items-start gap-1.5 px-2.5 py-0.5 text-[12px] text-subtle max-w-full">
          <CornerDownRightIcon class="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span class="line-clamp-2 break-words leading-snug">{parsed().quote}</span>
        </div>
      </Show>
      <Show when={extracted().attachmentPaths.length > 0}>
        <div class="flex flex-wrap justify-end gap-1.5 max-w-full">
          <For each={extracted().attachmentPaths}>
            {(stagedPath) => {
              const imageUrl = attachmentUrlFromStagedPath(stagedPath) ?? "";
              const imageName = fileNameFromPath(stagedPath);
              return (
                <button
                  type="button"
                  title={`Annotate ${imageName}`}
                  onClick={() =>
                    battenStore.openImageAnnotator({
                      sourceKey: `msg-${props.node.id}-${stagedPath}`,
                      src: imageUrl,
                      name: imageName,
                    })
                  }
                  class="w-16 h-16 rounded-control border border-line overflow-hidden bg-surface-2 hover:border-fg/40 transition-colors cursor-zoom-in shrink-0"
                >
                  <img
                    src={imageUrl}
                    alt={imageName}
                    class="w-full h-full object-cover"
                  />
                </button>
              );
            }}
          </For>
        </div>
      </Show>
      <Show when={extracted().cleanText.length > 0}>
        <div class="rounded-plate bg-surface-2 px-4 py-2.5 text-[13.5px] leading-normal text-fg whitespace-pre-wrap break-words">
          <For each={textSegments()}>
            {(segment) =>
              segment.type === "text" ? (
                segment.text
              ) : (
                <button
                  type="button"
                  onClick={() => void battenStore.openThread(segment.threadId)}
                  title={`Open session ${battenStore.resolveThreadTitle(segment.threadId)}`}
                  class="batten-token batten-token-session hover:border-fg/35 transition-colors cursor-pointer"
                >
                  <ChatIcon class="w-3 h-3 shrink-0" />
                  <span>{battenStore.resolveThreadTitle(segment.threadId)}</span>
                </button>
              )
            }
          </For>
        </div>
      </Show>
      <div class="flex items-center gap-2 px-1 text-[11.5px] text-subtle opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
        <span class="tabular-nums">{formatTimeShort(props.node.createdAt)}</span>
        <button
          type="button"
          aria-label="Copy"
          title="Copy"
          onClick={() => props.onCopy(extracted().cleanText || parsed().body)}
          class="w-6 h-6 rounded-control hover:bg-surface-2 hover:text-fg flex items-center justify-center transition-colors"
        >
          <CopyIcon class="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          aria-label="Edit"
          title="Edit"
          onClick={() => {
            battenStore.setState("composerDraft", extracted().cleanText || parsed().body);
            battenStore.setState(
              "quotedReply",
              parsed().quote
                ? { nodeId: props.node.id, preview: parsed().quote!, rawText: parsed().quote! }
                : null,
            );
            queueMicrotask(props.onFocusComposer);
            battenStore.showToast("Loaded into composer");
          }}
          class="w-6 h-6 rounded-control hover:bg-surface-2 hover:text-fg flex items-center justify-center transition-colors"
        >
          <EditIcon class="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
