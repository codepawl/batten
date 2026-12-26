export const WIDGET_CANONICAL_ICONS = [
  "check",
  "check-circle",
  "alert-triangle",
  "close",
  "settings",
  "chevron-down",
  "chevron-right",
  "chevron-left",
  "folder",
  "folder-open",
  "terminal",
  "plus",
  "copy",
  "edit",
  "retry",
  "fork",
  "undo",
  "file",
  "diff",
  "activity",
  "search",
  "external",
  "layers",
  "plug",
  "shield-check",
  "shield-alert",
  "lock",
  "sliders",
  "sun",
  "moon",
  "monitor",
  "bell",
  "keyboard",
  "link",
  "help-circle",
  "database",
  "sparkle",
  "bolt",
  "eye",
  "pin",
  "trash",
  "code",
  "checklist",
  "gauge",
  "git-branch",
  "globe",
  "grid",
  "image",
  "play",
  "server",
] as const;

export type WidgetIconKey = (typeof WIDGET_CANONICAL_ICONS)[number];

const CANONICAL_ICON_SET: ReadonlySet<string> = new Set(WIDGET_CANONICAL_ICONS);

const ICON_SYNONYMS: Readonly<Record<string, WidgetIconKey>> = {
  warning: "alert-triangle",
  warn: "alert-triangle",
  alert: "alert-triangle",
  error: "alert-triangle",
  danger: "alert-triangle",
  x: "close",
  times: "close",
  cancel: "close",
  remove: "close",
  dismiss: "close",
  gear: "settings",
  cog: "settings",
  config: "settings",
  preferences: "settings",
  chart: "activity",
  "bar-chart": "activity",
  "line-chart": "activity",
  metrics: "activity",
  analytics: "activity",
  stats: "activity",
  pulse: "activity",
  table: "grid",
  matrix: "grid",
  cells: "grid",
  spreadsheet: "grid",
  todo: "checklist",
  tasks: "checklist",
  list: "checklist",
  "list-checks": "checklist",
  sparkles: "sparkle",
  ai: "sparkle",
  magic: "sparkle",
  stars: "sparkle",
  zap: "bolt",
  lightning: "bolt",
  flash: "bolt",
  success: "check-circle",
  done: "check-circle",
  ok: "check-circle",
  passed: "check-circle",
  tick: "check",
  checkmark: "check",
  question: "help-circle",
  info: "help-circle",
  help: "help-circle",
  "info-circle": "help-circle",
  refresh: "retry",
  reload: "retry",
  rerun: "retry",
  branch: "git-branch",
  git: "git-branch",
  web: "globe",
  world: "globe",
  network: "globe",
  internet: "globe",
  speed: "gauge",
  meter: "gauge",
  kpi: "gauge",
  dashboard: "gauge",
  view: "eye",
  preview: "eye",
  watch: "eye",
  delete: "trash",
  bin: "trash",
  db: "database",
  storage: "database",
  security: "shield-check",
  shield: "shield-check",
  verified: "shield-check",
  filter: "sliders",
  filters: "sliders",
  tune: "sliders",
  options: "sliders",
  open: "external",
  "external-link": "external",
  "new-tab": "external",
  doc: "file",
  document: "file",
  page: "file",
  photo: "image",
  picture: "image",
  run: "play",
  start: "play",
  host: "server",
  backend: "server",
  stack: "layers",
  tabs: "layers",
  directory: "folder",
  dir: "folder",
  shell: "terminal",
  console: "terminal",
  cli: "terminal",
  add: "plus",
  create: "plus",
  duplicate: "copy",
  pencil: "edit",
  modify: "edit",
  compare: "diff",
  patch: "diff",
  find: "search",
  lookup: "search",
  notification: "bell",
  notifications: "bell",
  url: "link",
  anchor: "link",
  bookmark: "pin",
  light: "sun",
  dark: "moon",
  screen: "monitor",
  display: "monitor",
  shortcut: "keyboard",
  keys: "keyboard",
  snippet: "code",
  script: "code",
  integration: "plug",
  mcp: "plug",
  private: "lock",
  key: "lock",
};

