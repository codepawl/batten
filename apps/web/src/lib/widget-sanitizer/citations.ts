function stripUnambiguousCitations(text: string): string {
  return text
    .replace(/【[^】]*】/g, "")
    .replace(/<cite\b[^>]*>[\s\S]*?<\/cite>/gi, "")
    .replace(/<sup\b[^>]*>\s*\[?\d+(?:\s*,\s*\d+)*\]?\s*<\/sup>/gi, "")
    .replace(/\[\^\d+(?:\s*,\s*\d+)*\]/g, "")
    .replace(/\[citation needed\]/gi, "")
    .replace(/\boaicite:(?:\{[^}]*\}|\d+)/gi, "");
}

function stripCommentCitations(commentText: string): string {
  const withoutUnambiguous = stripUnambiguousCitations(commentText);
  return withoutUnambiguous
    .replace(/[ \t]*\[\d+(?:\s*,\s*\d+)*\]/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+(\*\/|\r?\n|$)/g, "$1");
}

interface ScriptToken {
  kind: "code" | "comment" | "string" | "regex";
  text: string;
}

const REGEX_PREFIX_KEYWORDS = new Set([
  "return",
  "throw",
  "case",
  "default",
  "delete",
  "void",
  "typeof",
  "in",
  "instanceof",
  "new",
  "else",
  "do",
  "await",
  "yield",
]);

function scanRegexLiteralEnd(source: string, slashIndex: number): number | null {
  let cursor = slashIndex + 1;
  let inCharacterClass = false;
  while (cursor < source.length) {
    const currentCharacter = source[cursor] ?? "";
    if (currentCharacter === "\n" || currentCharacter === "\r") {
      return null;
    }
    if (currentCharacter === "\\") {
      if (cursor + 1 >= source.length) {
        return null;
      }
      cursor += 2;
      continue;
    }
    if (currentCharacter === "[") {
      inCharacterClass = true;
      cursor += 1;
      continue;
    }
    if (currentCharacter === "]" && inCharacterClass) {
      inCharacterClass = false;
      cursor += 1;
      continue;
    }
    if (currentCharacter === "/" && !inCharacterClass) {
      cursor += 1;
      while (cursor < source.length && /[a-zA-Z]/.test(source[cursor] ?? "")) {
        cursor += 1;
      }
      return cursor;
    }
    cursor += 1;
  }
  return null;
}

export function scanStringLiteralEnd(source: string, startIndex: number, quoteCharacter: string): number {
  let cursor = startIndex + 1;
  while (cursor < source.length) {
    const innerCharacter = source[cursor] ?? "";
    if (innerCharacter === "\\") {
      cursor += 2;
      continue;
    }
    if (innerCharacter === quoteCharacter) {
      return cursor + 1;
    }
    cursor += 1;
  }
  return source.length;
}

function tokenizeScriptSource(scriptText: string): ScriptToken[] {
  const tokens: ScriptToken[] = [];
  let codeBuffer = "";
  let expectRegex = true;
  let index = 0;

  const flushCodeBuffer = () => {
    if (codeBuffer.length > 0) {
      tokens.push({ kind: "code", text: codeBuffer });
      codeBuffer = "";
    }
  };

  while (index < scriptText.length) {
    const currentCharacter = scriptText[index] ?? "";
    const nextCharacter = scriptText[index + 1] ?? "";

    // Line comment: // ...
    if (currentCharacter === "/" && nextCharacter === "/") {
      flushCodeBuffer();
      const lineEnd = scriptText.indexOf("\n", index);
      const sliceEnd = lineEnd === -1 ? scriptText.length : lineEnd;
      tokens.push({ kind: "comment", text: scriptText.slice(index, sliceEnd) });
      index = sliceEnd;
      continue;
    }

    // Block comment: /* ... */
    if (currentCharacter === "/" && nextCharacter === "*") {
      flushCodeBuffer();
      const blockEnd = scriptText.indexOf("*/", index + 2);
      const sliceEnd = blockEnd === -1 ? scriptText.length : blockEnd + 2;
      tokens.push({ kind: "comment", text: scriptText.slice(index, sliceEnd) });
      index = sliceEnd;
      continue;
    }

    // String or template literal: preserve literal content completely untouched
    if (currentCharacter === "'" || currentCharacter === '"' || currentCharacter === "`") {
      flushCodeBuffer();
      const sliceEnd = scanStringLiteralEnd(scriptText, index, currentCharacter);
      tokens.push({ kind: "string", text: scriptText.slice(index, sliceEnd) });
      expectRegex = false;
      index = sliceEnd;
      continue;
    }

    // Regex literal: /pattern/flags
    if (currentCharacter === "/" && expectRegex) {
      const regexEnd = scanRegexLiteralEnd(scriptText, index);
      if (regexEnd !== null) {
        flushCodeBuffer();
        tokens.push({ kind: "regex", text: scriptText.slice(index, regexEnd) });
        expectRegex = false;
        index = regexEnd;
        continue;
      }
    }

    // Update expectRegex based on code tokens
    if (/[a-zA-Z_$]/.test(currentCharacter)) {
      let wordEnd = index + 1;
      while (wordEnd < scriptText.length && /[a-zA-Z0-9_$]/.test(scriptText[wordEnd] ?? "")) {
        wordEnd += 1;
      }
      const word = scriptText.slice(index, wordEnd);
      codeBuffer += word;
      expectRegex = REGEX_PREFIX_KEYWORDS.has(word);
      index = wordEnd;
      continue;
    }

    if (/[0-9]/.test(currentCharacter)) {
      let numberEnd = index + 1;
      while (numberEnd < scriptText.length && /[0-9a-zA-Z_.]/.test(scriptText[numberEnd] ?? "")) {
        numberEnd += 1;
      }
      codeBuffer += scriptText.slice(index, numberEnd);
      expectRegex = false;
      index = numberEnd;
      continue;
    }

    if ((currentCharacter === "+" && nextCharacter === "+") || (currentCharacter === "-" && nextCharacter === "-")) {
      codeBuffer += currentCharacter + nextCharacter;
      expectRegex = false;
      index += 2;
      continue;
    }

    if (currentCharacter === ")" || currentCharacter === "]" || currentCharacter === "}") {
      codeBuffer += currentCharacter;
      expectRegex = false;
      index += 1;
      continue;
    }

    if (!/\s/.test(currentCharacter)) {
      expectRegex = true;
    }

    codeBuffer += currentCharacter;
    index += 1;
  }

  flushCodeBuffer();
  return tokens;
}

