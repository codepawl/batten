import { batch, createEffect, createMemo, createSelector, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { createStore } from "solid-js/store";
import { highlightCodeLinesInWorker, type SyntaxToken } from "../lib/markdown-client";
import {
  analyzeDiffFiles,
  detectOneSidedDiffKind,
  type AnalyzedDiffFile,
  type DiffLineEntry,
} from "../lib/smart-diff";
import { inferCodeFenceLang } from "../lib/timeline-groups";
import type { DiffCommentItem, LiveDiffFile } from "../lib/types";
import { DiffHunkView, isSymbolUpdateSummary } from "./DiffHunkView";
import { DiffToolbar, type DiffViewMode } from "./DiffToolbar";
import { FileTypeIcon } from "./FileTypeIcon";
import { ChevronDownIcon, ChevronRightIcon, UndoIcon } from "./Icons";

interface DiffViewerProps {
  files: LiveDiffFile[];
  collapsedFiles: Record<string, boolean>;
  diffComments?: DiffCommentItem[];
  workingDirectory?: string | null;
  onToggleFileCollapse: (filePath: string) => void;
  onExpandFile: (filePath: string) => void;
  onUndoFile: (filePath: string) => void;
  onRevertHunk: (filePath: string, rawHunkPatch: string) => void;
  onAddDiffComment: (comment: {
    filePath: string;
    lineNumber: number;
    codeLine: string;
    comment: string;
  }) => void;
}

const VIEW_MODE_STORAGE_KEY = "batten-diff-view-mode";
const WRAP_STORAGE_KEY = "batten-diff-wrap";
const SPLIT_DIFF_MIN_WIDTH_PX = 560;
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

function readInitialHasExplicitWrap(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  try {
    return window.localStorage.getItem(WRAP_STORAGE_KEY) !== null;
  } catch {
    return false;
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

function linePrefixForComment(line: DiffLineEntry): string {
  if (line.kind === "add") {
    return `+${line.text}`;
  }
  if (line.kind === "del") {
    return `-${line.text}`;
  }
  return line.text;
}

function formatRelativeDiffPath(filePath: string, workingDirectory?: string | null): string {
  const cleanedPath = filePath.trim().replaceAll("\\", "/");
  const cleanedRoot = (workingDirectory ?? "").trim().replaceAll("\\", "/").replace(/\/+$/, "");
  if (!cleanedRoot) {
    return cleanedPath;
  }
  const isWindowsDrive = /^[a-zA-Z]:\//.test(cleanedRoot);
  const comparePath = isWindowsDrive ? cleanedPath.toLowerCase() : cleanedPath;
  const compareRoot = isWindowsDrive ? cleanedRoot.toLowerCase() : cleanedRoot;
  if (comparePath.startsWith(`${compareRoot}/`)) {
    return cleanedPath.slice(cleanedRoot.length + 1);
  }
  return cleanedPath;
}

export function DiffViewer(props: DiffViewerProps) {
  const [viewMode, setViewMode] = createSignal<DiffViewMode>(readInitialViewMode());
  const [wrapLines, setWrapLines] = createSignal<boolean>(readInitialWrap());
  const [hasExplicitWrap, setHasExplicitWrap] = createSignal<boolean>(readInitialHasExplicitWrap());
  const [isNarrowViewport, setIsNarrowViewport] = createSignal<boolean>(
    typeof window !== "undefined" ? window.innerWidth < 1024 : false,
  );
  const [hideFormatting, setHideFormatting] = createSignal<boolean>(true);
  const [expandedMovedOut, setExpandedMovedOut] = createSignal<Record<string, boolean>>({});
  const [pureMovedOnly, setPureMovedOnly] = createSignal<Record<string, boolean>>({});
  const [expandedNoiseHunks, setExpandedNoiseHunks] = createSignal<Record<string, boolean>>({});
  const [flashedAnchorId, setFlashedAnchorId] = createSignal<string | null>(null);
  const [syntaxTokensByLine, setSyntaxTokensByLine] = createStore<Record<string, SyntaxToken[] | undefined>>({});
  const [commentTarget, setCommentTarget] = createSignal<{
    filePath: string;
    lineKey: string;
    lineNumber: number;
    codeLine: string;
  } | null>(null);
  const isCommentLineSelected = createSelector<string, string>(() => {
    const target = commentTarget();
    return target ? `${target.filePath}\0${target.lineKey}` : "";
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
    const updateWidth = () => {
      if (rootRef) {
        setContainerWidth(Math.round(rootRef.getBoundingClientRect().width));
      }
    };
    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(rootRef);
    onCleanup(() => observer.disconnect());
  });

  onCleanup(() => {
    if (flashTimer) {
      clearTimeout(flashTimer);
    }
    if (scrollTimer) {
      clearTimeout(scrollTimer);
    }
  });

  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    const narrowQuery = window.matchMedia("(max-width: 1023px)");
    setIsNarrowViewport(narrowQuery.matches);
    const onNarrowChange = (event: MediaQueryListEvent) => setIsNarrowViewport(event.matches);
    narrowQuery.addEventListener("change", onNarrowChange);
    onCleanup(() => narrowQuery.removeEventListener("change", onNarrowChange));
  }

  const analyzedFiles = createMemo<AnalyzedDiffFile[]>(() => analyzeDiffFiles(props.files));

  const isSplitTooNarrow = createMemo(
    () => containerWidth() > 0 && containerWidth() < SPLIT_DIFF_MIN_WIDTH_PX,
  );

  const effectiveViewMode = createMemo<DiffViewMode>(() =>
    viewMode() === "split" && !isSplitTooNarrow() ? "split" : "unified",
  );

  const effectiveWrapLines = createMemo(() =>
    hasExplicitWrap()
      ? wrapLines()
      : viewMode() === "split" || isSplitTooNarrow() || isNarrowViewport()
        ? true
        : wrapLines(),
  );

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
    const nextValue = !effectiveWrapLines();
    setWrapLines(nextValue);
    setHasExplicitWrap(true);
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

  const openLineComment = (filePath: string, line: DiffLineEntry) => {
    const selection = window.getSelection()?.toString() ?? "";
    if (selection.length > 0) {
      return;
    }
    const lineNumber = line.newLineNumber ?? line.oldLineNumber ?? 1;
    setCommentTarget({
      filePath,
      lineKey: line.key,
      lineNumber,
      codeLine: linePrefixForComment(line),
    });
    setCommentDraft("");
  };

  const submitComment = () => {
    const target = commentTarget();
    const note = commentDraft().trim();
    if (!target || !note) {
      return;
    }
    props.onAddDiffComment({
      filePath: target.filePath,
      lineNumber: target.lineNumber,
      codeLine: target.codeLine,
      comment: note,
    });
    setCommentTarget(null);
    setCommentDraft("");
  };

  const commentsByKey = createMemo(() => {
    const map = new Map<string, DiffCommentItem[]>();
    const all = props.diffComments;
    if (!all || all.length === 0) {
      return map;
    }
    for (const item of all) {
      const bucket = item.codeLine.startsWith("+")
        ? "add"
        : item.codeLine.startsWith("-")
          ? "del"
          : "ctx";
      const lookupKey = `${item.filePath}|${item.lineNumber}|${bucket}`;
      const existing = map.get(lookupKey);
      if (existing) {
        existing.push(item);
      } else {
        map.set(lookupKey, [item]);
      }
    }
    return map;
  });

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
                  <Show
                    when={!isCollapsed() && hasHunks()}
                    fallback={<ChevronRightIcon class="w-3.5 h-3.5 text-muted shrink-0" />}
                  >
                    <ChevronDownIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                  </Show>
                  <FileTypeIcon path={file.filePath} class="w-3.5 h-3.5 shrink-0" />
                  <span
                    class="font-mono text-[11.5px] font-medium text-fg truncate"
                    title={file.filePath}
                  >
                    {displayPath()}
                  </span>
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
                        class="font-sans text-[10.5px] text-muted pr-0.5 select-none"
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
                        commentLineNumber={commentTarget()?.lineNumber ?? null}
                        commentDraft={commentDraft()}
                        isCommentLineSelected={isCommentLineSelected}
                        getLineComments={getLineComments}
                        onOpenLineComment={openLineComment}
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
    </div>
  );
}
