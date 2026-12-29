import type { LiveDiffFile } from "./types";

export interface InlineDiffSpan {
  text: string;
  kind: "equal" | "add" | "del";
}

export interface SyntaxToken {
  content: string;
  color?: string;
  fontStyle?: number;
}

export interface MergedDiffToken {
  text: string;
  color?: string;
  fontStyle?: number;
  highlight: "equal" | "add" | "del";
}

export type DiffLineRole =
  | "context"
  | "add"
  | "del"
  | "moved-unchanged"
  | "moved-edit-add"
  | "moved-edit-del";

export interface DiffLineEntry {
  key: string;
  kind: "context" | "add" | "del";
  role: DiffLineRole;
  oldLineNumber: number | null;
  newLineNumber: number | null;
  text: string;
  inlineSpans: InlineDiffSpan[] | null;
}

export interface MoveDescriptor {
  moveId: string;
  direction: "down" | "up" | "cross-file";
  sourceFilePath: string;
  targetFilePath: string;
  sourceStartLine: number;
  sourceEndLine: number;
  targetStartLine: number;
  targetEndLine: number;
  movedLineCount: number;
  innerAddedCount: number;
  innerDeletedCount: number;
  isPureMove: boolean;
}

export type HunkSegment =
  | {
      kind: "line";
      line: DiffLineEntry;
    }
  | {
      kind: "moved-out";
      move: MoveDescriptor;
      lines: DiffLineEntry[];
    }
  | {
      kind: "moved-in";
      move: MoveDescriptor;
      lines: DiffLineEntry[];
    };

export type StructuralHunkKind =
  | "formatting"
  | "imports-reordered"
  | "imports-updated"
  | "logic";

export interface AnalyzedHunk {
  key: string;
  rawHeader: string;
  rawPatch: string;
  displayHeading: string;
  symbolName: string | null;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  structuralKind: StructuralHunkKind;
  changedLineCount: number;
  segments: HunkSegment[];
}

export interface RenameInsight {
  from: string;
  to: string;
  count: number;
}

export interface AnalyzedDiffFile {
  filePath: string;
  status: LiveDiffFile["status"];
  additions: number;
  deletions: number;
  truncated: boolean;
  hunks: AnalyzedHunk[];
  movesOutCount: number;
  movesInCount: number;
  formattingHunkCount: number;
  renames: RenameInsight[];
  summary: string;
}

export interface SplitRow {
  key: string;
  kind: "pair" | "moved-out" | "moved-in-header";
  left: DiffLineEntry | null;
  right: DiffLineEntry | null;
  move?: MoveDescriptor;
  movedOutLines?: DiffLineEntry[];
}

interface RawParsedLine {
  kind: "context" | "add" | "del";
  oldLineNumber: number | null;
  newLineNumber: number | null;
  text: string;
}

interface RawParsedHunk {
  rawHeader: string;
  rawPatch: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  trailingHeading: string;
  lines: RawParsedLine[];
}

interface ChangeRun {
  fileIndex: number;
  filePath: string;
  hunkIndex: number;
  startIndex: number;
  endIndex: number;
  kind: "del" | "add";
  lines: RawParsedLine[];
  normalizedLines: string[];
  meaningfulLineCount: number;
  nonEmptyLineCount: number;
  nonWhitespaceChars: number;
  startLineNumber: number;
  endLineNumber: number;
}

interface MoveMatchCandidate {
  sourceRun: ChangeRun;
  targetRun: ChangeRun;
  similarity: number;
  matchedMeaningfulCount: number;
  isCrossFile: boolean;
}

interface MoveAssignment {
  move: MoveDescriptor;
  sourceRun: ChangeRun;
  targetRun: ChangeRun;
}

const HUNK_HEADER_PATTERN = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@(.*)$/;
const CODE_TOKEN_PATTERN = /[A-Za-z0-9_$]+|\s+|[^\sA-Za-z0-9_$]+/g;
const IDENTIFIER_PATTERN = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const TRIVIAL_LINE_PATTERN = /^(?:[{}()[\],.;:<>\/\\]+|end|return|else|break|continue|pass|<\/[A-Za-z0-9_-]*>|\/>)$/;
const IGNORED_RENAME_KEYWORDS = new Set([
  "const",
  "let",
  "var",
  "function",
  "return",
  "true",
  "false",
  "null",
  "undefined",
  "import",
  "export",
  "from",
  "type",
  "interface",
  "class",
  "if",
  "else",
  "for",
  "while",
  "switch",
  "case",
  "default",
  "async",
  "await",
  "new",
  "this",
]);

