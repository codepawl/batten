import {
  ChatWidgetPayloadSchema,
  WIDGET_MAX_QUESTIONS,
  type ChatWidgetPayload,
} from "@batten/protocol";
import type {
  AskUserQuestionItem,
  EscalatedWidgetEntry,
  NormalizedAskQuestion,
  PendingNativeQuestion,
  QuestionSelectionEntry,
  SessionNode,
  SubmittedQuestionRecord,
  WidgetEscalationReason,
} from "./types";
import { evaluateWidgetEscalation } from "./widget-escalation";
import { sanitizeWidgetHtmlAndCss } from "./widget-sanitizer";

const ESCALATION_STORAGE_PREFIX = "batten:widget-escalations:";
const SUBMITTED_QUESTION_STORAGE_PREFIX = "batten:submitted-questions:";
const RECOMMENDED_LEADING_PATTERN =
  /^(?:\(\s*(?:recommended|khuyên dùng|đề xuất)\s*\)|(?:recommended|khuyên dùng|đề xuất)\s*:)\s*/i;
const RECOMMENDED_TRAILING_PATTERN =
  /\s*\(\s*(?:recommended|khuyên dùng|đề xuất)\s*\)\s*$/i;

export interface PersistedEscalationRecord {
  reason: WidgetEscalationReason;
  measuredHeight?: number;
  measuredWidth?: number;
  escalatedAt: string;
}

export function buildWidgetScopeKey(
  threadId?: string | null,
  branchId?: string | null,
): string {
  const safeThread = threadId && threadId.trim().length > 0 ? threadId.trim() : "none";
  const safeBranch = branchId && branchId.trim().length > 0 ? branchId.trim() : "main";
  return `${safeThread}:${safeBranch}`;
}

