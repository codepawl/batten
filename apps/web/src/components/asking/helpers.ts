import { WIDGET_MAX_QUESTIONS } from "@batten/protocol";
import type {
  ParsedQuestionPrompt,
  QuestionAnswerSelection,
} from "../../lib/question-parser";
import type {
  NormalizedAskQuestion,
  QuestionSelectionEntry,
} from "../../lib/types";

export interface AskingPanelSubmitMeta {
  selections: Record<string, QuestionSelectionEntry>;
  questions: NormalizedAskQuestion[];
  summaryChipText: string;
  modelAnswer?: string;
}

export const EMPTY_SELECTION: QuestionSelectionEntry = {
  selectedIndices: [],
  notesByIndex: {},
  otherSelected: false,
  otherText: "",
};

export function toNormalizedQuestionsFromPrompt(
  prompt: ParsedQuestionPrompt,
): NormalizedAskQuestion[] {
  const sourcePrompts =
    Array.isArray(prompt.questions) && prompt.questions.length > 0
      ? prompt.questions.slice(0, WIDGET_MAX_QUESTIONS)
      : [prompt];

  return sourcePrompts.map((entry, questionIndex) => ({
    id: entry.id || `q${questionIndex + 1}`,
    question: entry.question,
    options: entry.options.map((optionItem, optionPosition) => ({
      index: optionItem.index || optionPosition + 1,
      label: optionItem.label,
      recommended: Boolean(optionItem.recommended),
    })),
    multiSelect: Boolean(entry.multiSelect),
    allowFreeText: true,
  }));
}

export function isQuestionAnswered(
  selection: QuestionAnswerSelection | undefined,
): boolean {
  if (!selection) {
    return false;
  }
  if (selection.selectedIndices.length > 0) {
    return true;
  }
  return selection.otherText.trim().length > 0;
}
