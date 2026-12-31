import type { AnalyzedHunk, DiffLineEntry } from "./smart-diff-types";

export interface ReviewUnitTarget {
  scope: "line" | "block";
  lineStart: number;
  lineEnd: number;
  lineKeys?: string[];
  label: string;
  codePreview: string;
  alternate?: Omit<ReviewUnitTarget, "alternate">;
}

const MAX_AUTO_BLOCK_LINES = 60;
const MAX_PREVIEW_CHARS = 240;

const INDENT_LANGS = new Set(["python", "py", "yaml", "yml"]);

function clampPreview(text: string, maxChars = MAX_PREVIEW_CHARS): string {
  const cleaned = text.trim();
  if (cleaned.length <= maxChars) {
    return cleaned;
  }
  return `${cleaned.slice(0, maxChars - 1).trimEnd()}…`;
}

function lineNumberOf(line: DiffLineEntry): number {
  return line.newLineNumber ?? line.oldLineNumber ?? 1;
}

function diffLineWithPrefix(line: DiffLineEntry): string {
  if (line.kind === "add") {
    return `+${line.text}`;
  }
  if (line.kind === "del") {
    return `-${line.text}`;
  }
  return line.text;
}

function buildRangePreview(lines: string[], startIndex: number, endIndex: number): string {
  const slice = lines.slice(startIndex, Math.min(endIndex + 1, startIndex + 6));
  return clampPreview(slice.join("\n"));
}

export function detectDiffCommentUnit(
  hunk: AnalyzedHunk,
  lineKey: string,
): ReviewUnitTarget | null {
  type FlatEntry = {
    line: DiffLineEntry;
    segmentKind: "line" | "moved-out" | "moved-in";
    segmentLines: DiffLineEntry[];
  };
  const flat: FlatEntry[] = [];
  for (const segment of hunk.segments) {
    if (segment.kind === "line") {
      flat.push({ line: segment.line, segmentKind: "line", segmentLines: [segment.line] });
    } else {
      for (const line of segment.lines) {
        flat.push({ line, segmentKind: segment.kind, segmentLines: segment.lines });
      }
    }
  }

  const index = flat.findIndex((entry) => entry.line.key === lineKey);
  if (index === -1) {
    return null;
  }

  const current = flat[index]!;
  const singleNum = lineNumberOf(current.line);
  const singleLineTarget: Omit<ReviewUnitTarget, "alternate"> = {
    scope: "line",
    lineStart: singleNum,
    lineEnd: singleNum,
    lineKeys: [current.line.key],
    label: `Line ${singleNum}`,
    codePreview: clampPreview(diffLineWithPrefix(current.line)),
  };

  if (current.segmentKind === "moved-in" || current.segmentKind === "moved-out") {
    if (current.segmentLines.length >= 2) {
      const start = lineNumberOf(current.segmentLines[0]!);
      const end = lineNumberOf(current.segmentLines[current.segmentLines.length - 1]!);
      const preview = clampPreview(
        current.segmentLines.slice(0, 6).map(diffLineWithPrefix).join("\n"),
      );
      return {
        scope: "block",
        lineStart: Math.min(start, end),
        lineEnd: Math.max(start, end),
        lineKeys: current.segmentLines.map((entry) => entry.key),
        label: "Moved block",
        codePreview: preview,
        alternate: singleLineTarget,
      };
    }
    return singleLineTarget;
  }

  if (current.line.kind === "context") {
    return singleLineTarget;
  }

  let clusterStart = index;
  while (
    clusterStart > 0 &&
    flat[clusterStart - 1]!.segmentKind === "line" &&
    flat[clusterStart - 1]!.line.kind !== "context"
  ) {
    clusterStart -= 1;
  }
  let clusterEnd = index;
  while (
    clusterEnd + 1 < flat.length &&
    flat[clusterEnd + 1]!.segmentKind === "line" &&
    flat[clusterEnd + 1]!.line.kind !== "context"
  ) {
    clusterEnd += 1;
  }

  if (clusterEnd === clusterStart) {
    return singleLineTarget;
  }

  const clusterEntries = flat.slice(clusterStart, clusterEnd + 1);
  const nums = clusterEntries.map((entry) => lineNumberOf(entry.line));
  const minNum = Math.min(...nums);
  const maxNum = Math.max(...nums);
  const preview = clampPreview(
    clusterEntries
      .slice(0, 6)
      .map((entry) => diffLineWithPrefix(entry.line))
      .join("\n"),
  );
  return {
    scope: "block",
    lineStart: minNum,
    lineEnd: maxNum,
    lineKeys: clusterEntries.map((entry) => entry.line.key),
    label: "Change block",
    codePreview: preview,
    alternate: singleLineTarget,
  };
}

function getIndentWidth(line: string): number {
  let width = 0;
  for (const ch of line) {
    if (ch === " ") {
      width += 1;
    } else if (ch === "\t") {
      width += 2;
    } else {
      break;
    }
  }
  return width;
}

