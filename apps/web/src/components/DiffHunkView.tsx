import { createMemo, For, Show } from "solid-js";
import type { SyntaxToken } from "../lib/markdown-client";
import {
  buildSplitRows,
  computeHunkCommonIndent,
  mergeSyntaxAndInlineDiff,
  trimMergedDiffLeadingIndent,
  type AnalyzedDiffFile,
  type AnalyzedHunk,
  type DiffLineEntry,
  type MoveDescriptor,
} from "../lib/smart-diff";
import type { DiffCommentItem, ReviewCommentScope } from "../lib/types";
import { ArrowDownIcon, ArrowUpIcon, CommentIcon, CornerDownRightIcon, PlusIcon } from "./Icons";
import { InlineCommentComposer, InlineSavedCommentsList } from "./review/InlineCommentComposer";

export function isSymbolUpdateSummary(summary: string): boolean {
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

export interface DiffCommentTargetInfo {
  filePath: string;
  anchorLineKey: string;
  lineStart: number;
  lineEnd: number;
  scope: ReviewCommentScope;
  label: string;
  selectedText?: string;
  lineKeys?: string[];
  alternate?: { scope: "line" | "block"; lineStart: number; lineEnd: number };
}

export interface DiffHunkViewProps {
  file: AnalyzedDiffFile;
  hunk: AnalyzedHunk;
  useSplit: boolean;
  effectiveWrapLines: boolean;
  dedentCommonIndent?: boolean;
  hideFormatting: boolean;
  expandedNoiseHunks: Record<string, boolean>;
  expandedMovedOut: Record<string, boolean>;
  pureMovedOnly: Record<string, boolean>;
  flashedAnchorId: string | null;
  syntaxTokensByLine: Record<string, SyntaxToken[] | undefined>;
  commentTarget: DiffCommentTargetInfo | null;
  commentDraft: string;
  hoveredLineKeys: Set<string>;
  isCommentLineSelected: (key: string) => boolean;
  getLineComments: (filePath: string, line: DiffLineEntry) => DiffCommentItem[];
  onHoverLine: (hunk: AnalyzedHunk | null, line: DiffLineEntry | null) => void;
  onOpenLineComment: (filePath: string, hunk: AnalyzedHunk, line: DiffLineEntry) => void;
  onToggleCommentScope: () => void;
  onRemoveDiffComment?: (commentId: string) => void;
  onChangeCommentDraft: (value: string) => void;
  onSubmitComment: () => void;
  onCancelComment: () => void;
  onRevertHunk: (filePath: string, rawHunkPatch: string) => void;
  onExpandNoiseHunk: (hunkKey: string) => void;
  onToggleMovedOut: (moveId: string) => void;
  onTogglePureMovedOnly: (moveId: string) => void;
  onJumpToAnchor: (targetFilePath: string, anchorId: string) => void;
}

const EMPTY_COMMENTS: DiffCommentItem[] = [];

export function DiffHunkView(props: DiffHunkViewProps) {
  const isNoiseHunk = () =>
    props.hunk.structuralKind === "formatting" || props.hunk.structuralKind === "imports-reordered";
  const isNoiseCollapsed = () =>
    props.hideFormatting && isNoiseHunk() && !props.expandedNoiseHunks[props.hunk.key];

  const commonIndent = createMemo(() =>
    props.dedentCommonIndent ? computeHunkCommonIndent(props.hunk) : 0,
  );

  const noiseLabel = () =>
    props.hunk.structuralKind === "imports-reordered"
      ? `Imports reordered (${props.hunk.changedLineCount} lines)`
      : `Formatting only (${props.hunk.changedLineCount} lines)`;

  const hunkHeadingText = () =>
    props.hunk.symbolName && isSymbolUpdateSummary(props.file.summary)
      ? `Updated ${props.hunk.displayHeading}`
      : props.hunk.displayHeading;

  const renderCodeContent = (
    filePath: string,
    line: DiffLineEntry,
    splitMode = false,
    lineComments: () => DiffCommentItem[] = () => EMPTY_COMMENTS,
  ) => {
    const wrapClass = props.effectiveWrapLines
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
            class="inline-flex items-center gap-0.5 rounded-chip bg-info/15 border border-info/30 text-info px-1 py-px mr-1.5 font-sans text-[11px] font-medium align-middle"
          >
            <CommentIcon class="w-2.5 h-2.5 shrink-0" />
            <Show when={lineComments().length > 1}>
              <span>{lineComments().length}</span>
            </Show>
          </span>
        </Show>
        <Show when={line.text.length > 0} fallback={<span>{" "}</span>}>
          {(() => {
            const merged = mergeSyntaxAndInlineDiff(
              line.text,
              props.syntaxTokensByLine[line.key],
              line.inlineSpans,
            );
            const indent = commonIndent();
            const displayTokens = indent > 0 ? trimMergedDiffLeadingIndent(merged, indent) : merged;
            return displayTokens.map((token) => (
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
            ));
          })()}
        </Show>
      </span>
    );
  };

  const renderInlineCommentForm = (filePath: string, line: DiffLineEntry | null) => (
    <Show when={line && props.isCommentLineSelected(`${filePath}\0${line.key}`) && props.commentTarget}>
      {(target) => {
        const altLabel = () => {
          const alt = target().alternate;
          if (!alt) {
            return undefined;
          }
          return alt.scope === "block"
            ? `Block L${alt.lineStart}-${alt.lineEnd}`
            : `Line ${alt.lineStart}`;
        };
        return (
          <InlineCommentComposer
            targetLabel={target().label}
            scope={target().scope}
            selectedText={target().selectedText}
            alternateLabel={altLabel()}
            onToggleScope={target().alternate ? props.onToggleCommentScope : undefined}
            draft={props.commentDraft}
            onInput={props.onChangeCommentDraft}
            onSubmit={props.onSubmitComment}
            onCancel={props.onCancelComment}
          />
        );
      }}
    </Show>
  );

  const isLineInActiveHoverOrTarget = (filePath: string, lineKey: string) => {
    if (props.hoveredLineKeys.has(lineKey)) {
      return true;
    }
    const target = props.commentTarget;
    if (target && target.filePath === filePath && target.lineKeys?.includes(lineKey)) {
      return true;
    }
    return false;
  };

  const renderGutterPlusButton = (filePath: string, line: DiffLineEntry) => (
    <span class="flex items-center justify-center pt-[2px] select-none">
      <button
        type="button"
        data-diff-comment-plus="true"
        aria-label={`Comment on line ${line.newLineNumber ?? line.oldLineNumber ?? 1}`}
        title="Comment on line or detected change block"
        onMouseEnter={() => props.onHoverLine(props.hunk, line)}
        onMouseLeave={() => props.onHoverLine(null, null)}
        onClick={(event) => {
          event.stopPropagation();
          props.onOpenLineComment(filePath, props.hunk, line);
        }}
        class="batten-review-plus-btn w-4 h-4 rounded-[4px] flex items-center justify-center opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity"
      >
        <PlusIcon class="w-2.5 h-2.5" />
      </button>
    </span>
  );

  const renderUnifiedLine = (filePath: string, line: DiffLineEntry) => {
    const sign = lineSign(line);
    const lineComments = () => props.getLineComments(filePath, line);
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
          data-diff-file={filePath}
          data-diff-line-key={line.key}
          data-diff-line-number={line.newLineNumber ?? line.oldLineNumber ?? 1}
          data-diff-commented={hasComments() ? "true" : undefined}
          class={`group batten-diff-grid ${props.effectiveWrapLines ? "" : "batten-diff-grid-scroll"} ${lineBackgroundClass(line)} ${
            isLineInActiveHoverOrTarget(filePath, line.key)
              ? "batten-review-block-hover"
              : hasComments()
                ? "batten-diff-commented"
                : ""
          } ${textColor}`}
        >
          <span
            class={`batten-diff-gutter ${props.effectiveWrapLines ? "" : "sticky left-0 z-[1] bg-surface"}`}
          >
            {renderGutterPlusButton(filePath, line)}
            <span class="select-none text-right pr-1.5 text-[11px] text-subtle/80 tabular-nums leading-[1.65]">
              {line.oldLineNumber ?? ""}
            </span>
            <span class="select-none text-right pr-1.5 text-[11px] text-subtle/80 tabular-nums leading-[1.65]">
              {line.newLineNumber ?? ""}
            </span>
            <span class={`select-none text-center font-medium leading-[1.65] ${signColor}`}>
              {sign}
            </span>
          </span>
          <div class="min-w-0 pr-2 leading-[1.65]">
            {renderCodeContent(filePath, line, false, lineComments)}
          </div>
        </div>
        <InlineSavedCommentsList
          comments={lineComments()}
          onRemove={(id) => props.onRemoveDiffComment?.(id)}
        />
        {renderInlineCommentForm(filePath, line)}
      </>
    );
  };

  const renderSplitCell = (filePath: string, line: DiffLineEntry | null, side: "left" | "right") => {
    if (!line) {
      return <div class="batten-diff-split-empty" aria-hidden="true" />;
    }
    const lineComments = () => props.getLineComments(filePath, line);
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
        data-diff-file={filePath}
        data-diff-line-key={line.key}
        data-diff-line-number={lineNumber ?? 1}
        data-diff-commented={hasComments() ? "true" : undefined}
        class={`group batten-diff-split-cell ${background} ${
          isLineInActiveHoverOrTarget(filePath, line.key)
            ? "batten-review-block-hover"
            : hasComments()
              ? "batten-diff-commented"
              : ""
        } ${line.kind === "context" ? "text-muted" : "text-fg"}`}
      >
        {renderGutterPlusButton(filePath, line)}
        <span class="select-none text-right pr-1.5 text-[11px] text-subtle/80 tabular-nums leading-[1.65]">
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
    const isExpanded = () => Boolean(props.expandedMovedOut[move.moveId]);
    const isFlashed = () => props.flashedAnchorId === anchorId;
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
            onClick={() => props.onJumpToAnchor(move.targetFilePath, `${move.moveId}-target`)}
            class="text-info hover:underline font-medium"
          >
            Jump
          </button>
          <button
            type="button"
            title={isExpanded() ? "Hide removed original lines" : "Show removed original lines at original location"}
            onClick={() => props.onToggleMovedOut(move.moveId)}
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
    const showPureOnly = () => Boolean(props.pureMovedOnly[move.moveId]);
    const isFlashed = () => props.flashedAnchorId === anchorId;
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
            onClick={() => props.onJumpToAnchor(move.sourceFilePath, `${move.moveId}-source`)}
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
              onClick={() => props.onTogglePureMovedOnly(move.moveId)}
              class="text-fg/80 hover:text-fg underline decoration-line underline-offset-2 font-medium"
            >
              {showPureOnly() ? "Compare edits" : "Final only"}
            </button>
          </Show>
        </span>
      </div>
    );
  };

  return (
    <div class="flex flex-col batten-diff-hunk">
      <Show when={props.hunk.rawHeader.startsWith("@@")}>
        <div class="batten-diff-hunk-header px-3 py-1 flex items-center justify-between gap-2 bg-surface-2/40 select-none">
          <span class="text-[11px] font-sans text-muted truncate" title={props.hunk.rawHeader}>
            {hunkHeadingText()}
          </span>
          <button
            type="button"
            title="Restore this diff hunk to its pre-edit state (asks for confirmation)"
            onClick={() => props.onRevertHunk(props.file.filePath, props.hunk.rawPatch)}
            class="min-h-6 px-1.5 inline-flex items-center rounded-control text-[11px] font-sans font-medium text-muted hover:text-bad hover:bg-surface-2 shrink-0 transition-colors"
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
              onClick={() => props.onExpandNoiseHunk(props.hunk.key)}
              class="text-info hover:underline font-medium shrink-0"
            >
              Show
            </button>
          </div>
        }
      >
        <Show
          when={props.useSplit}
          fallback={
            <For each={props.hunk.segments}>
              {(segment) => {
                if (segment.kind === "line") {
                  return renderUnifiedLine(props.file.filePath, segment.line);
                }
                if (segment.kind === "moved-out") {
                  return (
                    <div class="batten-diff-move-frame">
                      {renderMovedOutBanner(segment.move)}
                      <Show when={props.expandedMovedOut[segment.move.moveId]}>
                        <For each={segment.lines}>
                          {(line) => renderUnifiedLine(props.file.filePath, line)}
                        </For>
                      </Show>
                    </div>
                  );
                }
                const visibleLines = () =>
                  props.pureMovedOnly[segment.move.moveId]
                    ? segment.lines.filter((line) => line.role !== "moved-edit-del")
                    : segment.lines;
                return (
                  <div class="batten-diff-move-frame">
                    {renderMovedInBanner(segment.move)}
                    <For each={visibleLines()}>
                      {(line) => renderUnifiedLine(props.file.filePath, line)}
                    </For>
                  </div>
                );
              }}
            </For>
          }
        >
          <For each={buildSplitRows(props.hunk.segments)}>
            {(row) => {
              const splitGridClass = () =>
                props.effectiveWrapLines
                  ? "batten-diff-split-grid batten-diff-split-wrap"
                  : "batten-diff-split-grid batten-diff-split-grid-scroll";
              if (row.kind === "moved-out" && row.move) {
                return (
                  <div class="batten-diff-move-frame">
                    {renderMovedOutBanner(row.move)}
                    <Show when={props.expandedMovedOut[row.move.moveId] && row.movedOutLines}>
                      <For each={row.movedOutLines}>
                        {(line) => (
                          <>
                            <div class={splitGridClass()}>
                              {renderSplitCell(props.file.filePath, line, "left")}
                              {renderSplitCell(props.file.filePath, null, "right")}
                            </div>
                            {renderInlineCommentForm(props.file.filePath, line)}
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
                    {renderSplitCell(props.file.filePath, row.left, "left")}
                    {renderSplitCell(props.file.filePath, row.right, "right")}
                  </div>
                  <Show when={row.left}>
                    {(leftLine) => (
                      <InlineSavedCommentsList
                        comments={props.getLineComments(props.file.filePath, leftLine())}
                        onRemove={(id) => props.onRemoveDiffComment?.(id)}
                      />
                    )}
                  </Show>
                  <Show when={row.right && row.right !== row.left ? row.right : null}>
                    {(rightLine) => (
                      <InlineSavedCommentsList
                        comments={props.getLineComments(props.file.filePath, rightLine())}
                        onRemove={(id) => props.onRemoveDiffComment?.(id)}
                      />
                    )}
                  </Show>
                  {renderInlineCommentForm(props.file.filePath, row.left)}
                  {renderInlineCommentForm(props.file.filePath, row.right)}
                </>
              );
            }}
          </For>
        </Show>
      </Show>
    </div>
  );
}
