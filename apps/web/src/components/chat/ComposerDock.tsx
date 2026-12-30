import { For, Show, type Accessor } from "solid-js";
import type { ParsedQuestionPrompt } from "../../lib/question-parser";
import type { ThreadRecord } from "../../lib/types";
import {
  buildConciseSummaryChipText,
  normalizeAskQuestionItems,
} from "../../lib/widget-state";
import { battenStore } from "../../state/store";
import { AskingPanel } from "../AskingPanel";
import { AlertTriangleIcon, CloseIcon } from "../Icons";
import { LiveActivityBar } from "../LiveActivityBar";
import { PromptComposer } from "../PromptComposer";
import { SwarmBoardCard } from "../SwarmBoardCard";

export interface ComposerDockProps {
  activeThread: Accessor<ThreadRecord | null>;
  activeQuestionPrompt: Accessor<ParsedQuestionPrompt | null>;
  isStreaming: Accessor<boolean>;
}

export function ComposerDock(props: ComposerDockProps) {
  const handleQuestionSubmit = (
    currentPrompt: ParsedQuestionPrompt,
    formattedAnswer: string,
    metadata?: Parameters<
      NonNullable<Parameters<typeof AskingPanel>[0]["onSubmit"]>
    >[1],
  ) => {
    const nativeQuestion = battenStore.state.pendingNativeQuestion;
    if (nativeQuestion && currentPrompt.id === `native:${nativeQuestion.questionId}`) {
      void battenStore.submitNativeQuestionAnswer(nativeQuestion, formattedAnswer, {
        selections: metadata?.selections,
        questions: metadata?.questions,
        summaryChipText: metadata?.summaryChipText,
        status: "submitted",
        modelAnswer: metadata?.modelAnswer,
      });
      return;
    }
    const threadId = battenStore.state.activeThreadId;
    const branchId = battenStore.state.activeBranchId || "main";
    if (threadId) {
      const fallbackQuestions = normalizeAskQuestionItems(
        (currentPrompt.questions && currentPrompt.questions.length > 0
          ? currentPrompt.questions
          : [currentPrompt]
        ).map((questionItem) => ({
          id: questionItem.id,
          question: questionItem.question,
          options: questionItem.options.map((optionItem) => optionItem.label),
          multiSelect: questionItem.multiSelect,
        })),
      );
      battenStore.recordSubmittedQuestion({
        id: currentPrompt.id,
        threadId,
        branchId,
        questions: metadata?.questions ?? fallbackQuestions,
        selections: metadata?.selections ?? {},
        formattedAnswer,
        summaryChipText:
          metadata?.summaryChipText ??
          buildConciseSummaryChipText(formattedAnswer, "submitted"),
        status: "submitted",
        submittedAt: new Date().toISOString(),
      });
    }
    battenStore.dismissQuestionNode(currentPrompt.id);
    void battenStore.submitPrompt(formattedAnswer);
  };

  const handleQuestionSkip = (currentPrompt: ParsedQuestionPrompt) => {
    const nativeQuestion = battenStore.state.pendingNativeQuestion;
    if (nativeQuestion && currentPrompt.id === `native:${nativeQuestion.questionId}`) {
      void battenStore.submitNativeQuestionAnswer(nativeQuestion, "", {
        status: "skipped",
        summaryChipText: buildConciseSummaryChipText("", "skipped"),
      });
      return;
    }
    battenStore.dismissQuestionNode(currentPrompt.id);
  };

  return (
    <div class="px-4 sm:px-6 pb-3.5 pt-1 shrink-0 relative">
      <div class="w-full max-w-[var(--batten-chat-width,680px)] mx-auto flex flex-col gap-2">
        <Show when={props.activeQuestionPrompt()}>
          {(prompt) => (
            <AskingPanel
              prompt={prompt()}
              onSubmit={(formattedAnswer, metadata) =>
                handleQuestionSubmit(prompt(), formattedAnswer, metadata)
              }
              onSkip={() => handleQuestionSkip(prompt())}
              onDismiss={() => handleQuestionSkip(prompt())}
            />
          )}
        </Show>
        <LiveActivityBar threadId={props.activeThread()?.id ?? null} />
        <SwarmBoardCard threadId={props.activeThread()?.id ?? null} />
        <PromptComposer
          placement="top"
          workingDirectory={() => props.activeThread()?.workingDirectory ?? ""}
          isStreaming={props.isStreaming}
          topBanner={
            <>
              <Show when={battenStore.state.connectionState !== "connected"}>
                <div class="rounded-t-[inherit] bg-surface-2/70 px-4 py-2 flex items-center gap-2 text-[12px] text-fg">
                  <AlertTriangleIcon class="w-3.5 h-3.5 text-warn shrink-0" />
                  <span>
                    Disconnected from host | Reconnecting ({battenStore.state.reconnectSeconds}s)...
                  </span>
                </div>
              </Show>

              <Show when={battenStore.getQueuedPrompts(props.activeThread()?.id).length > 0}>
                <div
                  data-queue-tray="true"
                  class={`bg-surface-2/70 px-3 py-1.5 flex flex-col gap-1 text-[12px] ${
                    battenStore.state.connectionState === "connected" ? "rounded-t-[inherit]" : ""
                  }`}
                >
                  <For each={battenStore.getQueuedPrompts(props.activeThread()?.id)}>
                    {(queuedItem) => (
                      <div class="flex items-center justify-between gap-2 min-w-0">
                        <span class="text-muted truncate min-w-0">
                          <span class="text-subtle font-medium">Queued</span>{" "}
                          {queuedItem.text}
                        </span>
                        <div class="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={battenStore.isInterruptingThread(props.activeThread()?.id)}
                            onClick={() => {
                              const threadId = props.activeThread()?.id;
                              if (threadId) {
                                void battenStore.interruptAndSendPrompt(
                                  threadId,
                                  queuedItem.text,
                                  queuedItem.id,
                                );
                              }
                            }}
                            class="rounded-pill bg-surface hover:bg-surface-hover px-2 py-0.5 text-[11px] font-medium text-fg whitespace-nowrap transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            Send now
                          </button>
                          <button
                            type="button"
                            aria-label="Remove queued message"
                            title="Remove queued message"
                            onClick={() => {
                              const threadId = props.activeThread()?.id;
                              if (threadId) {
                                battenStore.removeQueuedPrompt(threadId, queuedItem.id);
                              }
                            }}
                            class="w-6 h-6 rounded-control text-muted hover:text-fg hover:bg-surface-hover flex items-center justify-center shrink-0 transition-colors"
                          >
                            <CloseIcon class="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    )}
                  </For>
                </div>
              </Show>
            </>
          }
        />
      </div>
    </div>
  );
}
