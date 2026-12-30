import type { AutoApprovalStrictness } from "@batten/protocol";
import { touchesSensitivePath } from "../shared/path-containment";
import {
  hasUnsafeCommandSubstitution,
  hasUnsafeRedirectionOutsideQuotes,
  splitTopLevelShellSegments,
} from "../shared/shell-tokens";
import {
  EXFILTRATION_PATTERN,
  NON_DELETE_DESTRUCTIVE_PATTERN,
  PIPE_TO_SHELL_PATTERN,
} from "./tool-sets";
import type { SafeSegmentChecker, WorkspaceContainmentContext } from "./types";

const SAFE_PS_DOUBLE_QUOTED_LITERAL = `"(?:[^"$\\\`\\r\\n]|\\$(?:env:)?[a-z_][a-z0-9_]*|\\\`[nrt])*"`;
const SAFE_PS_SCALAR_LITERAL = `(?:${SAFE_PS_DOUBLE_QUOTED_LITERAL}|'[^'\\r\\n]*'|\\d+(?:\\.\\d+)?|\\$true|\\$false|\\$null)`;
export const SAFE_PS_STANDALONE_LITERAL_RE = new RegExp(`^${SAFE_PS_SCALAR_LITERAL}$`, "i");
export const SAFE_PS_ARRAY_LITERAL_RE = new RegExp(
  `^@\\(\\s*(?:${SAFE_PS_SCALAR_LITERAL}(?:\\s*,\\s*${SAFE_PS_SCALAR_LITERAL})*)?\\s*\\)$`,
  "i",
);
export const SAFE_PS_VAR_ASSIGN_RE = new RegExp(
  `^\\$[a-z_][a-z0-9_]*\\s*=\\s*(?:${SAFE_PS_SCALAR_LITERAL}|@\\(\\s*(?:${SAFE_PS_SCALAR_LITERAL}(?:\\s*,\\s*${SAFE_PS_SCALAR_LITERAL})*)?\\s*\\))$`,
  "i",
);
export const SAFE_PS_FOREACH_SOURCE_RE = new RegExp(
  `^(?:\\$[a-z_][a-z0-9_]*|@\\(\\s*(?:${SAFE_PS_SCALAR_LITERAL}(?:\\s*,\\s*${SAFE_PS_SCALAR_LITERAL})*)?\\s*\\))$`,
  "i",
);

export function extractBraceBlocks(segment: string): string[] {
  const blocks: string[] = [];
  let depth = 0;
  let start = -1;
  for (let index = 0; index < segment.length; index += 1) {
    const ch = segment[index]!;
    if (ch === "{") {
      if (depth === 0) {
        start = index + 1;
      }
      depth += 1;
    } else if (ch === "}" && depth > 0) {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        blocks.push(segment.slice(start, index));
        start = -1;
      }
    }
  }
  return blocks;
}

export function readBalancedBlock(
  text: string,
  startIndex: number,
  openChar: string,
  closeChar: string,
): { inner: string; endIndex: number } | null {
  if (text[startIndex] !== openChar) {
    return null;
  }
  let depth = 0;
  let inSingleQuote = false;
  let inDoubleQuote = false;
  for (let index = startIndex; index < text.length; index += 1) {
    const character = text[index]!;
    const previousChar = text[index - 1] ?? "";
    if (character === "'" && !inDoubleQuote && previousChar !== "\\") {
      inSingleQuote = !inSingleQuote;
      continue;
    }
    if (character === '"' && !inSingleQuote && previousChar !== "\\") {
      inDoubleQuote = !inDoubleQuote;
      continue;
    }
    if (inSingleQuote || inDoubleQuote) {
      continue;
    }
    if (character === openChar) {
      depth += 1;
    } else if (character === closeChar) {
      depth -= 1;
      if (depth === 0) {
        return { inner: text.slice(startIndex + 1, index), endIndex: index };
      }
    }
  }
  return null;
}

function skipWhitespace(text: string, startIndex: number): number {
  let cursor = startIndex;
  while (cursor < text.length && /\s/.test(text[cursor]!)) {
    cursor += 1;
  }
  return cursor;
}