function normalizeLineText(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

function isMeaningfulLine(normalizedLine: string): boolean {
  if (normalizedLine.length === 0) {
    return false;
  }
  return !TRIVIAL_LINE_PATTERN.test(normalizedLine);
}

function extractSymbolFromHeading(trailingHeading: string): string | null {
  const cleaned = trailingHeading.trim();
  if (!cleaned) {
    return null;
  }
  const functionMatch = /\b(?:function|def|fn|func)\s+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(cleaned);
  if (functionMatch?.[1]) {
    return `${functionMatch[1]}()`;
  }
  const classMatch = /\b(?:class|interface|struct|enum|trait|type)\s+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(cleaned);
  if (classMatch?.[1]) {
    return classMatch[1];
  }
  const constMatch = /\b(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(cleaned);
  if (constMatch?.[1]) {
    return constMatch[1];
  }
  const methodMatch = /^([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/.exec(cleaned);
  if (methodMatch?.[1]) {
    return `${methodMatch[1]}()`;
  }
  return cleaned.length > 42 ? `${cleaned.slice(0, 39)}...` : cleaned;
}

export function formatHunkHeading(
  trailingHeading: string,
  oldStart: number,
  oldCount: number,
  newStart: number,
  newCount: number,
): string {
  const symbol = extractSymbolFromHeading(trailingHeading);
  const displayStart = newCount > 0 ? newStart : oldStart;
  const displayLength = newCount > 0 ? newCount : oldCount;
  const displayEnd = displayLength > 0 ? displayStart + displayLength - 1 : displayStart;
  const rangeLabel =
    displayEnd > displayStart ? `lines ${displayStart}-${displayEnd}` : `line ${displayStart}`;
  if (symbol) {
    return `${symbol}, ${rangeLabel}`;
  }
  return `Lines ${displayStart}${displayEnd > displayStart ? `-${displayEnd}` : ""}`;
}

function parseUnifiedPatch(patch: string): RawParsedHunk[] {
  const rawLines = patch.split(/\r?\n/);
  const hunks: RawParsedHunk[] = [];
  let current: RawParsedHunk | null = null;
  let oldCursor = 0;
  let newCursor = 0;
  let rawPatchBuffer: string[] = [];

  const finalizeCurrent = () => {
    if (!current) {
      return;
    }
    if (current.rawHeader === "") {
      current.oldCount = current.lines.filter((line) => line.kind !== "add").length;
      current.newCount = current.lines.filter((line) => line.kind !== "del").length;
    }
    current.rawPatch = rawPatchBuffer.join("\n");
    hunks.push(current);
    current = null;
    rawPatchBuffer = [];
  };

  for (const rawLine of rawLines) {
    if (
      rawLine.startsWith("diff --git ") ||
      rawLine.startsWith("index ") ||
      rawLine.startsWith("--- ") ||
      rawLine.startsWith("+++ ") ||
      rawLine === "new file" ||
      rawLine.startsWith("new file mode ") ||
      rawLine.startsWith("deleted file mode ")
    ) {
      continue;
    }
    const headerMatch = HUNK_HEADER_PATTERN.exec(rawLine);
    if (headerMatch) {
      finalizeCurrent();
      const oldStart = Number.parseInt(headerMatch[1] ?? "1", 10);
      const oldCount = headerMatch[2] !== undefined ? Number.parseInt(headerMatch[2], 10) : 1;
      const newStart = Number.parseInt(headerMatch[3] ?? "1", 10);
      const newCount = headerMatch[4] !== undefined ? Number.parseInt(headerMatch[4], 10) : 1;
      oldCursor = oldStart;
      newCursor = newStart;
      current = {
        rawHeader: rawLine,
        rawPatch: rawLine,
        oldStart,
        oldCount,
        newStart,
        newCount,
        trailingHeading: headerMatch[5] ?? "",
        lines: [],
      };
      rawPatchBuffer = [rawLine];
      continue;
    }
    if (!current) {
      if (rawLine.startsWith("@@") && rawLine.includes("untracked binary")) {
        hunks.push({
          rawHeader: rawLine,
          rawPatch: rawLine,
          oldStart: 0,
          oldCount: 0,
          newStart: 0,
          newCount: 0,
          trailingHeading: "",
          lines: [{ kind: "context", oldLineNumber: null, newLineNumber: null, text: rawLine }],
        });
        continue;
      }
      if (rawLine.startsWith("+") || rawLine.startsWith("-")) {
        oldCursor = 1;
        newCursor = 1;
        current = {
          rawHeader: "",
          rawPatch: "",
          oldStart: 1,
          oldCount: 0,
          newStart: 1,
          newCount: 0,
          trailingHeading: "",
          lines: [],
        };
        rawPatchBuffer = [];
      } else {
        continue;
      }
    }
    if (rawLine === "\\ No newline at end of file") {
      rawPatchBuffer.push(rawLine);
      continue;
    }
    if (rawLine.startsWith("+")) {
      current.lines.push({
        kind: "add",
        oldLineNumber: null,
        newLineNumber: newCursor,
        text: rawLine.slice(1),
      });
      newCursor += 1;
      rawPatchBuffer.push(rawLine);
    } else if (rawLine.startsWith("-")) {
      current.lines.push({
        kind: "del",
        oldLineNumber: oldCursor,
        newLineNumber: null,
        text: rawLine.slice(1),
      });
      oldCursor += 1;
      rawPatchBuffer.push(rawLine);
    } else if (rawLine.startsWith(" ") || rawLine === "") {
      if (rawLine === "" && rawPatchBuffer.length > 1 && current.lines.length >= current.oldCount + current.newCount) {
        continue;
      }
      current.lines.push({
        kind: "context",
        oldLineNumber: oldCursor,
        newLineNumber: newCursor,
        text: rawLine.startsWith(" ") ? rawLine.slice(1) : "",
      });
      oldCursor += 1;
      newCursor += 1;
      rawPatchBuffer.push(rawLine.startsWith(" ") ? rawLine : " ");
    }
  }

  finalizeCurrent();
  return hunks;
}

function computeLcsPairs(
  sourceItems: string[],
  targetItems: string[],
  maxCells = 40_000,
): Array<{ sourceIndex: number; targetIndex: number }> {
  const sourceCount = sourceItems.length;
  const targetCount = targetItems.length;
  if (sourceCount === 0 || targetCount === 0) {
    return [];
  }
  if (sourceCount * targetCount > maxCells) {
    return computeGreedyLinePairs(sourceItems, targetItems);
  }
  const tableWidth = targetCount + 1;
  const matrix = new Int32Array((sourceCount + 1) * tableWidth);
  for (let sourceIndex = sourceCount - 1; sourceIndex >= 0; sourceIndex -= 1) {
    const sourceValue = sourceItems[sourceIndex];
    for (let targetIndex = targetCount - 1; targetIndex >= 0; targetIndex -= 1) {
      const cellOffset = sourceIndex * tableWidth + targetIndex;
      if (sourceValue === targetItems[targetIndex]) {
        matrix[cellOffset] = (matrix[(sourceIndex + 1) * tableWidth + targetIndex + 1] ?? 0) + 1;
      } else {
        const down = matrix[(sourceIndex + 1) * tableWidth + targetIndex] ?? 0;
        const right = matrix[cellOffset + 1] ?? 0;
        matrix[cellOffset] = down >= right ? down : right;
      }
    }
  }
  const pairs: Array<{ sourceIndex: number; targetIndex: number }> = [];
  let sourceCursor = 0;
  let targetCursor = 0;
  while (sourceCursor < sourceCount && targetCursor < targetCount) {
    if (sourceItems[sourceCursor] === targetItems[targetCursor]) {
      pairs.push({ sourceIndex: sourceCursor, targetIndex: targetCursor });
      sourceCursor += 1;
      targetCursor += 1;
    } else {
      const down = matrix[(sourceCursor + 1) * tableWidth + targetCursor] ?? 0;
      const right = matrix[sourceCursor * tableWidth + targetCursor + 1] ?? 0;
      if (down >= right) {
        sourceCursor += 1;
      } else {
        targetCursor += 1;
      }
    }
  }
  return pairs;
}

function computeGreedyLinePairs(
  sourceItems: string[],
  targetItems: string[],
): Array<{ sourceIndex: number; targetIndex: number }> {
  const targetPositions = new Map<string, number[]>();
  for (let targetIndex = 0; targetIndex < targetItems.length; targetIndex += 1) {
    const value = targetItems[targetIndex]!;
    const existing = targetPositions.get(value);
    if (existing) {
      existing.push(targetIndex);
    } else {
      targetPositions.set(value, [targetIndex]);
    }
  }
  const pairs: Array<{ sourceIndex: number; targetIndex: number }> = [];
  let minTargetIndex = 0;
  for (let sourceIndex = 0; sourceIndex < sourceItems.length; sourceIndex += 1) {
    const positions = targetPositions.get(sourceItems[sourceIndex]!);
    if (!positions) {
      continue;
    }
    const found = positions.find((position) => position >= minTargetIndex);
    if (found !== undefined) {
      pairs.push({ sourceIndex, targetIndex: found });
      minTargetIndex = found + 1;
    }
  }
  return pairs;
}

function tokenizeCodeLine(lineText: string): string[] {
  return lineText.match(CODE_TOKEN_PATTERN) ?? [];
}

function collapseAdjacentSpans(spans: InlineDiffSpan[]): InlineDiffSpan[] {
  const merged: InlineDiffSpan[] = [];
  for (const span of spans) {
    if (span.text.length === 0) {
      continue;
    }
    const last = merged[merged.length - 1];
    if (last && last.kind === span.kind) {
      last.text += span.text;
    } else {
      merged.push({ ...span });
    }
  }
  return merged;
}

export function computeInlineWordDiff(
  oldLineText: string,
  newLineText: string,
): { oldSpans: InlineDiffSpan[]; newSpans: InlineDiffSpan[]; similarity: number } | null {
  const oldTokens = tokenizeCodeLine(oldLineText);
  const newTokens = tokenizeCodeLine(newLineText);
  if (oldTokens.length === 0 || newTokens.length === 0) {
    return null;
  }
  const pairs = computeLcsPairs(oldTokens, newTokens, 20_000);
  const oldMeaningful = oldTokens.filter((token) => token.trim().length > 0).length;
  const newMeaningful = newTokens.filter((token) => token.trim().length > 0).length;
  let matchedMeaningful = 0;
  for (const pair of pairs) {
    if ((oldTokens[pair.sourceIndex] ?? "").trim().length > 0) {
      matchedMeaningful += 1;
    }
  }
  const denominator = oldMeaningful + newMeaningful;
  const similarity = denominator > 0 ? (2 * matchedMeaningful) / denominator : 0;
  if (similarity < 0.35) {
    return null;
  }

  const oldSpans: InlineDiffSpan[] = [];
  const newSpans: InlineDiffSpan[] = [];
  let oldCursor = 0;
  let newCursor = 0;
  for (const pair of pairs) {
    while (oldCursor < pair.sourceIndex) {
      oldSpans.push({ text: oldTokens[oldCursor]!, kind: "del" });
      oldCursor += 1;
    }
    while (newCursor < pair.targetIndex) {
      newSpans.push({ text: newTokens[newCursor]!, kind: "add" });
      newCursor += 1;
    }
    oldSpans.push({ text: oldTokens[pair.sourceIndex]!, kind: "equal" });
    newSpans.push({ text: newTokens[pair.targetIndex]!, kind: "equal" });
    oldCursor += 1;
    newCursor += 1;
  }
  while (oldCursor < oldTokens.length) {
    oldSpans.push({ text: oldTokens[oldCursor]!, kind: "del" });
    oldCursor += 1;
  }
  while (newCursor < newTokens.length) {
    newSpans.push({ text: newTokens[newCursor]!, kind: "add" });
    newCursor += 1;
  }

  return {
    oldSpans: collapseAdjacentSpans(oldSpans),
    newSpans: collapseAdjacentSpans(newSpans),
    similarity,
  };
}

export function mergeSyntaxAndInlineDiff(
  lineText: string,
  syntaxTokens: SyntaxToken[] | undefined,
  inlineSpans: InlineDiffSpan[] | null,
): MergedDiffToken[] {
  const effectiveSyntax: SyntaxToken[] =
    syntaxTokens && syntaxTokens.length > 0 ? syntaxTokens : [{ content: lineText }];
  if (!inlineSpans || inlineSpans.length === 0) {
    return effectiveSyntax.map((token) => ({
      text: token.content,
      color: token.color,
      fontStyle: token.fontStyle,
      highlight: "equal",
    }));
  }

  const merged: MergedDiffToken[] = [];
  let syntaxIndex = 0;
  let syntaxOffset = 0;
  let spanIndex = 0;
  let spanOffset = 0;

  while (syntaxIndex < effectiveSyntax.length && spanIndex < inlineSpans.length) {
    const syntaxItem = effectiveSyntax[syntaxIndex]!;
    const spanItem = inlineSpans[spanIndex]!;
    const syntaxRemaining = syntaxItem.content.length - syntaxOffset;
    const spanRemaining = spanItem.text.length - spanOffset;
    const takeCount = Math.min(syntaxRemaining, spanRemaining);
    if (takeCount > 0) {
      merged.push({
        text: syntaxItem.content.slice(syntaxOffset, syntaxOffset + takeCount),
        color: syntaxItem.color,
        fontStyle: syntaxItem.fontStyle,
        highlight: spanItem.kind,
      });
    }
    syntaxOffset += takeCount;
    spanOffset += takeCount;
    if (syntaxOffset >= syntaxItem.content.length) {
      syntaxIndex += 1;
      syntaxOffset = 0;
    }
    if (spanOffset >= spanItem.text.length) {
      spanIndex += 1;
      spanOffset = 0;
    }
  }

  while (syntaxIndex < effectiveSyntax.length) {
    const syntaxItem = effectiveSyntax[syntaxIndex]!;
    if (syntaxOffset < syntaxItem.content.length) {
      merged.push({
        text: syntaxItem.content.slice(syntaxOffset),
        color: syntaxItem.color,
        fontStyle: syntaxItem.fontStyle,
        highlight: "equal",
      });
    }
    syntaxIndex += 1;
    syntaxOffset = 0;
  }

  return merged;
}

function collectChangeRuns(
  fileIndex: number,
  filePath: string,
  hunks: RawParsedHunk[],
): { deletions: ChangeRun[]; additions: ChangeRun[] } {
  const deletions: ChangeRun[] = [];
  const additions: ChangeRun[] = [];

  for (let hunkIndex = 0; hunkIndex < hunks.length; hunkIndex += 1) {
    const hunk = hunks[hunkIndex]!;
    let cursor = 0;
    while (cursor < hunk.lines.length) {
      const currentKind = hunk.lines[cursor]!.kind;
      if (currentKind === "context") {
        cursor += 1;
        continue;
      }
      const startIndex = cursor;
      while (cursor < hunk.lines.length && hunk.lines[cursor]!.kind === currentKind) {
        cursor += 1;
      }
      const slice = hunk.lines.slice(startIndex, cursor);
      const normalizedLines = slice.map((entry) => normalizeLineText(entry.text));
      const nonEmptyLineCount = normalizedLines.filter((entry) => entry.length > 0).length;
      const meaningfulLineCount = normalizedLines.filter((entry) => isMeaningfulLine(entry)).length;
      const nonWhitespaceChars = normalizedLines.reduce(
        (total, entry) => total + entry.replace(/\s+/g, "").length,
        0,
      );
      const firstLine = slice[0]!;
      const lastLine = slice[slice.length - 1]!;
      const startLineNumber =
        currentKind === "del" ? (firstLine.oldLineNumber ?? 0) : (firstLine.newLineNumber ?? 0);
      const endLineNumber =
        currentKind === "del" ? (lastLine.oldLineNumber ?? 0) : (lastLine.newLineNumber ?? 0);
      const run: ChangeRun = {
        fileIndex,
        filePath,
        hunkIndex,
        startIndex,
        endIndex: cursor,
        kind: currentKind,
        lines: slice,
        normalizedLines,
        meaningfulLineCount,
        nonEmptyLineCount,
        nonWhitespaceChars,
        startLineNumber,
        endLineNumber,
      };
      if (currentKind === "del") {
        deletions.push(run);
      } else {
        additions.push(run);
      }
    }
  }

  return { deletions, additions };
}

function scoreMoveCandidate(
  sourceRun: ChangeRun,
  targetRun: ChangeRun,
): MoveMatchCandidate | null {
  const isCrossFile = sourceRun.fileIndex !== targetRun.fileIndex;
  if (
    !isCrossFile &&
    sourceRun.hunkIndex === targetRun.hunkIndex &&
    sourceRun.endIndex === targetRun.startIndex
  ) {
    return null;
  }

  const minNonEmpty = isCrossFile ? 4 : 3;
  const allowShortIntraMove =
    !isCrossFile &&
    sourceRun.nonEmptyLineCount >= 2 &&
    targetRun.nonEmptyLineCount >= 2 &&
    Math.min(sourceRun.nonWhitespaceChars, targetRun.nonWhitespaceChars) >= 48;

  if (!allowShortIntraMove) {
    if (sourceRun.nonEmptyLineCount < minNonEmpty || targetRun.nonEmptyLineCount < minNonEmpty) {
      return null;
    }
  }

  const pairs = computeLcsPairs(sourceRun.normalizedLines, targetRun.normalizedLines);
  if (pairs.length === 0) {
    return null;
  }

  let matchedMeaningfulCount = 0;
  let matchedWeight = 0;
  for (const pair of pairs) {
    const lineText = sourceRun.normalizedLines[pair.sourceIndex] ?? "";
    if (lineText.length === 0) {
      continue;
    }
    if (isMeaningfulLine(lineText)) {
      matchedMeaningfulCount += 1;
      matchedWeight += 2;
    } else {
      matchedWeight += 0.5;
    }
  }

  const minMeaningfulRequired = isCrossFile ? 3 : 2;
  if (matchedMeaningfulCount < minMeaningfulRequired) {
    return null;
  }

  const totalWeight = (run: ChangeRun) =>
    run.normalizedLines.reduce((total, lineText) => {
      if (lineText.length === 0) {
        return total;
      }
      return total + (isMeaningfulLine(lineText) ? 2 : 0.5);
    }, 0);

  const denominator = totalWeight(sourceRun) + totalWeight(targetRun);
  const similarity = denominator > 0 ? (2 * matchedWeight) / denominator : 0;
  const threshold = isCrossFile ? 0.72 : 0.65;
  if (similarity < threshold) {
    return null;
  }

  return {
    sourceRun,
    targetRun,
    similarity,
    matchedMeaningfulCount,
    isCrossFile,
  };
}

function makeRunKey(run: ChangeRun): string {
  return `${run.fileIndex}:${run.hunkIndex}:${run.startIndex}:${run.kind}`;
}

function computeMoveAssignments(
  deletions: ChangeRun[],
  additions: ChangeRun[],
): {
  assignmentsBySource: Map<string, MoveAssignment>;
  assignmentsByTarget: Map<string, MoveAssignment>;
} {
  const intraCandidates: MoveMatchCandidate[] = [];
  const crossCandidates: MoveMatchCandidate[] = [];

  for (const sourceRun of deletions) {
    for (const targetRun of additions) {
      const candidate = scoreMoveCandidate(sourceRun, targetRun);
      if (!candidate) {
        continue;
      }
      if (candidate.isCrossFile) {
        crossCandidates.push(candidate);
      } else {
        intraCandidates.push(candidate);
      }
    }
  }

  const comparator = (left: MoveMatchCandidate, right: MoveMatchCandidate) => {
    if (Math.abs(right.similarity - left.similarity) > 0.01) {
      return right.similarity - left.similarity;
    }
    return right.matchedMeaningfulCount - left.matchedMeaningfulCount;
  };
  intraCandidates.sort(comparator);
  crossCandidates.sort(comparator);

  const usedSources = new Set<string>();
  const usedTargets = new Set<string>();
  const assignmentsBySource = new Map<string, MoveAssignment>();
  const assignmentsByTarget = new Map<string, MoveAssignment>();
  let moveCounter = 0;

  const acceptCandidate = (candidate: MoveMatchCandidate) => {
    const sourceKey = makeRunKey(candidate.sourceRun);
    const targetKey = makeRunKey(candidate.targetRun);
    if (usedSources.has(sourceKey) || usedTargets.has(targetKey)) {
      return;
    }
    usedSources.add(sourceKey);
    usedTargets.add(targetKey);
    moveCounter += 1;
    const pairs = computeLcsPairs(
      candidate.sourceRun.normalizedLines,
      candidate.targetRun.normalizedLines,
    );
    const innerDeletedCount = candidate.sourceRun.lines.length - pairs.length;
    const innerAddedCount = candidate.targetRun.lines.length - pairs.length;
    const direction: MoveDescriptor["direction"] = candidate.isCrossFile
      ? "cross-file"
      : candidate.targetRun.startLineNumber >= candidate.sourceRun.startLineNumber
        ? "down"
        : "up";
    const move: MoveDescriptor = {
      moveId: `move-${moveCounter}`,
      direction,
      sourceFilePath: candidate.sourceRun.filePath,
      targetFilePath: candidate.targetRun.filePath,
      sourceStartLine: candidate.sourceRun.startLineNumber,
      sourceEndLine: candidate.sourceRun.endLineNumber,
      targetStartLine: candidate.targetRun.startLineNumber,
      targetEndLine: candidate.targetRun.endLineNumber,
      movedLineCount: pairs.length,
      innerAddedCount,
      innerDeletedCount,
      isPureMove: innerAddedCount === 0 && innerDeletedCount === 0,
    };
    const assignment: MoveAssignment = {
      move,
      sourceRun: candidate.sourceRun,
      targetRun: candidate.targetRun,
    };
    assignmentsBySource.set(sourceKey, assignment);
    assignmentsByTarget.set(targetKey, assignment);
  };

  for (const candidate of intraCandidates) {
    acceptCandidate(candidate);
  }
  for (const candidate of crossCandidates) {
    acceptCandidate(candidate);
  }

  return { assignmentsBySource, assignmentsByTarget };
}

function attachWordDiffToPair(delEntries: DiffLineEntry[], addEntries: DiffLineEntry[]): void {
  const pairCount = Math.min(delEntries.length, addEntries.length);
  for (let offset = 0; offset < pairCount; offset += 1) {
    const delEntry = delEntries[offset]!;
    const addEntry = addEntries[offset]!;
    const result = computeInlineWordDiff(delEntry.text, addEntry.text);
    if (result) {
      delEntry.inlineSpans = result.oldSpans;
      addEntry.inlineSpans = result.newSpans;
    }
  }
}

function buildMovedInLines(assignment: MoveAssignment): DiffLineEntry[] {
  const sourceNormalized = assignment.sourceRun.normalizedLines;
  const targetNormalized = assignment.targetRun.normalizedLines;
  const pairs = computeLcsPairs(sourceNormalized, targetNormalized);
  const result: DiffLineEntry[] = [];
  let sourceCursor = 0;
  let targetCursor = 0;
  let entryCounter = 0;

  const pushUnmatchedBlock = (sourceEnd: number, targetEnd: number) => {
    const innerDeletes: DiffLineEntry[] = [];
    const innerAdds: DiffLineEntry[] = [];
    while (sourceCursor < sourceEnd) {
      const sourceLine = assignment.sourceRun.lines[sourceCursor]!;
      entryCounter += 1;
      innerDeletes.push({
        key: `${assignment.move.moveId}-in-del-${entryCounter}`,
        kind: "del",
        role: "moved-edit-del",
        oldLineNumber: sourceLine.oldLineNumber,
        newLineNumber: null,
        text: sourceLine.text,
        inlineSpans: null,
      });
      sourceCursor += 1;
    }
    while (targetCursor < targetEnd) {
      const targetLine = assignment.targetRun.lines[targetCursor]!;
      entryCounter += 1;
      innerAdds.push({
        key: `${assignment.move.moveId}-in-add-${entryCounter}`,
        kind: "add",
        role: "moved-edit-add",
        oldLineNumber: null,
        newLineNumber: targetLine.newLineNumber,
        text: targetLine.text,
        inlineSpans: null,
      });
      targetCursor += 1;
    }
    if (innerDeletes.length > 0 && innerAdds.length > 0) {
      attachWordDiffToPair(innerDeletes, innerAdds);
    }
    result.push(...innerDeletes, ...innerAdds);
  };

  for (const pair of pairs) {
    pushUnmatchedBlock(pair.sourceIndex, pair.targetIndex);
    const sourceLine = assignment.sourceRun.lines[pair.sourceIndex]!;
    const targetLine = assignment.targetRun.lines[pair.targetIndex]!;
    entryCounter += 1;
    result.push({
      key: `${assignment.move.moveId}-in-eq-${entryCounter}`,
      kind: "add",
      role: "moved-unchanged",
      oldLineNumber: sourceLine.oldLineNumber,
      newLineNumber: targetLine.newLineNumber,
      text: targetLine.text,
      inlineSpans: null,
    });
    sourceCursor = pair.sourceIndex + 1;
    targetCursor = pair.targetIndex + 1;
  }

  pushUnmatchedBlock(assignment.sourceRun.lines.length, assignment.targetRun.lines.length);
  return result;
}

function normalizeFormattingSignature(lines: RawParsedLine[]): string {
  return lines
    .map((line) => line.text)
    .join(" ")
    .replace(/\s+/g, "")
    .replaceAll("'", '"')
    .replace(/,([}\])])/g, "$1")
    .replace(/;/g, "");
}

function isImportLine(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return true;
  }
  return (
    trimmed.startsWith("import ") ||
    trimmed.startsWith("import{") ||
    trimmed.startsWith("from ") ||
    trimmed.startsWith("use ") ||
    trimmed.startsWith("} from ") ||
    trimmed.startsWith("export {") ||
    /^[A-Za-z0-9_$,\s]+,?\s*$/.test(trimmed)
  );
}

