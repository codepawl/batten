import { parseFileLinkHref } from "./file-links";

export type StreamingInlineRun =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "strong"; runs: StreamingInlineRun[] }
  | { kind: "em"; runs: StreamingInlineRun[] }
  | { kind: "link"; label: string; href: string }
  | { kind: "math"; expression: string };

export type TableColumnAlign = "left" | "center" | "right" | null;

export type StreamingTailSection =
  | { kind: "heading"; level: 1 | 2 | 3; text: string }
  | { kind: "unordered_list"; items: string[] }
  | { kind: "ordered_list"; start: number; items: string[] }
  | { kind: "blockquote"; text: string }
  | { kind: "table"; headers: string[]; alignments: TableColumnAlign[]; rows: string[][] }
  | { kind: "hr" }
  | { kind: "paragraph"; text: string };

const HEADING_LINE_RE = /^(#{1,3})\s+(.*)$/;
const UNORDERED_ITEM_RE = /^\s*[-*+]\s+(.*)$/;
const ORDERED_ITEM_RE = /^\s*(\d+)\.\s+(.*)$/;
const BLOCKQUOTE_LINE_RE = /^\s*>\s?(.*)$/;
const HR_LINE_RE = /^([-*_])(\s*\1){2,}$/;
const PARTIAL_SEPARATOR_CHARS_RE = /^[|\-:\s]+$/;
const PIPE_ONLY_LINE_RE = /^\|[\s|]*$/;
const COMPLETE_SEPARATOR_CELL_RE = /^:?-{1,}:?$/;

function isSafeLinkHref(rawHref: string): boolean {
  const trimmed = rawHref.trim().toLowerCase();
  if (
    trimmed.startsWith("https://") ||
    trimmed.startsWith("http://") ||
    trimmed.startsWith("mailto:")
  ) {
    return true;
  }
  return parseFileLinkHref(rawHref) !== null;
}

function isEscaped(source: string, index: number): boolean {
  let backslashes = 0;
  let cursor = index - 1;
  while (cursor >= 0 && source[cursor] === "\\") {
    backslashes += 1;
    cursor -= 1;
  }
  return backslashes % 2 === 1;
}

export function parseStreamingInlineRuns(text: string): StreamingInlineRun[] {
  const runs: StreamingInlineRun[] = [];
  let buffer = "";
  const flushBuffer = () => {
    if (buffer.length > 0) {
      runs.push({ kind: "text", text: buffer });
      buffer = "";
    }
  };

  let index = 0;
  const length = text.length;

  while (index < length) {
    const ch = text[index]!;

    // Inline code span: `...` (only when closed)
    if (ch === "`" && !isEscaped(text, index)) {
      let tickCount = 0;
      while (index + tickCount < length && text[index + tickCount] === "`") {
        tickCount += 1;
      }
      const closer = "`".repeat(tickCount);
      let searchPos = index + tickCount;
      let closePos = -1;
      while (searchPos < length) {
        const candidate = text.indexOf(closer, searchPos);
        if (candidate < 0) {
          break;
        }
        if (text[candidate + tickCount] !== "`") {
          closePos = candidate;
          break;
        }
        searchPos = candidate + 1;
      }
      if (closePos > index + tickCount) {
        flushBuffer();
        runs.push({
          kind: "code",
          text: text.slice(index + tickCount, closePos),
        });
        index = closePos + tickCount;
        continue;
      }
      buffer += text.slice(index, index + tickCount);
      index += tickCount;
      continue;
    }

    // Inline math: $...$ (strict non-currency rules, only when closed)
    const nextChar = text[index + 1] ?? "";
    if (
      ch === "$" &&
      nextChar !== "$" &&
      nextChar !== "" &&
      !/\s/.test(nextChar) &&
      !isEscaped(text, index)
    ) {
      let closePos = -1;
      for (let cursor = index + 1; cursor < length; cursor += 1) {
        const candidate = text[cursor]!;
        if (candidate === "\n") {
          break;
        }
        if (candidate === "$" && !isEscaped(text, cursor)) {
          const before = text[cursor - 1] ?? "";
          const after = text[cursor + 1] ?? "";
          if (!/\s/.test(before) && !/[0-9]/.test(after) && after !== "$") {
            closePos = cursor;
          }
          break;
        }
      }
      if (closePos > index + 1) {
        const expression = text.slice(index + 1, closePos).trim();
        if (expression.length > 0) {
          flushBuffer();
          runs.push({ kind: "math", expression });
          index = closePos + 1;
          continue;
        }
      }
    }

    // Strong: **...** (only when closed)
    if (ch === "*" && nextChar === "*" && !isEscaped(text, index)) {
      const closePos = text.indexOf("**", index + 2);
      if (closePos > index + 2) {
        const inner = text.slice(index + 2, closePos);
        if (!inner.startsWith(" ")) {
          flushBuffer();
          runs.push({ kind: "strong", runs: parseStreamingInlineRuns(inner) });
          index = closePos + 2;
          continue;
        }
      }
      buffer += "**";
      index += 2;
      continue;
    }

    // Emphasis: *...* (only when closed and not leading space)
    if (ch === "*" && nextChar !== "*" && nextChar !== "" && !/\s/.test(nextChar) && !isEscaped(text, index)) {
      let closePos = -1;
      for (let cursor = index + 1; cursor < length; cursor += 1) {
        if (text[cursor] === "\n") {
          break;
        }
        if (text[cursor] === "*" && !isEscaped(text, cursor) && text[cursor - 1] !== " ") {
          closePos = cursor;
          break;
        }
      }
      if (closePos > index + 1) {
        flushBuffer();
        runs.push({
          kind: "em",
          runs: parseStreamingInlineRuns(text.slice(index + 1, closePos)),
        });
        index = closePos + 1;
        continue;
      }
    }

    // Link: [label](url) (only when closed and safe protocol)
    if (ch === "[" && !isEscaped(text, index)) {
      const closeBracket = text.indexOf("]", index + 1);
      if (closeBracket > index + 1 && text[closeBracket + 1] === "(") {
        const closeParen = text.indexOf(")", closeBracket + 2);
        if (closeParen > closeBracket + 2) {
          const label = text.slice(index + 1, closeBracket);
          const href = text.slice(closeBracket + 2, closeParen).trim();
          if (isSafeLinkHref(href)) {
            flushBuffer();
            runs.push({ kind: "link", label, href });
            index = closeParen + 1;
            continue;
          }
        }
      }
    }

    buffer += ch;
    index += 1;
  }

  flushBuffer();
  return runs;
}

function hasUnescapedPipeOutsideCode(rawLine: string): boolean {
  let inBackticks = 0;
  for (let index = 0; index < rawLine.length; index += 1) {
    const ch = rawLine[index]!;
    if (ch === "`" && !isEscaped(rawLine, index)) {
      let count = 0;
      while (rawLine[index + count] === "`") {
        count += 1;
      }
      if (inBackticks === 0) {
        inBackticks = count;
      } else if (inBackticks === count) {
        inBackticks = 0;
      }
      index += count - 1;
      continue;
    }
    if (inBackticks === 0 && ch === "|" && !isEscaped(rawLine, index)) {
      return true;
    }
  }
  return false;
}

export function splitTableCells(rawLine: string): string[] {
  let trimmed = rawLine.trim();
  if (trimmed.startsWith("|")) {
    trimmed = trimmed.slice(1);
  }
  if (trimmed.endsWith("|") && !isEscaped(trimmed, trimmed.length - 1)) {
    trimmed = trimmed.slice(0, -1);
  }
  const cells: string[] = [];
  let buffer = "";
  let inBackticks = 0;
  for (let index = 0; index < trimmed.length; index += 1) {
    const ch = trimmed[index]!;
    if (ch === "`" && !isEscaped(trimmed, index)) {
      let count = 0;
      while (trimmed[index + count] === "`") {
        count += 1;
      }
      if (inBackticks === 0) {
        inBackticks = count;
      } else if (inBackticks === count) {
        inBackticks = 0;
      }
      buffer += trimmed.slice(index, index + count);
      index += count - 1;
      continue;
    }
    if (inBackticks === 0 && ch === "|" && !isEscaped(trimmed, index)) {
      cells.push(buffer.trim().replace(/\\\|/g, "|"));
      buffer = "";
      continue;
    }
    buffer += ch;
  }
  cells.push(buffer.trim().replace(/\\\|/g, "|"));
  return cells;
}

function isCompleteTableSeparatorLine(rawLine: string): boolean {
  const trimmed = rawLine.trim();
  if (!trimmed || !PARTIAL_SEPARATOR_CHARS_RE.test(trimmed) || !trimmed.includes("-")) {
    return false;
  }
  const cells = splitTableCells(trimmed);
  if (cells.length === 0) {
    return false;
  }
  if (!trimmed.includes("|") && cells.length < 2) {
    return false;
  }
  return cells.every((cell) => COMPLETE_SEPARATOR_CELL_RE.test(cell));
}

function isPartialTableSeparatorLine(rawLine: string): boolean {
  const trimmed = rawLine.trim();
  if (!trimmed) {
    return false;
  }
  const first = trimmed[0];
  if (first !== "|" && first !== "-" && first !== ":") {
    return false;
  }
  if (!PARTIAL_SEPARATOR_CHARS_RE.test(trimmed)) {
    return false;
  }
  return trimmed.includes("|") || trimmed.includes("-");
}

function parseTableAlignments(rawLine: string): TableColumnAlign[] {
  return splitTableCells(rawLine).map((cell) => {
    const startsColon = cell.startsWith(":");
    const endsColon = cell.endsWith(":");
    if (startsColon && endsColon) {
      return "center";
    }
    if (endsColon) {
      return "right";
    }
    if (startsColon) {
      return "left";
    }
    return null;
  });
}

function isPipeHeaderCandidate(rawLine: string, nextLine: string | undefined): boolean {
  const trimmed = rawLine.trim();
  if (!trimmed) {
    return false;
  }
  if (trimmed.startsWith("|")) {
    return !PIPE_ONLY_LINE_RE.test(trimmed);
  }
  if (!hasUnescapedPipeOutsideCode(trimmed) || !nextLine) {
    return false;
  }
  return isCompleteTableSeparatorLine(nextLine) || isPartialTableSeparatorLine(nextLine);
}

function isStandaloneHrLine(rawLine: string): boolean {
  return HR_LINE_RE.test(rawLine.trim());
}

export function parseStreamingTailStructure(tail: string): StreamingTailSection[] {
  if (!tail) {
    return [];
  }
  const normalized = tail.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const sections: StreamingTailSection[] = [];

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const rawLine = lines[lineIndex] ?? "";
    const trimmed = rawLine.trim();
    const nextLine = lineIndex + 1 < lines.length ? lines[lineIndex + 1] : undefined;

    if (PIPE_ONLY_LINE_RE.test(trimmed)) {
      continue;
    }

    if (isPipeHeaderCandidate(rawLine, nextLine)) {
      const headers = splitTableCells(rawLine);
      const hasHeaderText = headers.some((cell) => cell.length > 0);
      if (!hasHeaderText) {
        continue;
      }

      let alignments: TableColumnAlign[] = headers.map(() => null);
      if (nextLine !== undefined) {
        if (isCompleteTableSeparatorLine(nextLine)) {
          alignments = parseTableAlignments(nextLine);
          lineIndex += 1;
        } else if (isPartialTableSeparatorLine(nextLine)) {
          lineIndex += 1;
        }
      }

      const rows: string[][] = [];
      let columnCount = headers.length;
      while (lineIndex + 1 < lines.length) {
        const candidateBodyLine = lines[lineIndex + 1] ?? "";
        const candidateTrimmed = candidateBodyLine.trim();
        if (!candidateTrimmed) {
          break;
        }
        if (isCompleteTableSeparatorLine(candidateBodyLine) || isPartialTableSeparatorLine(candidateBodyLine)) {
          if (isCompleteTableSeparatorLine(candidateBodyLine) && rows.length === 0) {
            alignments = parseTableAlignments(candidateBodyLine);
          }
          lineIndex += 1;
          continue;
        }
        if (!candidateTrimmed.startsWith("|") && !hasUnescapedPipeOutsideCode(candidateTrimmed)) {
          break;
        }
        lineIndex += 1;
        if (PIPE_ONLY_LINE_RE.test(candidateTrimmed)) {
          continue;
        }
        const rawCells = splitTableCells(candidateBodyLine);
        if (rawCells.every((cell) => cell.length === 0)) {
          continue;
        }
        columnCount = Math.max(columnCount, rawCells.length);
        rows.push(rawCells);
      }

      while (headers.length < columnCount) {
        headers.push("");
      }
      while (alignments.length < columnCount) {
        alignments.push(null);
      }
      const normalizedRows = rows.map((row) => {
        const copy = row.slice();
        while (copy.length < columnCount) {
          copy.push("");
        }
        return copy;
      });

      sections.push({
        kind: "table",
        headers,
        alignments: alignments.slice(0, columnCount),
        rows: normalizedRows,
      });
      continue;
    }

    const last = sections[sections.length - 1];
    if (isStandaloneHrLine(trimmed) && last?.kind !== "paragraph") {
      sections.push({ kind: "hr" });
      continue;
    }

    const headingMatch = HEADING_LINE_RE.exec(rawLine);
    if (headingMatch && headingMatch[1]) {
      const level = Math.min(3, Math.max(1, headingMatch[1].length)) as 1 | 2 | 3;
      sections.push({ kind: "heading", level, text: headingMatch[2] ?? "" });
      continue;
    }

    const unorderedMatch = UNORDERED_ITEM_RE.exec(rawLine);
    if (unorderedMatch) {
      const itemText = unorderedMatch[1] ?? "";
      if (last && last.kind === "unordered_list") {
        last.items.push(itemText);
      } else {
        sections.push({ kind: "unordered_list", items: [itemText] });
      }
      continue;
    }

    const orderedMatch = ORDERED_ITEM_RE.exec(rawLine);
    if (orderedMatch && orderedMatch[1]) {
      const start = Math.max(1, Number(orderedMatch[1]));
      const itemText = orderedMatch[2] ?? "";
      if (last && last.kind === "ordered_list") {
        last.items.push(itemText);
      } else {
        sections.push({ kind: "ordered_list", start, items: [itemText] });
      }
      continue;
    }

    const quoteMatch = BLOCKQUOTE_LINE_RE.exec(rawLine);
    if (quoteMatch) {
      const quoteText = quoteMatch[1] ?? "";
      if (last && last.kind === "blockquote") {
        last.text = `${last.text}\n${quoteText}`;
      } else {
        sections.push({ kind: "blockquote", text: quoteText });
      }
      continue;
    }

    if (last && (last.kind === "unordered_list" || last.kind === "ordered_list") && last.items.length > 0) {
      const currentLast = last.items[last.items.length - 1]!;
      last.items[last.items.length - 1] = currentLast.length > 0
        ? `${currentLast}\n${rawLine.trimStart()}`
        : rawLine.trimStart();
      continue;
    }

    if (last && last.kind === "paragraph") {
      last.text = `${last.text}\n${rawLine}`;
    } else {
      sections.push({ kind: "paragraph", text: rawLine });
    }
  }

  return sections;
}