function areAllSegmentsSafe(
  body: string,
  strictness: AutoApprovalStrictness,
  workspaceContext: WorkspaceContainmentContext | undefined,
  depth: number,
  isSegmentSafe: SafeSegmentChecker,
): boolean {
  const segments = splitTopLevelShellSegments(body);
  if (segments.length === 0) {
    return false;
  }
  return segments.every((segment) =>
    isSegmentSafe(segment, strictness, workspaceContext, depth),
  );
}

function flattenPsControlFlowSegments(rawBody: string, depth: number): string[] {
  const flattened: string[] = [];
  for (const child of splitTopLevelShellSegments(rawBody)) {
    const nested = extractPsControlFlowInnerSegments(child, depth + 1);
    if (nested) {
      flattened.push(...nested);
    } else {
      flattened.push(child);
    }
  }
  return flattened;
}

export function extractPsControlFlowInnerSegments(segment: string, depth = 0): string[] | null {
  if (depth >= 4) {
    return null;
  }
  const trimmed = segment.trim();

  const foreachKeyword = /^foreach\b/i.exec(trimmed);
  if (foreachKeyword) {
    const headerStart = skipWhitespace(trimmed, foreachKeyword[0].length);
    const header = readBalancedBlock(trimmed, headerStart, "(", ")");
    if (!header) {
      return null;
    }
    const bodyStart = skipWhitespace(trimmed, header.endIndex + 1);
    const body = readBalancedBlock(trimmed, bodyStart, "{", "}");
    if (!body || trimmed.slice(body.endIndex + 1).trim().length > 0) {
      return null;
    }
    return flattenPsControlFlowSegments(body.inner, depth);
  }

  const ifKeyword = /^if\b/i.exec(trimmed);
  if (!ifKeyword) {
    return null;
  }
  const collected: string[] = [];
  let cursor = skipWhitespace(trimmed, ifKeyword[0].length);
  const condition = readBalancedBlock(trimmed, cursor, "(", ")");
  if (!condition) {
    return null;
  }
  collected.push(...flattenPsControlFlowSegments(condition.inner, depth));
  cursor = skipWhitespace(trimmed, condition.endIndex + 1);
  const thenBody = readBalancedBlock(trimmed, cursor, "{", "}");
  if (!thenBody) {
    return null;
  }
  collected.push(...flattenPsControlFlowSegments(thenBody.inner, depth));
  cursor = skipWhitespace(trimmed, thenBody.endIndex + 1);
  while (cursor < trimmed.length) {
    const rest = trimmed.slice(cursor);
    const elseifKeyword = /^elseif\b/i.exec(rest);
    if (elseifKeyword) {
      const nextCondStart = skipWhitespace(trimmed, cursor + elseifKeyword[0].length);
      const nextCond = readBalancedBlock(trimmed, nextCondStart, "(", ")");
      if (!nextCond) {
        return null;
      }
      collected.push(...flattenPsControlFlowSegments(nextCond.inner, depth));
      const nextBodyStart = skipWhitespace(trimmed, nextCond.endIndex + 1);
      const nextBody = readBalancedBlock(trimmed, nextBodyStart, "{", "}");
      if (!nextBody) {
        return null;
      }
      collected.push(...flattenPsControlFlowSegments(nextBody.inner, depth));
      cursor = skipWhitespace(trimmed, nextBody.endIndex + 1);
      continue;
    }
    const elseKeyword = /^else\b/i.exec(rest);
    if (elseKeyword) {
      const elseBodyStart = skipWhitespace(trimmed, cursor + elseKeyword[0].length);
      const elseBody = readBalancedBlock(trimmed, elseBodyStart, "{", "}");
      if (!elseBody || trimmed.slice(elseBody.endIndex + 1).trim().length > 0) {
        return null;
      }
      collected.push(...flattenPsControlFlowSegments(elseBody.inner, depth));
      return collected;
    }
    return null;
  }
  return collected;
}