export function mapWidgetIconName(rawName?: string | null): WidgetIconKey {
  if (!rawName || typeof rawName !== "string") {
    return "file";
  }
  const normalized = rawName
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .replace(/-icon$/, "");

  if (!normalized || normalized === "icon") {
    return "file";
  }
  if (CANONICAL_ICON_SET.has(normalized)) {
    return normalized as WidgetIconKey;
  }
  const synonym = ICON_SYNONYMS[normalized];
  if (synonym) {
    return synonym;
  }
  return "file";
}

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

function scanStringLiteralEnd(source: string, startIndex: number, quoteCharacter: string): number {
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

export interface WidgetCspMeta {
  connectDomains?: string[];
  resourceDomains?: string[];
}

function sanitizeConnectOrigin(rawEntry: string): string | null {
  const trimmed = rawEntry.trim();
  if (!trimmed || trimmed.includes("*")) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password) {
    return null;
  }
  if (parsed.protocol === "https:") {
    return parsed.origin;
  }
  if (parsed.protocol === "http:") {
    const hostname = parsed.hostname.toLowerCase();
    if (hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]" || hostname === "::1") {
      return parsed.origin;
    }
    return null;
  }
  return null;
}

export function buildWidgetCsp(
  allowedConnectOrigins?: readonly string[],
  cspMeta?: WidgetCspMeta,
): string {
  const sanitizedAllowed: string[] = [];
  const seenAllowed = new Set<string>();
  for (const entry of allowedConnectOrigins ?? []) {
    if (typeof entry !== "string") {
      continue;
    }
    const origin = sanitizeConnectOrigin(entry);
    if (origin && !seenAllowed.has(origin)) {
      seenAllowed.add(origin);
      sanitizedAllowed.push(origin);
    }
  }

  let effectiveOrigins = sanitizedAllowed;
  if (cspMeta && Array.isArray(cspMeta.connectDomains)) {
    const metaOrigins = new Set<string>();
    for (const domainEntry of cspMeta.connectDomains) {
      if (typeof domainEntry !== "string") {
        continue;
      }
      const origin = sanitizeConnectOrigin(domainEntry);
      if (origin) {
        metaOrigins.add(origin);
      }
    }
    effectiveOrigins = sanitizedAllowed.filter((origin) => metaOrigins.has(origin));
  }

  const connectSrc = effectiveOrigins.length > 0 ? effectiveOrigins.join(" ") : "'none'";
  return [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    "img-src data: blob:",
    "font-src data:",
    `connect-src ${connectSrc}`,
    "form-action 'none'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ].join("; ") + ";";
}

function stripCssComments(cssText: string): string {
  let result = "";
  let index = 0;
  while (index < cssText.length) {
    const currentCharacter = cssText[index] ?? "";
    const nextCharacter = cssText[index + 1] ?? "";
    if (currentCharacter === "'" || currentCharacter === '"') {
      const quoteEnd = scanStringLiteralEnd(cssText, index, currentCharacter);
      result += cssText.slice(index, quoteEnd);
      index = quoteEnd;
      continue;
    }
    if (currentCharacter === "/" && nextCharacter === "*") {
      const commentEnd = cssText.indexOf("*/", index + 2);
      index = commentEnd === -1 ? cssText.length : commentEnd + 2;
      continue;
    }
    result += currentCharacter;
    index += 1;
  }
  return result;
}

function decodeHtmlEntities(rawText: string): string {
  const namedEntities: Record<string, string> = {
    colon: ":",
    tab: "\t",
    newline: "\n",
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
  };

  return rawText
    .replace(/&#x([0-9a-fA-F]+);?/g, (_full, hexDigits: string) => {
      const codePoint = Number.parseInt(hexDigits, 16);
      return Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : "";
    })
    .replace(/&#([0-9]+);?/g, (_full, decimalDigits: string) => {
      const codePoint = Number.parseInt(decimalDigits, 10);
      return Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : "";
    })
    .replace(/&([a-zA-Z]+);/g, (full, entityName: string) => {
      const mapped = namedEntities[entityName.toLowerCase()];
      return mapped !== undefined ? mapped : full;
    });
}

