import { createHash } from "node:crypto";

export interface HashlineEditRequest {
  startHash: string;
  endHash?: string;
  replacement: string;
  operation?: "replace" | "insert_after" | "delete";
}

export interface HashlineEditResult {
  ok: boolean;
  content: string;
  error?: string;
  additions: number;
  deletions: number;
}

export function computeLineHash(line: string): string {
  const normalized = line.trim();
  return createHash("sha256").update(normalized, "utf8").digest("hex").slice(0, 4);
}

export function formatWithHashlines(content: string, startLine = 1): string {
  const lines = content.split(/\r?\n/);
  return lines
    .map((line, index) => {
      const lineNumber = startLine + index;
      const hash = computeLineHash(line);
      return `${lineNumber}#${hash} | ${line}`;
    })
    .join("\n");
}

function parseAnchor(rawAnchor: string): { lineNumber: number | null; hash: string } | null {
  const trimmed = rawAnchor.trim();
  const fullMatch = /^(\d+)#([0-9a-f]{4})$/i.exec(trimmed);
  if (fullMatch) {
    return {
      lineNumber: Number.parseInt(fullMatch[1] ?? "0", 10),
      hash: (fullMatch[2] ?? "").toLowerCase(),
    };
  }
  const hashOnly = /^([0-9a-f]{4})$/i.exec(trimmed);
  if (hashOnly) {
    return {
      lineNumber: null,
      hash: (hashOnly[1] ?? "").toLowerCase(),
    };
  }
  return null;
}

function findAnchorIndex(lines: string[], anchorRaw: string, searchFrom = 0): { index: number; error?: string } {
  const parsed = parseAnchor(anchorRaw);
  if (!parsed) {
    return { index: -1, error: `Invalid anchor '${anchorRaw}'. Expected 'line#hash' (for example 12#a9f1).` };
  }
  if (parsed.lineNumber !== null) {
    const candidateIndex = parsed.lineNumber - 1;
    if (candidateIndex >= 0 && candidateIndex < lines.length) {
      const actualHash = computeLineHash(lines[candidateIndex]!);
      if (actualHash === parsed.hash) {
        return { index: candidateIndex };
      }
      const windowStart = Math.max(0, candidateIndex - 3);
      const windowEnd = Math.min(lines.length - 1, candidateIndex + 3);
      const nearby = lines
        .slice(windowStart, windowEnd + 1)
        .map((line, offset) => `${windowStart + offset + 1}#${computeLineHash(line)} | ${line}`)
        .join("\n");
      return {
        index: -1,
        error: `Hash mismatch at line ${parsed.lineNumber} (expected ${parsed.hash}, found ${actualHash}). Nearby lines:\n${nearby}`,
      };
    }
    return {
      index: -1,
      error: `Line ${parsed.lineNumber} out of range (file has ${lines.length} lines).`,
    };
  }

  const matches: number[] = [];
  for (let index = searchFrom; index < lines.length; index += 1) {
    if (computeLineHash(lines[index]!) === parsed.hash) {
      matches.push(index);
    }
  }
  if (matches.length === 1) {
    return { index: matches[0]! };
  }
  if (matches.length > 1) {
    return {
      index: -1,
      error: `Ambiguous hash '${parsed.hash}' matched ${matches.length} lines (${matches.map((i) => i + 1).join(", ")}). Include line number prefix like 'line#${parsed.hash}'.`,
    };
  }
  return {
    index: -1,
    error: `Anchor hash '${parsed.hash}' not found in file.`,
  };
}

export function applyHashlineEdit(
  content: string,
  edit: HashlineEditRequest,
): HashlineEditResult {
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const lines = content.split(/\r?\n/);

  const startFound = findAnchorIndex(lines, edit.startHash, 0);
  if (startFound.index < 0) {
    return {
      ok: false,
      content,
      error: startFound.error,
      additions: 0,
      deletions: 0,
    };
  }

  let endIndex = startFound.index;
  if (edit.endHash && edit.endHash.trim().length > 0) {
    const endFound = findAnchorIndex(lines, edit.endHash, startFound.index);
    if (endFound.index < 0) {
      return {
        ok: false,
        content,
        error: endFound.error,
        additions: 0,
        deletions: 0,
      };
    }
    if (endFound.index < startFound.index) {
      return {
        ok: false,
        content,
        error: "endHash line precedes startHash line.",
        additions: 0,
        deletions: 0,
      };
    }
    endIndex = endFound.index;
  }

  const operation = edit.operation ?? "replace";
  const replacementLines = edit.replacement.length > 0 ? edit.replacement.split(/\r?\n/) : [];
  const nextLines = [...lines];

  let additions = 0;
  let deletions = 0;
  if (operation === "delete") {
    deletions = endIndex - startFound.index + 1;
    nextLines.splice(startFound.index, deletions);
  } else if (operation === "insert_after") {
    additions = replacementLines.length;
    nextLines.splice(endIndex + 1, 0, ...replacementLines);
  } else {
    deletions = endIndex - startFound.index + 1;
    additions = replacementLines.length;
    nextLines.splice(startFound.index, deletions, ...replacementLines);
  }

  return {
    ok: true,
    content: nextLines.join(eol),
    additions,
    deletions,
  };
}
