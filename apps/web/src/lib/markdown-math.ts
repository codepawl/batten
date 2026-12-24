import katex from "katex";

interface MathEntry {
  placeholder: string;
  html: string;
  display: boolean;
}

const PLACEHOLDER_PREFIX = "BATTENMATHPLACEHOLDER";
const PLACEHOLDER_SUFFIX = "END";

function isEscapedAt(source: string, index: number): boolean {
  let backslashCount = 0;
  let cursor = index - 1;
  while (cursor >= 0 && source[cursor] === "\\") {
    backslashCount += 1;
    cursor -= 1;
  }
  return backslashCount % 2 === 1;
}

function escapeHtmlAttribute(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function renderMathExpression(expression: string, displayMode: boolean): string {
  const trimmed = expression.trim();
  if (!trimmed) {
    return "";
  }
  const rendered = katex.renderToString(trimmed, {
    displayMode,
    output: "html",
    throwOnError: false,
    strict: "ignore",
    trust: false,
  });
  const escapedTex = escapeHtmlAttribute(trimmed);
  if (displayMode) {
    return `<span class="batten-math" data-tex="${escapedTex}" data-math-display="true">${rendered}</span>`;
  }
  return `<span class="batten-math" data-tex="${escapedTex}">${rendered}</span>`;
}

function maskCodeSegments(source: string): { masked: string; restoreCode: (input: string) => string } {
  const codeSegments: string[] = [];
  const stash = (segment: string): string => {
    const token = `BATTENCODEPLACEHOLDER${codeSegments.length}END`;
    codeSegments.push(segment);
    return token;
  };

  let output = "";
  let index = 0;
  const length = source.length;

  while (index < length) {
    const ch = source[index]!;
    // Fenced code blocks at start of line
    const atLineStart = index === 0 || source[index - 1] === "\n";
    if (atLineStart && (ch === "`" || ch === "~")) {
      let fenceCount = 0;
      while (index + fenceCount < length && source[index + fenceCount] === ch) {
        fenceCount += 1;
      }
      if (fenceCount >= 3) {
        const fence = ch.repeat(fenceCount);
        const lineEnd = source.indexOf("\n", index);
        let closeIndex = -1;
        let scanPos = lineEnd >= 0 ? lineEnd + 1 : length;
        while (scanPos < length) {
          const nextNewline = source.indexOf("\n", scanPos);
          const endPos = nextNewline >= 0 ? nextNewline : length;
          const line = source.slice(scanPos, endPos).trim();
          if (line.startsWith(fence) && line.replaceAll(ch, "").length === 0) {
            closeIndex = endPos;
            break;
          }
          if (nextNewline < 0) {
            break;
          }
          scanPos = nextNewline + 1;
        }
        const blockEnd = closeIndex >= 0 ? closeIndex : length;
        output += stash(source.slice(index, blockEnd));
        index = blockEnd;
        continue;
      }
    }

    // Inline code spans (supports single or multiple backticks)
    if (ch === "`" && !isEscapedAt(source, index)) {
      let tickCount = 0;
      while (index + tickCount < length && source[index + tickCount] === "`") {
        tickCount += 1;
      }
      const closer = "`".repeat(tickCount);
      let searchPos = index + tickCount;
      let foundClose = -1;
      while (searchPos < length) {
        const candidate = source.indexOf(closer, searchPos);
        if (candidate < 0) {
          break;
        }
        if (source[candidate + tickCount] !== "`") {
          foundClose = candidate;
          break;
        }
        searchPos = candidate + 1;
        while (searchPos < length && source[searchPos] === "`") {
          searchPos += 1;
        }
      }
      if (foundClose >= 0) {
        const spanEnd = foundClose + tickCount;
        output += stash(source.slice(index, spanEnd));
        index = spanEnd;
        continue;
      }
    }

    output += ch;
    index += 1;
  }

  return {
    masked: output,
    restoreCode: (input: string) =>
      input.replace(/BATTENCODEPLACEHOLDER(\d+)END/g, (_match, rawId: string) => {
        const entryIndex = Number(rawId);
        return codeSegments[entryIndex] ?? "";
      }),
  };
}

export function preprocessMarkdownMath(markdown: string): {
  markdown: string;
  restore: (html: string) => string;
} {
  if (
    !markdown ||
    (!markdown.includes("$") && !markdown.includes("\\(") && !markdown.includes("\\["))
  ) {
    return {
      markdown,
      restore: (html: string) => html,
    };
  }

  const { masked, restoreCode } = maskCodeSegments(markdown);
  const entries: MathEntry[] = [];

  const pushEntry = (expression: string, display: boolean): string => {
    const html = renderMathExpression(expression, display);
    if (!html) {
      return "";
    }
    const placeholder = `${PLACEHOLDER_PREFIX}${entries.length}${PLACEHOLDER_SUFFIX}`;
    entries.push({ placeholder, html, display });
    return placeholder;
  };

  let working = "";
  let index = 0;
  const length = masked.length;

  while (index < length) {
    const ch = masked[index]!;
    const next = masked[index + 1] ?? "";

    // Display math: \[ ... \]
    if (ch === "\\" && next === "[" && !isEscapedAt(masked, index)) {
      let closePos = masked.indexOf("\\]", index + 2);
      while (closePos >= 0 && isEscapedAt(masked, closePos)) {
        closePos = masked.indexOf("\\]", closePos + 2);
      }
      if (closePos >= 0) {
        const expression = masked.slice(index + 2, closePos);
        if (expression.trim().length > 0) {
          const placeholder = pushEntry(expression, true);
          working += placeholder;
          index = closePos + 2;
          continue;
        }
      }
    }

    // Inline math: \( ... \)
    if (ch === "\\" && next === "(" && !isEscapedAt(masked, index)) {
      let closePos = masked.indexOf("\\)", index + 2);
      while (closePos >= 0 && isEscapedAt(masked, closePos)) {
        closePos = masked.indexOf("\\)", closePos + 2);
      }
      if (closePos >= 0) {
        const expression = masked.slice(index + 2, closePos);
        if (expression.trim().length > 0 && !expression.includes("\n")) {
          const placeholder = pushEntry(expression, false);
          working += placeholder;
          index = closePos + 2;
          continue;
        }
      }
    }

    // Display math: $$ ... $$
    if (ch === "$" && next === "$" && !isEscapedAt(masked, index)) {
      let closePos = masked.indexOf("$$", index + 2);
      while (closePos >= 0 && isEscapedAt(masked, closePos)) {
        closePos = masked.indexOf("$$", closePos + 2);
      }
      if (closePos >= 0) {
        const expression = masked.slice(index + 2, closePos);
        if (expression.trim().length > 0) {
          const placeholder = pushEntry(expression, true);
          working += placeholder;
          index = closePos + 2;
          continue;
        }
      }
    }

    // Inline math: $ ... $ (strict non-currency rules)
    if (ch === "$" && next !== "$" && next !== "" && !/\s/.test(next) && !isEscapedAt(masked, index)) {
      let closePos = -1;
      for (let cursor = index + 1; cursor < length; cursor += 1) {
        const candidate = masked[cursor]!;
        if (candidate === "\n") {
          break;
        }
        if (candidate === "$" && !isEscapedAt(masked, cursor)) {
          const charBeforeClose = masked[cursor - 1] ?? "";
          const charAfterClose = masked[cursor + 1] ?? "";
          if (!/\s/.test(charBeforeClose) && !/[0-9]/.test(charAfterClose) && charAfterClose !== "$") {
            closePos = cursor;
            break;
          }
          break;
        }
      }
      if (closePos > index + 1) {
        const expression = masked.slice(index + 1, closePos);
        if (expression.trim().length > 0) {
          const placeholder = pushEntry(expression, false);
          working += placeholder;
          index = closePos + 1;
          continue;
        }
      }
    }

    working += ch;
    index += 1;
  }

  const processed = restoreCode(working);
  if (entries.length === 0) {
    return {
      markdown: processed,
      restore: (html: string) => html,
    };
  }

  const restore = (html: string): string => {
    let result = html;
    for (const entry of entries) {
      if (entry.display) {
        const wrappedParagraph = `<p>${entry.placeholder}</p>`;
        if (result.includes(wrappedParagraph)) {
          result = result.replaceAll(
            wrappedParagraph,
            `<div class="batten-math-display">${entry.html}</div>`,
          );
        }
        result = result.replaceAll(
          entry.placeholder,
          `<div class="batten-math-display">${entry.html}</div>`,
        );
      } else {
        result = result.replaceAll(entry.placeholder, entry.html);
      }
    }
    return result;
  };

  return { markdown: processed, restore };
}
