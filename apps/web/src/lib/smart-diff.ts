export {
  computeInlineWordDiff,
  formatHunkHeading,
  mergeSyntaxAndInlineDiff,
} from "./smart-diff-parser";
export {
  analyzeDiffFiles,
  buildSplitRows,
  detectOneSidedDiffKind,
} from "./smart-diff-split";
export type {
  AnalyzedDiffFile,
  AnalyzedHunk,
  DiffLineEntry,
  DiffLineRole,
  HunkSegment,
  InlineDiffSpan,
  MergedDiffToken,
  MoveDescriptor,
  RenameInsight,
  SplitRow,
  StructuralHunkKind,
  SyntaxToken,
} from "./smart-diff-types";
