import { createEffect, createSignal, For, Show } from "solid-js";
import type {
  NormalizedAskQuestion,
  QuestionSelectionEntry,
} from "../../lib/types";

export function AskingQuestionCard(props: {
  questionItem: NormalizedAskQuestion;
  questionIndex: number;
  lockedMode: boolean;
  isMultiQuestion: boolean;
  isLastQuestion: boolean;
  canSubmit: boolean;
  selection: () => QuestionSelectionEntry;
  onTogglePresetOption: (questionIndex: number, optionIndex: number) => void;
  onOtherFocus: (questionIndex: number) => void;
  onOtherBlur: (questionIndex: number, currentText: string) => void;
  onUpdateSelection: (
    questionId: string,
    updater: (previous: QuestionSelectionEntry) => QuestionSelectionEntry,
  ) => void;
  onSubmit: (triggeredQuestionIndex: number) => void;
  onGoToQuestion: (nextIndex: number) => void;
  firstUnansweredIndex?: number;
  onSkip?: () => void;
  onPrimaryAction?: () => void;
  onActiveOptionRef?: (element: HTMLButtonElement) => void;
  onActiveOtherInputRef?: (element: HTMLInputElement) => void;
}) {
  const [openNoteKeys, setOpenNoteKeys] = createSignal<Record<string, boolean>>({});
  const noteKey = (optionIndex: number) => `${props.questionItem.id}:${optionIndex}`;
  const closeNote = (optionIndex: number) => {
    const key = noteKey(optionIndex);
    setOpenNoteKeys((previous) => {
      if (!previous[key]) {
        return previous;
      }
      const next = { ...previous };
      delete next[key];
      return next;
    });
  };

  createEffect(() => {
    const questionId = props.questionItem.id;
    const selectedSet = new Set(props.selection().selectedIndices);
    const prefix = `${questionId}:`;
    setOpenNoteKeys((previous) => {
      let changed = false;
      const next: Record<string, boolean> = {};
      for (const [key, isOpen] of Object.entries(previous)) {
        if (!isOpen || !key.startsWith(prefix)) {
          changed = true;
          continue;
        }
        const optionIndex = Number.parseInt(key.slice(prefix.length), 10);
        if (selectedSet.has(optionIndex)) {
          next[key] = true;
        } else {
          changed = true;
        }
      }
      return changed ? next : previous;
    });
  });

  const otherIndex = () => props.questionItem.options.length + 1;
  const isOtherActive = () =>
    props.selection().otherSelected ||
    props.selection().otherText.trim().length > 0;
  const primaryLabel = () =>
    props.canSubmit || !props.isMultiQuestion
      ? "Submit"
      : !props.isLastQuestion
        ? "Next"
        : (props.firstUnansweredIndex ?? -1) >= 0
          ? `Go to Q${(props.firstUnansweredIndex ?? 0) + 1}`
          : "Submit";

  return (
    <div class="rounded-control p-1 flex flex-col gap-1">
      <Show when={props.lockedMode}>
        <div class="px-1.5 py-0.5 flex items-baseline gap-2">
          <Show when={props.isMultiQuestion}>
            <span class="text-[11px] font-mono text-muted shrink-0">
              Q{props.questionIndex + 1}
            </span>
          </Show>
          <span class="text-[12.5px] font-medium text-fg leading-snug">
            {props.questionItem.question}
          </span>
        </div>
      </Show>

      <For each={props.questionItem.options}>
        {(optionItem, optionPosition) => {
          const isSelected = () =>
            props.selection().selectedIndices.includes(optionItem.index);
          const noteValue = () =>
            props.selection().notesByIndex[optionItem.index] ?? "";
          const hasNote = () => noteValue().trim().length > 0;
          const isNoteOpen = () =>
            Boolean(openNoteKeys()[noteKey(optionItem.index)]) || hasNote();
          return (
            <div
              class="batten-asking-option rounded-control"
              data-selected={isSelected() ? "true" : undefined}
              data-interactive={!props.lockedMode ? "true" : undefined}
            >
              <button
                ref={(element) => {
                  if (!props.lockedMode && optionPosition() === 0) {
                    props.onActiveOptionRef?.(element);
                  }
                }}
                type="button"
                disabled={props.lockedMode}
                aria-disabled={props.lockedMode ? "true" : undefined}
                aria-pressed={isSelected()}
                onClick={() =>
                  props.onTogglePresetOption(props.questionIndex, optionItem.index)
                }
                class={`w-full px-2.5 py-1.5 rounded-control flex items-start gap-2.5 text-left transition-colors ${
                  props.lockedMode ? "cursor-default opacity-85" : "cursor-pointer"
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
              <Show when={isSelected() && !props.lockedMode && !isNoteOpen()}>
                <div class="pl-10 pr-2.5 pb-1.5">
                  <button
                    type="button"
                    data-add-note-btn="true"
                    onClick={(event) => {
                      event.stopPropagation();
                      const key = noteKey(optionItem.index);
                      setOpenNoteKeys((previous) => ({ ...previous, [key]: true }));
                    }}
                    class="text-[11.5px] font-medium text-muted hover:text-fg transition-colors cursor-pointer"
                  >
                    + Add note
                  </button>
                </div>
              </Show>
              <Show when={isSelected() && isNoteOpen() && (!props.lockedMode || hasNote())}>
                <div class="pl-10 pr-2.5 pb-2 pt-0.5">
                  <input
                    ref={(element) => {
                      if (!props.lockedMode && openNoteKeys()[noteKey(optionItem.index)]) {
                        queueMicrotask(() => {
                          if (element.isConnected) {
                            element.focus();
                          }
                        });
                      }
                    }}
                    id={`asking-${props.questionItem.id}-note-${optionItem.index}`}
                    name={`asking-${props.questionItem.id}-note-${optionItem.index}`}
                    type="text"
                    disabled={props.lockedMode}
                    readOnly={props.lockedMode}
                    aria-disabled={props.lockedMode ? "true" : undefined}
                    data-locked={props.lockedMode ? "true" : undefined}
                    aria-label={`Optional note for option ${optionItem.index}`}
                    placeholder={
                      props.questionItem.options.length > 1
                        ? `Optional note for option ${optionItem.index}...`
                        : "Add optional note for this choice..."
                    }
                    value={noteValue()}
                    onInput={(event) => {
                      const nextValue = event.currentTarget.value;
                      props.onUpdateSelection(props.questionItem.id, (previous) => ({
                        ...previous,
                        notesByIndex: {
                          ...previous.notesByIndex,
                          [optionItem.index]: nextValue,
                        },
                      }));
                    }}
                    onBlur={(event) => {
                      if (event.currentTarget.value.trim().length === 0) {
                        closeNote(optionItem.index);
                      }
                    }}
                    onClick={(event) => event.stopPropagation()}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") {
                        if (event.currentTarget.value.trim().length === 0) {
                          event.preventDefault();
                          event.stopPropagation();
                          closeNote(optionItem.index);
                        }
                        return;
                      }
                      if (event.key === "Enter") {
                        event.preventDefault();
                        if (props.canSubmit) {
                          props.onSubmit(props.questionIndex);
                        } else if (props.isMultiQuestion && !props.isLastQuestion) {
                          props.onGoToQuestion(props.questionIndex + 1);
                        } else {
                          props.onSubmit(props.questionIndex);
                        }
                      }
                    }}
                    class="batten-asking-note-input w-full h-7 rounded-control bg-surface px-2.5 text-[12px] text-fg placeholder:text-subtle disabled:opacity-75"
                  />
                </div>
              </Show>
            </div>
          );
        }}
      </For>

      <div class="flex items-center gap-2 pt-0.5">
        <div
          class="batten-asking-option flex-1 min-w-0 rounded-control px-2.5 py-1.5 flex items-center gap-2.5"
          data-selected={isOtherActive() ? "true" : undefined}
          data-interactive={!props.lockedMode ? "true" : undefined}
        >
          <span
            class={`w-5 h-5 rounded-[5px] border text-[11px] font-mono flex items-center justify-center shrink-0 transition-colors ${
              isOtherActive()
                ? "bg-action text-action-fg border-action"
                : "bg-surface-2 text-muted border-line"
            }`}
          >
            {otherIndex()}
          </span>
          <input
            ref={(element) => {
              if (!props.lockedMode) {
                props.onActiveOtherInputRef?.(element);
              }
            }}
            id={`asking-${props.questionItem.id}-other`}
            name={`asking-${props.questionItem.id}-other`}
            type="text"
            disabled={props.lockedMode}
            readOnly={props.lockedMode}
            aria-disabled={props.lockedMode ? "true" : undefined}
            data-locked={props.lockedMode ? "true" : undefined}
            aria-label={
              props.isMultiQuestion
                ? `Other answer for question ${props.questionIndex + 1}`
                : "Other answer"
            }
            placeholder="Other (write your answer)"
            value={props.selection().otherText}
            onFocus={() => props.onOtherFocus(props.questionIndex)}
            onBlur={(event) =>
              props.onOtherBlur(props.questionIndex, event.currentTarget.value)
            }
            onInput={(event) => {
              const nextText = event.currentTarget.value;
              const hasText = nextText.trim().length > 0;
              props.onUpdateSelection(props.questionItem.id, (previous) => ({
                ...previous,
                otherSelected: true,
                selectedIndices:
                  hasText && !props.questionItem.multiSelect
                    ? []
                    : previous.selectedIndices,
                otherText: nextText,
              }));
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                if (props.canSubmit) {
                  props.onSubmit(props.questionIndex);
                } else if (props.isMultiQuestion && !props.isLastQuestion) {
                  props.onGoToQuestion(props.questionIndex + 1);
                } else {
                  props.onSubmit(props.questionIndex);
                }
              }
            }}
            class="flex-1 min-w-0 min-h-[28px] py-1 bg-transparent text-[12.5px] text-fg placeholder:text-subtle focus:outline-none focus-visible:outline-none disabled:opacity-75"
          />
        </div>
        <Show when={!props.lockedMode}>
          <div class="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => props.onSkip?.()}
              class="px-3 py-1.5 rounded-pill text-[12px] font-medium text-muted hover:text-fg hover:bg-surface-2 transition-colors cursor-pointer"
            >
              Skip
            </button>
            <button
              type="button"
              disabled={!props.isMultiQuestion && !props.canSubmit}
              onClick={() => props.onPrimaryAction?.()}
              class="px-3.5 py-1.5 rounded-pill bg-action text-action-fg text-[12px] font-medium disabled:opacity-40 hover:opacity-90 transition-opacity cursor-pointer disabled:cursor-default"
            >
              {primaryLabel()}
            </button>
          </div>
        </Show>
      </div>
    </div>
  );
}