function isDangerousScheme(rawUrl: string): boolean {
  const decoded = decodeHtmlEntities(rawUrl);
  const compact = decoded.replace(/[\s\u0000-\u001f]+/g, "").toLowerCase();
  return compact.startsWith("javascript:");
}

function rewriteWidgetCss(cssText: string): { css: string; fixedPositionCount: number } {
  let fixedPositionCount = 0;
  const withoutComments = stripCssComments(cssText);
  let rewritten = withoutComments.replace(/position\s*:\s*fixed\b/gi, () => {
    fixedPositionCount += 1;
    return "position: relative";
  });
  rewritten = rewritten
    .replace(/(min-height\s*:\s*)100(?:d|s|l)?vh\b/gi, "$1auto")
    .replace(/(height\s*:\s*)100(?:d|s|l)?vh\b/gi, "$1auto")
    .replace(/100(?:d|s|l)?vh\b/gi, "100%")
    .replace(/(?<![\w.])((?:\d+(?:\.\d+)?|\.\d+))(?:d|s|l)?vh\b/gi, (_full, rawNumber: string) => {
      const numericValue = Number.parseFloat(rawNumber);
      if (!Number.isFinite(numericValue)) {
        return "0px";
      }
      return `${Math.round(numericValue * 4.5)}px`;
    })
    .replace(/url\(\s*(['"]?)([^)]*)\1\s*\)/gi, (full, quote: string, urlContent: string) => {
      if (isDangerousScheme(urlContent)) {
        return `url(${quote}#blocked${quote})`;
      }
      return full;
    });

  return { css: rewritten, fixedPositionCount };
}

const URL_ATTRIBUTE_NAMES = new Set([
  "href",
  "src",
  "action",
  "xlink:href",
  "formaction",
  "poster",
  "data",
]);

function readTagAttribute(attributesText: string, attributeName: string): string | null {
  const escapedName = attributeName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(
    `(?:^|\\s)${escapedName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,
    "i",
  );
  const match = pattern.exec(attributesText);
  if (!match) {
    return null;
  }
  return (match[1] ?? match[2] ?? match[3] ?? "").trim();
}

function hasTagAttribute(attributesText: string, attributeName: string): boolean {
  const escapedName = attributeName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`(?:^|\\s)${escapedName}(?:\\s*=|\\s|$)`, "i");
  return pattern.test(attributesText);
}

function sanitizeTagAttributes(
  tagName: string,
  rawAttributesText: string,
): {
  attributesText: string;
  fixedPositionCount: number;
} {
  let fixedPositionCount = 0;
  let result = "";
  let index = 0;

  while (index < rawAttributesText.length) {
    const currentCharacter = rawAttributesText[index] ?? "";
    if (/\s/.test(currentCharacter)) {
      result += currentCharacter;
      index += 1;
      continue;
    }

    let nameEnd = index;
    while (
      nameEnd < rawAttributesText.length &&
      !/[\s=/>]/.test(rawAttributesText[nameEnd] ?? "")
    ) {
      nameEnd += 1;
    }
    const attrName = rawAttributesText.slice(index, nameEnd);
    const loweredAttrName = attrName.toLowerCase();
    index = nameEnd;

    let whitespaceAfterName = "";
    while (index < rawAttributesText.length && /\s/.test(rawAttributesText[index] ?? "")) {
      whitespaceAfterName += rawAttributesText[index] ?? "";
      index += 1;
    }

    if (rawAttributesText[index] !== "=") {
      result += attrName + whitespaceAfterName;
      continue;
    }

    // Consume '=' and whitespace before value
    let separator = whitespaceAfterName + "=";
    index += 1;
    while (index < rawAttributesText.length && /\s/.test(rawAttributesText[index] ?? "")) {
      separator += rawAttributesText[index] ?? "";
      index += 1;
    }

    const valueStartChar = rawAttributesText[index] ?? "";
    let quote = "";
    let attrValue = "";
    if (valueStartChar === '"' || valueStartChar === "'") {
      quote = valueStartChar;
      const closeIndex = rawAttributesText.indexOf(quote, index + 1);
      if (closeIndex === -1) {
        attrValue = rawAttributesText.slice(index + 1);
        index = rawAttributesText.length;
      } else {
        attrValue = rawAttributesText.slice(index + 1, closeIndex);
        index = closeIndex + 1;
      }
    } else {
      const valueEndMatch = /^[^\s>]+/.exec(rawAttributesText.slice(index));
      attrValue = valueEndMatch ? valueEndMatch[0] : "";
      index += attrValue.length;
    }

    // Sanitize attribute value by attribute kind
    if (loweredAttrName === "style") {
      const rewritten = rewriteWidgetCss(attrValue);
      fixedPositionCount += rewritten.fixedPositionCount;
      const outputQuote = quote || '"';
      result += `${attrName}${separator}${outputQuote}${rewritten.css}${outputQuote}`;
      continue;
    }

    if (URL_ATTRIBUTE_NAMES.has(loweredAttrName) && isDangerousScheme(attrValue)) {
      const outputQuote = quote || '"';
      result += `${attrName}${separator}${outputQuote}#${outputQuote}`;
      continue;
    }

    if (loweredAttrName.startsWith("on")) {
      const cleanedHandler = stripScriptCitations(attrValue);
      const outputQuote = quote || '"';
      result += `${attrName}${separator}${outputQuote}${cleanedHandler}${outputQuote}`;
      continue;
    }

    if (
      loweredAttrName === "data-icon" ||
      (tagName === "batten-icon" && loweredAttrName === "name")
    ) {
      const mapped = mapWidgetIconName(attrValue);
      const outputQuote = quote || '"';
      result += `${attrName}${separator}${outputQuote}${mapped}${outputQuote}`;
      continue;
    }

    result += `${attrName}${separator}${quote}${attrValue}${quote}`;
  }

  return { attributesText: result, fixedPositionCount };
}

function isPrimaryCtaTag(
  tagName: string,
  attributesText: string,
  insideTabContainer: boolean,
): boolean {
  if (insideTabContainer) {
    return false;
  }
  const roleAttr = readTagAttribute(attributesText, "role")?.toLowerCase();
  if (roleAttr === "tab") {
    return false;
  }
  const widgetCtaAttr = readTagAttribute(attributesText, "data-widget-cta")?.toLowerCase();
  if (widgetCtaAttr === "secondary") {
    return false;
  }
  if (widgetCtaAttr === "primary") {
    return true;
  }
  const loweredTag = tagName.toLowerCase();
  if (loweredTag === "button") {
    return true;
  }
  if (loweredTag === "a") {
    return roleAttr === "button";
  }
  if (loweredTag === "input") {
    const typeAttr = readTagAttribute(attributesText, "type")?.toLowerCase();
    return typeAttr === "submit" || typeAttr === "button";
  }
  return false;
}

function findHtmlTagEnd(source: string, openAngleIndex: number): number {
  let cursor = openAngleIndex + 1;
  let activeQuote: string | null = null;
  while (cursor < source.length) {
    const currentCharacter = source[cursor] ?? "";
    if (activeQuote !== null) {
      if (currentCharacter === activeQuote) {
        activeQuote = null;
      }
      cursor += 1;
      continue;
    }
    if (currentCharacter === '"' || currentCharacter === "'") {
      activeQuote = currentCharacter;
      cursor += 1;
      continue;
    }
    if (currentCharacter === ">") {
      return cursor;
    }
    cursor += 1;
  }
  return source.length - 1;
}

const VOID_HTML_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

const BLOCKED_CONTAINER_TAGS = new Set(["iframe", "object"]);

export interface SanitizeWidgetHtmlOptions {
  allowedConnectOrigins?: readonly string[];
  cspMeta?: WidgetCspMeta;
}

export interface SanitizedWidgetResult {
  html: string;
  csp: string;
  hasTabsOrFilters: boolean;
  primaryCtaCount: number;
  cappedCtaCount: number;
  fixedPositionCount: number;
  blockedTagCount: number;
}

export function sanitizeWidgetHtmlAndCss(
  rawHtml: string,
  options: SanitizeWidgetHtmlOptions = {},
): SanitizedWidgetResult {
  const csp = buildWidgetCsp(options.allowedConnectOrigins, options.cspMeta);
  if (!rawHtml) {
    return {
      html: "",
      csp,
      hasTabsOrFilters: false,
      primaryCtaCount: 0,
      cappedCtaCount: 0,
      fixedPositionCount: 0,
      blockedTagCount: 0,
    };
  }

  let fixedPositionCount = 0;
  let blockedTagCount = 0;
  let hasTabsOrFilters = false;
  let primaryCtaCount = 0;
  let cappedCtaCount = 0;

  const tagStack: Array<{ tagName: string; isTabContainer: boolean }> = [];
  const rebuilt: string[] = [];
  let index = 0;

  while (index < rawHtml.length) {
    const nextAngle = rawHtml.indexOf("<", index);
    if (nextAngle === -1) {
      rebuilt.push(rawHtml.slice(index));
      break;
    }
    if (nextAngle > index) {
      rebuilt.push(rawHtml.slice(index, nextAngle));
      index = nextAngle;
    }

    // HTML comment: <!-- ... -->
    if (rawHtml.startsWith("<!--", index)) {
      const commentEnd = rawHtml.indexOf("-->", index + 4);
      const sliceEnd = commentEnd === -1 ? rawHtml.length : commentEnd + 3;
      rebuilt.push(rawHtml.slice(index, sliceEnd));
      index = sliceEnd;
      continue;
    }

    // Closing tag: </tagName>
    const closingMatch = /^<\/([a-zA-Z][a-zA-Z0-9-]*)\s*>/.exec(rawHtml.slice(index));
    if (closingMatch) {
      const closingTagName = (closingMatch[1] ?? "").toLowerCase();
      if (closingTagName === "embed" || closingTagName === "base" || closingTagName === "meta") {
        index += closingMatch[0].length;
        continue;
      }
      for (let stackIndex = tagStack.length - 1; stackIndex >= 0; stackIndex -= 1) {
        if (tagStack[stackIndex]!.tagName === closingTagName) {
          tagStack.length = stackIndex;
          break;
        }
      }
      rebuilt.push(closingMatch[0]);
      index += closingMatch[0].length;
      continue;
    }

    // Opening tag: <tagName ...>
    const openMatch = /^<([a-zA-Z][a-zA-Z0-9-]*)(?=[\s/>]|$)/.exec(rawHtml.slice(index));
    if (!openMatch) {
      rebuilt.push("<");
      index += 1;
      continue;
    }

    const rawTagName = openMatch[1] ?? "";
    const tagName = rawTagName.toLowerCase();
    const tagEnd = findHtmlTagEnd(rawHtml, index);
    const fullOpenTag = rawHtml.slice(index, tagEnd + 1);
    const innerTagBody = rawHtml.slice(index + 1 + rawTagName.length, tagEnd);
    const isSelfClosing = /\/\s*$/.test(innerTagBody);
    const rawAttributes = isSelfClosing
      ? innerTagBody.replace(/\/\s*$/, "")
      : innerTagBody;

    // Strip blocked CSP meta, base, embed, iframe, object tags
    if (tagName === "meta") {
      const httpEquiv = readTagAttribute(rawAttributes, "http-equiv")?.toLowerCase();
      if (httpEquiv === "content-security-policy") {
        blockedTagCount += 1;
        index = tagEnd + 1;
        continue;
      }
    }

    if (tagName === "base" || tagName === "embed") {
      blockedTagCount += 1;
      index = tagEnd + 1;
      continue;
    }

    if (BLOCKED_CONTAINER_TAGS.has(tagName)) {
      blockedTagCount += 1;
      index = tagEnd + 1;
      if (!isSelfClosing) {
        const closePattern = new RegExp(`<\\/${tagName}\\s*>`, "i");
        const closeMatch = closePattern.exec(rawHtml.slice(index));
        if (closeMatch) {
          index += closeMatch.index + closeMatch[0].length;
        }
      }
      continue;
    }

    // Script block: preserve body via stripScriptCitations
    if (tagName === "script") {
      const sanitizedAttrs = sanitizeTagAttributes(tagName, rawAttributes);
      fixedPositionCount += sanitizedAttrs.fixedPositionCount;
      const selfCloseSuffix = isSelfClosing ? "/" : "";
      index = tagEnd + 1;
      if (isSelfClosing) {
        rebuilt.push(`<${rawTagName}${sanitizedAttrs.attributesText}${selfCloseSuffix}>`);
        continue;
      }
      const closeScriptMatch = /<\/script\s*>/i.exec(rawHtml.slice(index));
      const scriptBodyEnd = closeScriptMatch ? index + closeScriptMatch.index : rawHtml.length;
      const scriptBody = stripScriptCitations(rawHtml.slice(index, scriptBodyEnd));
      const closeTagText = closeScriptMatch ? closeScriptMatch[0] : "</script>";
      rebuilt.push(
        `<${rawTagName}${sanitizedAttrs.attributesText}>${scriptBody}${closeTagText}`,
      );
      index = closeScriptMatch ? scriptBodyEnd + closeTagText.length : rawHtml.length;
      continue;
    }

    // Style block: rewrite CSS via rewriteWidgetCss
    if (tagName === "style") {
      const sanitizedAttrs = sanitizeTagAttributes(tagName, rawAttributes);
      fixedPositionCount += sanitizedAttrs.fixedPositionCount;
      const selfCloseSuffix = isSelfClosing ? "/" : "";
      index = tagEnd + 1;
      if (isSelfClosing) {
        rebuilt.push(`<${rawTagName}${sanitizedAttrs.attributesText}${selfCloseSuffix}>`);
        continue;
      }
      const closeStyleMatch = /<\/style\s*>/i.exec(rawHtml.slice(index));
      const styleBodyEnd = closeStyleMatch ? index + closeStyleMatch.index : rawHtml.length;
      const rewrittenStyle = rewriteWidgetCss(rawHtml.slice(index, styleBodyEnd));
      fixedPositionCount += rewrittenStyle.fixedPositionCount;
      const closeTagText = closeStyleMatch ? closeStyleMatch[0] : "</style>";
      rebuilt.push(
        `<${rawTagName}${sanitizedAttrs.attributesText}>${rewrittenStyle.css}${closeTagText}`,
      );
      index = closeStyleMatch ? styleBodyEnd + closeTagText.length : rawHtml.length;
      continue;
    }

    // Normal HTML element
    const sanitizedAttrs = sanitizeTagAttributes(tagName, rawAttributes);
    fixedPositionCount += sanitizedAttrs.fixedPositionCount;
    let attributesText = sanitizedAttrs.attributesText;

    const roleAttr = readTagAttribute(attributesText, "role")?.toLowerCase();
    const isTabContainer =
      roleAttr === "tablist" || hasTagAttribute(attributesText, "data-widget-tabs");
    if (
      isTabContainer ||
      hasTagAttribute(attributesText, "data-widget-filters") ||
      tagName === "select" ||
      (tagName === "input" && readTagAttribute(attributesText, "type")?.toLowerCase() === "search")
    ) {
      hasTabsOrFilters = true;
    }

    const insideTabContainer =
      isTabContainer || tagStack.some((entry) => entry.isTabContainer);

    if (isPrimaryCtaTag(tagName, attributesText, insideTabContainer)) {
      primaryCtaCount += 1;
      if (primaryCtaCount > 2 && !hasTagAttribute(attributesText, "data-widget-cta-capped")) {
        cappedCtaCount += 1;
        attributesText += ' data-widget-cta-capped="true"';
      }
    }

    if (!isSelfClosing && !VOID_HTML_TAGS.has(tagName)) {
      tagStack.push({ tagName, isTabContainer });
    }

    const selfCloseSuffix = isSelfClosing ? "/" : "";
    rebuilt.push(`<${rawTagName}${attributesText}${selfCloseSuffix}>`);
    index = tagEnd + 1;
    void fullOpenTag;
  }

  return {
    html: rebuilt.join(""),
    csp,
    hasTabsOrFilters,
    primaryCtaCount,
    cappedCtaCount,
    fixedPositionCount,
    blockedTagCount,
  };
}

export interface ResolvedThemePalette {
  mode: "light" | "dark";
  bg: string;
  surface: string;
  surface2: string;
  fg: string;
  muted: string;
  subtle: string;
  line: string;
  action: string;
  actionFg: string;
  ok: string;
  warn: string;
  bad: string;
  info: string;
  chart1: string;
  chart2: string;
  chart3: string;
  chart4: string;
  chart5: string;
}

const LIGHT_FALLBACK_PALETTE: ResolvedThemePalette = {
  mode: "light",
  bg: "#ffffff",
  surface: "#ffffff",
  surface2: "#d4d4d8",
  fg: "#0d0d0d",
  muted: "#6e6e77",
  subtle: "#6e6e77",
  line: "#d4d4d8",
  action: "#181818",
  actionFg: "#ffffff",
  ok: "#2e7d4f",
  warn: "#b26a00",
  bad: "#c0392b",
  info: "#1d63b8",
  chart1: "#fc9132",
  chart2: "#1d63b8",
  chart3: "#2e7d4f",
  chart4: "#b26a00",
  chart5: "#c0392b",
};

const DARK_FALLBACK_PALETTE: ResolvedThemePalette = {
  mode: "dark",
  bg: "#111114",
  surface: "#18181c",
  surface2: "#222226",
  fg: "#ffffff",
  muted: "#8a8a96",
  subtle: "#8a8a96",
  line: "#222226",
  action: "#ffffff",
  actionFg: "#0d0d0d",
  ok: "#5fc48a",
  warn: "#f0b34a",
  bad: "#ee7a6c",
  info: "#6cb2ff",
  chart1: "#fc9132",
  chart2: "#6cb2ff",
  chart3: "#5fc48a",
  chart4: "#f0b34a",
  chart5: "#ee7a6c",
};

function resolveThemeMode(doc?: Document): "light" | "dark" {
  const datasetTheme = doc?.documentElement?.dataset?.theme;
  if (datasetTheme === "dark" || datasetTheme === "light") {
    return datasetTheme;
  }
  const attrTheme = doc?.documentElement?.getAttribute?.("data-theme");
  if (attrTheme === "dark" || attrTheme === "light") {
    return attrTheme;
  }
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    if (window.matchMedia("(prefers-color-scheme: dark)").matches) {
      return "dark";
    }
  }
  return "light";
}

