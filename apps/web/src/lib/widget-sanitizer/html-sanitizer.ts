import { stripScriptCitations } from "./citations";
import { buildWidgetCsp, type WidgetCspMeta } from "./csp";
import {
  BLOCKED_CONTAINER_TAGS,
  findHtmlTagEnd,
  hasTagAttribute,
  isPrimaryCtaTag,
  readTagAttribute,
  rewriteWidgetCss,
  sanitizeTagAttributes,
  VOID_HTML_TAGS,
} from "./dom-rules";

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
