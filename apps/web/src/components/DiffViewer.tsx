import { batch, createEffect, createMemo, createSelector, createSignal, For, onCleanup, Show } from "solid-js";
import { createStore } from "solid-js/store";
import { highlightCodeLinesInWorker, type SyntaxToken } from "../lib/markdown-client";
import {
  analyzeDiffFiles,
  buildSplitRows,
  detectOneSidedDiffKind,
  mergeSyntaxAndInlineDiff,
  type AnalyzedDiffFile,
  type AnalyzedHunk,
  type DiffLineEntry,
  type MoveDescriptor,
} from "../lib/smart-diff";
import { inferCodeFenceLang } from "../lib/timeline-groups";
import type { DiffCommentItem, LiveDiffFile } from "../lib/types";
import { FileTypeIcon } from "./FileTypeIcon";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CommentIcon,
  CornerDownRightIcon,
  SplitColumnsIcon,
  UndoIcon,
  UnifiedDiffIcon,
  WrapTextIcon,
} from "./Icons";

type DiffViewMode = "unified" | "split";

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

function isSymbolUpdateSummary(summary: string): boolean {
  return summary.startsWith("Updated ");
}

function fileBasename(filePath: string): string {
  const normalized = filePath.replaceAll("\\", "/");
  return normalized.split("/").pop() ?? normalized;
}

function formatMovedOutLabel(move: MoveDescriptor): string {
  const lineWord = move.movedLineCount === 1 ? "line" : "lines";
  if (move.direction === "cross-file") {
    return `Moved to ${fileBasename(move.targetFilePath)} L${move.targetStartLine} (${move.movedLineCount} ${lineWord})`;
  }
  const directionWord = move.direction === "down" ? "down" : "up";
  return `Moved ${directionWord} to L${move.targetStartLine} (${move.movedLineCount} ${lineWord})`;
}

function formatMovedInLabel(move: MoveDescriptor): string {
  const origin =
    move.direction === "cross-file"
      ? `${fileBasename(move.sourceFilePath)} L${move.sourceStartLine}`
      : `L${move.sourceStartLine}`;
  if (move.isPureMove) {
    return `Moved from ${origin}, no edits`;
  }
  const editParts: string[] = [];
  if (move.innerAddedCount > 0) {
    editParts.push(`+${move.innerAddedCount}`);
  }
  if (move.innerDeletedCount > 0) {
    editParts.push(`-${move.innerDeletedCount}`);
  }
  return `Moved from ${origin}, ${editParts.join(" ")} edited`;
}

function lineSign(line: DiffLineEntry): string {
  if (line.role === "moved-unchanged") {
    return " ";
  }
  if (line.kind === "add") {
    return "+";
  }
  if (line.kind === "del") {
    return "-";
  }
  return " ";
}

