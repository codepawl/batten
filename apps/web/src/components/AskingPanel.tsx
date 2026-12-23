import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import {
  formatQuestionAnswer,
  type ParsedQuestionPrompt,
} from "../lib/question-parser";
import { ChevronDownIcon, CloseIcon, HelpCircleIcon } from "./Icons";

export function AskingPanel(props: {
  prompt: ParsedQuestionPrompt;
  onSubmit: (formattedAnswer: string) => void;
  onSkip: () => void;
  onDismiss: () => void;
}) {
  const [collapsed, setCollapsed] = createSignal(false);
  const [selectedIndices, setSelectedIndices] = createSignal<number[]>([]);
  const [notesByIndex, setNotesByIndex] = createSignal<Record<number, string>>({});
  const [otherSelected, setOtherSelected] = createSignal(false);
  const [otherText, setOtherText] = createSignal("");
  let otherInputRef: HTMLInputElement | undefined;

  createEffect(() => {
    void props.prompt.id;
    setCollapsed(false);
    setSelectedIndices([]);
    setNotesByIndex({});
    setOtherSelected(false);
    setOtherText("");
  });

  const canSubmit = createMemo(() => {
    if (selectedIndices().length > 0) {
      return true;
    }
    return otherSelected() && otherText().trim().length > 0;
  });

  const togglePresetOption = (optionIndex: number) => {
    if (props.prompt.multiSelect) {
      setSelectedIndices((previous) =>
        previous.includes(optionIndex)
          ? previous.filter((entry) => entry !== optionIndex)
          : [...previous, optionIndex],
      );
      return;
    }
    const alreadySelected = selectedIndices().includes(optionIndex);
    if (alreadySelected) {
      setSelectedIndices([]);
      return;
    }
    setSelectedIndices([optionIndex]);
    setOtherSelected(false);
  };

  const handleOtherFocus = () => {
    setOtherSelected(true);
    if (!props.prompt.multiSelect) {
      setSelectedIndices([]);
    }
  };

  const handleSubmit = () => {
    if (!canSubmit()) {
      return;
    }
    const formatted = formatQuestionAnswer(props.prompt, {
      selectedIndices: selectedIndices(),
      notesByIndex: notesByIndex(),
      otherSelected: otherSelected(),
      otherText: otherText(),
    });
    if (formatted) {
      props.onSubmit(formatted);
    }
  };

  onMount(() => {
    const handleWindowKeyDown = (event: KeyboardEvent) => {
      if (collapsed() || event.metaKey || event.ctrlKey || event.altKey) {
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
        if (digit >= 1 && digit <= props.prompt.options.length) {
          event.preventDefault();
          togglePresetOption(digit);
        } else if (digit === props.prompt.options.length + 1) {
          event.preventDefault();
          handleOtherFocus();
          otherInputRef?.focus();
        }
      }
    };
    window.addEventListener("keydown", handleWindowKeyDown);
    onCleanup(() => window.removeEventListener("keydown", handleWindowKeyDown));
  });

  const otherIndex = () => props.prompt.options.length + 1;

  return (
    <div
      role="region"
      aria-label="Assistant question"
      class="w-full rounded-card border border-line bg-surface shadow-viewport overflow-hidden flex flex-col"
    >
      <div class="px-3.5 py-2.5 flex items-start justify-between gap-3 bg-surface-2/40">
        <div class="flex items-start gap-2.5 min-w-0">
          <span class="relative mt-0.5 shrink-0">
            <HelpCircleIcon class="w-4 h-4 text-muted" />
            <span class="w-1.5 h-1.5 rounded-pill bg-warn absolute -top-0.5 -right-0.5" />
          </span>
          <span class="text-[13px] font-medium text-fg leading-snug">
            {props.prompt.question}
          </span>
        </div>
        <div class="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            aria-label="Toggle question panel"
            aria-expanded={!collapsed()}
            onClick={() => setCollapsed(!collapsed())}
            class="w-6 h-6 rounded-pill text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
          >
            <ChevronDownIcon
              class={`w-3.5 h-3.5 transition-transform duration-150 ${
                collapsed() ? "rotate-180" : ""
              }`}
            />
          </button>
          <button
            type="button"
            aria-label="Dismiss question panel"
            onClick={() => props.onDismiss()}
            class="w-6 h-6 rounded-pill text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
          >
            <CloseIcon class="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <Show when={!collapsed()}>
        <div class="p-2 flex flex-col gap-1">
          <For each={props.prompt.options}>
            {(option) => {
              const isSelected = () => selectedIndices().includes(option.index);
              return (
                <div
                  class={`rounded-control transition-colors ${
                    isSelected()
                      ? "bg-surface-hover ring-1 ring-fg/15"
                      : "hover:bg-surface-2/70"
                  }`}
                >
                  <button
                    type="button"
                    aria-pressed={isSelected()}
                    onClick={() => togglePresetOption(option.index)}
                    class="w-full px-2.5 py-2 flex items-start gap-2.5 text-left"
                  >
                    <span
                      class={`w-5 h-5 rounded-[5px] border text-[11px] font-mono flex items-center justify-center shrink-0 mt-0.5 transition-colors ${
                        isSelected()
                          ? "bg-action text-action-fg border-action"
                          : "bg-surface-2 text-muted border-line"
                      }`}
                    >
                      {option.index}
                    </span>
                    <span class="text-[12.5px] leading-relaxed text-fg flex-1 min-w-0">
                      <Show when={option.recommended}>
                        <span class="font-semibold text-fg mr-1.5">(Recommended)</span>
                      </Show>
                      <span>{option.label}</span>
                    </span>
                  </button>

                  <Show when={isSelected()}>
                    <div class="pl-10 pr-2.5 pb-2">
                      <input
                        type="text"
                        aria-label={`Optional note for option ${option.index}`}
                        placeholder="Add optional note for this choice..."
                        value={notesByIndex()[option.index] ?? ""}
                        onInput={(event) => {
                          const nextValue = event.currentTarget.value;
                          setNotesByIndex((previous) => ({
                            ...previous,
                            [option.index]: nextValue,
                          }));
                        }}
                        onClick={(event) => event.stopPropagation()}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            handleSubmit();
                          }
                        }}
                        class="w-full h-7 rounded-control border border-line bg-surface px-2.5 text-[12px] text-fg placeholder:text-subtle focus:outline-none focus:border-fg"
                      />
                    </div>
                  </Show>
                </div>
              );
            }}
          </For>

          <div
            class={`rounded-control px-2.5 py-2 flex items-center gap-2.5 transition-colors ${
              otherSelected()
                ? "bg-surface-hover ring-1 ring-fg/15"
                : "hover:bg-surface-2/70"
            }`}
          >
            <span
              class={`w-5 h-5 rounded-[5px] border text-[11px] font-mono flex items-center justify-center shrink-0 transition-colors ${
                otherSelected()
                  ? "bg-action text-action-fg border-action"
                  : "bg-surface-2 text-muted border-line"
              }`}
            >
              {otherIndex()}
            </span>
            <input
              ref={otherInputRef}
              type="text"
              aria-label="Other answer"
              placeholder="Other (write your answer)"
              value={otherText()}
              onFocus={handleOtherFocus}
              onInput={(event) => {
                setOtherSelected(true);
                if (!props.prompt.multiSelect) {
                  setSelectedIndices([]);
                }
                setOtherText(event.currentTarget.value);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  handleSubmit();
                }
              }}
              class="flex-1 min-w-0 bg-transparent text-[12.5px] text-fg placeholder:text-subtle focus:outline-none"
            />
          </div>
        </div>

        <div class="px-3 py-2 flex items-center justify-between gap-2 bg-surface-2/35">
          <span class="text-[11px] text-subtle hidden sm:inline">
            Keys 1 to {otherIndex()} to choose, Enter to submit
          </span>
          <div class="flex items-center gap-1.5 ml-auto">
            <button
              type="button"
              onClick={() => props.onSkip()}
              class="px-3 py-1 rounded-pill text-[12px] font-medium text-muted hover:text-fg hover:bg-surface-2 transition-colors"
            >
              Skip
            </button>
            <button
              type="button"
              disabled={!canSubmit()}
              onClick={handleSubmit}
              class="px-3.5 py-1.5 rounded-pill bg-action text-action-fg text-[12px] font-medium disabled:opacity-40 hover:opacity-90 transition-opacity"
            >
              Submit ↵
            </button>
          </div>
        </div>
      </Show>
    </div>
  );
}
