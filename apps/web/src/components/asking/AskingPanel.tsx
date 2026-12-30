import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { WIDGET_MAX_QUESTIONS } from "@batten/protocol";
import {
  formatQuestionAnswer,
  formatQuestionAnswerForModel,
  formatQuestionBatchAnswer,
  type ParsedQuestionPrompt,
} from "../../lib/question-parser";
import type {
  NormalizedAskQuestion,
  QuestionSelectionEntry,
  SubmittedQuestionRecord,
} from "../../lib/types";
import {
  buildConciseSummaryChipText,
  normalizeAskQuestionItems,
} from "../../lib/widget-state";
import {
  EMPTY_SELECTION,
  isQuestionAnswered,
  toNormalizedQuestionsFromPrompt,
  type AskingPanelSubmitMeta,
} from "./helpers";
import {
  AskingPanelHeader,
  AskingSummaryChip,
} from "./AskingPanelChrome";
import { AskingQuestionCard } from "./QuestionCard";

export type { AskingPanelSubmitMeta };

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

  let activeOtherInputRef: HTMLInputElement | undefined;
  let activeOptionButtonRef: HTMLButtonElement | undefined;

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
  const safeActiveIndex = createMemo(() => {
    const count = normalizedQuestions().length;
    if (count === 0) {
      return 0;
    }
    return Math.min(Math.max(0, activeQuestionIndex()), count - 1);
  });
  const activeQuestion = createMemo(
    () => normalizedQuestions()[safeActiveIndex()] ?? normalizedQuestions()[0],
  );
  const isFirstQuestion = createMemo(() => safeActiveIndex() <= 0);
  const isLastQuestion = createMemo(
    () => safeActiveIndex() >= Math.max(0, normalizedQuestions().length - 1),
  );
  const firstUnansweredIndex = createMemo(() => {
    const questions = normalizedQuestions();
    const map = selectionsById();
    for (let offset = 1; offset <= questions.length; offset += 1) {
      const candidateIndex = (safeActiveIndex() + offset) % questions.length;
      const candidate = questions[candidateIndex];
      if (candidate && !isQuestionAnswered(map[candidate.id])) {
        return candidateIndex;
      }
    }
    return -1;
  });

  const goToQuestion = (nextIndex: number, focusControl = false) => {
    const count = normalizedQuestions().length;
    if (count === 0) {
      return;
    }
    const clamped = Math.min(Math.max(0, nextIndex), count - 1);
    setActiveQuestionIndex(clamped);
    if (focusControl) {
      queueMicrotask(() => {
        (activeOptionButtonRef ?? activeOtherInputRef)?.focus();
      });
    }
  };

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
        otherSelected: previous.otherText.trim().length > 0,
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
    }));
  };

  const handleOtherBlur = (questionIndex: number, currentText: string) => {
    if (isLocked() || currentText.trim().length > 0) {
      return;
    }
    const questionItem = normalizedQuestions()[questionIndex];
    if (!questionItem) {
      return;
    }
    updateQuestionSelection(questionItem.id, (previous) =>
      previous.otherText.trim().length > 0
        ? previous
        : { ...previous, otherSelected: false },
    );
  };

  const focusNextUnansweredQuestion = (currentQuestionIndex: number) => {
    const questions = normalizedQuestions();
    const map = selectionsById();
    for (let offset = 1; offset <= questions.length; offset += 1) {
      const candidateIndex = (currentQuestionIndex + offset) % questions.length;
      const candidate = questions[candidateIndex];
      if (candidate && !isQuestionAnswered(map[candidate.id])) {
        goToQuestion(candidateIndex, true);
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
        otherSelected: hasOtherText || entry.otherSelected,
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

    const modelAnswer = formatQuestionAnswerForModel(
      parserPrompts,
      normalizedMap,
      formatted,
    );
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
      modelAnswer,
    });
  };

  const handlePrimaryAction = () => {
    if (isLocked()) {
      return;
    }
    if (canSubmit()) {
      handleSubmit(safeActiveIndex());
      return;
    }
    if (isMultiQuestion()) {
      if (!isLastQuestion()) {
        goToQuestion(safeActiveIndex() + 1);
        return;
      }
      focusNextUnansweredQuestion(safeActiveIndex());
    }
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
      if (event.key === "Enter" && !event.shiftKey) {
        if (target?.closest('button[data-asking-chrome="true"]')) {
          return;
        }
        if (canSubmit() || isMultiQuestion()) {
          event.preventDefault();
          handlePrimaryAction();
        }
        return;
      }
      if (isMultiQuestion() && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
        event.preventDefault();
        const delta = event.key === "ArrowLeft" ? -1 : 1;
        goToQuestion(safeActiveIndex() + delta);
        return;
      }
      if (/^[1-9]$/.test(event.key)) {
        const digit = Number.parseInt(event.key, 10);
        const currentQuestionIndex = safeActiveIndex();
        const currentQuestion = normalizedQuestions()[currentQuestionIndex];
        if (!currentQuestion) {
          return;
        }
        if (digit >= 1 && digit <= currentQuestion.options.length) {
          event.preventDefault();
          togglePresetOption(currentQuestionIndex, digit);
        } else if (digit === currentQuestion.options.length + 1) {
          event.preventDefault();
          handleOtherFocus(currentQuestionIndex);
          activeOtherInputRef?.focus();
        }
      }
    };
    window.addEventListener("keydown", handleWindowKeyDown);
    onCleanup(() => window.removeEventListener("keydown", handleWindowKeyDown));
  });

  const renderCard = (
    questionItem: NormalizedAskQuestion,
    questionIndex: number,
    lockedMode: boolean,
  ) => (
    <AskingQuestionCard
      questionItem={questionItem}
      questionIndex={questionIndex}
      lockedMode={lockedMode}
      isMultiQuestion={isMultiQuestion()}
      isLastQuestion={isLastQuestion()}
      canSubmit={canSubmit()}
      selection={() => selectionForQuestion(questionItem.id)}
      onTogglePresetOption={togglePresetOption}
      onOtherFocus={handleOtherFocus}
      onOtherBlur={handleOtherBlur}
      onUpdateSelection={updateQuestionSelection}
      onSubmit={handleSubmit}
      onGoToQuestion={goToQuestion}
      firstUnansweredIndex={firstUnansweredIndex()}
      onSkip={() => props.onSkip?.()}
      onPrimaryAction={handlePrimaryAction}
      onActiveOptionRef={(element) => {
        activeOptionButtonRef = element;
      }}
      onActiveOtherInputRef={(element) => {
        activeOtherInputRef = element;
      }}
    />
  );

  const renderQuestionsList = (lockedMode: boolean) => (
    <div
      class="p-2 flex flex-col gap-2"
      data-locked={lockedMode ? "true" : undefined}
      aria-disabled={lockedMode ? "true" : undefined}
    >
      <Show
        when={!lockedMode && isMultiQuestion()}
        fallback={
          <For each={normalizedQuestions()}>
            {(questionItem, questionIndex) =>
              renderCard(questionItem, questionIndex(), lockedMode)
            }
          </For>
        }
      >
        <Show when={activeQuestion()}>
          {(currentQuestion) =>
            renderCard(currentQuestion(), safeActiveIndex(), false)
          }
        </Show>
      </Show>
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
          <AskingSummaryChip
            record={activeRecord()}
            summaryText={activeRecord()?.summaryChipText ?? "Answered"}
            expanded={expanded()}
            onToggle={() => setExpanded((previous) => !previous)}
          />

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
        <AskingPanelHeader
          questionText={activeQuestion()?.question ?? props.prompt?.question ?? ""}
          isMultiQuestion={isMultiQuestion()}
          safeActiveIndex={safeActiveIndex()}
          questionCount={normalizedQuestions().length}
          isFirstQuestion={isFirstQuestion()}
          isLastQuestion={isLastQuestion()}
          collapsedActive={collapsedActive()}
          onPrev={() => goToQuestion(safeActiveIndex() - 1)}
          onNext={() => goToQuestion(safeActiveIndex() + 1)}
          onToggleCollapse={() => setCollapsedActive(!collapsedActive())}
          onDismiss={() => props.onDismiss?.()}
        />

        <Show when={!collapsedActive()}>
          {renderQuestionsList(false)}
        </Show>
      </div>
    </Show>
  );
}