function isLineComment(trimmed: string, lang: string): boolean {
  if (!trimmed) {
    return false;
  }
  if (lang === "python" || lang === "py" || lang === "yaml" || lang === "yml" || lang === "bash" || lang === "sh" || lang === "toml") {
    return trimmed.startsWith("#") && !trimmed.startsWith("#!");
  }
  return trimmed.startsWith("//");
}

function isImportLine(trimmed: string, lang: string): boolean {
  if (!trimmed) {
    return false;
  }
  if (lang === "python" || lang === "py") {
    return /^(?:import\s+|from\s+\S+\s+import\s+)/.test(trimmed);
  }
  if (lang === "rust" || lang === "rs") {
    return /^(?:pub\s+)?use\s+/.test(trimmed);
  }
  return /^(?:import\s+|export\s+.*\s+from\s+|const\s+\S+\s*=\s*require\()/.test(trimmed);
}

function findTripleQuoteRange(
  lines: string[],
  lineIndex: number,
): { start: number; end: number } | null {
  const delimiters = ['"""', "'''"];
  for (const delim of delimiters) {
    let openIndex = -1;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]!;
      let cursor = 0;
      while (cursor < line.length) {
        const hit = line.indexOf(delim, cursor);
        if (hit === -1) {
          break;
        }
        if (openIndex === -1) {
          openIndex = i;
        } else {
          if (lineIndex >= openIndex && lineIndex <= i && i > openIndex) {
            return { start: openIndex, end: i };
          }
          openIndex = -1;
        }
        cursor = hit + delim.length;
      }
    }
  }
  return null;
}

function findBlockCommentRange(
  lines: string[],
  lineIndex: number,
): { start: number; end: number } | null {
  let openIndex = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (openIndex === -1) {
      const openPos = line.indexOf("/*");
      if (openPos !== -1 && line.indexOf("*/", openPos + 2) === -1) {
        openIndex = i;
      }
    } else if (line.includes("*/")) {
      if (lineIndex >= openIndex && lineIndex <= i && i > openIndex) {
        return { start: openIndex, end: i };
      }
      openIndex = -1;
    }
  }
  return null;
}

function computeDelimiterDelta(line: string): number {
  let delta = 0;
  let quote: string | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    const next = line[i + 1];
    if (quote) {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "/" && next === "/") {
      break;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "{" || ch === "[" || ch === "(") {
      delta += 1;
    } else if (ch === "}" || ch === "]" || ch === ")") {
      delta -= 1;
    }
  }
  return delta;
}

function compactHeaderLabel(trimmed: string): string {
  const defMatch = /^(?:async\s+)?(def|class|function|fn|struct|impl|enum|interface)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(
    trimmed,
  );
  if (defMatch) {
    return `${defMatch[1]} ${defMatch[2]}`;
  }
  const kwMatch = /^(if|elif|else|for|while|with|try|except|finally|match|case|switch)\b/.exec(
    trimmed,
  );
  if (kwMatch) {
    return `${kwMatch[1]} block`;
  }
  return "Block";
}