function findNextCodeCharacter(
  tokens: readonly ScriptToken[],
  currentTokenIndex: number,
  offsetInToken: number,
): string | null {
  const currentRemainder = (tokens[currentTokenIndex]?.text ?? "").slice(offsetInToken);
  for (let charIndex = 0; charIndex < currentRemainder.length; charIndex += 1) {
    const candidate = currentRemainder[charIndex] ?? "";
    if (!/\s/.test(candidate)) {
      return candidate;
    }
  }
  for (let tokenIndex = currentTokenIndex + 1; tokenIndex < tokens.length; tokenIndex += 1) {
    const token = tokens[tokenIndex]!;
    if (token.kind === "comment") {
      continue;
    }
    for (let charIndex = 0; charIndex < token.text.length; charIndex += 1) {
      const candidate = token.text[charIndex] ?? "";
      if (!/\s/.test(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

const CONTINUATION_PUNCTUATION = new Set([".", "[", "(", "=", ","]);

function stripTrailingCitationsFromCodeToken(
  tokens: readonly ScriptToken[],
  tokenIndex: number,
): string {
  const cleanedCode = stripUnambiguousCitations(tokens[tokenIndex]?.text ?? "");
  const citationPattern = /;[ \t]*(\[\d+(?:[ \t]*,[ \t]*\d+)*\])/g;
  let output = "";
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = citationPattern.exec(cleanedCode)) !== null) {
    const matchStart = match.index;
    const matchEnd = matchStart + match[0].length;
    const afterCitation = cleanedCode.slice(matchEnd);

    // Check remaining text in the cleaned token (as well as subsequent tokens)
    let isLineOrCommentEnd = false;
    let sawNonSpace = false;
    for (let charIndex = 0; charIndex < afterCitation.length; charIndex += 1) {
      const candidate = afterCitation[charIndex] ?? "";
      if (candidate === "\n" || candidate === "\r") {
        isLineOrCommentEnd = true;
        sawNonSpace = true;
        break;
      }
      if (candidate !== " " && candidate !== "\t") {
        sawNonSpace = true;
        break;
      }
    }
    if (!sawNonSpace) {
      const nextToken = tokens[tokenIndex + 1];
      isLineOrCommentEnd = !nextToken || nextToken.kind === "comment";
    }

    if (!isLineOrCommentEnd) {
      continue;
    }

    // Check what the next non-whitespace token across lines/comments begins with.
    // Reconstruct a temporary tokens view for the current cleaned token tail.
    let nextCodeCharacter: string | null = null;
    for (let charIndex = 0; charIndex < afterCitation.length; charIndex += 1) {
      const candidate = afterCitation[charIndex] ?? "";
      if (!/\s/.test(candidate)) {
        nextCodeCharacter = candidate;
        break;
      }
    }
    if (nextCodeCharacter === null) {
      nextCodeCharacter = findNextCodeCharacter(tokens, tokenIndex, tokens[tokenIndex]!.text.length);
    }

    if (nextCodeCharacter !== null && CONTINUATION_PUNCTUATION.has(nextCodeCharacter)) {
      continue;
    }

    // Safe to strip `[n]` and keep `;`
    output += cleanedCode.slice(lastIndex, matchStart) + ";";
    lastIndex = matchEnd;
  }

  output += cleanedCode.slice(lastIndex);
  return output;
}

export function stripScriptCitations(scriptText: string): string {
  if (!scriptText) {
    return "";
  }
  const tokens = tokenizeScriptSource(scriptText);
  const rebuilt: string[] = [];

  for (let tokenIndex = 0; tokenIndex < tokens.length; tokenIndex += 1) {
    const token = tokens[tokenIndex]!;
    if (token.kind === "string" || token.kind === "regex") {
      rebuilt.push(token.text);
      continue;
    }
    if (token.kind === "comment") {
      rebuilt.push(stripCommentCitations(token.text));
      continue;
    }
    rebuilt.push(stripTrailingCitationsFromCodeToken(tokens, tokenIndex));
  }

  return rebuilt.join("");
}
