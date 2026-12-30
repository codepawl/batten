import { scanStringLiteralEnd, stripScriptCitations } from "./citations";
import { mapWidgetIconName } from "./icons";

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

export function rewriteWidgetCss(cssText: string): { css: string; fixedPositionCount: number } {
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

export function readTagAttribute(attributesText: string, attributeName: string): string | null {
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

export function hasTagAttribute(attributesText: string, attributeName: string): boolean {
  const escapedName = attributeName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`(?:^|\\s)${escapedName}(?:\\s*=|\\s|$)`, "i");
  return pattern.test(attributesText);
}

export function sanitizeTagAttributes(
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

export function isPrimaryCtaTag(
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

export function findHtmlTagEnd(source: string, openAngleIndex: number): number {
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

export const VOID_HTML_TAGS = new Set([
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

export const BLOCKED_CONTAINER_TAGS = new Set(["iframe", "object"]);
