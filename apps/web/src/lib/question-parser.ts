export interface ParsedQuestionOption {
  index: number;
  label: string;
  recommended: boolean;
}

export interface ParsedQuestionPrompt {
  id: string;
  question: string;
  options: ParsedQuestionOption[];
  multiSelect: boolean;
}

export interface QuestionAnswerSelection {
  selectedIndices: number[];
  notesByIndex: Record<number, string>;
  otherSelected: boolean;
  otherText: string;
}

const OPTION_LINE_PATTERN = /^\s*(?:(\d{1,2})[.)]|([A-Fa-f])[.)])\s+(.+)$/;
const RECOMMENDED_PATTERN = /^(?:\(\s*(?:recommended|khuyên dùng)\s*\)|(?:recommended|khuyên dùng)\s*:)\s*/i;
const CHOICE_CUE_PATTERN =
  /(?:\?\s*$|which\s+(?:option|direction|approach|path|way)|choose\s+(?:one|an?\s+option|between)|prefer(?:red)?|pick\s+one|select\s+(?:one|all|any)|chọn\s+(?:hướng|cách|một|phương án|nhiều)|muốn\s+(?:làm|chọn|đi|cấu trúc)\s+theo)/i;
const MULTI_SELECT_CUE_PATTERN =
  /(?:select\s+all|multiple\s+(?:options|choices)|pick\s+any|chọn\s+nhiều|có thể chọn nhiều|multi[-\s]?select)/i;

function stripCodeFences(markdown: string): string {
  return markdown.replace(/```[\s\S]*?```/g, "\n");
}

function normalizeOptionMarker(line: string): {
  kind: "number" | "letter";
  ordinal: number;
  text: string;
} | null {
  const match = OPTION_LINE_PATTERN.exec(line);
  if (!match) {
    return null;
  }
  const numberToken = match[1];
  const letterToken = match[2];
  const rawText = (match[3] ?? "").trim();
  if (!rawText) {
    return null;
  }
  if (numberToken) {
    return {
      kind: "number",
      ordinal: Number.parseInt(numberToken, 10),
      text: rawText,
    };
  }
  if (letterToken) {
    return {
      kind: "letter",
      ordinal: letterToken.toUpperCase().charCodeAt(0) - 64,
      text: rawText,
    };
  }
  return null;
}

function cleanOptionText(rawText: string): { label: string; recommended: boolean } {
  const withoutBold = rawText.replace(/^\*\*(.+?)\*\*/, "$1").trim();
  const isRecommended = RECOMMENDED_PATTERN.test(withoutBold);
  const cleaned = withoutBold.replace(RECOMMENDED_PATTERN, "").trim();
  return {
    label: cleaned || withoutBold,
    recommended: isRecommended,
  };
}