function findBlockSpanFromHeader(
  lines: string[],
  headerIndex: number,
  lang: string,
): { end: number; label: string } | null {
  const rawHeader = lines[headerIndex] ?? "";
  const trimmed = rawHeader.trim();
  if (!trimmed) {
    return null;
  }
  if (INDENT_LANGS.has(lang)) {
    const codePart = trimmed.replace(/\s+#.*$/, "").trimEnd();
    if (!codePart.endsWith(":")) {
      return null;
    }
    const headerIndent = getIndentWidth(rawHeader);
    let lastContent = headerIndex;
    for (let i = headerIndex + 1; i < lines.length && i - headerIndex < MAX_AUTO_BLOCK_LINES; i += 1) {
      const candidate = lines[i]!;
      if (!candidate.trim()) {
        continue;
      }
      if (getIndentWidth(candidate) <= headerIndent) {
        break;
      }
      lastContent = i;
    }
    if (lastContent > headerIndex) {
      return { end: lastContent, label: compactHeaderLabel(trimmed) };
    }
    return null;
  }

  const openingDelta = computeDelimiterDelta(rawHeader);
  if (openingDelta <= 0) {
    return null;
  }
  let balance = openingDelta;
  for (let i = headerIndex + 1; i < lines.length && i - headerIndex < MAX_AUTO_BLOCK_LINES; i += 1) {
    balance += computeDelimiterDelta(lines[i]!);
    if (balance <= 0) {
      return { end: i, label: compactHeaderLabel(trimmed) };
    }
  }
  return null;
}

export function detectCodeCommentUnit(
  lines: string[],
  lineIndex: number,
  rawLang: string,
): ReviewUnitTarget {
  const lang = rawLang.trim().toLowerCase();
  const safeIndex = Math.max(0, Math.min(lines.length - 1, lineIndex));
  const lineNumber = safeIndex + 1;
  const lineText = lines[safeIndex] ?? "";
  const trimmed = lineText.trim();
  const singleTarget: Omit<ReviewUnitTarget, "alternate"> = {
    scope: "line",
    lineStart: lineNumber,
    lineEnd: lineNumber,
    label: `Line ${lineNumber}`,
    codePreview: clampPreview(lineText),
  };

  if (lang === "python" || lang === "py") {
    const docRange = findTripleQuoteRange(lines, safeIndex);
    if (docRange && docRange.end - docRange.start + 1 <= MAX_AUTO_BLOCK_LINES) {
      return {
        scope: "block",
        lineStart: docRange.start + 1,
        lineEnd: docRange.end + 1,
        label: "Docstring",
        codePreview: buildRangePreview(lines, docRange.start, docRange.end),
        alternate: singleTarget,
      };
    }
  } else {
    const blockComment = findBlockCommentRange(lines, safeIndex);
    if (blockComment && blockComment.end - blockComment.start + 1 <= MAX_AUTO_BLOCK_LINES) {
      return {
        scope: "block",
        lineStart: blockComment.start + 1,
        lineEnd: blockComment.end + 1,
        label: "Comment block",
        codePreview: buildRangePreview(lines, blockComment.start, blockComment.end),
        alternate: singleTarget,
      };
    }
  }

  if (isLineComment(trimmed, lang)) {
    let start = safeIndex;
    while (start > 0 && isLineComment((lines[start - 1] ?? "").trim(), lang)) {
      start -= 1;
    }
    let end = safeIndex;
    while (end + 1 < lines.length && isLineComment((lines[end + 1] ?? "").trim(), lang)) {
      end += 1;
    }
    if (end > start && end - start + 1 <= MAX_AUTO_BLOCK_LINES) {
      return {
        scope: "block",
        lineStart: start + 1,
        lineEnd: end + 1,
        label: "Comment block",
        codePreview: buildRangePreview(lines, start, end),
        alternate: singleTarget,
      };
    }
  }

  if (isImportLine(trimmed, lang)) {
    let start = safeIndex;
    while (start > 0 && isImportLine((lines[start - 1] ?? "").trim(), lang)) {
      start -= 1;
    }
    let end = safeIndex;
    while (end + 1 < lines.length && isImportLine((lines[end + 1] ?? "").trim(), lang)) {
      end += 1;
    }
    if (end > start && end - start + 1 <= MAX_AUTO_BLOCK_LINES) {
      return {
        scope: "block",
        lineStart: start + 1,
        lineEnd: end + 1,
        label: "Imports",
        codePreview: buildRangePreview(lines, start, end),
        alternate: singleTarget,
      };
    }
  }

  const headerSpan = findBlockSpanFromHeader(lines, safeIndex, lang);
  if (headerSpan) {
    return {
      scope: "block",
      lineStart: lineNumber,
      lineEnd: headerSpan.end + 1,
      label: headerSpan.label,
      codePreview: buildRangePreview(lines, safeIndex, headerSpan.end),
      alternate: singleTarget,
    };
  }

  let bestEnclosing: { start: number; end: number; label: string } | null = null;
  for (let i = safeIndex - 1; i >= 0 && safeIndex - i < MAX_AUTO_BLOCK_LINES; i -= 1) {
    const candidateSpan = findBlockSpanFromHeader(lines, i, lang);
    if (candidateSpan && candidateSpan.end >= safeIndex) {
      bestEnclosing = { start: i, end: candidateSpan.end, label: candidateSpan.label };
      break;
    }
  }

  if (bestEnclosing) {
    return {
      ...singleTarget,
      alternate: {
        scope: "block",
        lineStart: bestEnclosing.start + 1,
        lineEnd: bestEnclosing.end + 1,
        label: bestEnclosing.label,
        codePreview: buildRangePreview(lines, bestEnclosing.start, bestEnclosing.end),
      },
    };
  }

  return singleTarget;
}

function normalizeMarkdownText(input: string): string {
  return input
    .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+\.\s+)/, "")
    .replace(/[`*_~]+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function findMarkdownBlockLineRange(
  rawMarkdown: string,
  blockText: string,
): { lineStart: number; lineEnd: number } | null {
  const sourceLines = rawMarkdown.replace(/\r\n/g, "\n").split("\n");
  const normalizedBlockLines = blockText
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map(normalizeMarkdownText)
    .filter((line) => line.length >= 3);
  if (normalizedBlockLines.length === 0) {
    return null;
  }

  const firstProbe = normalizedBlockLines[0]!.slice(0, 36);
  const lastProbe = normalizedBlockLines[normalizedBlockLines.length - 1]!.slice(-36);
  const normalizedSource = sourceLines.map(normalizeMarkdownText);

  const firstHits: number[] = [];
  for (let i = 0; i < normalizedSource.length; i += 1) {
    if (normalizedSource[i]!.includes(firstProbe)) {
      firstHits.push(i);
    }
  }
  if (firstHits.length !== 1) {
    return null;
  }

  const startIndex = firstHits[0]!;
  if (normalizedBlockLines.length === 1) {
    return { lineStart: startIndex + 1, lineEnd: startIndex + 1 };
  }
  for (let i = startIndex; i < Math.min(sourceLines.length, startIndex + MAX_AUTO_BLOCK_LINES); i += 1) {
    if (normalizedSource[i]!.includes(lastProbe)) {
      return { lineStart: startIndex + 1, lineEnd: i + 1 };
    }
  }
  return { lineStart: startIndex + 1, lineEnd: startIndex + 1 };
}
