import { batch, createEffect, createMemo, createSelector, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { createStore } from "solid-js/store";
import { highlightCodeLinesInWorker, type SyntaxToken } from "../lib/markdown-client";
import {
  analyzeDiffFiles,
  detectOneSidedDiffKind,
  type AnalyzedDiffFile,
  type AnalyzedHunk,
  type DiffLineEntry,
} from "../lib/smart-diff";
import { detectDiffCommentUnit } from "../lib/review-target-detector";
import { inferCodeFenceLang } from "../lib/timeline-groups";
import type { DiffCommentItem, LiveDiffFile, QuotedReplyState } from "../lib/types";
import { DiffHunkView, isSymbolUpdateSummary } from "./DiffHunkView";
import { DiffToolbar, type DiffViewMode } from "./DiffToolbar";
import { FileTypeIcon } from "./FileTypeIcon";
import { ChevronDownIcon, ChevronRightIcon, UndoIcon } from "./Icons";
import {
  buildDiffCommentTarget,
  buildDiffQuotedSnippet,
  formatRelativeDiffPath,
  indexDiffCommentsByLine,
  resolveDiffRangeSelection,
  toggleDiffCommentTargetScope,
  type ActiveDiffCommentTarget,
} from "./review/diff-comment-helpers";
import { type ResolvedSelectionTarget, SelectionActionToolbar } from "./review/SelectionActionToolbar";

interface DiffViewerProps {
  files: LiveDiffFile[];
  collapsedFiles: Record<string, boolean>;
  diffComments?: DiffCommentItem[];
  workingDirectory?: string | null;
  onToggleFileCollapse: (filePath: string) => void;
  onExpandFile: (filePath: string) => void;
  onUndoFile: (filePath: string) => void;
  onRevertHunk: (filePath: string, rawHunkPatch: string) => void;
  onAddDiffComment: (comment: Omit<DiffCommentItem, "id">) => void;
  onRemoveDiffComment?: (commentId: string) => void;
  onQuoteSelection?: (snippet: Omit<QuotedReplyState, "id">) => void;
}

const VIEW_MODE_STORAGE_KEY = "batten-diff-view-mode";
const WRAP_STORAGE_KEY = "batten-diff-wrap";
const SPLIT_DIFF_MIN_WIDTH_PX = 520;
const EMPTY_COMMENTS: DiffCommentItem[] = [];

function readInitialViewMode(): DiffViewMode {
  if (typeof window === "undefined") {
    return "unified";
  }
  try {
    return window.localStorage.getItem(VIEW_MODE_STORAGE_KEY) === "split" ? "split" : "unified";
  } catch {
    return "unified";
  }
}

function readInitialWrap(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  try {
    return window.localStorage.getItem(WRAP_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function DiffViewer(props: DiffViewerProps) {
  const [viewMode, setViewMode] = createSignal<DiffViewMode>(readInitialViewMode());
  const [wrapLines, setWrapLines] = createSignal<boolean>(readInitialWrap());
  const [hideFormatting, setHideFormatting] = createSignal<boolean>(true);
  const [expandedMovedOut, setExpandedMovedOut] = createSignal<Record<string, boolean>>({});
  const [pureMovedOnly, setPureMovedOnly] = createSignal<Record<string, boolean>>({});
  const [expandedNoiseHunks, setExpandedNoiseHunks] = createSignal<Record<string, boolean>>({});
  const [flashedAnchorId, setFlashedAnchorId] = createSignal<string | null>(null);
  const [syntaxTokensByLine, setSyntaxTokensByLine] = createStore<Record<string, SyntaxToken[] | undefined>>({});
  const [commentTarget, setCommentTarget] = createSignal<ActiveDiffCommentTarget | null>(null);
  const [hoveredLineKeys, setHoveredLineKeys] = createSignal<Set<string>>(new Set());
  const isCommentLineSelected = createSelector<string, string>(() => {
    const target = commentTarget();
    return target ? `${target.filePath}\0${target.anchorLineKey}` : "";
  });
  const [commentDraft, setCommentDraft] = createSignal("");
  const [containerWidth, setContainerWidth] = createSignal(0);
  let rootRef: HTMLDivElement | undefined;
  let flashTimer: ReturnType<typeof setTimeout> | null = null;
  let scrollTimer: ReturnType<typeof setTimeout> | null = null;

  onMount(() => {
    if (!rootRef || typeof ResizeObserver === "undefined") {
      return;
    }
    let rafId = 0;
    const measureWidth = () => {
      if (rootRef) {
        const nextWidth = Math.round(rootRef.getBoundingClientRect().width);
        setContainerWidth((prev) => (prev === nextWidth ? prev : nextWidth));
      }
    };
    const scheduleUpdate = () => {
      if (rafId !== 0) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        measureWidth();
      });
    };
    measureWidth();
    const observer = new ResizeObserver(scheduleUpdate);
    observer.observe(rootRef);
    onCleanup(() => {
      if (rafId !== 0) cancelAnimationFrame(rafId);
      observer.disconnect();
    });
  });

  onCleanup(() => {
    if (flashTimer) {
      clearTimeout(flashTimer);
    }
    if (scrollTimer) {
      clearTimeout(scrollTimer);
    }
  });

  const analyzedFiles = createMemo<AnalyzedDiffFile[]>(() => analyzeDiffFiles(props.files));

  const isSplitTooNarrow = createMemo(
    () => containerWidth() > 0 && containerWidth() < SPLIT_DIFF_MIN_WIDTH_PX,
  );

  const effectiveViewMode = createMemo<DiffViewMode>(() =>
    viewMode() === "split" && !isSplitTooNarrow() ? "split" : "unified",
  );

  const effectiveWrapLines = createMemo(() => wrapLines());

  const hasFormattingNoise = createMemo(() =>
    analyzedFiles().some((file) => file.formattingHunkCount > 0),
  );

  const toggleViewMode = (nextMode: DiffViewMode) => {
    setViewMode(nextMode);
    try {
      window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, nextMode);
    } catch {
      // Ignore storage quota errors.
    }
  };

  const toggleWrapLines = () => {
    const nextValue = !wrapLines();
    setWrapLines(nextValue);
    try {
      window.localStorage.setItem(WRAP_STORAGE_KEY, String(nextValue));
    } catch {
      // Ignore storage quota errors.
    }
  };

  const requestedSignatures = new Set<string>();

  createEffect(() => {
    const currentFiles = analyzedFiles();
    const collapsed = props.collapsedFiles;
    for (const file of currentFiles) {
      if (collapsed[file.filePath]) {
        continue;
      }
      const lang = inferCodeFenceLang(file.filePath);
      if (lang === "text") {
        continue;
      }
      const lineKeys: string[] = [];
      const lineTexts: string[] = [];
      for (const hunk of file.hunks) {
        for (const segment of hunk.segments) {
          if (segment.kind === "line") {
            lineKeys.push(segment.line.key);
            lineTexts.push(segment.line.text);
          } else {
            for (const nestedLine of segment.lines) {
              lineKeys.push(nestedLine.key);
              lineTexts.push(nestedLine.text);
            }
          }
        }
      }
      if (lineTexts.length === 0 || lineTexts.length > 1500) {
        continue;
      }
      const signature = `${file.filePath}\0${lang}\0${lineTexts.join("\n")}`;
      if (requestedSignatures.has(signature)) {
        continue;
      }
      requestedSignatures.add(signature);
      void highlightCodeLinesInWorker(lang, lineTexts).then((tokensMatrix) => {
        if (tokensMatrix.length !== lineKeys.length) {
          return;
        }
        batch(() => {
          for (let lineIndex = 0; lineIndex < lineKeys.length; lineIndex += 1) {
            const key = lineKeys[lineIndex]!;
            const rowTokens = tokensMatrix[lineIndex];
            if (rowTokens) {
              setSyntaxTokensByLine(key, rowTokens);
            }
          }
        });
      });
    }
  });

  const jumpToAnchor = (targetFilePath: string, anchorId: string) => {
    if (props.collapsedFiles[targetFilePath]) {
      props.onExpandFile(targetFilePath);
    }
    const performScroll = () => {
      const targetElement = document.querySelector<HTMLElement>(`[data-diff-anchor="${anchorId}"]`);
      if (!targetElement) {
        return;
      }
      targetElement.scrollIntoView({ behavior: "smooth", block: "center" });
      setFlashedAnchorId(anchorId);
      if (flashTimer) {
        clearTimeout(flashTimer);
      }
      flashTimer = setTimeout(() => {
        setFlashedAnchorId((current) => (current === anchorId ? null : current));
      }, 950);
    };
    if (scrollTimer) {
      clearTimeout(scrollTimer);
    }
    scrollTimer = setTimeout(performScroll, 30);
  };

  const openLineComment = (filePath: string, hunk: AnalyzedHunk, line: DiffLineEntry) => {
    setCommentTarget(buildDiffCommentTarget(filePath, hunk, line));
    setCommentDraft("");
  };

  const toggleCommentScope = () => {
    const current = commentTarget();
    if (current) {
      setCommentTarget(toggleDiffCommentTargetScope(current));
    }
  };

  const handleHoverLine = (hunk: AnalyzedHunk | null, line: DiffLineEntry | null) => {
    if (!hunk || !line) {
      setHoveredLineKeys(new Set<string>());
      return;
    }
    const unit = detectDiffCommentUnit(hunk, line.key);
    setHoveredLineKeys(new Set(unit?.lineKeys ?? [line.key]));
  };

  const handleSelectionComment = (target: ResolvedSelectionTarget) => {
    setCommentTarget({
      filePath: target.filePath,
      anchorLineKey: target.anchorKey,
      lineStart: target.lineStart,
      lineEnd: target.lineEnd,
      scope: "selection",
      label: target.lineEnd > target.lineStart ? `L${target.lineStart}-${target.lineEnd}` : `Line ${target.lineStart}`,
      codeLine: target.codeLine,
      selectedText: target.selectedText,
    });
    setCommentDraft("");
  };

  const handleSelectionQuote = (target: ResolvedSelectionTarget) => {
    if (props.onQuoteSelection) {
      props.onQuoteSelection(buildDiffQuotedSnippet(target, props.workingDirectory));
    }
  };

  const submitComment = () => {
    const target = commentTarget();
    const note = commentDraft().trim();
    if (!target || !note) {
      return;
    }
    props.onAddDiffComment({
      filePath: target.filePath,
      lineNumber: target.lineStart,
      lineEnd: target.lineEnd > target.lineStart ? target.lineEnd : undefined,
      scope: target.scope,
      blockLabel: target.label.replace(/\s+L\d+(?:-\d+)?$/, ""),
      selectedText: target.selectedText,
      codeLine: target.codeLine,
      comment: note,
      source: "diff",
    });
    setCommentTarget(null);
    setCommentDraft("");
  };

  const commentsByKey = createMemo(() => indexDiffCommentsByLine(props.diffComments));

  const getLineComments = (filePath: string, line: DiffLineEntry): DiffCommentItem[] => {
    const map = commentsByKey();
    if (map.size === 0) {
      return EMPTY_COMMENTS;
    }
    const targetNumber =
      line.kind === "del"
        ? line.oldLineNumber
        : (line.newLineNumber ?? line.oldLineNumber);
    if (targetNumber === null) {
      return EMPTY_COMMENTS;
    }
    const contextHits = map.get(`${filePath}|${targetNumber}|ctx`);
    if (line.kind === "del") {
      const deleteHits = map.get(`${filePath}|${targetNumber}|del`);
      if (deleteHits && contextHits) {
        return [...deleteHits, ...contextHits];
      }
      return deleteHits ?? contextHits ?? EMPTY_COMMENTS;
    }
    if (line.kind === "add") {
      const addHits = map.get(`${filePath}|${targetNumber}|add`);
      if (addHits && contextHits) {
        return [...addHits, ...contextHits];
      }
      return addHits ?? contextHits ?? EMPTY_COMMENTS;
    }
    return contextHits ?? EMPTY_COMMENTS;
  };

  return (
    <div ref={rootRef} class="shrink-0 flex flex-col gap-2.5 batten-fade-in">
      <DiffToolbar
        viewMode={viewMode()}
        splitTooNarrow={isSplitTooNarrow()}
        splitAutoUnified={viewMode() === "split" && isSplitTooNarrow()}
        hasFormattingNoise={hasFormattingNoise()}
        hideFormatting={hideFormatting()}
        effectiveWrapLines={effectiveWrapLines()}
        onChangeViewMode={toggleViewMode}
        onToggleHideFormatting={() => setHideFormatting((previous) => !previous)}
        onToggleWrapLines={toggleWrapLines}
      />

      <For each={analyzedFiles()}>
        {(file) => {
          const isCollapsed = () => Boolean(props.collapsedFiles[file.filePath]);
          const hasHunks = () => file.hunks.length > 0;
          const oneSidedKind = () => detectOneSidedDiffKind(file);
          const useSplitForFile = () => effectiveViewMode() === "split" && oneSidedKind() === null;
          const displayPath = () => formatRelativeDiffPath(file.filePath, props.workingDirectory);
          return (
            <div
              data-loupe-ignore="cramped-spacing"
              class="shrink-0 rounded-card border border-line bg-surface overflow-hidden"
              style={{ "content-visibility": "auto", "contain-intrinsic-size": "auto 180px" }}
            >
              <div class="px-3 py-2 bg-surface-2 flex items-center gap-2 select-none">
                <button
                  type="button"
                  aria-expanded={hasHunks() && !isCollapsed()}
                  title={isCollapsed() ? `Expand ${file.filePath}` : `Collapse ${file.filePath}`}
                  onClick={() => props.onToggleFileCollapse(file.filePath)}
                  class="flex-1 min-w-0 min-h-6 py-0.5 flex items-center gap-2 text-left"
                >
                  <FileTypeIcon path={file.filePath} class="w-3.5 h-3.5 shrink-0" />
                  <span
                    class="font-mono text-[11.5px] font-medium text-fg truncate"
                    title={file.filePath}
                  >
                    {displayPath()}
                  </span>
                  <Show
                    when={!isCollapsed() && hasHunks()}
                    fallback={<ChevronRightIcon class="w-3.5 h-3.5 text-muted shrink-0" />}
                  >
                    <ChevronDownIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                  </Show>
                </button>
                <div class="flex items-center gap-1.5 shrink-0">
                  <Show when={oneSidedKind()}>
                    {(kind) => (
                      <span
                        title={
                          viewMode() === "split"
                            ? "Shown full-width because this file has only one side"
                            : kind() === "new"
                              ? "Added file"
                              : "Deleted file"
                        }
                        class="font-sans text-[11px] text-muted pr-0.5 select-none"
                      >
                        {kind() === "new" ? "New file" : "Deleted"}
                      </span>
                    )}
                  </Show>
                  <span class="inline-flex items-center gap-1.5 font-mono text-[11px] tabular-nums pr-0.5">
                    <span class="text-ok">+{file.additions}</span>
                    <span class={file.deletions > 0 ? "text-bad" : "text-muted"}>
                      -{file.deletions}
                    </span>
                  </span>
                  <button
                    type="button"
                    aria-label={`Undo ${file.filePath}`}
                    title={`Revert all edits in ${file.filePath}`}
                    onClick={() => props.onUndoFile(file.filePath)}
                    class="w-6 h-6 -mr-1 rounded-control text-muted hover:text-fg hover:bg-surface-hover flex items-center justify-center transition-colors"
                  >
                    <UndoIcon class="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <Show when={file.summary && (isCollapsed() || !isSymbolUpdateSummary(file.summary))}>
                <div class="px-3 py-1.5 bg-surface-2/35 text-[11px] text-muted select-none truncate" title={file.summary}>
                  {file.summary}
                </div>
              </Show>

              <Show when={!isCollapsed() && hasHunks()}>
                <div
                  class={`font-mono text-[11px] bg-code-bg ${
                    effectiveWrapLines() ? "overflow-x-hidden" : "overflow-x-auto"
                  }`}
                >
                  <For each={file.hunks}>
                    {(hunk) => (
                      <DiffHunkView
                        file={file}
                        hunk={hunk}
                        useSplit={useSplitForFile()}
                        effectiveWrapLines={effectiveWrapLines()}
                        dedentCommonIndent={effectiveWrapLines()}
                        hideFormatting={hideFormatting()}
                        expandedNoiseHunks={expandedNoiseHunks()}
                        expandedMovedOut={expandedMovedOut()}
                        pureMovedOnly={pureMovedOnly()}
                        flashedAnchorId={flashedAnchorId()}
                        syntaxTokensByLine={syntaxTokensByLine}
                        commentTarget={commentTarget()}
                        commentDraft={commentDraft()}
                        hoveredLineKeys={hoveredLineKeys()}
                        isCommentLineSelected={isCommentLineSelected}
                        getLineComments={getLineComments}
                        onHoverLine={handleHoverLine}
                        onOpenLineComment={openLineComment}
                        onToggleCommentScope={toggleCommentScope}
                        onRemoveDiffComment={props.onRemoveDiffComment}
                        onChangeCommentDraft={setCommentDraft}
                        onSubmitComment={submitComment}
                        onCancelComment={() => setCommentTarget(null)}
                        onRevertHunk={props.onRevertHunk}
                        onExpandNoiseHunk={(hunkKey) =>
                          setExpandedNoiseHunks((previous) => ({ ...previous, [hunkKey]: true }))
                        }
                        onToggleMovedOut={(moveId) =>
                          setExpandedMovedOut((previous) => ({
                            ...previous,
                            [moveId]: !previous[moveId],
                          }))
                        }
                        onTogglePureMovedOnly={(moveId) =>
                          setPureMovedOnly((previous) => ({
                            ...previous,
                            [moveId]: !previous[moveId],
                          }))
                        }
                        onJumpToAnchor={jumpToAnchor}
                      />
                    )}
                  </For>
                </div>
              </Show>
            </div>
          );
        }}
      </For>

      <SelectionActionToolbar
        containerRef={() => rootRef}
        resolveSelection={resolveDiffRangeSelection}
        onComment={handleSelectionComment}
        onQuote={handleSelectionQuote}
      />
    </div>
  );
}