function createCanvasColorProbe(doc?: Document): ((rawColor: string) => string) | null {
  const targetDocument = doc ?? (typeof document !== "undefined" ? document : undefined);
  if (!targetDocument || typeof targetDocument.createElement !== "function") {
    return null;
  }
  try {
    const canvasElement = targetDocument.createElement("canvas");
    if (!canvasElement || typeof canvasElement.getContext !== "function") {
      return null;
    }
    canvasElement.width = 1;
    canvasElement.height = 1;
    const context = canvasElement.getContext("2d");
    if (!context) {
      return null;
    }
    return (rawColor: string) => {
      const trimmed = rawColor.trim();
      if (!trimmed) {
        return trimmed;
      }
      context.fillStyle = "#000000";
      context.fillStyle = trimmed;
      return String(context.fillStyle);
    };
  } catch {
    return null;
  }
}

function readComputedColor(
  computedStyle: CSSStyleDeclaration | null,
  propertyName: string,
  fallbackValue: string,
  probeColor: ((rawColor: string) => string) | null,
): string {
  const rawValue = computedStyle?.getPropertyValue(propertyName)?.trim() ?? "";
  const candidate = rawValue || fallbackValue;
  if (!probeColor) {
    return candidate;
  }
  return probeColor(candidate);
}

