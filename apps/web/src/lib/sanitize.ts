type DomPurifyModule = typeof import("dompurify")["default"];

let domPurifyPromise: Promise<DomPurifyModule> | null = null;
const ALLOWED_DATA_ATTRS = new Set([
  "data-tex",
  "data-math-display",
  "data-file-path",
  "data-file-line",
  "data-file-line-end",
  "data-file-icon",
  "data-file-kind",
  "data-code-action",
  "data-code-lang",
  "data-code-runnable",
]);

function loadDomPurify(): Promise<DomPurifyModule> {
  if (!domPurifyPromise) {
    domPurifyPromise = import("dompurify").then((moduleEntry) => {
      const candidate = moduleEntry as { default?: DomPurifyModule };
      const instance = candidate.default ?? (moduleEntry as unknown as DomPurifyModule);
      if (typeof instance.addHook === "function") {
        instance.addHook("uponSanitizeAttribute", (_node, data) => {
          if (data.attrName.startsWith("data-") && !ALLOWED_DATA_ATTRS.has(data.attrName)) {
            data.keepAttr = false;
          }
        });
      }
      return instance;
    });
  }
  return domPurifyPromise;
}

const ALLOWED_ELEMENTS = [
  "p",
  "div",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "pre",
  "code",
  "span",
  "strong",
  "em",
  "blockquote",
  "a",
  "button",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "br",
  "hr",
  "del",
  "img",
  "svg",
  "path",
  "line",
  "circle",
  "rect",
  "polyline",
  "polygon",
  "ellipse",
];

const ALLOWED_ATTRIBUTES = [
  "class",
  "href",
  "type",
  "target",
  "rel",
  "style",
  "src",
  "alt",
  "title",
  "aria-label",
  "aria-hidden",
  "focusable",
  "viewBox",
  "d",
  "width",
  "height",
  "preserveAspectRatio",
  "xmlns",
  "fill",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "x",
  "y",
  "x1",
  "y1",
  "x2",
  "y2",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "points",
  "data-tex",
  "data-math-display",
  "data-file-path",
  "data-file-line",
  "data-file-line-end",
  "data-file-icon",
  "data-file-kind",
  "data-code-action",
  "data-code-lang",
  "data-code-runnable",
];

interface NativeSanitizerElement extends Element {
  setHTML?: (
    html: string,
    options?: {
      sanitizer?: {
        elements: string[];
        attributes: string[];
      };
    },
  ) => void;
}

export async function safeSetHTML(element: HTMLElement, rawHtml: string): Promise<void> {
  // KaTeX and inline file-link icons rely on inline SVG/positioning attrs; DOMPurify preserves them
  // safely across Chromium versions where native Element.setHTML may drop SVG or data attrs.
  const hasKatexMarkup = rawHtml.includes('class="katex"') || rawHtml.includes("batten-math-display");
  const hasFileLinkMarkup = rawHtml.includes("batten-file-link");
  const hasCodeBlockMarkup = rawHtml.includes("batten-code-block");
  const needsRichSanitize = hasKatexMarkup || hasFileLinkMarkup || hasCodeBlockMarkup;
  const target = element as NativeSanitizerElement;
  if (!needsRichSanitize && "setHTML" in Element.prototype && typeof target.setHTML === "function") {
    target.setHTML(rawHtml, {
      sanitizer: {
        elements: ALLOWED_ELEMENTS,
        attributes: ALLOWED_ATTRIBUTES,
      },
    });
    return;
  }
  const domPurify = await loadDomPurify();
  const cleanHtml = domPurify.sanitize(rawHtml, {
    ALLOWED_TAGS: [...ALLOWED_ELEMENTS, "#text"],
    ALLOWED_ATTR: ALLOWED_ATTRIBUTES,
    ALLOW_ARIA_ATTR: needsRichSanitize,
    ALLOW_DATA_ATTR: needsRichSanitize,
    KEEP_CONTENT: false,
  });
  element.innerHTML = cleanHtml;
}
