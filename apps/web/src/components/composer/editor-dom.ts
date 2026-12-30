import type { EditorSegment, EditorSnapshot } from "../../lib/editor-history";
import { getFileTokenSvgSpec } from "../../lib/file-icons";
import { type PromptTokenKind, tokenizePastedText } from "../../lib/prompt-tokens";
import {
  parseSessionMentionToken,
  splitTextWithSessionMentions,
  truncateSessionChipLabel,
} from "../../lib/session-dnd";
import type { ActiveTrigger } from "./composer-actions";

const TOKEN_ICON_PATHS: Record<PromptTokenKind, string> = {
  file: '<path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/>',
  folder: '<path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/>',
  command: '<rect x="3" y="3" width="18" height="18" rx="4"/><path d="m15 9-6 6"/>',
  mention: '<circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/>',
  session: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  url: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
};

export function createTokenElement(kind: PromptTokenKind, value: string, label: string): HTMLSpanElement {
  const chip = document.createElement("span");
  chip.contentEditable = "false";
  chip.className = `batten-token batten-token-${kind}`;
  chip.dataset.tokenKind = kind;
  chip.dataset.tokenValue = value;
  chip.title = value;

  const iconSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  if (kind === "file") {
    const spec = getFileTokenSvgSpec(value || label);
    iconSvg.setAttribute("viewBox", spec.viewBox);
    if (spec.mode === "fill") {
      iconSvg.setAttribute("fill", "currentColor");
      iconSvg.setAttribute("stroke", "none");
    } else {
      iconSvg.setAttribute("fill", "none");
      iconSvg.setAttribute("stroke", "currentColor");
      iconSvg.setAttribute("stroke-width", "1.9");
      iconSvg.setAttribute("stroke-linecap", "round");
      iconSvg.setAttribute("stroke-linejoin", "round");
    }
    iconSvg.setAttribute("aria-hidden", "true");
    iconSvg.innerHTML = spec.inner;
  } else {
    iconSvg.setAttribute("viewBox", "0 0 24 24");
    iconSvg.setAttribute("fill", "none");
    iconSvg.setAttribute("stroke", "currentColor");
    iconSvg.setAttribute("stroke-width", "1.9");
    iconSvg.setAttribute("stroke-linecap", "round");
    iconSvg.setAttribute("stroke-linejoin", "round");
    iconSvg.setAttribute("aria-hidden", "true");
    iconSvg.innerHTML = TOKEN_ICON_PATHS[kind];
  }

  const labelNode = document.createElement("span");
  labelNode.textContent = label;

  chip.appendChild(iconSvg);
  chip.appendChild(labelNode);
  return chip;
}

function serializeNode(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return (node.nodeValue ?? "").replaceAll("\u00A0", " ");
  }
  if (node.nodeType !== Node.ELEMENT_NODE) {
    return "";
  }
  const element = node as HTMLElement;
  const tokenValue = element.dataset.tokenValue;
  if (tokenValue !== undefined) {
    return tokenValue;
  }
  if (element.tagName === "BR") {
    return "\n";
  }
  let output = "";
  const children = element.childNodes;
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index];
    if (!child) {
      continue;
    }
    if (
      child.nodeType === Node.ELEMENT_NODE &&
      ((child as HTMLElement).tagName === "DIV" || (child as HTMLElement).tagName === "P") &&
      output.length > 0 &&
      !output.endsWith("\n")
    ) {
      output += "\n";
    }
    output += serializeNode(child);
  }
  return output;
}

export function serializeEditor(editor: HTMLElement): string {
  return serializeNode(editor).replace(/\u200B/g, "");
}

function measureLogicalLength(node: Node): number {
  if (node.nodeType === Node.TEXT_NODE) {
    return (node.nodeValue ?? "").length;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) {
    return 0;
  }
  const element = node as HTMLElement;
  if (element.dataset.tokenValue !== undefined) {
    return 1;
  }
  if (element.tagName === "BR") {
    return 1;
  }
  let total = 0;
  const children = element.childNodes;
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (!child) {
      continue;
    }
    if (
      child.nodeType === Node.ELEMENT_NODE &&
      ((child as HTMLElement).tagName === "DIV" || (child as HTMLElement).tagName === "P") &&
      total > 0
    ) {
      total += 1;
    }
    total += measureLogicalLength(child);
  }
  return total;
}

