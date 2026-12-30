import { Show } from "solid-js";
import { summarizeMarkdownPreview } from "../../../lib/turn-rail";
import type { ContextMenuState } from "../../../lib/types";
import { battenStore } from "../../../state/store";
import {
  ActivityIcon,
  BookmarkIcon,
  CopyIcon,
  CornerDownRightIcon,
} from "../../Icons";

export function MessageContextMenu(props: {
  menu: ContextMenuState;
  closeMenu: () => void;
  copyText: (value: string, toastLabel: string) => void;
}) {
  const messageNodeId = () => props.menu.messageNodeId!;
  const threadId = () => props.menu.threadId ?? battenStore.state.activeThreadId ?? "";
  const turnUserNodeId = () => props.menu.turnUserNodeId;
  const messageText = () => props.menu.messageText ?? "";
  const isBookmarked = () => {
    const activeThreadId = threadId();
    const userNodeId = turnUserNodeId();
    return Boolean(
      activeThreadId &&
        userNodeId &&
        battenStore.getThreadTurnBookmarks(activeThreadId).includes(userNodeId),
    );
  };

  const quoteInReply = () => {
    props.closeMenu();
    const selectedText = window.getSelection()?.toString().trim() ?? "";
    const previewSource = selectedText || messageText();
    const preview = summarizeMarkdownPreview(previewSource, 240);
    if (!preview) {
      return;
    }
    battenStore.setState("quotedReply", {
      nodeId: messageNodeId(),
      preview,
      rawText: selectedText || messageText().trim(),
    });
    queueMicrotask(() => {
      const editor = document.querySelector<HTMLElement>(
        '[contenteditable="true"][role="textbox"]',
      );
      if (!editor) {
        return;
      }
      editor.focus();
      const selection = window.getSelection();
      if (!selection) {
        return;
      }
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      selection.removeAllRanges();
      selection.addRange(range);
    });
  };

  return (
    <>
      <button
        type="button"
        role="menuitem"
        disabled={!messageText().trim()}
        onClick={quoteInReply}
        class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 disabled:opacity-40 flex items-center gap-2 text-left text-fg"
      >
        <CornerDownRightIcon class="w-3.5 h-3.5 text-muted shrink-0" />
        <span>Quote in reply</span>
      </button>
      <Show when={threadId() && turnUserNodeId()}>
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            props.closeMenu();
            battenStore.toggleTurnBookmark(threadId(), turnUserNodeId()!);
          }}
          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
        >
          <BookmarkIcon filled={isBookmarked()} class="w-3.5 h-3.5 text-muted shrink-0" />
          <span>{isBookmarked() ? "Remove bookmark" : "Bookmark turn"}</span>
        </button>
      </Show>
      <button
        type="button"
        role="menuitem"
        onClick={() => props.copyText(messageNodeId(), "Copied message ID")}
        class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
      >
        <CopyIcon class="w-3.5 h-3.5 text-muted shrink-0" />
        <span>Copy message ID</span>
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          props.closeMenu();
          battenStore.openInspectorTab("trace");
        }}
        class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
      >
        <ActivityIcon class="w-3.5 h-3.5 text-muted shrink-0" />
        <span>View trace</span>
      </button>
    </>
  );
}
