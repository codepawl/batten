import type {
  DiffLineEntry,
  InlineDiffSpan,
  MergedDiffToken,
  RawParsedHunk,
  SyntaxToken,
} from "./smart-diff-types";

const HUNK_HEADER_PATTERN = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@(.*)$/;
const CODE_TOKEN_PATTERN = /[A-Za-z0-9_$]+|\s+|[^\sA-Za-z0-9_$]+/g;
const TRIVIAL_LINE_PATTERN = /^(?:[{}()[\],.;:<>\/\\]+|end|return|else|break|continue|pass|<\/[A-Za-z0-9_-]*>|\/>)$/;

export function normalizeLineText(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

export function isMeaningfulLine(normalizedLine: string): boolean {
  if (normalizedLine.length === 0) {
    return false;
  }
  return !TRIVIAL_LINE_PATTERN.test(normalizedLine);
}

export function extractSymbolFromHeading(trailingHeading: string): string | null {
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

export function parseUnifiedPatch(patch: string): RawParsedHunk[] {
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

export function computeLcsPairs(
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

export function attachWordDiffToPair(delEntries: DiffLineEntry[], addEntries: DiffLineEntry[]): void {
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

export function computeHunkCommonIndent(hunk: {
  segments: ReadonlyArray<
    | { kind: "line"; line: { text: string } }
    | { kind: "moved-out" | "moved-in"; lines: ReadonlyArray<{ text: string }> }
  >;
}): number {
  let minIndent = Number.POSITIVE_INFINITY;
  for (const segment of hunk.segments) {
    const lines = segment.kind === "line" ? [segment.line] : segment.lines;
    for (const line of lines) {
      if (line.text.trim().length === 0) {
        continue;
      }
      const leadingLength = line.text.match(/^[ \t]*/)?.[0].length ?? 0;
      if (leadingLength < minIndent) {
        minIndent = leadingLength;
      }
      if (minIndent === 0) {
        return 0;
      }
    }
  }
  if (!Number.isFinite(minIndent) || minIndent < 4) {
    return 0;
  }
  return minIndent;
}

export function trimMergedDiffLeadingIndent(
  tokens: readonly MergedDiffToken[],
  count: number,
): MergedDiffToken[] {
  if (count <= 0 || tokens.length === 0) {
    return [...tokens];
  }
  let remaining = count;
  const result: MergedDiffToken[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (remaining <= 0) {
      result.push(token);
      continue;
    }
    let trimAt = 0;
    while (
      trimAt < token.text.length &&
      remaining > 0 &&
      (token.text[trimAt] === " " || token.text[trimAt] === "\t")
    ) {
      trimAt += 1;
      remaining -= 1;
    }
    if (trimAt < token.text.length) {
      if (trimAt > 0) {
        result.push({
          ...token,
          text: token.text.slice(trimAt),
        });
      } else {
        result.push(token);
      }
      remaining = 0;
    }
  }
  return result;
}