function collectEditorSegments(node: Node, segments: EditorSegment[]): void {
  const appendText = (rawText: string) => {
    if (!rawText) {
      return;
    }
    const previous = segments[segments.length - 1];
    if (previous && previous.type === "text") {
      previous.text += rawText;
    } else {
      segments.push({ type: "text", text: rawText });
    }
  };

  if (node.nodeType === Node.TEXT_NODE) {
    appendText((node.nodeValue ?? "").replaceAll("\u00A0", " "));
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) {
    return;
  }
  const element = node as HTMLElement;
  const tokenValue = element.dataset.tokenValue;
  if (tokenValue !== undefined) {
    segments.push({
      type: "token",
      kind: (element.dataset.tokenKind ?? "file") as PromptTokenKind,
      value: tokenValue,
      label: element.textContent ?? tokenValue,
    });
    return;
  }
  if (element.tagName === "BR") {
    appendText("\n");
    return;
  }
  const children = element.childNodes;
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (!child) {
      continue;
    }
    if (
      child.nodeType === Node.ELEMENT_NODE &&
      ((child as HTMLElement).tagName === "DIV" || (child as HTMLElement).tagName === "P") &&
      segments.length > 0
    ) {
      const last = segments[segments.length - 1];
      if (!last || last.type !== "text" || !last.text.endsWith("\n")) {
        appendText("\n");
      }
    }
    collectEditorSegments(child, segments);
  }
}

export function captureEditorSnapshot(root: HTMLElement): EditorSnapshot {
  const segments: EditorSegment[] = [];
  collectEditorSegments(root, segments);
  const totalLength = segments.reduce(
    (sum, segment) => sum + (segment.type === "text" ? segment.text.length : 1),
    0,
  );
  let caretOffset = totalLength;
  const selection = window.getSelection();
  if (selection && selection.rangeCount > 0) {
    const activeRange = selection.getRangeAt(0);
    if (root.contains(activeRange.startContainer)) {
      const prefixRange = document.createRange();
      prefixRange.selectNodeContents(root);
      prefixRange.setEnd(activeRange.startContainer, activeRange.startOffset);
      caretOffset = measureLogicalLength(prefixRange.cloneContents());
    }
  }
  return { segments, caretOffset };
}

export function restoreEditorSnapshot(root: HTMLElement, snapshot: EditorSnapshot): void {
  root.innerHTML = "";
  for (const segment of snapshot.segments) {
    if (segment.type === "text") {
      root.appendChild(document.createTextNode(segment.text));
    } else {
      root.appendChild(createTokenElement(segment.kind, segment.value, segment.label));
    }
  }
  const selection = window.getSelection();
  if (!selection) {
    return;
  }
  const range = document.createRange();
  let remaining = Math.max(0, snapshot.caretOffset);
  let placed = false;
  const children = root.childNodes;
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (!child) {
      continue;
    }
    if (child.nodeType === Node.TEXT_NODE) {
      const textLength = (child.nodeValue ?? "").length;
      if (remaining <= textLength) {
        range.setStart(child, remaining);
        range.collapse(true);
        placed = true;
        break;
      }
      remaining -= textLength;
    } else {
      if (remaining === 0) {
        range.setStartBefore(child);
        range.collapse(true);
        placed = true;
        break;
      }
      if (remaining === 1) {
        range.setStartAfter(child);
        range.collapse(true);
        placed = true;
        break;
      }
      remaining -= 1;
    }
  }
  if (!placed) {
    range.selectNodeContents(root);
    range.collapse(false);
  }
  selection.removeAllRanges();
  selection.addRange(range);
}

export function editorHasOnlyPlainText(editor: HTMLElement | undefined): boolean {
  if (!editor) {
    return false;
  }
  for (const child of Array.from(editor.childNodes)) {
    if (child.nodeType !== Node.TEXT_NODE) {
      return false;
    }
  }
  return true;
}

export function populateEditorFromValue(
  editor: HTMLElement,
  value: string,
  resolveThreadTitle: (threadId: string) => string,
): void {
  editor.innerHTML = "";
  if (!value) {
    return;
  }
  const segments = splitTextWithSessionMentions(value);
  for (const segment of segments) {
    if (segment.type === "text") {
      editor.appendChild(document.createTextNode(segment.text));
    } else {
      const resolvedTitle = resolveThreadTitle(segment.threadId);
      const chip = createTokenElement(
        "session",
        segment.raw,
        truncateSessionChipLabel(resolvedTitle),
      );
      chip.title = resolvedTitle;
      editor.appendChild(chip);
    }
  }
}