function getSafeStorage(explicitStorage?: Storage | null): Storage | null {
  if (explicitStorage !== undefined) {
    return explicitStorage;
  }
  try {
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function cleanOptionLabel(rawLabel: string): { label: string; recommended: boolean } {
  const trimmed = rawLabel.trim();
  const recommended =
    RECOMMENDED_LEADING_PATTERN.test(trimmed) || RECOMMENDED_TRAILING_PATTERN.test(trimmed);
  const label =
    trimmed
      .replace(RECOMMENDED_LEADING_PATTERN, "")
      .replace(RECOMMENDED_TRAILING_PATTERN, "")
      .trim() || trimmed;
  return { label, recommended };
}

export function normalizeAskQuestionItems(
  items: readonly Pick<AskUserQuestionItem, "id" | "question" | "options" | "multiSelect">[],
): NormalizedAskQuestion[] {
  return items.slice(0, WIDGET_MAX_QUESTIONS).map((item, questionIndex) => ({
    id: item.id || `q${questionIndex + 1}`,
    question: item.question,
    options: item.options.map((optionText, optionIndex) => {
      const cleaned = cleanOptionLabel(optionText);
      return {
        index: optionIndex + 1,
        label: cleaned.label,
        recommended: cleaned.recommended,
      };
    }),
    multiSelect: Boolean(item.multiSelect),
    allowFreeText: true,
  }));
}

export function normalizePendingNativeQuestion(
  pending: PendingNativeQuestion,
): NormalizedAskQuestion[] {
  if (Array.isArray(pending.questions) && pending.questions.length > 0) {
    return normalizeAskQuestionItems(pending.questions);
  }
  return normalizeAskQuestionItems([
    {
      id: pending.questionId,
      question: pending.question,
      options: pending.options,
      multiSelect: pending.multiSelect,
    },
  ]);
}

export function buildConciseSummaryChipText(
  formattedAnswer: string,
  status: "submitted" | "skipped",
): string {
  if (status === "skipped") {
    return "Skipped";
  }
  const singleLine = formattedAnswer
    .replace(/^Selected:\s*/i, "")
    .replace(/^Q\d+\s*\([^)]*\):\s*/gim, "")
    .replace(/^Selected option \d+:\s*/i, "")
    .replace(/^-\s*Option \d+:\s*/gim, "")
    .replace(/^-\s*Other:\s*/gim, "")
    .replace(/\r?\n+/g, "; ")
    .replace(/\s+/g, " ")
    .trim();

  if (!singleLine) {
    return "Answered";
  }
  const maxLength = 72;
  const truncated =
    singleLine.length > maxLength
      ? `${singleLine.slice(0, maxLength - 3).trimEnd()}...`
      : singleLine;
  return `Answered: ${truncated}`;
}

export function extractChatWidgetNodes(
  nodes: readonly SessionNode[],
): Array<{ node: SessionNode; widget: ChatWidgetPayload }> {
  const results: Array<{ node: SessionNode; widget: ChatWidgetPayload }> = [];
  for (const node of nodes) {
    if (node.kind !== "system_note" || node.payload["subtype"] !== "chat_widget") {
      continue;
    }
    const parsed = ChatWidgetPayloadSchema.safeParse(node.payload["widget"]);
    if (parsed.success) {
      results.push({ node, widget: parsed.data });
    }
  }
  return results;
}

export function extractStaticEscalatedWidgets(
  nodes: readonly SessionNode[],
  threadId: string,
  branchId: string,
  persistedEscalations: Readonly<Record<string, PersistedEscalationRecord>> = {},
): EscalatedWidgetEntry[] {
  const widgetNodes = extractChatWidgetNodes(nodes);
  const entriesById = new Map<string, EscalatedWidgetEntry>();

  for (const { node, widget } of widgetNodes) {
    let sanitizedHasTabsOrFilters = false;
    if (widget.tier === 3 && widget.html) {
      sanitizedHasTabsOrFilters = sanitizeWidgetHtmlAndCss(widget.html).hasTabsOrFilters;
    }
    const persisted = persistedEscalations[widget.widgetId];
    const decision = evaluateWidgetEscalation({
      widget,
      measuredHeight: persisted?.measuredHeight ?? null,
      sanitizedHasTabsOrFilters,
      manuallyEscalated: Boolean(persisted),
    });
    if (!decision.escalated) {
      continue;
    }
    const primaryReason = persisted?.reason ?? decision.primaryReason ?? "manual";
    const reasons =
      persisted && !decision.reasons.includes(persisted.reason)
        ? [persisted.reason, ...decision.reasons]
        : decision.reasons;

    entriesById.set(widget.widgetId, {
      widgetId: widget.widgetId,
      threadId,
      branchId,
      widget,
      reason: primaryReason,
      reasons,
      reasonLabel: decision.reasonLabel ?? "Opened in Inspector",
      measuredHeight: persisted?.measuredHeight,
      measuredWidth: persisted?.measuredWidth,
      escalatedAt: persisted?.escalatedAt ?? node.createdAt,
    });
  }

  return Array.from(entriesById.values());
}

export function loadPersistedWidgetEscalations(
  scopeKey: string,
  storage?: Storage | null,
): Record<string, PersistedEscalationRecord> {
  const activeStorage = getSafeStorage(storage);
  if (!activeStorage) {
    return {};
  }
  try {
    const raw = activeStorage.getItem(`${ESCALATION_STORAGE_PREFIX}${scopeKey}`);
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const sanitized: Record<string, PersistedEscalationRecord> = {};
    for (const [widgetId, entry] of Object.entries(parsed)) {
      if (entry && typeof entry === "object" && typeof (entry as PersistedEscalationRecord).reason === "string") {
        sanitized[widgetId] = entry as PersistedEscalationRecord;
      }
    }
    return sanitized;
  } catch {
    return {};
  }
}

export function persistWidgetEscalation(
  scopeKey: string,
  entry: {
    widgetId: string;
    reason: WidgetEscalationReason;
    measuredHeight?: number;
    measuredWidth?: number;
    escalatedAt?: string;
  },
  storage?: Storage | null,
): Record<string, PersistedEscalationRecord> {
  const current = loadPersistedWidgetEscalations(scopeKey, storage);
  const next: Record<string, PersistedEscalationRecord> = {
    ...current,
    [entry.widgetId]: {
      reason: entry.reason,
      measuredHeight: entry.measuredHeight,
      measuredWidth: entry.measuredWidth,
      escalatedAt: entry.escalatedAt ?? new Date().toISOString(),
    },
  };
  const activeStorage = getSafeStorage(storage);
  if (activeStorage) {
    try {
      activeStorage.setItem(`${ESCALATION_STORAGE_PREFIX}${scopeKey}`, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors.
    }
  }
  return next;
}

export function loadPersistedSubmittedQuestions(
  scopeKey: string,
  storage?: Storage | null,
): Record<string, SubmittedQuestionRecord> {
  const activeStorage = getSafeStorage(storage);
  if (!activeStorage) {
    return {};
  }
  try {
    const raw = activeStorage.getItem(`${SUBMITTED_QUESTION_STORAGE_PREFIX}${scopeKey}`);
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const records: Record<string, SubmittedQuestionRecord> = {};
    for (const [recordId, entry] of Object.entries(parsed)) {
      if (entry && typeof entry === "object" && typeof (entry as SubmittedQuestionRecord).id === "string") {
        records[recordId] = entry as SubmittedQuestionRecord;
      }
    }
    return records;
  } catch {
    return {};
  }
}

export function persistSubmittedQuestion(
  scopeKey: string,
  record: SubmittedQuestionRecord,
  storage?: Storage | null,
): Record<string, SubmittedQuestionRecord> {
  const current = loadPersistedSubmittedQuestions(scopeKey, storage);
  const next: Record<string, SubmittedQuestionRecord> = {
    ...current,
    [record.id]: record,
  };
  const activeStorage = getSafeStorage(storage);
  if (activeStorage) {
    try {
      activeStorage.setItem(
        `${SUBMITTED_QUESTION_STORAGE_PREFIX}${scopeKey}`,
        JSON.stringify(next),
      );
    } catch {
      // Ignore storage quota errors.
    }
  }
  return next;
}

function parseSelectionsRecord(
  rawSelections: unknown,
): Record<string, QuestionSelectionEntry> {
  if (!rawSelections || typeof rawSelections !== "object" || Array.isArray(rawSelections)) {
    return {};
  }
  const result: Record<string, QuestionSelectionEntry> = {};
  for (const [key, entry] of Object.entries(rawSelections)) {
    if (entry && typeof entry === "object") {
      const candidate = entry as Partial<QuestionSelectionEntry>;
      result[key] = {
        selectedIndices: Array.isArray(candidate.selectedIndices)
          ? candidate.selectedIndices.filter((value): value is number => typeof value === "number")
          : [],
        notesByIndex:
          candidate.notesByIndex && typeof candidate.notesByIndex === "object"
            ? (candidate.notesByIndex as Record<number, string>)
            : {},
        otherSelected: Boolean(candidate.otherSelected),
        otherText: typeof candidate.otherText === "string" ? candidate.otherText : "",
      };
    }
  }
  return result;
}

export function stripModelQuestionContext(answer: string): string {
  return answer.replace(/\r?\n\r?\n\[Question context\][\s\S]*$/, "").trim();
}

export function reconstructSubmittedQuestionsFromNodes(
  nodes: readonly SessionNode[],
  threadId: string,
  branchId: string,
): Record<string, SubmittedQuestionRecord> {
  const records: Record<string, SubmittedQuestionRecord> = {};
  for (const node of nodes) {
    if (node.kind !== "system_note" || node.payload["subtype"] !== "asking_submission") {
      continue;
    }
    const questionId =
      typeof node.payload["questionId"] === "string" && node.payload["questionId"].trim().length > 0
        ? node.payload["questionId"].trim()
        : node.id;
    const rawQuestions = Array.isArray(node.payload["questions"])
      ? (node.payload["questions"] as Array<Pick<AskUserQuestionItem, "id" | "question" | "options" | "multiSelect">>)
      : [];
    const normalizedQuestions = normalizeAskQuestionItems(rawQuestions);
    const rawFormattedAnswer =
      typeof node.payload["answer"] === "string" ? node.payload["answer"] : "";
    const formattedAnswer = stripModelQuestionContext(rawFormattedAnswer);
    const status =
      node.payload["status"] === "skipped" || formattedAnswer.trim().length === 0
        ? "skipped"
        : "submitted";
    const submittedAt =
      typeof node.payload["submittedAt"] === "string"
        ? node.payload["submittedAt"]
        : node.createdAt;
    const selections = parseSelectionsRecord(node.payload["selections"]);

    records[questionId] = {
      id: questionId,
      threadId,
      branchId,
      questions: normalizedQuestions,
      selections,
      formattedAnswer,
      summaryChipText: buildConciseSummaryChipText(formattedAnswer, status),
      status,
      submittedAt,
    };
  }
  return records;
}

export function markWidgetEscalatedOnce(
  tracker: Set<string>,
  scopeKey: string,
  widgetId: string,
): boolean {
  const key = `${scopeKey}:${widgetId}`;
  if (tracker.has(key)) {
    return false;
  }
  tracker.add(key);
  return true;
}