function lineBackgroundClass(line: DiffLineEntry): string {
  if (line.role === "moved-unchanged") {
    return "batten-diff-move";
  }
  if (line.kind === "add") {
    return "batten-diff-add";
  }
  if (line.kind === "del") {
    return "batten-diff-del";
  }
  return "";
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
  let flashTimer: ReturnType<typeof setTimeout> | null = null;
  let scrollTimer: ReturnType<typeof setTimeout> | null = null;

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

  const effectiveWrapLines = createMemo(() =>
    hasExplicitWrap()
      ? wrapLines()
      : viewMode() === "split" || isNarrowViewport()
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

  const EMPTY_COMMENTS: DiffCommentItem[] = [];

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

  const renderCodeContent = (
    filePath: string,
    line: DiffLineEntry,
    splitMode = false,
    lineComments: () => DiffCommentItem[] = () => EMPTY_COMMENTS,
  ) => {
    const wrapClass = effectiveWrapLines()
      ? "whitespace-pre-wrap break-words"
      : splitMode
        ? "whitespace-pre overflow-x-auto"
        : "whitespace-pre";
    const commentSummary = () => lineComments().map((item) => item.comment).join(" | ");
    return (
      <span class={`block px-2 min-w-0 select-text ${wrapClass}`}>
        <Show when={lineComments().length > 0}>
          <span
            data-diff-comment-badge="true"
            title={`${filePath}:${lineComments()[0]?.lineNumber ?? ""} - ${commentSummary()}`}
            aria-label={`Diff comment: ${commentSummary()}`}
            class="inline-flex items-center gap-0.5 rounded-chip bg-info/15 border border-info/30 text-info px-1 py-px mr-1.5 font-sans text-[10px] font-medium align-middle"
          >
            <CommentIcon class="w-2.5 h-2.5 shrink-0" />
            <Show when={lineComments().length > 1}>
              <span>{lineComments().length}</span>
            </Show>
          </span>
        </Show>
        <Show when={line.text.length > 0} fallback={<span>{" "}</span>}>
          {mergeSyntaxAndInlineDiff(line.text, syntaxTokensByLine[line.key], line.inlineSpans).map(
            (token) => (
              <span
                style={
                  token.color || token.fontStyle
                    ? {
                        color: token.color,
                        "font-style": token.fontStyle && (token.fontStyle & 1) ? "italic" : undefined,
                        "font-weight": token.fontStyle && (token.fontStyle & 2) ? "600" : undefined,
                      }
                    : undefined
                }
                class={
                  token.highlight === "add"
                    ? "batten-diff-word-add"
                    : token.highlight === "del"
                      ? "batten-diff-word-del"
                      : undefined
                }
              >
                {token.text}
              </span>
            ),
          )}
        </Show>
      </span>
    );
  };

  const renderInlineCommentForm = (filePath: string, line: DiffLineEntry | null) => (
    <Show when={line && isCommentLineSelected(`${filePath}\0${line.key}`)}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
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
        }}
        class="px-3 py-1.5 bg-surface flex items-center gap-1.5 font-sans"
      >
        <input
          type="text"
          autofocus
          value={commentDraft()}
          onInput={(event) => setCommentDraft(event.currentTarget.value)}
          placeholder={`Comment on line ${commentTarget()?.lineNumber ?? ""}...`}
          class="flex-1 min-w-0 h-6 rounded-control border border-line bg-surface-2/50 px-2 text-[11px] text-fg outline-none focus:border-fg/40"
        />
        <button
          type="submit"
          disabled={!commentDraft().trim()}
          title="Add inline comment to prompt"
          class="h-6 px-2 rounded-pill bg-action text-action-fg text-[10.5px] font-medium disabled:opacity-40"
        >
          Add
        </button>
        <button
          type="button"
          title="Cancel inline comment"
          onClick={() => setCommentTarget(null)}
          class="h-6 px-2 rounded-pill bg-surface-2 text-muted text-[10.5px]"
        >
          Cancel
        </button>
      </form>
    </Show>
  );

  const renderUnifiedLine = (filePath: string, line: DiffLineEntry) => {
    const sign = lineSign(line);
    const lineComments = () => getLineComments(filePath, line);
    const hasComments = () => lineComments().length > 0;
    const signColor =
      line.role === "moved-unchanged"
        ? "text-info/70"
        : line.kind === "add"
          ? "text-ok"
          : line.kind === "del"
            ? "text-bad"
            : "text-subtle";
    const textColor =
      line.role === "moved-unchanged"
        ? "text-fg/80"
        : line.kind === "context"
          ? "text-muted"
          : "text-fg";
    return (
      <>
        <div
          data-diff-commented={hasComments() ? "true" : undefined}
          onClick={() => openLineComment(filePath, line)}
          title={
            hasComments()
              ? `Comment: ${lineComments().map((item) => item.comment).join(" | ")} (click to add another)`
              : "Click to comment on this line"
          }
          class={`batten-diff-grid ${effectiveWrapLines() ? "" : "batten-diff-grid-scroll"} cursor-pointer hover:brightness-[0.97] ${lineBackgroundClass(line)} ${
            hasComments() ? "batten-diff-commented" : ""
          } ${textColor}`}
        >
          <span class="select-none text-right pr-1.5 text-[10px] text-subtle/80 tabular-nums leading-[1.65]">
            {line.oldLineNumber ?? ""}
          </span>
          <span class="select-none text-right pr-1.5 text-[10px] text-subtle/80 tabular-nums leading-[1.65]">
            {line.newLineNumber ?? ""}
          </span>
          <span class={`select-none text-center font-medium leading-[1.65] ${signColor}`}>
            {sign}
          </span>
          <div class="min-w-0 leading-[1.65]">
            {renderCodeContent(filePath, line, false, lineComments)}
          </div>
        </div>
        {renderInlineCommentForm(filePath, line)}
      </>
    );
  };

  const renderSplitCell = (filePath: string, line: DiffLineEntry | null, side: "left" | "right") => {
    if (!line) {
      return <div class="batten-diff-split-empty" aria-hidden="true" />;
    }
    const lineComments = () => getLineComments(filePath, line);
    const hasComments = () => lineComments().length > 0;
    const lineNumber = side === "left" ? line.oldLineNumber : line.newLineNumber;
    const sign = line.role === "moved-unchanged" ? " " : lineSign(line);
    const signColor =
      line.kind === "add" ? "text-ok" : line.kind === "del" ? "text-bad" : "text-subtle";
    const background =
      line.role === "moved-unchanged"
        ? "batten-diff-move"
        : side === "left" && line.kind === "del"
          ? "batten-diff-del"
          : side === "right" && line.kind === "add"
            ? "batten-diff-add"
            : "";
    return (
      <div
        data-diff-commented={hasComments() ? "true" : undefined}
        onClick={() => openLineComment(filePath, line)}
        title={
          hasComments()
            ? `Comment: ${lineComments().map((item) => item.comment).join(" | ")} (click to add another)`
            : "Click to comment on this line"
        }
        class={`batten-diff-split-cell cursor-pointer hover:brightness-[0.97] ${background} ${
          hasComments() ? "batten-diff-commented" : ""
        } ${line.kind === "context" ? "text-muted" : "text-fg"}`}
      >
        <span class="select-none text-right pr-1.5 text-[10px] text-subtle/80 tabular-nums leading-[1.65]">
          {lineNumber ?? ""}
        </span>
        <span class={`select-none text-center font-medium leading-[1.65] ${signColor}`}>
          {sign}
        </span>
        <div class="min-w-0 overflow-hidden leading-[1.65]">
          {renderCodeContent(filePath, line, true, lineComments)}
        </div>
      </div>
    );
  };

  const renderMovedOutBanner = (move: MoveDescriptor) => {
    const anchorId = `${move.moveId}-source`;
    const isExpanded = () => Boolean(expandedMovedOut()[move.moveId]);
    const isFlashed = () => flashedAnchorId() === anchorId;
    return (
      <div
        data-diff-anchor={anchorId}
        class={`batten-diff-move-banner px-2.5 py-1.5 flex items-center justify-between gap-2 font-sans text-[11px] text-fg select-none ${
          isFlashed() ? "batten-diff-jump-flash" : ""
        }`}
      >
        <span class="flex items-center gap-1.5 min-w-0 truncate">
          <Show
            when={move.direction === "up"}
            fallback={
              <Show
                when={move.direction === "down"}
                fallback={<CornerDownRightIcon class="w-3.5 h-3.5 text-info shrink-0" />}
              >
                <ArrowDownIcon class="w-3.5 h-3.5 text-info shrink-0" />
              </Show>
            }
          >
            <ArrowUpIcon class="w-3.5 h-3.5 text-info shrink-0" />
          </Show>
          <span class="truncate">{formatMovedOutLabel(move)}</span>
        </span>
        <span class="flex items-center gap-2 shrink-0">
          <button
            type="button"
            title="Jump to corresponding moved block"
            onClick={() => jumpToAnchor(move.targetFilePath, `${move.moveId}-target`)}
            class="text-info hover:underline font-medium"
          >
            Jump
          </button>
          <button
            type="button"
            title={isExpanded() ? "Hide removed original lines" : "Show removed original lines at original location"}
            onClick={() =>
              setExpandedMovedOut((previous) => ({
                ...previous,
                [move.moveId]: !previous[move.moveId],
              }))
            }
            class="text-fg/80 hover:text-fg underline decoration-line underline-offset-2 font-medium"
          >
            {isExpanded() ? "Hide old" : "Show old"}
          </button>
        </span>
      </div>
    );
  };

  const renderMovedInBanner = (move: MoveDescriptor) => {
    const anchorId = `${move.moveId}-target`;
    const showPureOnly = () => Boolean(pureMovedOnly()[move.moveId]);
    const isFlashed = () => flashedAnchorId() === anchorId;
    return (
      <div
        data-diff-anchor={anchorId}
        class={`batten-diff-move-banner px-2.5 py-1.5 flex items-center justify-between gap-2 font-sans text-[11px] text-fg select-none ${
          isFlashed() ? "batten-diff-jump-flash" : ""
        }`}
      >
        <span class="flex items-center gap-1.5 min-w-0 truncate">
          <CornerDownRightIcon class="w-3.5 h-3.5 text-info shrink-0" />
          <span class="truncate">{formatMovedInLabel(move)}</span>
        </span>
        <span class="flex items-center gap-2 shrink-0">
          <button
            type="button"
            title="Jump to original moved block"
            onClick={() => jumpToAnchor(move.sourceFilePath, `${move.moveId}-source`)}
            class="text-info hover:underline font-medium"
          >
            Jump
          </button>
          <Show when={!move.isPureMove}>
            <button
              type="button"
              title={
                showPureOnly()
                  ? "Show deletions and additions inside this moved block"
                  : "Show only the final moved lines"
              }
              onClick={() =>
                setPureMovedOnly((previous) => ({
                  ...previous,
                  [move.moveId]: !previous[move.moveId],
                }))
              }
              class="text-fg/80 hover:text-fg underline decoration-line underline-offset-2 font-medium"
            >
              {showPureOnly() ? "Compare edits" : "Final only"}
            </button>
          </Show>
        </span>
      </div>
    );
  };

  const renderHunkBody = (file: AnalyzedDiffFile, hunk: AnalyzedHunk, useSplit: boolean) => {
    const isNoiseHunk = () =>
      hunk.structuralKind === "formatting" || hunk.structuralKind === "imports-reordered";
    const isNoiseCollapsed = () =>
      hideFormatting() && isNoiseHunk() && !expandedNoiseHunks()[hunk.key];

    const noiseLabel = () =>
      hunk.structuralKind === "imports-reordered"
        ? `Imports reordered (${hunk.changedLineCount} lines)`
        : `Formatting only (${hunk.changedLineCount} lines)`;

    const hunkHeadingText = () =>
      hunk.symbolName && isSymbolUpdateSummary(file.summary)
        ? `Updated ${hunk.displayHeading}`
        : hunk.displayHeading;

    return (
      <div class="flex flex-col">
        <Show when={hunk.rawHeader.startsWith("@@")}>
          <div class="px-3 py-1 flex items-center justify-between gap-2 bg-surface-2/40 select-none">
            <span class="text-[11px] font-sans text-muted truncate" title={hunk.rawHeader}>
              {hunkHeadingText()}
            </span>
            <button
              type="button"
              title="Restore this diff hunk to its pre-edit state (asks for confirmation)"
              onClick={() => props.onRevertHunk(file.filePath, hunk.rawPatch)}
              class="min-h-6 px-1.5 inline-flex items-center rounded-control text-[10.5px] font-sans font-medium text-muted hover:text-bad hover:bg-surface-2 shrink-0 transition-colors"
            >
              Revert hunk
            </button>
          </div>
        </Show>

        <Show
          when={!isNoiseCollapsed()}
          fallback={
            <div class="px-3 py-1.5 flex items-center justify-between gap-2 bg-surface-2/25 font-sans text-[11px] text-muted select-none">
              <span class="truncate">{noiseLabel()}</span>
              <button
                type="button"
                title="Expand hidden formatting hunk"
                onClick={() =>
                  setExpandedNoiseHunks((previous) => ({
                    ...previous,
                    [hunk.key]: true,
                  }))
                }
                class="text-info hover:underline font-medium shrink-0"
              >
                Show
              </button>
            </div>
          }
        >
          <Show
            when={useSplit}
            fallback={
              <For each={hunk.segments}>
                {(segment) => {
                  if (segment.kind === "line") {
                    return renderUnifiedLine(file.filePath, segment.line);
                  }
                  if (segment.kind === "moved-out") {
                    return (
                      <div class="batten-diff-move-frame">
                        {renderMovedOutBanner(segment.move)}
                        <Show when={expandedMovedOut()[segment.move.moveId]}>
                          <For each={segment.lines}>
                            {(line) => renderUnifiedLine(file.filePath, line)}
                          </For>
                        </Show>
                      </div>
                    );
                  }
                  const visibleLines = () =>
                    pureMovedOnly()[segment.move.moveId]
                      ? segment.lines.filter((line) => line.role !== "moved-edit-del")
                      : segment.lines;
                  return (
                    <div class="batten-diff-move-frame">
                      {renderMovedInBanner(segment.move)}
                      <For each={visibleLines()}>
                        {(line) => renderUnifiedLine(file.filePath, line)}
                      </For>
                    </div>
                  );
                }}
              </For>
            }
          >
            <For each={buildSplitRows(hunk.segments)}>
              {(row) => {
                const splitGridClass = () =>
                  effectiveWrapLines()
                    ? "batten-diff-split-grid batten-diff-split-wrap"
                    : "batten-diff-split-grid batten-diff-split-grid-scroll";
                if (row.kind === "moved-out" && row.move) {
                  return (
                    <div class="batten-diff-move-frame">
                      {renderMovedOutBanner(row.move)}
                      <Show when={expandedMovedOut()[row.move.moveId] && row.movedOutLines}>
                        <For each={row.movedOutLines}>
                          {(line) => (
                            <>
                              <div class={splitGridClass()}>
                                {renderSplitCell(file.filePath, line, "left")}
                                {renderSplitCell(file.filePath, null, "right")}
                              </div>
                              {renderInlineCommentForm(file.filePath, line)}
                            </>
                          )}
                        </For>
                      </Show>
                    </div>
                  );
                }
                if (row.kind === "moved-in-header" && row.move) {
                  return renderMovedInBanner(row.move);
                }
                return (
                  <>
                    <div class={splitGridClass()}>
                      {renderSplitCell(file.filePath, row.left, "left")}
                      {renderSplitCell(file.filePath, row.right, "right")}
                    </div>
                    {renderInlineCommentForm(file.filePath, row.left)}
                    {renderInlineCommentForm(file.filePath, row.right)}
                  </>
                );
              }}
            </For>
          </Show>
        </Show>
      </div>
    );
  };

  return (
    <div class="shrink-0 flex flex-col gap-2.5 batten-fade-in">
      <div class="flex items-center justify-between gap-2 px-0.5 text-[11px] select-none">
        <div class="flex items-center gap-0.5 p-0.5 rounded-pill bg-surface-2/80">
          <button
            type="button"
            aria-pressed={viewMode() === "unified"}
            title="Show unified single-column diff"
            onClick={() => toggleViewMode("unified")}
            class={`px-2 py-0.5 rounded-pill font-medium inline-flex items-center gap-1 transition-colors ${
              viewMode() === "unified"
                ? "bg-surface text-fg shadow-viewport"
                : "text-muted hover:text-fg"
            }`}
          >
            <UnifiedDiffIcon class="w-3 h-3 shrink-0" />
            <span>Unified</span>
          </button>
          <button
            type="button"
            aria-pressed={viewMode() === "split"}
            title="Show side-by-side split diff"
            onClick={() => toggleViewMode("split")}
            class={`px-2 py-0.5 rounded-pill font-medium inline-flex items-center gap-1 transition-colors ${
              viewMode() === "split"
                ? "bg-surface text-fg shadow-viewport"
                : "text-muted hover:text-fg"
            }`}
          >
            <SplitColumnsIcon class="w-3 h-3 shrink-0" />
            <span>Split</span>
          </button>
        </div>
        <div class="flex items-center gap-1.5">
          <Show when={hasFormattingNoise()}>
            <button
              type="button"
              aria-pressed={hideFormatting()}
              title={
                hideFormatting()
                  ? "Show formatting-only and import-reorder hunks"
                  : "Hide formatting-only and import-reorder hunks"
              }
              onClick={() => setHideFormatting((previous) => !previous)}
              class={`h-6 px-2 rounded-control text-[11px] transition-colors ${
                hideFormatting()
                  ? "bg-surface-hover text-fg font-medium"
                  : "text-muted hover:text-fg hover:bg-surface-2"
              }`}
            >
              {hideFormatting() ? "Show formatting" : "Hide formatting"}
            </button>
          </Show>
          <button
            type="button"
            aria-pressed={effectiveWrapLines()}
            title={effectiveWrapLines() ? "Disable line wrapping" : "Wrap long lines"}
            onClick={toggleWrapLines}
            class={`h-6 px-2 rounded-control text-[11px] inline-flex items-center gap-1 transition-colors ${
              effectiveWrapLines()
                ? "bg-surface-hover text-fg font-medium"
                : "text-muted hover:text-fg hover:bg-surface-2"
            }`}
          >
            <WrapTextIcon class="w-3 h-3 shrink-0" />
            <span>Wrap</span>
          </button>
        </div>
      </div>

      <For each={analyzedFiles()}>
        {(file) => {
          const isCollapsed = () => Boolean(props.collapsedFiles[file.filePath]);
          const hasHunks = () => file.hunks.length > 0;
          const oneSidedKind = () => detectOneSidedDiffKind(file);
          const useSplitForFile = () => viewMode() === "split" && oneSidedKind() === null;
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
                <div class="font-mono text-[11px] bg-code-bg py-1 overflow-x-auto">
                  <For each={file.hunks}>
                    {(hunk) => renderHunkBody(file, hunk, useSplitForFile())}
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
