import type { DiffCommentItem, QuotedReplyState } from "./types";

const MAX_BLOCK_SNIPPET_LINES = 6;
const MAX_BLOCK_SNIPPET_CHARS = 320;
const MAX_SELECTION_SNIPPET_CHARS = 240;
const MAX_QUOTE_RAW_CHARS = 2000;

function pathBasename(filePath: string): string {
  const normalized = filePath.replaceAll("\\", "/");
  return normalized.split("/").pop() ?? normalized;
}

function clampSingleLine(text: string, maxChars: number): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxChars) {
    return collapsed;
  }
  return `${collapsed.slice(0, maxChars - 1).trimEnd()}…`;
}

function clampMultiLine(text: string, maxLines: number, maxChars: number): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n").slice(0, maxLines);
  const joined = lines.join("\n").trim();
  if (joined.length <= maxChars) {
    return joined;
  }
  return `${joined.slice(0, maxChars - 1).trimEnd()}…`;
}

export function formatReviewCommentRef(
  item: Pick<DiffCommentItem, "filePath" | "lineNumber" | "lineEnd" | "blockLabel" | "source">,
  options?: { basename?: boolean },
): string {
  const displayPath = options?.basename ? pathBasename(item.filePath) : item.filePath;
  if (item.lineNumber > 0) {
    if (item.lineEnd && item.lineEnd > item.lineNumber) {
      return `${displayPath}:${item.lineNumber}-${item.lineEnd}`;
    }
    return `${displayPath}:${item.lineNumber}`;
  }
  if (item.blockLabel) {
    return `${displayPath} (${item.blockLabel})`;
  }
  return displayPath;
}

export function formatReviewCommentsForPrompt(items: DiffCommentItem[]): string {
  if (items.length === 0) {
    return "";
  }
  const formatted = items.map((item) => {
    const lineRef =
      item.lineNumber > 0
        ? item.lineEnd && item.lineEnd > item.lineNumber
          ? `${item.filePath}:L${item.lineNumber}-${item.lineEnd}`
          : `${item.filePath}:L${item.lineNumber}`
        : item.filePath;
    if (item.scope === "selection" && item.selectedText) {
      const selected = clampSingleLine(item.selectedText, MAX_SELECTION_SNIPPET_CHARS);
      return `- ${lineRef} (selected: \`${selected}\`): ${item.comment}`;
    }
    if (item.scope === "block") {
      const label = item.blockLabel || "Block";
      const snippet = clampMultiLine(
        item.codeLine,
        MAX_BLOCK_SNIPPET_LINES,
        MAX_BLOCK_SNIPPET_CHARS,
      );
      if (snippet.includes("\n")) {
        return `- ${lineRef} [${label}]: ${item.comment}\n\`\`\`\n${snippet}\n\`\`\``;
      }
      return `- ${lineRef} [${label}] (\`${snippet}\`): ${item.comment}`;
    }
    const inlineCode = clampSingleLine(item.codeLine, 100);
    return `- ${lineRef} (\`${inlineCode}\`): ${item.comment}`;
  });
  return `[Inline review comments]\n${formatted.join("\n")}`;
}

export function formatQuotedSnippetsForPrompt(
  legacyQuote: QuotedReplyState | null,
  snippets: QuotedReplyState[],
): string {
  const blocks: string[] = [];
  if (legacyQuote) {
    if (legacyQuote.sourceLabel) {
      const body = clampMultiLine(legacyQuote.rawText || legacyQuote.preview, 40, MAX_QUOTE_RAW_CHARS);
      const quotedLines = body
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n");
      blocks.push(`> From \`${legacyQuote.sourceLabel}\`:\n${quotedLines}`);
    } else {
      blocks.push(`> ${legacyQuote.preview}`);
    }
  }
  for (const snippet of snippets) {
    const body = clampMultiLine(snippet.rawText || snippet.preview, 40, MAX_QUOTE_RAW_CHARS);
    const quotedLines = body
      .split("\n")
      .map((line) => `> ${line}`)
      .join("\n");
    if (snippet.sourceLabel) {
      blocks.push(`> From \`${snippet.sourceLabel}\`:\n${quotedLines}`);
    } else {
      blocks.push(quotedLines);
    }
  }
  return blocks.join("\n\n");
}
