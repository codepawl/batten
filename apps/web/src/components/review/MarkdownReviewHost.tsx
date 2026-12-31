import { createMemo, createSignal, onCleanup, Show } from "solid-js";
import { findMarkdownBlockLineRange } from "../../lib/review-target-detector";
import { summarizeMarkdownPreview } from "../../lib/turn-rail";
import type { DiffCommentItem, ReviewCommentScope } from "../../lib/types";
import { battenStore } from "../../state/store";
import { PlusIcon } from "../Icons";
import { MarkdownBlock } from "../MarkdownBlock";
import { InlineCommentComposer, InlineSavedCommentsList } from "./InlineCommentComposer";
import { type ResolvedSelectionTarget, SelectionActionToolbar } from "./SelectionActionToolbar";

interface MarkdownReviewHostProps {
  filePath: string;
  markdown: string;
  source: "file" | "artifact";
}

interface HoveredBlockState {
  element: HTMLElement;
  top: number;
  label: string;
  blockText: string;
}

interface ActiveMarkdownComment {
  scope: ReviewCommentScope;
  lineStart: number;
  lineEnd: number;
  label: string;
  blockText: string;
  selectedText?: string;
  anchorTop: number;
}

const BLOCK_SELECTOR = "blockquote, .batten-code-block, table, li, p, h1, h2, h3, h4";

function detectSemanticBlock(target: HTMLElement | null, proseRoot: HTMLElement): HTMLElement | null {
  if (!target || !proseRoot.contains(target)) {
    return null;
  }
  const callout = target.closest<HTMLElement>("blockquote");
  if (callout && proseRoot.contains(callout)) {
    return callout;
  }
  const codeBlock = target.closest<HTMLElement>(".batten-code-block");
  if (codeBlock && proseRoot.contains(codeBlock)) {
    return codeBlock;
  }
  const table = target.closest<HTMLElement>("table");
  if (table && proseRoot.contains(table)) {
    return table;
  }
  const candidate = target.closest<HTMLElement>(BLOCK_SELECTOR);
  if (candidate && proseRoot.contains(candidate)) {
    return candidate;
  }
  return null;
}

function blockLabelForElement(element: HTMLElement): string {
  const tag = element.tagName.toLowerCase();
  if (tag === "blockquote") {
    return "Callout";
  }
  if (element.classList.contains("batten-code-block")) {
    return "Code block";
  }
  if (tag === "table") {
    return "Table";
  }
  if (tag === "li") {
    return "List item";
  }
  if (/^h[1-4]$/.test(tag)) {
    return "Heading";
  }
  return "Paragraph";
}

