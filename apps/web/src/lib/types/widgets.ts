import type { ChatWidgetPayload } from "@batten/protocol";

export interface AskUserQuestionItem {
  id: string;
  question: string;
  options: string[];
  allowFreeText: true;
  multiSelect: boolean;
}

export interface PendingNativeQuestion {
  questionId: string;
  threadId: string;
  branchId: string;
  question: string;
  options: string[];
  allowFreeText: boolean;
  multiSelect: boolean;
  questions?: AskUserQuestionItem[];
}

export interface NormalizedAskQuestion {
  id: string;
  question: string;
  options: Array<{ index: number; label: string; recommended: boolean }>;
  multiSelect: boolean;
  allowFreeText: true;
}

export interface QuestionSelectionEntry {
  selectedIndices: number[];
  notesByIndex: Record<number, string>;
  otherSelected: boolean;
  otherText: string;
}

export interface SubmittedQuestionRecord {
  id: string;
  threadId: string;
  branchId: string;
  questions: NormalizedAskQuestion[];
  selections: Record<string, QuestionSelectionEntry>;
  formattedAnswer: string;
  summaryChipText: string;
  status: "submitted" | "skipped";
  submittedAt: string;
}

export type WidgetEscalationReason =
  | "wide_table"
  | "width_hint_wide"
  | "horizontal_overflow"
  | "tabs_or_filters"
  | "height_exceeded"
  | "manual";

export interface EscalatedWidgetEntry {
  widgetId: string;
  threadId: string;
  branchId: string;
  widget: ChatWidgetPayload;
  reason: WidgetEscalationReason;
  reasons: WidgetEscalationReason[];
  reasonLabel: string;
  surroundingText?: string;
  measuredHeight?: number;
  measuredWidth?: number;
  escalatedAt: string;
}