function detectStructuralHunkKind(
  hunk: RawParsedHunk,
  hasMoves: boolean,
): StructuralHunkKind {
  if (hasMoves) {
    return "logic";
  }
  const deletions = hunk.lines.filter((line) => line.kind === "del");
  const additions = hunk.lines.filter((line) => line.kind === "add");
  if (deletions.length === 0 && additions.length === 0) {
    return "formatting";
  }

  if (
    deletions.every((line) => isImportLine(line.text)) &&
    additions.every((line) => isImportLine(line.text))
  ) {
    const normalizeImportSet = (items: RawParsedLine[]) =>
      items
        .map((item) => normalizeLineText(item.text).replace(/;$/, "").replaceAll("'", '"'))
        .filter((item) => item.length > 0)
        .sort()
        .join("\n");
    if (deletions.length > 0 && additions.length > 0 && normalizeImportSet(deletions) === normalizeImportSet(additions)) {
      return "imports-reordered";
    }
    return "imports-updated";
  }

  if (deletions.length > 0 && additions.length > 0) {
    const deletedSignature = normalizeFormattingSignature(deletions);
    const addedSignature = normalizeFormattingSignature(additions);
    if (deletedSignature === addedSignature) {
      return "formatting";
    }
  }

  return "logic";
}

function detectRenamesInHunks(hunks: AnalyzedHunk[]): RenameInsight[] {
  const pairCounts = new Map<string, number>();
  const sourceTargets = new Map<string, Set<string>>();

  for (const hunk of hunks) {
    for (const segment of hunk.segments) {
      if (segment.kind !== "line" || !segment.line.inlineSpans) {
        continue;
      }
      if (segment.line.kind !== "del") {
        continue;
      }
      const deletedIdentifiers = segment.line.inlineSpans
        .filter((span) => span.kind === "del")
        .map((span) => span.text.trim())
        .filter((token) => IDENTIFIER_PATTERN.test(token) && !IGNORED_RENAME_KEYWORDS.has(token));
      if (deletedIdentifiers.length === 0) {
        continue;
      }
      // Find matching added line right after in same hunk by line key offset if present.
      const lineIndex = hunk.segments.indexOf(segment);
      for (let lookAhead = lineIndex + 1; lookAhead < Math.min(hunk.segments.length, lineIndex + 6); lookAhead += 1) {
        const candidate = hunk.segments[lookAhead];
        if (!candidate || candidate.kind !== "line" || candidate.line.kind !== "add" || !candidate.line.inlineSpans) {
          continue;
        }
        const addedIdentifiers = candidate.line.inlineSpans
          .filter((span) => span.kind === "add")
          .map((span) => span.text.trim())
          .filter((token) => IDENTIFIER_PATTERN.test(token) && !IGNORED_RENAME_KEYWORDS.has(token));
        if (deletedIdentifiers.length === 1 && addedIdentifiers.length === 1) {
          const fromName = deletedIdentifiers[0]!;
          const toName = addedIdentifiers[0]!;
          if (fromName !== toName) {
            const pairKey = `${fromName}\0${toName}`;
            pairCounts.set(pairKey, (pairCounts.get(pairKey) ?? 0) + 1);
            const seen = sourceTargets.get(fromName) ?? new Set<string>();
            seen.add(toName);
            sourceTargets.set(fromName, seen);
          }
          break;
        }
      }
    }
  }

  const insights: RenameInsight[] = [];
  for (const [pairKey, count] of pairCounts.entries()) {
    const [fromName, toName] = pairKey.split("\0");
    if (!fromName || !toName || count < 2) {
      continue;
    }
    if ((sourceTargets.get(fromName)?.size ?? 0) !== 1) {
      continue;
    }
    insights.push({ from: fromName, to: toName, count });
  }
  insights.sort((left, right) => right.count - left.count);
  return insights.slice(0, 3);
}

