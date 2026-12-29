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

export interface RawParsedLine {
  kind: "context" | "add" | "del";
  oldLineNumber: number | null;
  newLineNumber: number | null;
  text: string;
}

export interface RawParsedHunk {
  rawHeader: string;
  rawPatch: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  trailingHeading: string;
  lines: RawParsedLine[];
}

export interface ChangeRun {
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

export interface MoveMatchCandidate {
  sourceRun: ChangeRun;
  targetRun: ChangeRun;
  similarity: number;
  matchedMeaningfulCount: number;
  isCrossFile: boolean;
}

export interface MoveAssignment {
  move: MoveDescriptor;
  sourceRun: ChangeRun;
  targetRun: ChangeRun;
}
