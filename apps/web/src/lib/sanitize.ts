type DomPurifyModule = typeof import("dompurify")["default"];

let domPurifyPromise: Promise<DomPurifyModule> | null = null;

function loadDomPurify(): Promise<DomPurifyModule> {
  if (!domPurifyPromise) {
    domPurifyPromise = import("dompurify").then((moduleEntry) => {
      const candidate = moduleEntry as { default?: DomPurifyModule };
      return candidate.default ?? (moduleEntry as unknown as DomPurifyModule);
    });
  }
  return domPurifyPromise;
}

const ALLOWED_ELEMENTS = [
  "p",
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
  "del",
];

const ALLOWED_ATTRIBUTES = ["class", "href", "target", "rel", "style"];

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
  const target = element as NativeSanitizerElement;
  if ("setHTML" in Element.prototype && typeof target.setHTML === "function") {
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
    ALLOW_ARIA_ATTR: false,
    ALLOW_DATA_ATTR: false,
    KEEP_CONTENT: false,
  });
  element.innerHTML = cleanHtml;
}
