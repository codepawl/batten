import { Show } from "solid-js";
import {
  CheckCircleIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  HelpCircleIcon,
} from "../Icons";

export function AskingSummaryChip(props: {
  summaryText: string;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      data-asking-summary-chip="true"
      aria-expanded={props.expanded}
      onClick={() => props.onToggle()}
      class="batten-asking-chip"
    >
      <span class="flex items-center gap-2 min-w-0 flex-1">
        <CheckCircleIcon class="w-3.5 h-3.5 text-ok shrink-0" />
        <span class="text-[12.5px] text-fg truncate">{props.summaryText}</span>
      </span>
      <span class="flex items-center gap-1.5 text-[11.5px] text-muted shrink-0">
        <span>{props.expanded ? "Collapse" : "View"}</span>
        <ChevronDownIcon
          class={`w-3.5 h-3.5 transition-transform duration-150 ${
            props.expanded ? "rotate-180" : ""
          }`}
        />
      </span>
    </button>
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

export function AskingPanelFooter(props: {
  isMultiQuestion: boolean;
  canSubmit: boolean;
  isLastQuestion: boolean;
  otherIndex: number;
  firstUnansweredIndex: number;
  onSkip: () => void;
  onPrimaryAction: () => void;
}) {
  const hintText = () =>
    props.isMultiQuestion
      ? props.canSubmit
        ? `Keys 1 to ${props.otherIndex} to choose, arrow keys to switch, Enter to submit`
        : props.isLastQuestion
          ? `Keys 1 to ${props.otherIndex} to choose, arrow keys to review`
          : `Keys 1 to ${props.otherIndex} to choose, arrow keys to switch, Enter for next`
      : `Keys 1 to ${props.otherIndex} to choose, Enter to submit`;

  const primaryLabel = () =>
    props.canSubmit || !props.isMultiQuestion
      ? "Submit"
      : !props.isLastQuestion
        ? "Next"
        : props.firstUnansweredIndex >= 0
          ? `Go to Q${props.firstUnansweredIndex + 1}`
          : "Submit";

  return (
    <div class="px-3 py-2 flex items-center justify-between gap-2 bg-surface-2/35">
      <span class="text-[11px] text-muted hidden sm:inline">{hintText()}</span>
      <div class="flex items-center gap-1.5 ml-auto">
        <button
          type="button"
          onClick={() => props.onSkip()}
          class="px-3.5 py-1.5 rounded-pill text-[12px] font-medium text-muted hover:text-fg hover:bg-surface-2 transition-colors"
        >
          Skip
        </button>
        <button
          type="button"
          disabled={!props.isMultiQuestion && !props.canSubmit}
          onClick={() => props.onPrimaryAction()}
          class="px-3.5 py-1.5 rounded-pill bg-action text-action-fg text-[12px] font-medium disabled:opacity-40 hover:opacity-90 transition-opacity"
        >
          {primaryLabel()}
        </button>
      </div>
    </div>
  );
}
