export type PromptTokenKind = "file" | "folder" | "command" | "mention" | "session" | "url";

export type PromptSegment =
  | { type: "text"; text: string }
  | { type: "token"; kind: PromptTokenKind; value: string; label: string };

export interface HighlightPart {
  text: string;
  matched: boolean;
}

const FILE_EXTENSION_PATTERN = /\.[a-zA-Z0-9]{1,8}$/;
const TRAILING_PUNCTUATION_PATTERN = /[.,;:!?)]+$/;

const COMBINED_TOKEN_PATTERN =
  /(https?:\/\/[^\s<>()]+)|([A-Za-z]:\\[^\s"'<>|*?]+)|(~[\\/][^\s"'<>|]+)|((?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+(?:\.[a-zA-Z0-9]{1,8}|\/))|(@[A-Za-z0-9_./:-]+)|(\/[a-z][a-z0-9-]{1,48})/g;

function extractBasename(rawPath: string): string {
  const cleaned = rawPath.replaceAll("\\", "/").replace(/\/+$/, "");
  const slashIndex = cleaned.lastIndexOf("/");
  if (slashIndex < 0) {
    return cleaned || rawPath;
  }
  return cleaned.slice(slashIndex + 1) || cleaned;
}

function classifyPathKind(rawPath: string): "file" | "folder" {
  if (rawPath.endsWith("/") || rawPath.endsWith("\\")) {
    return "folder";
  }
  const base = extractBasename(rawPath);
  return FILE_EXTENSION_PATTERN.test(base) ? "file" : "folder";
}

function formatUrlLabel(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const pathname = parsed.pathname === "/" ? "" : parsed.pathname;
    const combined = `${parsed.host}${pathname}`;
    return combined.length > 36 ? `${combined.slice(0, 34)}...` : combined;
  } catch {
    return rawUrl.length > 36 ? `${rawUrl.slice(0, 34)}...` : rawUrl;
  }
}

function isBoundaryBefore(input: string, index: number, allowParen: boolean): boolean {
  if (index === 0) {
    return true;
  }
  const previous = input[index - 1] ?? "";
  if (/\s/.test(previous)) {
    return true;
  }
  return allowParen && (previous === "(" || previous === "[" || previous === '"' || previous === "'");
}

function isBoundaryAfter(input: string, endIndex: number): boolean {
  if (endIndex >= input.length) {
    return true;
  }
  const nextChar = input[endIndex] ?? "";
  return /[\s,.;:!?)\]"']/.test(nextChar);
}

export function tokenizePastedText(input: string): PromptSegment[] {
  if (!input) {
    return [];
  }
  const segments: PromptSegment[] = [];
  let cursor = 0;

  COMBINED_TOKEN_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null = COMBINED_TOKEN_PATTERN.exec(input);

  while (match !== null) {
    const startIndex = match.index;
    const rawMatch = match[0] ?? "";
    const urlMatch = match[1];
    const windowsPathMatch = match[2];
    const homePathMatch = match[3];
    const relativePathMatch = match[4];
    const mentionMatch = match[5];
    const commandMatch = match[6];

    let token: PromptSegment | null = null;
    let consumedLength = rawMatch.length;

    if (urlMatch) {
      const stripped = urlMatch.replace(TRAILING_PUNCTUATION_PATTERN, "");
      if (stripped.length > 8 && isBoundaryBefore(input, startIndex, true)) {
        consumedLength = stripped.length;
        token = {
          type: "token",
          kind: "url",
          value: stripped,
          label: formatUrlLabel(stripped),
        };
      }
    } else if (windowsPathMatch) {
      const stripped = windowsPathMatch.replace(TRAILING_PUNCTUATION_PATTERN, "");
      if (stripped.length >= 3 && isBoundaryBefore(input, startIndex, true)) {
        consumedLength = stripped.length;
        token = {
          type: "token",
          kind: classifyPathKind(stripped),
          value: stripped,
          label: extractBasename(stripped),
        };
      }
    } else if (homePathMatch) {
      const stripped = homePathMatch.replace(TRAILING_PUNCTUATION_PATTERN, "");
      if (stripped.length >= 2 && isBoundaryBefore(input, startIndex, true)) {
        consumedLength = stripped.length;
        token = {
          type: "token",
          kind: classifyPathKind(stripped),
          value: stripped,
          label: extractBasename(stripped),
        };
      }
    } else if (relativePathMatch) {
      const previous = startIndex > 0 ? input[startIndex - 1] ?? "" : "";
      const isValidRelative =
        isBoundaryBefore(input, startIndex, true) && previous !== "/" && previous !== ":";
      if (isValidRelative && isBoundaryAfter(input, startIndex + relativePathMatch.length)) {
        token = {
          type: "token",
          kind: classifyPathKind(relativePathMatch),
          value: relativePathMatch,
          label: extractBasename(relativePathMatch),
        };
      }
    } else if (mentionMatch) {
      const previous = startIndex > 0 ? input[startIndex - 1] ?? "" : "";
      const stripped = mentionMatch.replace(/[.,;:!?)]+$/, "");
      if (stripped.length > 1 && !/[A-Za-z0-9._-]/.test(previous)) {
        consumedLength = stripped.length;
        const body = stripped.slice(1);
        const sessionMatch = /^session:([A-Za-z0-9_-]+)$/.exec(body);
        if (sessionMatch?.[1]) {
          token = {
            type: "token",
            kind: "session",
            value: stripped,
            label: sessionMatch[1],
          };
        } else {
          const kind: PromptTokenKind = body.endsWith("/")
            ? "folder"
            : body.includes("/") && FILE_EXTENSION_PATTERN.test(extractBasename(body))
              ? "file"
              : "mention";
          token = {
            type: "token",
            kind,
            value: stripped,
            label: kind === "file" || kind === "folder" ? extractBasename(body) : body,
          };
        }
      }
    } else if (commandMatch) {
      const endIndex = startIndex + commandMatch.length;
      if (isBoundaryBefore(input, startIndex, false) && isBoundaryAfter(input, endIndex)) {
        token = {
          type: "token",
          kind: "command",
          value: commandMatch,
          label: commandMatch,
        };
      }
    }

    if (token) {
      if (startIndex > cursor) {
        segments.push({ type: "text", text: input.slice(cursor, startIndex) });
      }
      segments.push(token);
      cursor = startIndex + consumedLength;
      COMBINED_TOKEN_PATTERN.lastIndex = cursor;
    }

    match = COMBINED_TOKEN_PATTERN.exec(input);
  }

  if (cursor < input.length) {
    segments.push({ type: "text", text: input.slice(cursor) });
  }

  return segments;
}

export function buildHighlightParts(text: string, query: string): HighlightPart[] {
  const trimmed = query.trim();
  if (!trimmed || !text) {
    return [{ text, matched: false }];
  }
  const loweredText = text.toLowerCase();
  const loweredQuery = trimmed.toLowerCase();
  const parts: HighlightPart[] = [];
  let cursor = 0;

  while (cursor < text.length) {
    const matchIndex = loweredText.indexOf(loweredQuery, cursor);
    if (matchIndex < 0) {
      parts.push({ text: text.slice(cursor), matched: false });
      break;
    }
    if (matchIndex > cursor) {
      parts.push({ text: text.slice(cursor, matchIndex), matched: false });
    }
    parts.push({
      text: text.slice(matchIndex, matchIndex + trimmed.length),
      matched: true,
    });
    cursor = matchIndex + trimmed.length;
  }

  return parts;
}
