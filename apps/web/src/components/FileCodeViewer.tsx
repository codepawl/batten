import { createMemo, createSignal, For, Show } from "solid-js";
import type { SyntaxToken } from "../lib/markdown-client";
import { detectCodeCommentUnit, type ReviewUnitTarget } from "../lib/review-target-detector";
import { summarizeMarkdownPreview } from "../lib/turn-rail";
import type { DiffCommentItem } from "../lib/types";
import { battenStore } from "../state/store";
import { PlusIcon } from "./Icons";
import { InlineCommentComposer, InlineSavedCommentsList } from "./review/InlineCommentComposer";
import { type ResolvedSelectionTarget, SelectionActionToolbar } from "./review/SelectionActionToolbar";

interface FileCodeViewerProps {
  filePath: string;
  lines: string[];
  tokensByLine: SyntaxToken[][];
  lang: string;
  wrapLines: boolean;
  highlightStart?: number | null;
  highlightEnd?: number | null;
  containerRef: (element: HTMLDivElement) => void;
}

interface ActiveFileComment {
  anchorLine: number;
  scope: "line" | "block" | "selection";
  lineStart: number;
  lineEnd: number;
  label: string;
  codeLine: string;
  selectedText?: string;
  alternate?: Omit<ReviewUnitTarget, "alternate">;
}

