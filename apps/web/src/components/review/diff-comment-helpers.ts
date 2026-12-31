import type { AnalyzedHunk, DiffLineEntry } from "../../lib/smart-diff";
import { detectDiffCommentUnit, type ReviewUnitTarget } from "../../lib/review-target-detector";
import { summarizeMarkdownPreview } from "../../lib/turn-rail";
import type { DiffCommentItem, QuotedReplyState, ReviewCommentScope } from "../../lib/types";
import type { ResolvedSelectionTarget } from "./SelectionActionToolbar";

export interface ActiveDiffCommentTarget {
  filePath: string;
  anchorLineKey: string;
  lineStart: number;
  lineEnd: number;
  scope: ReviewCommentScope;
  label: string;
  codeLine: string;
  selectedText?: string;
  lineKeys?: string[];
  alternate?: Omit<ReviewUnitTarget, "alternate">;
}

export function linePrefixForComment(line: DiffLineEntry): string {
  if (line.kind === "add") {
    return `+${line.text}`;
  }
  if (line.kind === "del") {
    return `-${line.text}`;
  }
  return line.text;
}

export function formatRelativeDiffPath(filePath: string, workingDirectory?: string | null): string {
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

export function buildDiffCommentTarget(
  filePath: string,
  hunk: AnalyzedHunk,
  line: DiffLineEntry,
): ActiveDiffCommentTarget {
  const unit = detectDiffCommentUnit(hunk, line.key);
  if (unit) {
    const anchorKey = unit.lineKeys?.[unit.lineKeys.length - 1] ?? line.key;
    const label =
      unit.lineEnd > unit.lineStart
        ? `${unit.label} L${unit.lineStart}-${unit.lineEnd}`
        : unit.label;
    return {
      filePath,
      anchorLineKey: anchorKey,
      lineStart: unit.lineStart,
      lineEnd: unit.lineEnd,
      scope: unit.scope,
      label,
      codeLine: unit.codePreview,
      lineKeys: unit.lineKeys,
      alternate: unit.alternate,
    };
  }
  const lineNumber = line.newLineNumber ?? line.oldLineNumber ?? 1;
  return {
    filePath,
    anchorLineKey: line.key,
    lineStart: lineNumber,
    lineEnd: lineNumber,
    scope: "line",
    label: `Line ${lineNumber}`,
    codeLine: linePrefixForComment(line),
    lineKeys: [line.key],
  };
}

export function toggleDiffCommentTargetScope(
  current: ActiveDiffCommentTarget,
): ActiveDiffCommentTarget {
  const alt = current.alternate;
  if (!alt) {
    return current;
  }
  const previousAsAlternate: Omit<ReviewUnitTarget, "alternate"> = {
    scope: current.scope === "block" ? "block" : "line",
    lineStart: current.lineStart,
    lineEnd: current.lineEnd,
    lineKeys: current.lineKeys,
    label: current.label.replace(/\s+L\d+(?:-\d+)?$/, ""),
    codePreview: current.codeLine,
  };
  const nextAnchor = alt.lineKeys?.[alt.lineKeys.length - 1] ?? current.anchorLineKey;
  const nextLabel =
    alt.lineEnd > alt.lineStart ? `${alt.label} L${alt.lineStart}-${alt.lineEnd}` : alt.label;
  return {
    filePath: current.filePath,
    anchorLineKey: nextAnchor,
    lineStart: alt.lineStart,
    lineEnd: alt.lineEnd,
    scope: alt.scope,
    label: nextLabel,
    codeLine: alt.codePreview,
    lineKeys: alt.lineKeys,
    alternate: previousAsAlternate,
  };
}

export function resolveDiffRangeSelection(
  range: Range,
  selectedText: string,
): ResolvedSelectionTarget | null {
  const startNode =
    range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
  const endNode =
    range.endContainer instanceof Element ? range.endContainer : range.endContainer.parentElement;
  const startEl = startNode?.closest<HTMLElement>("[data-diff-line-key]");
  if (!startEl) {
    return null;
  }
  const endEl = endNode?.closest<HTMLElement>("[data-diff-line-key]") ?? startEl;
  const filePath = startEl.getAttribute("data-diff-file") ?? "";
  const startNum = Number.parseInt(startEl.getAttribute("data-diff-line-number") ?? "1", 10) || 1;
  const endNum =
    endEl.getAttribute("data-diff-file") === filePath
      ? Number.parseInt(endEl.getAttribute("data-diff-line-number") ?? String(startNum), 10) || startNum
      : startNum;
  const anchorKey =
    endEl.getAttribute("data-diff-file") === filePath
      ? endEl.getAttribute("data-diff-line-key") ?? startEl.getAttribute("data-diff-line-key") ?? ""
      : startEl.getAttribute("data-diff-line-key") ?? "";
  if (!filePath || !anchorKey) {
    return null;
  }
  return {
    filePath,
    lineStart: Math.min(startNum, endNum),
    lineEnd: Math.max(startNum, endNum),
    selectedText,
    anchorKey,
    codeLine: selectedText,
    source: "diff",
  };
}

export function buildDiffQuotedSnippet(
  target: ResolvedSelectionTarget,
  workingDirectory?: string | null,
): Omit<QuotedReplyState, "id"> {
  const relPath = formatRelativeDiffPath(target.filePath, workingDirectory);
  const sourceLabel =
    target.lineEnd > target.lineStart
      ? `${relPath}:${target.lineStart}-${target.lineEnd}`
      : `${relPath}:${target.lineStart}`;
  return {
    nodeId: `diff:${target.filePath}`,
    filePath: target.filePath,
    lineStart: target.lineStart,
    lineEnd: target.lineEnd > target.lineStart ? target.lineEnd : undefined,
    sourceLabel,
    preview: summarizeMarkdownPreview(target.selectedText, 180),
    rawText: target.selectedText,
  };
}

export function indexDiffCommentsByLine(
  all: DiffCommentItem[] | undefined,
): Map<string, DiffCommentItem[]> {
  const map = new Map<string, DiffCommentItem[]>();
  if (!all || all.length === 0) {
    return map;
  }
  for (const item of all) {
    if (item.source && item.source !== "diff") {
      continue;
    }
    const bucket =
      item.scope === "block" || item.scope === "selection"
        ? "ctx"
        : item.codeLine.startsWith("+")
          ? "add"
          : item.codeLine.startsWith("-")
            ? "del"
            : "ctx";
    const anchorLine = item.lineEnd && item.lineEnd > item.lineNumber ? item.lineEnd : item.lineNumber;
    const lookupKey = `${item.filePath}|${anchorLine}|${bucket}`;
    const existing = map.get(lookupKey);
    if (existing) {
      existing.push(item);
    } else {
      map.set(lookupKey, [item]);
    }
  }
  return map;
}
