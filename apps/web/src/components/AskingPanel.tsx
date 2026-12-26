import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { WIDGET_MAX_QUESTIONS } from "@batten/protocol";
import {
  formatQuestionAnswer,
  formatQuestionBatchAnswer,
  type ParsedQuestionPrompt,
  type QuestionAnswerSelection,
} from "../lib/question-parser";
import type {
  NormalizedAskQuestion,
  QuestionSelectionEntry,
  SubmittedQuestionRecord,
} from "../lib/types";
import {
  buildConciseSummaryChipText,
  normalizeAskQuestionItems,
} from "../lib/widget-state";
import { CheckCircleIcon, ChevronDownIcon, CloseIcon, HelpCircleIcon } from "./Icons";

export interface AskingPanelSubmitMeta {
  selections: Record<string, QuestionSelectionEntry>;
  questions: NormalizedAskQuestion[];
  summaryChipText: string;
}

const EMPTY_SELECTION: QuestionSelectionEntry = {
  selectedIndices: [],
  notesByIndex: {},
  otherSelected: false,
  otherText: "",
};

function toNormalizedQuestionsFromPrompt(prompt: ParsedQuestionPrompt): NormalizedAskQuestion[] {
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

function isQuestionAnswered(selection: QuestionAnswerSelection | undefined): boolean {
  if (!selection) {
    return false;
  }
  if (selection.selectedIndices.length > 0) {
    return true;
  }
  return selection.otherText.trim().length > 0;
}

export function AskingPanel(props: {
  prompt?: ParsedQuestionPrompt;
  submittedRecord?: SubmittedQuestionRecord | null;
  initialExpanded?: boolean;
  onSubmit?: (formattedAnswer: string, metadata?: AskingPanelSubmitMeta) => void;
  onSkip?: () => void;
  onDismiss?: () => void;
}) {
  const [expanded, setExpanded] = createSignal(Boolean(props.initialExpanded));
  const [collapsedActive, setCollapsedActive] = createSignal(false);
  const [activeQuestionIndex, setActiveQuestionIndex] = createSignal(0);
  const [selectionsById, setSelectionsById] = createSignal<Record<string, QuestionSelectionEntry>>(
    {},
  );
  const [localSubmittedRecord, setLocalSubmittedRecord] =
    createSignal<SubmittedQuestionRecord | null>(null);

  const otherInputRefs: Array<HTMLInputElement | undefined> = [];
  const optionButtonRefs: Array<HTMLButtonElement | undefined> = [];

  const activeRecord = createMemo(
    () => props.submittedRecord ?? localSubmittedRecord(),
  );
  const isLocked = createMemo(() => activeRecord() !== null);

  const normalizedQuestions = createMemo<NormalizedAskQuestion[]>(() => {
    const record = activeRecord();
    if (record && record.questions.length > 0) {
      return record.questions.slice(0, WIDGET_MAX_QUESTIONS);
    }
    if (props.prompt) {
      return toNormalizedQuestionsFromPrompt(props.prompt);
    }
    return normalizeAskQuestionItems([]);
  });

  const isMultiQuestion = createMemo(() => normalizedQuestions().length > 1);

  const effectiveSelections = createMemo<Record<string, QuestionSelectionEntry>>(() => {
    const record = activeRecord();
    if (record) {
      return record.selections;
    }
    return selectionsById();
  });

  const promptResetKey = createMemo(() => {
    const externalRecord = props.submittedRecord;
    if (externalRecord) {
      return `record:${externalRecord.id}:${externalRecord.status}`;
    }
    return `prompt:${props.prompt?.id ?? "none"}`;
  });

  createEffect(() => {
    void promptResetKey();
    if (props.submittedRecord) {
      setExpanded(Boolean(props.initialExpanded));
      setLocalSubmittedRecord(null);
      return;
    }
    setCollapsedActive(false);
    setExpanded(Boolean(props.initialExpanded));
    setActiveQuestionIndex(0);
    setSelectionsById({});
    setLocalSubmittedRecord(null);
  });

  const selectionForQuestion = (questionId: string): QuestionSelectionEntry => {
    return effectiveSelections()[questionId] ?? EMPTY_SELECTION;
  };

  const updateQuestionSelection = (
    questionId: string,
    updater: (previous: QuestionSelectionEntry) => QuestionSelectionEntry,
  ) => {
    if (isLocked()) {
      return;
    }
    setSelectionsById((previousMap) => {
      const currentEntry = previousMap[questionId] ?? EMPTY_SELECTION;
      return {
        ...previousMap,
        [questionId]: updater(currentEntry),
      };
    });
  };

  const canSubmit = createMemo(() => {
    if (isLocked()) {
      return false;
    }
    const questions = normalizedQuestions();
    if (questions.length === 0) {
      return false;
    }
    const map = selectionsById();
    return questions.every((questionItem) => isQuestionAnswered(map[questionItem.id]));
  });

  const togglePresetOption = (questionIndex: number, optionIndex: number) => {
    if (isLocked()) {
      return;
    }
    const questionItem = normalizedQuestions()[questionIndex];
    if (!questionItem) {
      return;
    }
    setActiveQuestionIndex(questionIndex);
    updateQuestionSelection(questionItem.id, (previous) => {
      if (questionItem.multiSelect) {
        const nextIndices = previous.selectedIndices.includes(optionIndex)
          ? previous.selectedIndices.filter((entry) => entry !== optionIndex)
          : [...previous.selectedIndices, optionIndex];
        return { ...previous, selectedIndices: nextIndices };
      }
      const alreadySelected = previous.selectedIndices.includes(optionIndex);
      if (alreadySelected) {
        return { ...previous, selectedIndices: [] };
      }
      return {
        ...previous,
        selectedIndices: [optionIndex],
        otherSelected: false,
      };
    });
  };

  const handleOtherFocus = (questionIndex: number) => {
    setActiveQuestionIndex(questionIndex);
    if (isLocked()) {
      return;
    }
    const questionItem = normalizedQuestions()[questionIndex];
    if (!questionItem) {
      return;
    }
    updateQuestionSelection(questionItem.id, (previous) => ({
      ...previous,
      otherSelected: true,
      selectedIndices: questionItem.multiSelect ? previous.selectedIndices : [],
    }));
  };

  const focusNextUnansweredQuestion = (currentQuestionIndex: number) => {
    const questions = normalizedQuestions();
    const map = selectionsById();
    for (let offset = 1; offset <= questions.length; offset += 1) {
      const candidateIndex = (currentQuestionIndex + offset) % questions.length;
      const candidate = questions[candidateIndex];
      if (candidate && !isQuestionAnswered(map[candidate.id])) {
        setActiveQuestionIndex(candidateIndex);
        const inputTarget = otherInputRefs[candidateIndex] ?? optionButtonRefs[candidateIndex];
        inputTarget?.focus();
        return;
      }
    }
  };

  const handleSubmit = (triggeredQuestionIndex?: number) => {
    if (isLocked()) {
      return;
    }
    const questions = normalizedQuestions();
    if (questions.length === 0) {
      return;
    }
    if (!canSubmit()) {
      if (isMultiQuestion() && typeof triggeredQuestionIndex === "number") {
        focusNextUnansweredQuestion(triggeredQuestionIndex);
      }
      return;
    }

    const currentMap = selectionsById();
    const normalizedMap: Record<string, QuestionSelectionEntry> = {};
    for (const questionItem of questions) {
      const entry = currentMap[questionItem.id] ?? EMPTY_SELECTION;
      const hasOtherText = entry.otherText.trim().length > 0;
      normalizedMap[questionItem.id] = {
        selectedIndices: [...entry.selectedIndices],
        notesByIndex: { ...entry.notesByIndex },
        otherSelected: entry.otherSelected || (hasOtherText && entry.selectedIndices.length === 0),
        otherText: entry.otherText,
      };
    }

    const parserPrompts: ParsedQuestionPrompt[] = questions.map((questionItem) => ({
      id: questionItem.id,
      question: questionItem.question,
      options: questionItem.options,
      multiSelect: questionItem.multiSelect,
      allowFreeText: true,
    }));

    const formatted =
      parserPrompts.length === 1
        ? formatQuestionAnswer(
            parserPrompts[0]!,
            normalizedMap[parserPrompts[0]!.id] ?? EMPTY_SELECTION,
          )
        : formatQuestionBatchAnswer(parserPrompts, normalizedMap);

    if (!formatted) {
      return;
    }

    const summaryChipText = buildConciseSummaryChipText(formatted, "submitted");
    const lockedRecord: SubmittedQuestionRecord = {
      id: props.prompt?.id ?? questions[0]?.id ?? "question",
      threadId: "",
      branchId: "",
      questions,
      selections: normalizedMap,
      formattedAnswer: formatted,
      summaryChipText,
      status: "submitted",
      submittedAt: new Date().toISOString(),
    };
    setLocalSubmittedRecord(lockedRecord);
    setExpanded(false);
    props.onSubmit?.(formatted, {
      selections: normalizedMap,
      questions,
      summaryChipText,
    });
  };

  onMount(() => {
    const handleWindowKeyDown = (event: KeyboardEvent) => {
      if (isLocked() || collapsedActive() || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      const target = event.target as HTMLElement | null;
      const isEditing =
        target !== null &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable);
      if (isEditing) {
        return;
      }
      if (/^[1-9]$/.test(event.key)) {
        const digit = Number.parseInt(event.key, 10);
        const questions = normalizedQuestions();
        const focusedQuestionIndex = Math.min(
          Math.max(0, activeQuestionIndex()),
          Math.max(0, questions.length - 1),
        );
        const currentQuestion = questions[focusedQuestionIndex];
        if (!currentQuestion) {
          return;
        }
        if (digit >= 1 && digit <= currentQuestion.options.length) {
          event.preventDefault();
          togglePresetOption(focusedQuestionIndex, digit);
        } else if (digit === currentQuestion.options.length + 1) {
          event.preventDefault();
          handleOtherFocus(focusedQuestionIndex);
          otherInputRefs[focusedQuestionIndex]?.focus();
        }
      }
    };
    window.addEventListener("keydown", handleWindowKeyDown);
    onCleanup(() => window.removeEventListener("keydown", handleWindowKeyDown));
  });

  const activeSingleOtherIndex = createMemo(() => {
    const focused = normalizedQuestions()[activeQuestionIndex()] ?? normalizedQuestions()[0];
    return (focused?.options.length ?? 0) + 1;
  });

  const renderQuestionsList = (lockedMode: boolean) => (
    <div
      class="p-2 flex flex-col gap-2"
      data-locked={lockedMode ? "true" : undefined}
      aria-disabled={lockedMode ? "true" : undefined}
    >
      <For each={normalizedQuestions()}>
        {(questionItem, questionIndex) => {
          const selection = () => selectionForQuestion(questionItem.id);
          const otherIndex = () => questionItem.options.length + 1;
          const isFocusedQuestion = () =>
            isMultiQuestion() && !lockedMode && activeQuestionIndex() === questionIndex();

          return (
            <div
              onClick={() => {
                if (!lockedMode) {
                  setActiveQuestionIndex(questionIndex());
                }
              }}
              class={`rounded-control p-1.5 flex flex-col gap-1 transition-colors ${
                isFocusedQuestion()
                  ? "bg-surface-2/45 ring-1 ring-line"
                  : ""
              }`}
            >
              <Show when={isMultiQuestion() || lockedMode}>
                <div class="px-1.5 py-0.5 flex items-baseline gap-2">
                  <Show when={isMultiQuestion()}>
                    <span class="text-[11px] font-mono text-muted shrink-0">
                      Q{questionIndex() + 1}
                    </span>
                  </Show>
                  <span class="text-[12.5px] font-medium text-fg leading-snug">
                    {questionItem.question}
                  </span>
                </div>
              </Show>

              <For each={questionItem.options}>
                {(optionItem, optionPosition) => {
                  const isSelected = () =>
                    selection().selectedIndices.includes(optionItem.index);
                  return (
                    <div
                      class={`rounded-control transition-colors ${
                        isSelected()
                          ? "bg-surface-hover ring-1 ring-fg/15"
                          : ""
                      }`}
                    >
                      <button
                        ref={(element) => {
                          if (optionPosition() === 0) {
                            optionButtonRefs[questionIndex()] = element;
                          }
                        }}
                        type="button"
                        disabled={lockedMode}
                        aria-disabled={lockedMode ? "true" : undefined}
                        aria-pressed={isSelected()}
                        onFocus={() => {
                          if (!lockedMode) {
                            setActiveQuestionIndex(questionIndex());
                          }
                        }}
                        onClick={() => togglePresetOption(questionIndex(), optionItem.index)}
                        class={`w-full px-2.5 py-1.5 rounded-control flex items-start gap-2.5 text-left transition-colors ${
                          lockedMode
                            ? "cursor-default opacity-85"
                            : "hover:bg-surface-2/70"
                        }`}
                      >
                        <span
                          class={`w-5 h-5 rounded-[5px] border text-[11px] font-mono flex items-center justify-center shrink-0 mt-0.5 transition-colors ${
                            isSelected()
                              ? "bg-action text-action-fg border-action"
                              : "bg-surface-2 text-muted border-line"
                          }`}
                        >
                          {optionItem.index}
                        </span>
                        <span class="text-[12.5px] leading-relaxed text-fg flex-1 min-w-0">
                          <Show when={optionItem.recommended}>
                            <span class="font-semibold text-fg mr-1.5">(Recommended)</span>
                          </Show>
                          <span>{optionItem.label}</span>
                        </span>
                      </button>
                    </div>
                  );
                }}
              </For>

              <For
                each={questionItem.options.filter(
                  (optionItem) =>
                    selection().selectedIndices.includes(optionItem.index) &&
                    (!lockedMode ||
                      Boolean((selection().notesByIndex[optionItem.index] ?? "").trim())),
                )}
              >
                {(optionItem) => (
                  <div class="pl-10 pr-2.5 py-1">
                    <input
                      id={`asking-${questionItem.id}-note-${optionItem.index}`}
                      name={`asking-${questionItem.id}-note-${optionItem.index}`}
                      type="text"
                      disabled={lockedMode}
                      readOnly={lockedMode}
                      aria-disabled={lockedMode ? "true" : undefined}
                      data-locked={lockedMode ? "true" : undefined}
                      aria-label={`Optional note for option ${optionItem.index}`}
                      placeholder={
                        questionItem.options.length > 1
                          ? `Optional note for option ${optionItem.index}...`
                          : "Add optional note for this choice..."
                      }
                      value={selection().notesByIndex[optionItem.index] ?? ""}
                      onFocus={() => {
                        if (!lockedMode) {
                          setActiveQuestionIndex(questionIndex());
                        }
                      }}
                      onInput={(event) => {
                        const nextValue = event.currentTarget.value;
                        updateQuestionSelection(questionItem.id, (previous) => ({
                          ...previous,
                          notesByIndex: {
                            ...previous.notesByIndex,
                            [optionItem.index]: nextValue,
                          },
                        }));
                      }}
                      onClick={(event) => event.stopPropagation()}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          handleSubmit(questionIndex());
                        }
                      }}
                      class="w-full h-7 rounded-control border border-line bg-surface px-2.5 text-[12px] text-fg placeholder:text-subtle focus:outline-none focus:border-fg disabled:opacity-75"
                    />
                  </div>
                )}
              </For>

              <div
                class={`rounded-control px-2.5 py-1.5 flex items-center gap-2.5 transition-colors ${
                  selection().otherSelected || selection().otherText.trim().length > 0
                    ? "bg-surface-hover ring-1 ring-fg/15"
                    : ""
                }`}
              >
                <span
                  class={`w-5 h-5 rounded-[5px] border text-[11px] font-mono flex items-center justify-center shrink-0 transition-colors ${
                    selection().otherSelected || selection().otherText.trim().length > 0
                      ? "bg-action text-action-fg border-action"
                      : "bg-surface-2 text-muted border-line"
                  }`}
                >
                  {otherIndex()}
                </span>
                <input
                  ref={(element) => {
                    otherInputRefs[questionIndex()] = element;
                  }}
                  id={`asking-${questionItem.id}-other`}
                  name={`asking-${questionItem.id}-other`}
                  type="text"
                  disabled={lockedMode}
                  readOnly={lockedMode}
                  aria-disabled={lockedMode ? "true" : undefined}
                  data-locked={lockedMode ? "true" : undefined}
                  aria-label={
                    isMultiQuestion()
                      ? `Other answer for question ${questionIndex() + 1}`
                      : "Other answer"
                  }
                  placeholder="Other (write your answer)"
                  value={selection().otherText}
                  onFocus={() => handleOtherFocus(questionIndex())}
                  onInput={(event) => {
                    const nextText = event.currentTarget.value;
                    setActiveQuestionIndex(questionIndex());
                    updateQuestionSelection(questionItem.id, (previous) => ({
                      ...previous,
                      otherSelected: true,
                      selectedIndices: questionItem.multiSelect
                        ? previous.selectedIndices
                        : [],
                      otherText: nextText,
                    }));
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      handleSubmit(questionIndex());
                    }
                  }}
                  class="flex-1 min-w-0 min-h-[28px] py-1 bg-transparent text-[12.5px] text-fg placeholder:text-subtle focus:outline-none disabled:opacity-75"
                />
              </div>
            </div>
          );
        }}
      </For>
    </div>
  );

  return (
    <Show
      when={!isLocked()}
      fallback={
        <div
          role="region"
          aria-label="Submitted question summary"
          data-locked="true"
          class="w-full flex flex-col gap-1.5"
        >
          <button
            type="button"
            data-asking-summary-chip="true"
            aria-expanded={expanded()}
            onClick={() => setExpanded((previous) => !previous)}
            class="batten-asking-chip"
          >
            <span class="flex items-center gap-2 min-w-0 flex-1">
              <CheckCircleIcon class="w-3.5 h-3.5 text-ok shrink-0" />
              <span class="text-[12.5px] text-fg truncate">
                {activeRecord()?.summaryChipText ?? "Answered"}
              </span>
            </span>
            <span class="flex items-center gap-1.5 text-[11.5px] text-muted shrink-0">
              <span>{expanded() ? "Collapse" : "View"}</span>
              <ChevronDownIcon
                class={`w-3.5 h-3.5 transition-transform duration-150 ${
                  expanded() ? "rotate-180" : ""
                }`}
              />
            </span>
          </button>

          <Show when={expanded()}>
            <div
              data-locked="true"
              class="w-full rounded-card border border-line bg-surface overflow-hidden flex flex-col"
            >
              {renderQuestionsList(true)}
              <div class="px-3 py-2 flex items-center justify-between gap-2 bg-surface-2/35">
                <span class="text-[11.5px] text-muted">Submitted response (read-only)</span>
                <button
                  type="button"
                  onClick={() => setExpanded(false)}
                  class="px-3 py-1 rounded-pill border border-line text-[12px] font-medium text-fg hover:bg-surface-2 transition-colors"
                >
                  Collapse
                </button>
              </div>
            </div>
          </Show>
        </div>
      }
    >
      <div
        role="region"
        aria-label="Assistant question"
        class="w-full rounded-card border border-line bg-surface shadow-viewport overflow-hidden flex flex-col"
      >
        <div class="px-3.5 py-2.5 flex items-start justify-between gap-3 bg-surface-2/40">
          <div class="flex items-start gap-2.5 min-w-0">
            <span class="mt-0.5 shrink-0">
              <HelpCircleIcon class="w-4 h-4 text-muted" />
            </span>
            <span class="text-[13px] font-medium text-fg leading-snug">
              {isMultiQuestion()
                ? `${normalizedQuestions().length} questions from assistant`
                : (normalizedQuestions()[0]?.question ?? props.prompt?.question ?? "")}
            </span>
          </div>
          <div class="flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              aria-label="Toggle question panel"
              aria-expanded={!collapsedActive()}
              onClick={() => setCollapsedActive(!collapsedActive())}
              class="w-6 h-6 rounded-pill text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
            >
              <ChevronDownIcon
                class={`w-3.5 h-3.5 transition-transform duration-150 ${
                  collapsedActive() ? "rotate-180" : ""
                }`}
              />
            </button>
            <button
              type="button"
              aria-label="Dismiss question panel"
              onClick={() => props.onDismiss?.()}
              class="w-6 h-6 rounded-pill text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
            >
              <CloseIcon class="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <Show when={!collapsedActive()}>
          {renderQuestionsList(false)}

          <div class="px-3 py-2 flex items-center justify-between gap-2 bg-surface-2/35">
            <span class="text-[11px] text-muted hidden sm:inline">
              Keys 1 to {activeSingleOtherIndex()} to choose, Enter to submit
            </span>
            <div class="flex items-center gap-1.5 ml-auto">
              <button
                type="button"
                onClick={() => props.onSkip?.()}
                class="px-3.5 py-1.5 rounded-pill text-[12px] font-medium text-muted hover:text-fg hover:bg-surface-2 transition-colors"
              >
                Skip
              </button>
              <button
                type="button"
                disabled={!canSubmit()}
                onClick={() => handleSubmit()}
                class="px-3.5 py-1.5 rounded-pill bg-action text-action-fg text-[12px] font-medium disabled:opacity-40 hover:opacity-90 transition-opacity"
              >
                Submit
              </button>
            </div>
          </div>
        </Show>
      </div>
    </Show>
  );
}
