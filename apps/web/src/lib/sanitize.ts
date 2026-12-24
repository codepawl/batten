type DomPurifyModule = typeof import("dompurify")["default"];

let domPurifyPromise: Promise<DomPurifyModule> | null = null;
const ALLOWED_MATH_DATA_ATTRS = new Set(["data-tex", "data-math-display"]);

function loadDomPurify(): Promise<DomPurifyModule> {
  if (!domPurifyPromise) {
    domPurifyPromise = import("dompurify").then((moduleEntry) => {
      const candidate = moduleEntry as { default?: DomPurifyModule };
      const instance = candidate.default ?? (moduleEntry as unknown as DomPurifyModule);
      if (typeof instance.addHook === "function") {
        instance.addHook("uponSanitizeAttribute", (_node, data) => {
          if (data.attrName.startsWith("data-") && !ALLOWED_MATH_DATA_ATTRS.has(data.attrName)) {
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
];

const ALLOWED_ATTRIBUTES = [
  "class",
  "href",
  "target",
  "rel",
  "style",
  "src",
  "alt",
  "aria-hidden",
  "focusable",
  "viewBox",
  "d",
  "width",
  "height",
  "preserveAspectRatio",
  "xmlns",
  "x1",
  "y1",
  "x2",
  "y2",
  "data-tex",
  "data-math-display",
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
  // KaTeX relies on inline positioning styles and SVG paths; DOMPurify keeps them safely intact
  // across Chromium versions where native Element.setHTML may drop style/svg attributes.
  const hasKatexMarkup = rawHtml.includes('class="katex"') || rawHtml.includes("batten-math-display");
  const target = element as NativeSanitizerElement;
  if (!hasKatexMarkup && "setHTML" in Element.prototype && typeof target.setHTML === "function") {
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
    ALLOW_ARIA_ATTR: hasKatexMarkup,
    ALLOW_DATA_ATTR: hasKatexMarkup,
    KEEP_CONTENT: false,
  });
  element.innerHTML = cleanHtml;
}
