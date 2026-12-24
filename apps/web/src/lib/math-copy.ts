const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const DOCUMENT_FRAGMENT_NODE = 11;

const BLOCK_TAGS = new Set([
  "P",
  "DIV",
  "LI",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "BLOCKQUOTE",
  "PRE",
  "TR",
]);

function formatMathElement(element: Element): string | null {
  const tex = element.getAttribute("data-tex");
  if (!tex) {
    return null;
  }
  return element.getAttribute("data-math-display") === "true"
    ? `$$${tex}$$`
    : `$${tex}$`;
}

function collectCleanText(node: Node, parts: string[]): void {
  if (node.nodeType === TEXT_NODE) {
    const value = node.textContent ?? "";
    if (value) {
      parts.push(value);
    }
    return;
  }
  if (node.nodeType === DOCUMENT_FRAGMENT_NODE) {
    const children = node.childNodes;
    for (let index = 0; index < children.length; index += 1) {
      collectCleanText(children[index]!, parts);
    }
    return;
  }
  if (node.nodeType !== ELEMENT_NODE) {
    return;
  }
  const element = node as Element;
  const mathText = formatMathElement(element);
  if (mathText !== null) {
    if (element.getAttribute("data-math-display") === "true") {
      if (parts.length > 0 && !parts[parts.length - 1]!.endsWith("\n")) {
        parts.push("\n");
      }
      parts.push(mathText, "\n");
    } else {
      parts.push(mathText);
    }
    return;
  }
  const tagName = element.tagName.toUpperCase();
  if (tagName === "BR") {
    parts.push("\n");
    return;
  }
  const isBlock = BLOCK_TAGS.has(tagName);
  if (isBlock && parts.length > 0 && !parts[parts.length - 1]!.endsWith("\n")) {
    parts.push("\n");
  }
  const children = node.childNodes;
  for (let index = 0; index < children.length; index += 1) {
    collectCleanText(children[index]!, parts);
  }
  if (isBlock && parts.length > 0 && !parts[parts.length - 1]!.endsWith("\n")) {
    parts.push("\n");
  }
}

export function serializeMathSelectionFragment(root: Node): string {
  const parts: string[] = [];
  collectCleanText(root, parts);
  return parts
    .join("")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function findClosestMathElement(node: Node | null): Element | null {
  if (!node) {
    return null;
  }
  const baseElement =
    node.nodeType === ELEMENT_NODE ? (node as Element) : node.parentElement;
  return baseElement ? baseElement.closest("[data-tex]") : null;
}

export function handleMathCopyEvent(event: ClipboardEvent): boolean {
  if (typeof window === "undefined" || typeof window.getSelection !== "function") {
    return false;
  }
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return false;
  }

  const range = selection.getRangeAt(0);
  const startMath = findClosestMathElement(range.startContainer);
  const endMath = findClosestMathElement(range.endContainer);
  const commonMath = findClosestMathElement(range.commonAncestorContainer);

  if (commonMath && commonMath === startMath && commonMath === endMath) {
    const mathText = formatMathElement(commonMath);
    if (!mathText) {
      return false;
    }
    event.clipboardData?.setData("text/plain", mathText);
    event.preventDefault();
    return true;
  }

  const probeFragment = range.cloneContents();
  const hasMathInside =
    Boolean(startMath) ||
    Boolean(endMath) ||
    Boolean(probeFragment.querySelector?.("[data-tex]"));
  if (!hasMathInside) {
    return false;
  }

  const adjustedRange = range.cloneRange();
  if (startMath) {
    adjustedRange.setStartBefore(startMath);
  }
  if (endMath) {
    adjustedRange.setEndAfter(endMath);
  }

  const serialized = serializeMathSelectionFragment(adjustedRange.cloneContents());
  if (!serialized) {
    return false;
  }
  event.clipboardData?.setData("text/plain", serialized);
  event.preventDefault();
  return true;
}
