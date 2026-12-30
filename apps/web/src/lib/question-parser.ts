import { WIDGET_MAX_QUESTIONS } from "@batten/protocol";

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
  allowFreeText?: true;
  questions?: ParsedQuestionPrompt[];
}

export interface QuestionAnswerSelection {
  selectedIndices: number[];
  notesByIndex: Record<number, string>;
  otherSelected: boolean;
  otherText: string;
}

const OPTION_LINE_PATTERN = /^\s*(?:(\d{1,2})[.)]|([A-Fa-f])[.)])\s+(.+)$/;
const RECOMMENDED_LEADING_PATTERN =
  /^(?:\(\s*(?:recommended|khuyên dùng|đề xuất)\s*\)|(?:recommended|khuyên dùng|đề xuất)\s*:)\s*/i;
const RECOMMENDED_TRAILING_PATTERN =
  /\s*\(\s*(?:recommended|khuyên dùng|đề xuất)\s*\)\s*$/i;
const CHOICE_CUE_PATTERN =
  /(?:\?\s*$|which\s+(?:option|direction|approach|path|way)|choose\s+(?:one|an?\s+option|between)|prefer(?:red)?|pick\s+one|select\s+(?:one|all|any)|chọn\s+(?:hướng|cách|một|phương án|nhiều)|muốn\s+(?:làm|chọn|đi|cấu trúc)\s+theo)/i;
const MULTI_SELECT_CUE_PATTERN =
  /(?:select\s+all|multiple\s+(?:options|choices)|pick\s+any|chọn\s+nhiều|có thể chọn nhiều|multi[-\s]?select)/i;
const QUESTION_PREFIX_PATTERN = /^(?:Q\d+\s*[:.)]|Question\s+\d+\s*[:.)]|\d+[.)])\s+/i;

const EMPTY_SELECTION: QuestionAnswerSelection = {
  selectedIndices: [],
  notesByIndex: {},
  otherSelected: false,
  otherText: "",
};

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
  const isRecommended =
    RECOMMENDED_LEADING_PATTERN.test(withoutBold) || RECOMMENDED_TRAILING_PATTERN.test(withoutBold);
  const cleaned = withoutBold
    .replace(RECOMMENDED_LEADING_PATTERN, "")
    .replace(RECOMMENDED_TRAILING_PATTERN, "")
    .trim();
  return {
    label: cleaned || withoutBold,
    recommended: isRecommended,
  };
}