export function MarkdownReviewHost(props: MarkdownReviewHostProps) {
  let hostRef: HTMLDivElement | undefined;
  let hoveredEl: HTMLElement | null = null;
  const [hoverState, setHoverState] = createSignal<HoveredBlockState | null>(null);
  const [activeComment, setActiveComment] = createSignal<ActiveMarkdownComment | null>(null);
  const [draft, setDraft] = createSignal("");

  const clearHoverHighlight = () => {
    if (hoveredEl) {
      hoveredEl.classList.remove("batten-md-review-block-hover");
      hoveredEl = null;
    }
  };

  onCleanup(() => {
    clearHoverHighlight();
  });

  const savedComments = createMemo<DiffCommentItem[]>(() =>
    battenStore.state.diffComments.filter(
      (entry) => entry.source === props.source && entry.filePath === props.filePath,
    ),
  );

  const handlePointerMove = (event: PointerEvent) => {
    if (!hostRef) {
      return;
    }
    const target = event.target as HTMLElement | null;
    if (target?.closest('[data-md-review-plus="true"]') || target?.closest('[data-inline-comment-composer="true"]')) {
      return;
    }
    const proseRoot = hostRef.querySelector<HTMLElement>(".batten-prose");
    if (!proseRoot) {
      return;
    }
    const block = detectSemanticBlock(target, proseRoot);
    if (!block) {
      clearHoverHighlight();
      setHoverState(null);
      return;
    }
    if (hoveredEl !== block) {
      clearHoverHighlight();
      hoveredEl = block;
      block.classList.add("batten-md-review-block-hover");
    }
    const hostRect = hostRef.getBoundingClientRect();
    const blockRect = block.getBoundingClientRect();
    setHoverState({
      element: block,
      top: Math.max(0, blockRect.top - hostRect.top),
      label: blockLabelForElement(block),
      blockText: block.innerText?.trim() ?? "",
    });
  };

  const handlePointerLeave = () => {
    clearHoverHighlight();
    setHoverState(null);
  };

  const openBlockComment = (hovered: HoveredBlockState) => {
    if (!hostRef) {
      return;
    }
    const hostRect = hostRef.getBoundingClientRect();
    const blockRect = hovered.element.getBoundingClientRect();
    const mapped = findMarkdownBlockLineRange(props.markdown, hovered.blockText);
    const lineStart = mapped?.lineStart ?? 0;
    const lineEnd = mapped?.lineEnd ?? lineStart;
    const targetLabel =
      lineStart > 0
        ? lineEnd > lineStart
          ? `${hovered.label} L${lineStart}-${lineEnd}`
          : `${hovered.label} L${lineStart}`
        : hovered.label;
    setActiveComment({
      scope: "block",
      lineStart,
      lineEnd,
      label: targetLabel,
      blockText: hovered.blockText,
      anchorTop: Math.max(0, blockRect.bottom - hostRect.top + 4),
    });
    setDraft("");
  };

  const resolveSelection = (range: Range, selectedText: string): ResolvedSelectionTarget | null => {
    const mapped = findMarkdownBlockLineRange(props.markdown, selectedText);
    const lineStart = mapped?.lineStart ?? 0;
    const lineEnd = mapped?.lineEnd ?? lineStart;
    const anchor = range.startContainer.parentElement?.closest<HTMLElement>(BLOCK_SELECTOR);
    return {
      filePath: props.filePath,
      lineStart,
      lineEnd,
      selectedText,
      anchorKey: anchor ? blockLabelForElement(anchor) : "Selection",
      codeLine: selectedText,
      source: props.source,
    };
  };

  const handleSelectionComment = (target: ResolvedSelectionTarget) => {
    if (!hostRef) {
      return;
    }
    const label =
      target.lineStart > 0
        ? target.lineEnd > target.lineStart
          ? `L${target.lineStart}-${target.lineEnd}`
          : `L${target.lineStart}`
        : target.anchorKey;
    const anchorTop = hoverState()
      ? hoverState()!.top + hoverState()!.element.getBoundingClientRect().height + 4
      : 0;
    setActiveComment({
      scope: "selection",
      lineStart: target.lineStart,
      lineEnd: target.lineEnd,
      label,
      blockText: target.codeLine,
      selectedText: target.selectedText,
      anchorTop: Math.max(0, anchorTop),
    });
    setDraft("");
  };

  const handleSelectionQuote = (target: ResolvedSelectionTarget) => {
    const base = target.filePath.replaceAll("\\", "/").split("/").pop() ?? target.filePath;
    const sourceLabel =
      target.lineStart > 0
        ? target.lineEnd > target.lineStart
          ? `${base}:${target.lineStart}-${target.lineEnd}`
          : `${base}:${target.lineStart}`
        : base;
    battenStore.addQuotedSnippet({
      nodeId: `${props.source}:${target.filePath}`,
      filePath: target.filePath,
      lineStart: target.lineStart > 0 ? target.lineStart : undefined,
      lineEnd: target.lineEnd > 0 ? target.lineEnd : undefined,
      sourceLabel,
      preview: summarizeMarkdownPreview(target.selectedText, 180),
      rawText: target.selectedText,
    });
  };

  const submitComment = () => {
    const current = activeComment();
    const note = draft().trim();
    if (!current || !note) {
      return;
    }
    battenStore.addDiffComment({
      filePath: props.filePath,
      lineNumber: current.lineStart,
      lineEnd: current.lineEnd > current.lineStart ? current.lineEnd : undefined,
      scope: current.scope,
      blockLabel: current.label.replace(/\s+L\d+(?:-\d+)?$/, ""),
      selectedText: current.selectedText,
      codeLine: current.blockText,
      comment: note,
      source: props.source,
    });
    setActiveComment(null);
    setDraft("");
  };

  return (
    <div
      ref={hostRef}
      data-markdown-review-host="true"
      class="relative pr-9 min-w-0"
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
    >
      <MarkdownBlock markdown={props.markdown} />

      <Show when={hoverState()}>
        {(hovered) => (
          <button
            type="button"
            data-md-review-plus="true"
            aria-label={`Comment on ${hovered().label}`}
            title={`Comment on ${hovered().label}`}
            style={{ top: `${Math.round(hovered().top + 2)}px` }}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              openBlockComment(hovered());
            }}
            class="batten-review-plus-btn absolute right-0.5 w-6 h-6 rounded-control flex items-center justify-center transition-colors"
          >
            <PlusIcon class="w-3.5 h-3.5" />
          </button>
        )}
      </Show>

      <Show when={activeComment()}>
        {(comment) => (
          <div
            class="relative z-20 mt-2"
            style={
              comment().anchorTop > 0
                ? {
                    position: "absolute",
                    left: "0",
                    right: "0",
                    top: `${Math.round(comment().anchorTop)}px`,
                  }
                : undefined
            }
          >
            <InlineCommentComposer
              targetLabel={comment().label}
              scope={comment().scope}
              selectedText={comment().selectedText}
              draft={draft()}
              onInput={setDraft}
              onSubmit={submitComment}
              onCancel={() => {
                setActiveComment(null);
                setDraft("");
              }}
            />
          </div>
        )}
      </Show>

      <Show when={savedComments().length > 0}>
        <div class="mt-3 pt-2 flex flex-col gap-1">
          <div class="text-[11px] font-medium text-muted px-2">
            Review comments ({savedComments().length})
          </div>
          <InlineSavedCommentsList
            comments={savedComments()}
            onRemove={(id) => battenStore.removeDiffComment(id)}
          />
        </div>
      </Show>

      <SelectionActionToolbar
        containerRef={() => hostRef}
        resolveSelection={resolveSelection}
        onComment={handleSelectionComment}
        onQuote={handleSelectionQuote}
      />
    </div>
  );
}