function fileBasename(filePath: string): string {
  const normalized = filePath.replaceAll("\\", "/");
  return normalized.split("/").pop() ?? normalized;
}

function buildFileSummary(
  hunks: AnalyzedHunk[],
  renames: RenameInsight[],
): string {
  const parts: string[] = [];
  const movedInSegments: MoveDescriptor[] = [];
  const movedOutSegments: MoveDescriptor[] = [];

  for (const hunk of hunks) {
    for (const segment of hunk.segments) {
      if (segment.kind === "moved-in") {
        movedInSegments.push(segment.move);
      } else if (segment.kind === "moved-out") {
        movedOutSegments.push(segment.move);
      }
    }
  }

  if (movedInSegments.length > 0) {
    const firstMove = movedInSegments[0]!;
    if (firstMove.direction === "cross-file") {
      const editDetail = firstMove.isPureMove
        ? "no edits"
        : `${firstMove.innerAddedCount > 0 ? `+${firstMove.innerAddedCount}` : ""}${firstMove.innerDeletedCount > 0 ? ` -${firstMove.innerDeletedCount}` : ""}`.trim() + " edited";
      parts.push(
        `Moved ${firstMove.movedLineCount} lines from ${fileBasename(firstMove.sourceFilePath)} (${editDetail})`,
      );
    } else {
      const editDetail = firstMove.isPureMove
        ? "no edits"
        : `${firstMove.innerAddedCount > 0 ? `+${firstMove.innerAddedCount}` : ""}${firstMove.innerDeletedCount > 0 ? ` -${firstMove.innerDeletedCount}` : ""}`.trim() + " edited";
      parts.push(
        `Moved ${firstMove.movedLineCount} lines (L${firstMove.sourceStartLine} -> L${firstMove.targetStartLine}, ${editDetail})`,
      );
    }
    if (movedInSegments.length > 1) {
      parts.push(`+${movedInSegments.length - 1} more move${movedInSegments.length > 2 ? "s" : ""}`);
    }
  } else if (movedOutSegments.length > 0) {
    const firstOut = movedOutSegments[0]!;
    parts.push(
      `Moved ${firstOut.movedLineCount} lines to ${fileBasename(firstOut.targetFilePath)}`,
    );
  }

  if (renames.length > 0) {
    const topRename = renames[0]!;
    parts.push(`Renamed ${topRename.from} -> ${topRename.to} (${topRename.count}x)`);
  }

  if (parts.length === 0 && hunks.length > 0) {
    const formattingOnly = hunks.every((hunk) => hunk.structuralKind === "formatting");
    const importsReorderedOnly = hunks.every((hunk) => hunk.structuralKind === "imports-reordered");
    if (formattingOnly) {
      const totalChanged = hunks.reduce((total, hunk) => total + hunk.changedLineCount, 0);
      return `Formatting only (${totalChanged} lines)`;
    }
    if (importsReorderedOnly) {
      return "Imports reordered";
    }
    const symbols = Array.from(
      new Set(
        hunks
          .map((hunk) => hunk.symbolName)
          .filter((name): name is string => Boolean(name)),
      ),
    ).slice(0, 2);
    if (symbols.length > 0) {
      return `Updated ${symbols.join(", ")}`;
    }
  }

  return parts.join(", ");
}