export function resolveHostThemeColors(doc?: Document): ResolvedThemePalette {
  const targetDocument = doc ?? (typeof document !== "undefined" ? document : undefined);
  const mode = resolveThemeMode(targetDocument);
  const fallback = mode === "dark" ? DARK_FALLBACK_PALETTE : LIGHT_FALLBACK_PALETTE;

  let computedStyle: CSSStyleDeclaration | null = null;
  if (
    targetDocument?.documentElement &&
    typeof window !== "undefined" &&
    typeof window.getComputedStyle === "function"
  ) {
    try {
      computedStyle = window.getComputedStyle(targetDocument.documentElement);
    } catch {
      computedStyle = null;
    }
  } else if (
    targetDocument?.defaultView &&
    targetDocument.documentElement &&
    typeof targetDocument.defaultView.getComputedStyle === "function"
  ) {
    try {
      computedStyle = targetDocument.defaultView.getComputedStyle(targetDocument.documentElement);
    } catch {
      computedStyle = null;
    }
  }

  const probeColor = createCanvasColorProbe(targetDocument);

  return {
    mode,
    bg: readComputedColor(computedStyle, "--bg", fallback.bg, probeColor),
    surface: readComputedColor(computedStyle, "--surface", fallback.surface, probeColor),
    surface2: readComputedColor(computedStyle, "--surface-2", fallback.surface2, probeColor),
    fg: readComputedColor(computedStyle, "--fg", fallback.fg, probeColor),
    muted: readComputedColor(computedStyle, "--muted", fallback.muted, probeColor),
    subtle: readComputedColor(computedStyle, "--subtle", fallback.subtle, probeColor),
    line: readComputedColor(computedStyle, "--line", fallback.line, probeColor),
    action: readComputedColor(computedStyle, "--action", fallback.action, probeColor),
    actionFg: readComputedColor(computedStyle, "--action-fg", fallback.actionFg, probeColor),
    ok: readComputedColor(computedStyle, "--ok", fallback.ok, probeColor),
    warn: readComputedColor(computedStyle, "--warn", fallback.warn, probeColor),
    bad: readComputedColor(computedStyle, "--bad", fallback.bad, probeColor),
    info: readComputedColor(computedStyle, "--info", fallback.info, probeColor),
    chart1: readComputedColor(computedStyle, "--chart-1", fallback.chart1, probeColor),
    chart2: readComputedColor(computedStyle, "--chart-2", fallback.chart2, probeColor),
    chart3: readComputedColor(computedStyle, "--chart-3", fallback.chart3, probeColor),
    chart4: readComputedColor(computedStyle, "--chart-4", fallback.chart4, probeColor),
    chart5: readComputedColor(computedStyle, "--chart-5", fallback.chart5, probeColor),
  };
}
