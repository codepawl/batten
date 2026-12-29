import {
  attachWordDiffToPair,
  computeLcsPairs,
  isMeaningfulLine,
  normalizeLineText,
} from "./smart-diff-parser";
import type {
  AnalyzedHunk,
  ChangeRun,
  DiffLineEntry,
  MoveAssignment,
  MoveDescriptor,
  MoveMatchCandidate,
  RawParsedHunk,
  RawParsedLine,
  RenameInsight,
  StructuralHunkKind,
} from "./smart-diff-types";

const IDENTIFIER_PATTERN = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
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

export function collectChangeRuns(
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

export function computeMoveAssignments(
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

export function buildMovedInLines(assignment: MoveAssignment): DiffLineEntry[] {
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

export function detectStructuralHunkKind(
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

export function detectRenamesInHunks(hunks: AnalyzedHunk[]): RenameInsight[] {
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

export function buildFileSummary(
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