export function analyzeDiffFiles(files: LiveDiffFile[]): AnalyzedDiffFile[] {
  const parsedByFile = files.map((file) => parseUnifiedPatch(file.patch));
  const allDeletions: ChangeRun[] = [];
  const allAdditions: ChangeRun[] = [];

  for (let fileIndex = 0; fileIndex < files.length; fileIndex += 1) {
    const collected = collectChangeRuns(fileIndex, files[fileIndex]!.filePath, parsedByFile[fileIndex]!);
    allDeletions.push(...collected.deletions);
    allAdditions.push(...collected.additions);
  }

  const { assignmentsBySource, assignmentsByTarget } = computeMoveAssignments(
    allDeletions,
    allAdditions,
  );

  return files.map((file, fileIndex) => {
    const rawHunks = parsedByFile[fileIndex]!;
    let movesOutCount = 0;
    let movesInCount = 0;
    let formattingHunkCount = 0;

    const analyzedHunks: AnalyzedHunk[] = rawHunks.map((rawHunk, hunkIndex) => {
      const segments: HunkSegment[] = [];
      let hasMoves = false;
      let cursor = 0;

      while (cursor < rawHunk.lines.length) {
        const currentLine = rawHunk.lines[cursor]!;
        if (currentLine.kind === "context") {
          segments.push({
            kind: "line",
            line: {
              key: `${fileIndex}:${hunkIndex}:${cursor}`,
              kind: "context",
              role: "context",
              oldLineNumber: currentLine.oldLineNumber,
              newLineNumber: currentLine.newLineNumber,
              text: currentLine.text,
              inlineSpans: null,
            },
          });
          cursor += 1;
          continue;
        }

        const runKind = currentLine.kind;
        const startIndex = cursor;
        while (cursor < rawHunk.lines.length && rawHunk.lines[cursor]!.kind === runKind) {
          cursor += 1;
        }
        const runKey = `${fileIndex}:${hunkIndex}:${startIndex}:${runKind}`;

        if (runKind === "del") {
          const sourceAssignment = assignmentsBySource.get(runKey);
          if (sourceAssignment) {
            hasMoves = true;
            movesOutCount += 1;
            const movedOutLines: DiffLineEntry[] = rawHunk.lines
              .slice(startIndex, cursor)
              .map((line, lineOffset) => ({
                key: `${sourceAssignment.move.moveId}-out-${lineOffset}`,
                kind: "del",
                role: "del",
                oldLineNumber: line.oldLineNumber,
                newLineNumber: null,
                text: line.text,
                inlineSpans: null,
              }));
            segments.push({
              kind: "moved-out",
              move: sourceAssignment.move,
              lines: movedOutLines,
            });
            continue;
          }
          const delEntries: DiffLineEntry[] = rawHunk.lines
            .slice(startIndex, cursor)
            .map((line, lineOffset) => ({
              key: `${fileIndex}:${hunkIndex}:${startIndex + lineOffset}`,
              kind: "del",
              role: "del",
              oldLineNumber: line.oldLineNumber,
              newLineNumber: null,
              text: line.text,
              inlineSpans: null,
            }));
          for (const entry of delEntries) {
            segments.push({ kind: "line", line: entry });
          }
          continue;
        }

        const targetAssignment = assignmentsByTarget.get(runKey);
        if (targetAssignment) {
          hasMoves = true;
          movesInCount += 1;
          segments.push({
            kind: "moved-in",
            move: targetAssignment.move,
            lines: buildMovedInLines(targetAssignment),
          });
          continue;
        }

        const addEntries: DiffLineEntry[] = rawHunk.lines
          .slice(startIndex, cursor)
          .map((line, lineOffset) => ({
            key: `${fileIndex}:${hunkIndex}:${startIndex + lineOffset}`,
            kind: "add",
            role: "add",
            oldLineNumber: null,
            newLineNumber: line.newLineNumber,
            text: line.text,
            inlineSpans: null,
          }));

        // Pair with immediately preceding plain deletion lines for word-level diffing.
        const precedingDeletes: DiffLineEntry[] = [];
        let scanIndex = segments.length - 1;
        while (scanIndex >= 0) {
          const segment = segments[scanIndex]!;
          if (segment.kind === "line" && segment.line.kind === "del") {
            precedingDeletes.unshift(segment.line);
            scanIndex -= 1;
          } else {
            break;
          }
        }
        if (precedingDeletes.length > 0) {
          attachWordDiffToPair(precedingDeletes, addEntries);
        }
        for (const entry of addEntries) {
          segments.push({ kind: "line", line: entry });
        }
      }

      const structuralKind = detectStructuralHunkKind(rawHunk, hasMoves);
      if (structuralKind === "formatting" || structuralKind === "imports-reordered") {
        formattingHunkCount += 1;
      }
      const changedLineCount = rawHunk.lines.filter((line) => line.kind !== "context").length;
      const symbolName = extractSymbolFromHeading(rawHunk.trailingHeading);

      return {
        key: `${file.filePath}:hunk-${hunkIndex}`,
        rawHeader: rawHunk.rawHeader,
        rawPatch: rawHunk.rawPatch,
        displayHeading: formatHunkHeading(
          rawHunk.trailingHeading,
          rawHunk.oldStart,
          rawHunk.oldCount,
          rawHunk.newStart,
          rawHunk.newCount,
        ),
        symbolName,
        oldStart: rawHunk.oldStart,
        oldCount: rawHunk.oldCount,
        newStart: rawHunk.newStart,
        newCount: rawHunk.newCount,
        structuralKind,
        changedLineCount,
        segments,
      };
    });

    const renames = detectRenamesInHunks(analyzedHunks);
    const summary = buildFileSummary(analyzedHunks, renames);

    return {
      filePath: file.filePath,
      status: file.status,
      additions: file.additions,
      deletions: file.deletions,
      truncated: file.truncated,
      hunks: analyzedHunks,
      movesOutCount,
      movesInCount,
      formattingHunkCount,
      renames,
      summary,
    };
  });
}

