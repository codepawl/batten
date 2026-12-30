import { For, Show } from "solid-js";
import type { NormalizedAskQuestion, SubmittedQuestionRecord } from "../../lib/types";
import { stripModelQuestionContext } from "../../lib/widget-state";
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  HelpCircleIcon,
} from "../Icons";

function formatCleanSummaryAnswer(
  question: NormalizedAskQuestion,
  record: SubmittedQuestionRecord | null,
  fallbackText: string,
): string {
  if (!record || record.status === "skipped") {
    return "Skipped";
  }
  const selection = record.selections[question.id];
  if (selection) {
    const parts: string[] = [];
    for (const selectedIndex of [...selection.selectedIndices].sort((a, b) => a - b)) {
      const option = question.options.find((entry) => entry.index === selectedIndex);
      if (option) {
        parts.push(`${option.recommended ? "(Recommended) " : ""}${option.label}`);
      }
    }
    const otherTrimmed = selection.otherText.trim();
    if (otherTrimmed.length > 0) {
      parts.push(otherTrimmed);
    }
    if (parts.length > 0) {
      return parts.join(", ");
    }
  }
  const cleaned = stripModelQuestionContext(record.formattedAnswer || fallbackText)
    .replace(/^Selected:\s*/i, "")
    .replace(/^Selected option \d+:\s*/i, "")
    .replace(/^-\s*Option \d+:\s*/gim, "")
    .replace(/^-\s*Other:\s*/gim, "")
    .replace(/^Answered:\s*/i, "")
    .trim();
  return cleaned || fallbackText || "Answered";
}

export function AskingSummaryChip(props: {
  record?: SubmittedQuestionRecord | null;
  summaryText: string;
  expanded: boolean;
  onToggle: () => void;
}) {
  const questions = () => props.record?.questions ?? [];
  const countLabel = () => {
    const count = Math.max(1, questions().length);
    return count === 1 ? "1 question" : `${count} questions`;
  };
  const fallbackAnswer = () =>
    props.record?.status === "skipped"
      ? "Skipped"
      : stripModelQuestionContext(props.record?.formattedAnswer || props.summaryText)
          .replace(/^Answered:\s*/i, "")
          .trim() || "Answered";

  return (
    <div class="w-full rounded-card border border-line bg-surface overflow-hidden flex flex-col text-left">
      <button
        type="button"
        data-asking-summary-chip="true"
        aria-expanded={props.expanded}
        onClick={() => props.onToggle()}
        class="w-full px-3 py-1.5 bg-surface-2/40 hover:bg-surface-2/70 flex items-center justify-between gap-2 transition-colors cursor-pointer"
      >
        <span class="flex items-center gap-1.5 min-w-0">
          <HelpCircleIcon class="w-3.5 h-3.5 text-muted shrink-0" />
          <span class="text-[11.5px] font-medium text-muted truncate">{countLabel()}</span>
        </span>
        <span class="flex items-center gap-1 text-[11px] text-muted shrink-0">
          <span>{props.expanded ? "Hide" : "View"}</span>
          <ChevronDownIcon
            class={`w-3.5 h-3.5 transition-transform duration-150 ${
              props.expanded ? "rotate-180" : ""
            }`}
          />
        </span>
      </button>
      <div class="px-3 py-2 flex flex-col gap-2">
        <Show
          when={questions().length > 0}
          fallback={
            <span class="text-[12.5px] text-muted leading-relaxed">{fallbackAnswer()}</span>
          }
        >
          <For each={questions()}>
            {(question) => (
              <div class="flex flex-col gap-0.5 min-w-0">
                <span class="text-[12.5px] font-medium text-fg leading-snug">
                  {question.question}
                </span>
                <span class="text-[12.5px] text-muted leading-relaxed">
                  {formatCleanSummaryAnswer(question, props.record ?? null, props.summaryText)}
                </span>
              </div>
            )}
          </For>
        </Show>
      </div>
    </div>
  );
}

export function AskingPanelHeader(props: {
  questionText: string;
  isMultiQuestion: boolean;
  safeActiveIndex: number;
  questionCount: number;
  isFirstQuestion: boolean;
  isLastQuestion: boolean;
  collapsedActive: boolean;
  onPrev: () => void;
  onNext: () => void;
  onToggleCollapse: () => void;
  onDismiss: () => void;
}) {
  return (
    <div class="px-3.5 py-2.5 flex items-start justify-between gap-3 bg-surface-2/40">
      <div class="flex items-start gap-2.5 min-w-0 flex-1">
        <span class="mt-0.5 shrink-0">
          <HelpCircleIcon class="w-4 h-4 text-muted" />
        </span>
        <span class="text-[13px] font-medium text-fg leading-snug">
          {props.questionText}
        </span>
      </div>
      <div class="flex items-center gap-0.5 shrink-0">
        <Show when={props.isMultiQuestion}>
          <div
            role="group"
            aria-label="Question navigation"
            class="flex items-center gap-0.5 mr-1"
          >
            <button
              type="button"
              data-asking-chrome="true"
              aria-label="Previous question"
              disabled={props.isFirstQuestion}
              onClick={() => props.onPrev()}
              class="w-6 h-6 rounded-pill text-muted hover:text-fg hover:bg-surface-2 disabled:opacity-35 disabled:hover:bg-transparent flex items-center justify-center transition-colors"
            >
              <ChevronLeftIcon class="w-3.5 h-3.5" />
            </button>
            <span
              aria-label={`Question ${props.safeActiveIndex + 1} of ${props.questionCount}`}
              class="px-1 text-[11.5px] font-mono tabular-nums text-muted select-none"
            >
              {props.safeActiveIndex + 1} / {props.questionCount}
            </span>
            <button
              type="button"
              data-asking-chrome="true"
              aria-label="Next question"
              disabled={props.isLastQuestion}
              onClick={() => props.onNext()}
              class="w-6 h-6 rounded-pill text-muted hover:text-fg hover:bg-surface-2 disabled:opacity-35 disabled:hover:bg-transparent flex items-center justify-center transition-colors"
            >
              <ChevronRightIcon class="w-3.5 h-3.5" />
            </button>
          </div>
        </Show>
        <button
          type="button"
          data-asking-chrome="true"
          aria-label="Toggle question panel"
          aria-expanded={!props.collapsedActive}
          onClick={() => props.onToggleCollapse()}
          class="w-6 h-6 rounded-pill text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
        >
          <ChevronDownIcon
            class={`w-3.5 h-3.5 transition-transform duration-150 ${
              props.collapsedActive ? "rotate-180" : ""
            }`}
          />
        </button>
        <button
          type="button"
          data-asking-chrome="true"
          aria-label="Dismiss question panel"
          onClick={() => props.onDismiss()}
          class="w-6 h-6 rounded-pill text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
        >
          <CloseIcon class="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
