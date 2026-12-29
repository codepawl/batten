import {
  buildFileSummary,
  buildMovedInLines,
  collectChangeRuns,
  computeMoveAssignments,
  detectRenamesInHunks,
  detectStructuralHunkKind,
} from "./smart-diff-moves";
import {
  attachWordDiffToPair,
  extractSymbolFromHeading,
  formatHunkHeading,
  parseUnifiedPatch,
} from "./smart-diff-parser";
import type {
  AnalyzedDiffFile,
  AnalyzedHunk,
  ChangeRun,
  DiffLineEntry,
  HunkSegment,
  SplitRow,
} from "./smart-diff-types";
import type { LiveDiffFile } from "./types";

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