export function buildSplitRows(segments: HunkSegment[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let index = 0;

  while (index < segments.length) {
    const segment = segments[index]!;
    if (segment.kind === "moved-out") {
      rows.push({
        key: `split-out-${segment.move.moveId}`,
        kind: "moved-out",
        left: null,
        right: null,
        move: segment.move,
        movedOutLines: segment.lines,
      });
      index += 1;
      continue;
    }

    if (segment.kind === "moved-in") {
      rows.push({
        key: `split-in-header-${segment.move.moveId}`,
        kind: "moved-in-header",
        left: null,
        right: null,
        move: segment.move,
      });
      let lineIndex = 0;
      while (lineIndex < segment.lines.length) {
        const line = segment.lines[lineIndex]!;
        if (line.role === "moved-unchanged") {
          rows.push({
            key: `split-${line.key}`,
            kind: "pair",
            left: line,
            right: line,
          });
          lineIndex += 1;
          continue;
        }
        const delBatch: DiffLineEntry[] = [];
        const addBatch: DiffLineEntry[] = [];
        while (lineIndex < segment.lines.length && segment.lines[lineIndex]!.role === "moved-edit-del") {
          delBatch.push(segment.lines[lineIndex]!);
          lineIndex += 1;
        }
        while (lineIndex < segment.lines.length && segment.lines[lineIndex]!.role === "moved-edit-add") {
          addBatch.push(segment.lines[lineIndex]!);
          lineIndex += 1;
        }
        const pairLength = Math.max(delBatch.length, addBatch.length);
        for (let offset = 0; offset < pairLength; offset += 1) {
          const left = delBatch[offset] ?? null;
          const right = addBatch[offset] ?? null;
          rows.push({
            key: `split-${left?.key ?? ""}-${right?.key ?? ""}`,
            kind: "pair",
            left,
            right,
          });
        }
      }
      index += 1;
      continue;
    }

    if (segment.line.kind === "context") {
      rows.push({
        key: `split-${segment.line.key}`,
        kind: "pair",
        left: segment.line,
        right: segment.line,
      });
      index += 1;
      continue;
    }

    const delBatch: DiffLineEntry[] = [];
    const addBatch: DiffLineEntry[] = [];
    while (index < segments.length) {
      const candidate = segments[index]!;
      if (candidate.kind === "line" && candidate.line.kind === "del") {
        delBatch.push(candidate.line);
        index += 1;
      } else {
        break;
      }
    }
    while (index < segments.length) {
      const candidate = segments[index]!;
      if (candidate.kind === "line" && candidate.line.kind === "add") {
        addBatch.push(candidate.line);
        index += 1;
      } else {
        break;
      }
    }
    const pairLength = Math.max(delBatch.length, addBatch.length);
    for (let offset = 0; offset < pairLength; offset += 1) {
      const left = delBatch[offset] ?? null;
      const right = addBatch[offset] ?? null;
      rows.push({
        key: `split-${left?.key ?? ""}-${right?.key ?? ""}`,
        kind: "pair",
        left,
        right,
      });
    }
  }

  return rows;
}

export function detectOneSidedDiffKind(file: AnalyzedDiffFile): "new" | "deleted" | null {
  let hasAdd = false;
  let hasDel = false;
  for (const hunk of file.hunks) {
    for (const segment of hunk.segments) {
      const lines = segment.kind === "line" ? [segment.line] : segment.lines;
      for (const line of lines) {
        if (line.kind === "context") {
          return null;
        }
        if (line.kind === "add") {
          hasAdd = true;
        } else if (line.kind === "del") {
          hasDel = true;
        }
        if (hasAdd && hasDel) {
          return null;
        }
      }
    }
  }
  if (hasAdd) {
    return "new";
  }
  if (hasDel) {
    return "deleted";
  }
  return null;
}