export function isSafePsControlFlowSegment(
  segment: string,
  strictness: AutoApprovalStrictness,
  workspaceContext: WorkspaceContainmentContext | undefined,
  depth: number,
  isSegmentSafe: SafeSegmentChecker,
): boolean {
  if (depth >= 4) {
    return false;
  }
  const trimmed = segment.trim();
  if (
    hasUnsafeCommandSubstitution(trimmed) ||
    hasUnsafeRedirectionOutsideQuotes(trimmed) ||
    touchesSensitivePath(trimmed, []) !== null ||
    EXFILTRATION_PATTERN.test(trimmed) ||
    PIPE_TO_SHELL_PATTERN.test(trimmed) ||
    NON_DELETE_DESTRUCTIVE_PATTERN.test(trimmed)
  ) {
    return false;
  }

  const foreachKeyword = /^foreach\b/i.exec(trimmed);
  if (foreachKeyword) {
    const headerStart = skipWhitespace(trimmed, foreachKeyword[0].length);
    const header = readBalancedBlock(trimmed, headerStart, "(", ")");
    if (!header) {
      return false;
    }
    const headerMatch = /^\s*\$[a-z_][a-z0-9_]*\s+in\s+([\s\S]+?)\s*$/i.exec(header.inner);
    if (!headerMatch?.[1] || !SAFE_PS_FOREACH_SOURCE_RE.test(headerMatch[1].trim())) {
      return false;
    }
    const bodyStart = skipWhitespace(trimmed, header.endIndex + 1);
    const body = readBalancedBlock(trimmed, bodyStart, "{", "}");
    if (!body || trimmed.slice(body.endIndex + 1).trim().length > 0) {
      return false;
    }
    return areAllSegmentsSafe(body.inner, strictness, workspaceContext, depth + 1, isSegmentSafe);
  }

  const ifKeyword = /^if\b/i.exec(trimmed);
  if (!ifKeyword) {
    return false;
  }
  let cursor = skipWhitespace(trimmed, ifKeyword[0].length);
  const condition = readBalancedBlock(trimmed, cursor, "(", ")");
  if (
    !condition ||
    !areAllSegmentsSafe(condition.inner, strictness, workspaceContext, depth + 1, isSegmentSafe)
  ) {
    return false;
  }
  cursor = skipWhitespace(trimmed, condition.endIndex + 1);
  const thenBody = readBalancedBlock(trimmed, cursor, "{", "}");
  if (
    !thenBody ||
    !areAllSegmentsSafe(thenBody.inner, strictness, workspaceContext, depth + 1, isSegmentSafe)
  ) {
    return false;
  }
  cursor = skipWhitespace(trimmed, thenBody.endIndex + 1);
  while (cursor < trimmed.length) {
    const rest = trimmed.slice(cursor);
    const elseifKeyword = /^elseif\b/i.exec(rest);
    if (elseifKeyword) {
      const nextCondStart = skipWhitespace(trimmed, cursor + elseifKeyword[0].length);
      const nextCond = readBalancedBlock(trimmed, nextCondStart, "(", ")");
      if (
        !nextCond ||
        !areAllSegmentsSafe(nextCond.inner, strictness, workspaceContext, depth + 1, isSegmentSafe)
      ) {
        return false;
      }
      const nextBodyStart = skipWhitespace(trimmed, nextCond.endIndex + 1);
      const nextBody = readBalancedBlock(trimmed, nextBodyStart, "{", "}");
      if (
        !nextBody ||
        !areAllSegmentsSafe(nextBody.inner, strictness, workspaceContext, depth + 1, isSegmentSafe)
      ) {
        return false;
      }
      cursor = skipWhitespace(trimmed, nextBody.endIndex + 1);
      continue;
    }
    const elseKeyword = /^else\b/i.exec(rest);
    if (elseKeyword) {
      const elseBodyStart = skipWhitespace(trimmed, cursor + elseKeyword[0].length);
      const elseBody = readBalancedBlock(trimmed, elseBodyStart, "{", "}");
      if (
        !elseBody ||
        trimmed.slice(elseBody.endIndex + 1).trim().length > 0 ||
        !areAllSegmentsSafe(elseBody.inner, strictness, workspaceContext, depth + 1, isSegmentSafe)
      ) {
        return false;
      }
      return true;
    }
    return false;
  }
  return true;
}