function cleanQuestionHeader(rawLine: string, stripLeadingQuestionNumber: boolean): string {
  let cleaned = rawLine
    .trim()
    .replace(/^#+\s*/, "")
    .replace(/^\*\*(.+)\*\*$/, "$1")
    .trim();
  if (stripLeadingQuestionNumber) {
    cleaned = cleaned.replace(QUESTION_PREFIX_PATTERN, "").trim();
    cleaned = cleaned.replace(/^\*\*(.+)\*\*$/, "$1").trim();
  }
  return cleaned;
}

function isNextNonEmptyStartOfOptionList(lines: readonly string[], startIndex: number): boolean {
  for (let index = startIndex; index < lines.length; index += 1) {
    const trimmed = (lines[index] ?? "").trim();
    if (!trimmed) {
      continue;
    }
    const marker = normalizeOptionMarker(lines[index] ?? "");
    return marker !== null && marker.ordinal === 1;
  }
  return false;
}

interface ParsedOptionBlock {
  firstOptionLineIndex: number;
  lastOptionLineIndex: number;
  questionLineIndex: number;
  question: string;
  options: ParsedQuestionOption[];
  multiSelect: boolean;
}

export function parseAssistantQuestionBatch(
  nodeId: string,
  markdown: string,
): ParsedQuestionPrompt[] {
  if (!markdown || !markdown.trim()) {
    return [];
  }
  const cleaned = stripCodeFences(markdown);
  const lines = cleaned.split(/\r?\n/);

  const blocks: ParsedOptionBlock[] = [];
  let cursor = 0;

  while (cursor < lines.length) {
    const rawLine = lines[cursor] ?? "";
    const marker = normalizeOptionMarker(rawLine);
    if (!marker || marker.ordinal !== 1) {
      cursor += 1;
      continue;
    }

    // If a numbered line (like "1. Which database?") is immediately followed by another
    // ordinal-1 list (like "A) SQLite" or "1. SQLite"), treat this line as a question header.
    const candidateHeader = cleanQuestionHeader(rawLine, true);
    if (
      CHOICE_CUE_PATTERN.test(candidateHeader) &&
      isNextNonEmptyStartOfOptionList(lines, cursor + 1)
    ) {
      cursor += 1;
      continue;
    }

    const optionKind = marker.kind;
    const optionsRaw: Array<{ lineIndex: number; text: string }> = [
      { lineIndex: cursor, text: marker.text },
    ];
    let scanIndex = cursor + 1;
    let lastOptionLineIndex = cursor;

    while (scanIndex < lines.length) {
      const scanLine = lines[scanIndex] ?? "";
      const trimmedScan = scanLine.trim();
      if (!trimmedScan) {
        scanIndex += 1;
        continue;
      }
      const nextMarker = normalizeOptionMarker(scanLine);
      if (nextMarker) {
        if (
          nextMarker.kind === optionKind &&
          nextMarker.ordinal === optionsRaw.length + 1
        ) {
          const candidateNextHeader = cleanQuestionHeader(scanLine, true);
          if (
            CHOICE_CUE_PATTERN.test(candidateNextHeader) &&
            isNextNonEmptyStartOfOptionList(lines, scanIndex + 1)
          ) {
            break;
          }
          optionsRaw.push({ lineIndex: scanIndex, text: nextMarker.text });
          lastOptionLineIndex = scanIndex;
          scanIndex += 1;
          continue;
        }
        break;
      }

      const isContinuation = /^\s{2,}/.test(scanLine);
      if (isContinuation && optionsRaw.length > 0) {
        const lastCollected = optionsRaw[optionsRaw.length - 1]!;
        lastCollected.text = `${lastCollected.text} ${trimmedScan}`.trim();
        lastOptionLineIndex = scanIndex;
        scanIndex += 1;
        continue;
      }
      break;
    }

    if (optionsRaw.length < 2 || optionsRaw.length > 6) {
      cursor = lastOptionLineIndex + 1;
      continue;
    }

    const minSearchIndex =
      blocks.length > 0 ? blocks[blocks.length - 1]!.lastOptionLineIndex + 1 : 0;
    let questionLineIndex = -1;
    let questionLine = "";
    for (let index = cursor - 1; index >= minSearchIndex; index -= 1) {
      const trimmed = (lines[index] ?? "").trim();
      if (!trimmed) {
        continue;
      }
      questionLineIndex = index;
      questionLine = cleanQuestionHeader(lines[index] ?? "", true);
      break;
    }

    if (!questionLine || !CHOICE_CUE_PATTERN.test(questionLine)) {
      cursor = lastOptionLineIndex + 1;
      continue;
    }

    const options: ParsedQuestionOption[] = optionsRaw.map((item, optionPosition) => {
      const { label, recommended } = cleanOptionText(item.text);
      return {
        index: optionPosition + 1,
        label,
        recommended,
      };
    });

    blocks.push({
      firstOptionLineIndex: cursor,
      lastOptionLineIndex,
      questionLineIndex,
      question: questionLine,
      options,
      multiSelect: MULTI_SELECT_CUE_PATTERN.test(questionLine),
    });

    cursor = lastOptionLineIndex + 1;
  }

  if (blocks.length === 0) {
    return [];
  }

  const lastBlock = blocks[blocks.length - 1]!;
  let trailingProseLines = 0;
  for (let index = lastBlock.lastOptionLineIndex + 1; index < lines.length; index += 1) {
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
    return [];
  }

  const cappedBlocks = blocks.slice(0, WIDGET_MAX_QUESTIONS);
  return cappedBlocks.map((block, index) => ({
    id: cappedBlocks.length === 1 ? nodeId : `${nodeId}#q${index + 1}`,
    question: block.question,
    options: block.options,
    multiSelect: block.multiSelect,
    allowFreeText: true,
  }));
}

export function parseAssistantQuestion(
  nodeId: string,
  markdown: string,
): ParsedQuestionPrompt | null {
  const batch = parseAssistantQuestionBatch(nodeId, markdown);
  if (batch.length === 0) {
    return null;
  }
  if (batch.length === 1) {
    return batch[0]!;
  }
  return {
    ...batch[0]!,
    id: nodeId,
    questions: batch,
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

export function formatQuestionBatchAnswer(
  prompts: readonly ParsedQuestionPrompt[],
  selectionsById: Readonly<Record<string, QuestionAnswerSelection>>,
): string {
  if (prompts.length === 0) {
    return "";
  }
  if (prompts.length === 1) {
    const singlePrompt = prompts[0]!;
    return formatQuestionAnswer(
      singlePrompt,
      selectionsById[singlePrompt.id] ?? EMPTY_SELECTION,
    );
  }
  const sections: string[] = [];
  for (let index = 0; index < prompts.length; index += 1) {
    const prompt = prompts[index]!;
    const selection = selectionsById[prompt.id] ?? EMPTY_SELECTION;
    const formatted = formatQuestionAnswer(prompt, selection);
    if (!formatted) {
      continue;
    }
    const separator = formatted.includes("\n") ? "\n" : " ";
    sections.push(`Q${index + 1} (${prompt.question}):${separator}${formatted}`);
  }
  return sections.join("\n\n");
}

export function formatQuestionAnswerForModel(
  prompts: readonly ParsedQuestionPrompt[],
  selectionsById: Readonly<Record<string, QuestionAnswerSelection>>,
  formattedAnswer: string,
): string {
  const baseAnswer = formattedAnswer.trim();
  const contextBlocks: string[] = [];

  for (let index = 0; index < prompts.length; index += 1) {
    const prompt = prompts[index]!;
    const selection = selectionsById[prompt.id] ?? EMPTY_SELECTION;
    const hasOther = selection.otherText.trim().length > 0;
    if (!hasOther || prompt.options.length === 0) {
      continue;
    }
    const header =
      prompts.length > 1
        ? `Q${index + 1} options shown to user (${prompt.question}):`
        : `Options shown to user (${prompt.question}):`;
    const optionLines = prompt.options.map(
      (option) =>
        `${option.index}. ${option.label}${option.recommended ? " (Recommended)" : ""}`,
    );
    contextBlocks.push([header, ...optionLines].join("\n"));
  }

  if (contextBlocks.length === 0) {
    return baseAnswer;
  }

  return `${baseAnswer}\n\n[Question context]\n${contextBlocks.join("\n\n")}`;
}