export function parseAssistantQuestion(
  nodeId: string,
  markdown: string,
): ParsedQuestionPrompt | null {
  if (!markdown || !markdown.trim()) {
    return null;
  }
  const cleaned = stripCodeFences(markdown);
  const lines = cleaned.split(/\r?\n/);

  let lastOptionLine = -1;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (normalizeOptionMarker(lines[index] ?? "")) {
      lastOptionLine = index;
      break;
    }
  }
  if (lastOptionLine < 0) {
    return null;
  }

  let trailingProseLines = 0;
  for (let index = lastOptionLine + 1; index < lines.length; index += 1) {
    const trimmed = (lines[index] ?? "").trim();
    if (!trimmed) {
      continue;
    }
    const isContinuation = /^\s{2,}/.test(lines[index] ?? "");
    if (!isContinuation) {
      trailingProseLines += 1;
    }
  }
  if (trailingProseLines > 2) {
    return null;
  }

  const collectedReversed: Array<{
    lineIndex: number;
    kind: "number" | "letter";
    ordinal: number;
    text: string;
  }> = [];

  let cursor = lastOptionLine;
  let currentContinuations: string[] = [];
  for (let index = lines.length - 1; index > lastOptionLine; index -= 1) {
    const trimmed = (lines[index] ?? "").trim();
    if (trimmed && /^\s{2,}/.test(lines[index] ?? "")) {
      currentContinuations.unshift(trimmed);
    }
  }

  while (cursor >= 0) {
    const rawLine = lines[cursor] ?? "";
    const trimmed = rawLine.trim();
    if (!trimmed) {
      cursor -= 1;
      continue;
    }
    const marker = normalizeOptionMarker(rawLine);
    if (marker) {
      const mergedText = [marker.text, ...currentContinuations].join(" ").trim();
      currentContinuations = [];
      collectedReversed.push({
        lineIndex: cursor,
        kind: marker.kind,
        ordinal: marker.ordinal,
        text: mergedText,
      });
      if (marker.ordinal === 1) {
        break;
      }
      cursor -= 1;
      continue;
    }
    if (collectedReversed.length === 0) {
      break;
    }
    const previousLine = lines[cursor - 1] ?? "";
    if (/^\s{2,}/.test(rawLine) || previousLine.trim().length > 0) {
      currentContinuations.unshift(trimmed);
      cursor -= 1;
      continue;
    }
    break;
  }

  const optionsRaw = collectedReversed.reverse();
  if (optionsRaw.length < 2 || optionsRaw.length > 6) {
    return null;
  }
  const firstKind = optionsRaw[0]!.kind;
  for (let index = 0; index < optionsRaw.length; index += 1) {
    const item = optionsRaw[index]!;
    if (item.kind !== firstKind || item.ordinal !== index + 1) {
      return null;
    }
  }

  const firstOptionLineIndex = optionsRaw[0]!.lineIndex;
  let questionLine = "";
  for (let index = firstOptionLineIndex - 1; index >= 0; index -= 1) {
    const trimmed = (lines[index] ?? "").trim();
    if (!trimmed) {
      continue;
    }
    questionLine = trimmed.replace(/^#+\s*/, "").replace(/^\*\*(.+)\*\*$/, "$1").trim();
    break;
  }
  if (!questionLine || !CHOICE_CUE_PATTERN.test(questionLine)) {
    return null;
  }

  const options: ParsedQuestionOption[] = optionsRaw.map((item, optionPosition) => {
    const { label, recommended } = cleanOptionText(item.text);
    return {
      index: optionPosition + 1,
      label,
      recommended,
    };
  });

  const multiSelect = MULTI_SELECT_CUE_PATTERN.test(questionLine);

  return {
    id: nodeId,
    question: questionLine,
    options,
    multiSelect,
  };
}

export function formatQuestionAnswer(
  prompt: ParsedQuestionPrompt,
  selection: QuestionAnswerSelection,
): string {
  const trimmedOther = selection.otherText.trim();
  const orderedIndices = [...selection.selectedIndices]
    .filter((value) => prompt.options.some((option) => option.index === value))
    .sort((left, right) => left - right);

  if (orderedIndices.length === 0) {
    return selection.otherSelected ? trimmedOther : "";
  }

  if (orderedIndices.length === 1 && !(selection.otherSelected && trimmedOther)) {
    const chosenIndex = orderedIndices[0]!;
    const chosenOption = prompt.options.find((option) => option.index === chosenIndex);
    if (!chosenOption) {
      return "";
    }
    const note = (selection.notesByIndex[chosenIndex] ?? "").trim();
    const firstLine = `Selected option ${chosenOption.index}: ${chosenOption.label}`;
    return note ? `${firstLine}\nNote: ${note}` : firstLine;
  }

  const parts: string[] = orderedIndices.map((chosenIndex) => {
    const chosenOption = prompt.options.find((option) => option.index === chosenIndex);
    const note = (selection.notesByIndex[chosenIndex] ?? "").trim();
    const base = `- Option ${chosenIndex}: ${chosenOption?.label ?? ""}`;
    return note ? `${base} (Note: ${note})` : base;
  });

  if (selection.otherSelected && trimmedOther) {
    parts.push(`- Other: ${trimmedOther}`);
  }

  return `Selected:\n${parts.join("\n")}`;
}