export function detectTriggerAtSelection(editor: HTMLElement): ActiveTrigger | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || !selection.isCollapsed) {
    return null;
  }
  const range = selection.getRangeAt(0);
  if (!editor.contains(range.startContainer) || range.startContainer.nodeType !== Node.TEXT_NODE) {
    return null;
  }
  const textNode = range.startContainer as Text;
  const caretOffset = range.startOffset;
  const textBeforeCaret = (textNode.nodeValue ?? "").slice(0, caretOffset);
  const slashMatch = /(?:^|[\s\u00A0])(\/)([a-z0-9-]*)$/i.exec(textBeforeCaret);
  if (slashMatch) {
    return {
      kind: "/",
      query: slashMatch[2] ?? "",
      textNode,
      startOffset: textBeforeCaret.lastIndexOf("/"),
      endOffset: caretOffset,
    };
  }
  const mentionMatch = /(?:^|[\s\u00A0])(@)([^\s\u00A0]*)$/.exec(textBeforeCaret);
  if (mentionMatch) {
    return {
      kind: "@",
      query: mentionMatch[2] ?? "",
      textNode,
      startOffset: textBeforeCaret.lastIndexOf("@"),
      endOffset: caretOffset,
    };
  }
  return null;
}

export function placeCaretAfterNode(targetNode: Node): void {
  const selection = window.getSelection();
  if (!selection) {
    return;
  }
  const nextRange = document.createRange();
  nextRange.setStartAfter(targetNode);
  nextRange.collapse(true);
  selection.removeAllRanges();
  selection.addRange(nextRange);
}

function getEditorInsertionRange(editor: HTMLElement): Range {
  const selection = window.getSelection();
  if (selection && selection.rangeCount > 0 && editor.contains(selection.getRangeAt(0).startContainer)) {
    const range = selection.getRangeAt(0);
    range.deleteContents();
    return range;
  }
  const range = document.createRange();
  range.selectNodeContents(editor);
  range.collapse(false);
  return range;
}

export function replaceTriggerRangeWithToken(
  trigger: ActiveTrigger,
  kind: PromptTokenKind,
  value: string,
  label: string,
): void {
  const range = document.createRange();
  range.setStart(trigger.textNode, trigger.startOffset);
  range.setEnd(trigger.textNode, trigger.endOffset);
  range.deleteContents();

  const chip = createTokenElement(kind, value, label);
  const trailingSpace = document.createTextNode(" ");
  range.insertNode(trailingSpace);
  range.insertNode(chip);
  placeCaretAfterNode(trailingSpace);
}

export function insertTokenIntoEditor(
  editor: HTMLElement,
  kind: PromptTokenKind,
  value: string,
  label: string,
): void {
  editor.focus();
  const range = getEditorInsertionRange(editor);
  const chip = createTokenElement(kind, value, label);
  const trailingSpace = document.createTextNode(" ");
  range.insertNode(trailingSpace);
  range.insertNode(chip);
  placeCaretAfterNode(trailingSpace);
}

export function insertTriggerSymbolIntoEditor(editor: HTMLElement, symbol: "@" | "/"): void {
  editor.focus();
  const currentText = serializeEditor(editor);
  const needsLeadingSpace = currentText.length > 0 && !/\s$/.test(currentText);
  const insertion = needsLeadingSpace ? ` ${symbol}` : symbol;
  const range = getEditorInsertionRange(editor);
  const textNode = document.createTextNode(insertion);
  range.insertNode(textNode);
  placeCaretAfterNode(textNode);
}

export function insertPastedTextIntoEditor(
  editor: HTMLElement,
  rawPastedText: string,
  resolveThreadTitle: (threadId: string) => string,
): void {
  const pastedText = rawPastedText.replace(/\r\n/g, "\n");
  const segments = tokenizePastedText(pastedText);
  const hasTokens = segments.some((segment) => segment.type === "token");
  const range = getEditorInsertionRange(editor);
  const fragment = document.createDocumentFragment();
  let lastNode: Node | null = null;
  if (hasTokens) {
    for (const segment of segments) {
      if (segment.type === "text") {
        const textNode = document.createTextNode(segment.text);
        fragment.appendChild(textNode);
        lastNode = textNode;
      } else {
        const sessionThreadId =
          segment.kind === "session" ? parseSessionMentionToken(segment.value) : null;
        const resolvedLabel = sessionThreadId
          ? truncateSessionChipLabel(resolveThreadTitle(sessionThreadId))
          : segment.label;
        const chip = createTokenElement(segment.kind, segment.value, resolvedLabel);
        if (sessionThreadId) {
          chip.title = resolveThreadTitle(sessionThreadId);
        }
        fragment.appendChild(chip);
        lastNode = chip;
      }
    }
  } else {
    const textNode = document.createTextNode(pastedText);
    fragment.appendChild(textNode);
    lastNode = textNode;
  }
  range.insertNode(fragment);
  if (lastNode) {
    placeCaretAfterNode(lastNode);
  }
}