function lineNumberFromNode(node: Node | null): number | null {
  if (!node) {
    return null;
  }
  const el = node instanceof Element ? node : node.parentElement;
  const row = el?.closest<HTMLElement>("[data-line-number]");
  if (!row) {
    return null;
  }
  const parsed = Number.parseInt(row.getAttribute("data-line-number") ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function FileCodeViewer(props: FileCodeViewerProps) {
  let rootRef: HTMLDivElement | undefined;
  const [hoveredUnit, setHoveredUnit] = createSignal<ReviewUnitTarget | null>(null);
  const [activeComment, setActiveComment] = createSignal<ActiveFileComment | null>(null);
  const [draft, setDraft] = createSignal("");

  const savedCommentsByAnchor = createMemo(() => {
    const map = new Map<number, DiffCommentItem[]>();
    for (const item of battenStore.state.diffComments) {
      if (item.source !== "file" || item.filePath !== props.filePath) {
        continue;
      }
      const anchor = item.lineEnd && item.lineEnd > item.lineNumber ? item.lineEnd : item.lineNumber;
      const existing = map.get(anchor);
      if (existing) {
        existing.push(item);
      } else {
        map.set(anchor, [item]);
      }
    }
    return map;
  });

  const isLineHighlighted = (lineNumber: number): boolean => {
    if (!props.highlightStart || props.highlightStart <= 0) {
      return false;
    }
    const end =
      props.highlightEnd && props.highlightEnd >= props.highlightStart
        ? props.highlightEnd
        : props.highlightStart;
    return lineNumber >= props.highlightStart && lineNumber <= end;
  };

  const isLineInHoverUnit = (lineNumber: number): boolean => {
    const unit = hoveredUnit();
    if (!unit) {
      return false;
    }
    return lineNumber >= unit.lineStart && lineNumber <= unit.lineEnd;
  };

  const isLineInActiveComment = (lineNumber: number): boolean => {
    const current = activeComment();
    if (!current) {
      return false;
    }
    return lineNumber >= current.lineStart && lineNumber <= current.lineEnd;
  };

  const openGutterComment = (lineIndex: number) => {
    const unit = detectCodeCommentUnit(props.lines, lineIndex, props.lang);
    setActiveComment({
      anchorLine: unit.lineEnd,
      scope: unit.scope,
      lineStart: unit.lineStart,
      lineEnd: unit.lineEnd,
      label: unit.lineEnd > unit.lineStart ? `${unit.label} L${unit.lineStart}-${unit.lineEnd}` : unit.label,
      codeLine: unit.codePreview,
      alternate: unit.alternate,
    });
    setDraft("");
  };

  const toggleCommentScope = () => {
    const current = activeComment();
    const alt = current?.alternate;
    if (!current || !alt) {
      return;
    }
    const previousAsAlternate: Omit<ReviewUnitTarget, "alternate"> = {
      scope: current.scope === "block" ? "block" : "line",
      lineStart: current.lineStart,
      lineEnd: current.lineEnd,
      label: current.label.replace(/\s+L\d+(?:-\d+)?$/, ""),
      codePreview: current.codeLine,
    };
    setActiveComment({
      anchorLine: alt.lineEnd,
      scope: alt.scope,
      lineStart: alt.lineStart,
      lineEnd: alt.lineEnd,
      label: alt.lineEnd > alt.lineStart ? `${alt.label} L${alt.lineStart}-${alt.lineEnd}` : alt.label,
      codeLine: alt.codePreview,
      alternate: previousAsAlternate,
    });
  };

  const resolveSelection = (range: Range, selectedText: string): ResolvedSelectionTarget | null => {
    const startLine = lineNumberFromNode(range.startContainer);
    const endLine = lineNumberFromNode(range.endContainer) ?? startLine;
    if (!startLine) {
      return null;
    }
    const minLine = Math.min(startLine, endLine ?? startLine);
    const maxLine = Math.max(startLine, endLine ?? startLine);
    return {
      filePath: props.filePath,
      lineStart: minLine,
      lineEnd: maxLine,
      selectedText,
      anchorKey: String(maxLine),
      codeLine: props.lines.slice(minLine - 1, Math.min(maxLine, minLine + 5)).join("\n"),
      source: "file",
    };
  };

  const handleSelectionComment = (target: ResolvedSelectionTarget) => {
    setActiveComment({
      anchorLine: target.lineEnd,
      scope: "selection",
      lineStart: target.lineStart,
      lineEnd: target.lineEnd,
      label: target.lineEnd > target.lineStart ? `L${target.lineStart}-${target.lineEnd}` : `Line ${target.lineStart}`,
      codeLine: target.codeLine,
      selectedText: target.selectedText,
    });
    setDraft("");
  };

  const handleSelectionQuote = (target: ResolvedSelectionTarget) => {
    const base = target.filePath.replaceAll("\\", "/").split("/").pop() ?? target.filePath;
    const sourceLabel =
      target.lineEnd > target.lineStart
        ? `${base}:${target.lineStart}-${target.lineEnd}`
        : `${base}:${target.lineStart}`;
    battenStore.addQuotedSnippet({
      nodeId: `file:${target.filePath}`,
      filePath: target.filePath,
      lineStart: target.lineStart,
      lineEnd: target.lineEnd > target.lineStart ? target.lineEnd : undefined,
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
      codeLine: current.codeLine,
      comment: note,
      source: "file",
    });
    setActiveComment(null);
    setDraft("");
  };

  const alternateLabel = () => {
    const alt = activeComment()?.alternate;
    if (!alt) {
      return undefined;
    }
    return alt.scope === "block"
      ? `Block L${alt.lineStart}-${alt.lineEnd}`
      : `Line ${alt.lineStart}`;
  };

  return (
    <div
      ref={(el) => {
        rootRef = el;
        props.containerRef(el);
      }}
      data-file-viewer-code="true"
      class={`flex-1 min-h-0 overflow-y-auto rounded-card bg-code-bg border border-line text-[12px] font-mono leading-[1.55] py-2 batten-scroll-contain ${
        props.wrapLines ? "overflow-x-hidden" : "overflow-x-auto"
      }`}
    >
      <For each={props.lines}>
        {(rawLine, index) => {
          const lineNumber = index() + 1;
          const lineTokens = () => props.tokensByLine[index()] ?? [{ content: rawLine }];
          const savedHere = () => savedCommentsByAnchor().get(lineNumber) ?? [];
          const isActiveAnchor = () => activeComment()?.anchorLine === lineNumber;
          return (
            <>
              <div
                data-line-number={lineNumber}
                class={`group flex items-start pl-1 pr-3 ${
                  props.wrapLines ? "w-full min-w-0" : "min-w-max"
                } ${
                  isLineInHoverUnit(lineNumber) || isLineInActiveComment(lineNumber)
                    ? "batten-review-block-hover"
                    : isLineHighlighted(lineNumber)
                      ? "bg-info/10"
                      : ""
                }`}
              >
                <span class="w-5 shrink-0 flex items-center justify-center pt-[2px] select-none">
                  <button
                    type="button"
                    data-file-comment-plus="true"
                    aria-label={`Comment on line ${lineNumber}`}
                    title="Comment on line or detected block"
                    onMouseEnter={() => setHoveredUnit(detectCodeCommentUnit(props.lines, index(), props.lang))}
                    onMouseLeave={() => setHoveredUnit(null)}
                    onClick={() => openGutterComment(index())}
                    class="batten-review-plus-btn w-4 h-4 rounded-[4px] flex items-center justify-center opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity"
                  >
                    <PlusIcon class="w-2.5 h-2.5" />
                  </button>
                </span>
                <span class="w-9 pr-2.5 text-right text-subtle select-none shrink-0 tabular-nums text-[11px] leading-[1.68]">
                  {lineNumber}
                </span>
                <span
                  data-file-code-cell="true"
                  class={
                    props.wrapLines
                      ? "flex-1 min-w-0 whitespace-pre-wrap break-words"
                      : "flex-1 whitespace-pre"
                  }
                >
                  <Show when={rawLine.length > 0} fallback={"\u200b"}>
                    <For each={lineTokens()}>
                      {(token) => (
                        <span
                          style={{
                            color: token.color,
                            "font-style": token.fontStyle === 1 ? "italic" : undefined,
                            "font-weight": token.fontStyle === 2 ? "600" : undefined,
                          }}
                        >
                          {token.content}
                        </span>
                      )}
                    </For>
                  </Show>
                </span>
              </div>
              <InlineSavedCommentsList
                comments={savedHere()}
                onRemove={(id) => battenStore.removeDiffComment(id)}
              />
              <Show when={isActiveAnchor() && activeComment()}>
                {(comment) => (
                  <InlineCommentComposer
                    targetLabel={comment().label}
                    scope={comment().scope}
                    selectedText={comment().selectedText}
                    alternateLabel={alternateLabel()}
                    onToggleScope={comment().alternate ? toggleCommentScope : undefined}
                    draft={draft()}
                    onInput={setDraft}
                    onSubmit={submitComment}
                    onCancel={() => {
                      setActiveComment(null);
                      setDraft("");
                    }}
                  />
                )}
              </Show>
            </>
          );
        }}
      </For>

      <SelectionActionToolbar
        containerRef={() => rootRef}
        resolveSelection={resolveSelection}
        onComment={handleSelectionComment}
        onQuote={handleSelectionQuote}
      />
    </div>
  );
}
