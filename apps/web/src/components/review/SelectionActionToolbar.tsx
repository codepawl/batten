import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { isMacPlatform } from "../../lib/platform";

export interface ResolvedSelectionTarget {
  filePath: string;
  lineStart: number;
  lineEnd: number;
  selectedText: string;
  anchorKey: string;
  codeLine: string;
  source: "diff" | "file" | "artifact";
}

interface SelectionToolbarState {
  target: ResolvedSelectionTarget;
  left: number;
  top: number;
}

interface SelectionActionToolbarProps {
  containerRef: () => HTMLElement | undefined;
  enabled?: () => boolean;
  resolveSelection: (range: Range, selectedText: string) => ResolvedSelectionTarget | null;
  onComment: (target: ResolvedSelectionTarget) => void;
  onQuote: (target: ResolvedSelectionTarget) => void;
}

const TOOLBAR_WIDTH_ESTIMATE = 200;
const TOOLBAR_HEIGHT_ESTIMATE = 34;
const VIEWPORT_MARGIN = 8;

function isEditableElement(node: Element | null): boolean {
  if (!node) {
    return false;
  }
  const tag = node.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  return node instanceof HTMLElement && node.isContentEditable;
}

export function SelectionActionToolbar(props: SelectionActionToolbarProps) {
  const [toolbar, setToolbar] = createSignal<SelectionToolbarState | null>(null);
  let rafId = 0;

  const hideToolbar = () => {
    setToolbar(null);
  };

  const evaluateSelection = () => {
    if (props.enabled && !props.enabled()) {
      hideToolbar();
      return;
    }
    const root = props.containerRef();
    if (!root) {
      hideToolbar();
      return;
    }
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
      hideToolbar();
      return;
    }
    const rawText = selection.toString();
    if (!rawText.trim()) {
      hideToolbar();
      return;
    }
    const anchor = selection.anchorNode;
    const focus = selection.focusNode;
    if (!anchor || !focus || !root.contains(anchor) || !root.contains(focus)) {
      hideToolbar();
      return;
    }
    if (isEditableElement(document.activeElement) && root.contains(document.activeElement)) {
      hideToolbar();
      return;
    }
    const range = selection.getRangeAt(0);
    const resolved = props.resolveSelection(range, rawText.trim());
    if (!resolved) {
      hideToolbar();
      return;
    }
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      hideToolbar();
      return;
    }
    const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - TOOLBAR_WIDTH_ESTIMATE - VIEWPORT_MARGIN);
    const left = Math.max(VIEWPORT_MARGIN, Math.min(maxLeft, rect.left + rect.width / 2 - TOOLBAR_WIDTH_ESTIMATE / 2));
    const preferBelow = rect.bottom + 8 + TOOLBAR_HEIGHT_ESTIMATE <= window.innerHeight - VIEWPORT_MARGIN;
    const top = preferBelow
      ? rect.bottom + 6
      : Math.max(VIEWPORT_MARGIN, rect.top - TOOLBAR_HEIGHT_ESTIMATE - 6);
    setToolbar({ target: resolved, left, top });
  };

  const scheduleEvaluate = () => {
    if (rafId) {
      cancelAnimationFrame(rafId);
    }
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      evaluateSelection();
    });
  };

  const triggerComment = (target: ResolvedSelectionTarget) => {
    window.getSelection()?.removeAllRanges();
    hideToolbar();
    props.onComment(target);
  };

  const triggerQuote = (target: ResolvedSelectionTarget) => {
    window.getSelection()?.removeAllRanges();
    hideToolbar();
    props.onQuote(target);
  };

  createEffect(() => {
    const onSelectionChange = () => scheduleEvaluate();
    const onMouseUp = () => scheduleEvaluate();
    const onKeyUp = () => scheduleEvaluate();
    const onScroll = () => {
      if (toolbar()) {
        hideToolbar();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const current = toolbar();
      if (!current) {
        return;
      }
      if (event.key === "Escape") {
        hideToolbar();
        return;
      }
      if (isEditableElement(document.activeElement)) {
        return;
      }
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "l") {
        event.preventDefault();
        triggerQuote(current.target);
        return;
      }
      if (!event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "c") {
        // Leave normal copy alone; plain C opens comment.
        event.preventDefault();
        triggerComment(current.target);
      }
    };

    document.addEventListener("selectionchange", onSelectionChange);
    document.addEventListener("mouseup", onMouseUp, true);
    document.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    window.addEventListener("keydown", onKeyDown, true);
    onCleanup(() => {
      if (rafId) {
        cancelAnimationFrame(rafId);
      }
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("mouseup", onMouseUp, true);
      document.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
      window.removeEventListener("keydown", onKeyDown, true);
    });
  });

  const quoteShortcutLabel = () => (isMacPlatform() ? "⌘L" : "Ctrl+L");

  return (
    <Show when={toolbar()}>
      {(state) => (
        <Portal>
          <div
            data-selection-toolbar="true"
            role="toolbar"
            aria-label="Selection actions"
            class="batten-selection-toolbar fixed z-[60] flex items-center rounded-pill border border-line bg-surface px-1 py-0.5 text-[12px] font-sans text-fg select-none"
            style={{
              left: `${Math.round(state().left)}px`,
              top: `${Math.round(state().top)}px`,
            }}
            onMouseDown={(event) => event.preventDefault()}
          >
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => triggerComment(state().target)}
              class="h-7 px-2.5 rounded-pill inline-flex items-center gap-1.5 text-fg hover:bg-surface-hover transition-colors whitespace-nowrap"
            >
              <span class="font-medium">Comment</span>
              <kbd class="font-mono text-[10.5px] text-muted">C</kbd>
            </button>
            <span class="w-px h-4 bg-line mx-0.5 shrink-0" aria-hidden="true" />
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => triggerQuote(state().target)}
              class="h-7 px-2.5 rounded-pill inline-flex items-center gap-1.5 text-fg hover:bg-surface-hover transition-colors whitespace-nowrap"
            >
              <span class="font-medium">Quote</span>
              <kbd class="font-mono text-[10.5px] text-muted">{quoteShortcutLabel()}</kbd>
            </button>
          </div>
        </Portal>
      )}
    </Show>
  );
}
