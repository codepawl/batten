import { For, Show } from "solid-js";
import { formatWorkedDuration, type TurnStep } from "../../lib/timeline-groups";
import type { SubmittedQuestionRecord } from "../../lib/types";
import { battenStore } from "../../state/store";
import { AskingPanel } from "../AskingPanel";
import { ChevronDownIcon, ChevronRightIcon, CompactIcon, SubagentIcon } from "../Icons";
import { MarkdownBlock } from "../MarkdownBlock";
import { ToolDetailCard } from "./ToolDetailCard";

export interface AssistantStepsListProps {
  steps: TurnStep[];
  workingDirectory?: string;
  scopeSubmitted?: Record<string, SubmittedQuestionRecord>;
  expandedTools: Record<string, boolean>;
  expandedToolDetails: Record<string, boolean>;
  expandedSubagents: Record<string, boolean>;
  onToggleCluster: (stepId: string, currentlyExpanded: boolean) => void;
  onToggleToolDetail: (callId: string) => void;
  onToggleSubagent: (stepId: string) => void;
  onCopy: (text: string) => void;
}

export function AssistantStepsList(props: AssistantStepsListProps) {
  const renderStep = (step: TurnStep) => {
    if (step.kind === "narrative") {
      return <MarkdownBlock markdown={step.text} />;
    }
    if (step.kind === "question_submission") {
      const resolvedRecord = () =>
        props.scopeSubmitted?.[step.record.id] ?? step.record;
      return <AskingPanel submittedRecord={resolvedRecord()} />;
    }
    if (step.kind === "compaction") {
      return (
        <div class="flex items-center gap-2 text-[12px] text-subtle py-0.5">
          <CompactIcon class="w-3.5 h-3.5 shrink-0" />
          <span>{step.summary}</span>
        </div>
      );
    }
    if (step.kind === "subagent") {
      const isExpanded = () => Boolean(props.expandedSubagents[step.id]);
      const isError = step.run.status === "failed";
      return (
        <div class="flex flex-col gap-1">
          <div
            data-revealed={isExpanded() ? "true" : "false"}
            class="batten-reveal-host flex items-center gap-2 text-[12.5px]"
          >
            <button
              type="button"
              aria-expanded={isExpanded()}
              onClick={() => props.onToggleSubagent(step.id)}
              class="flex items-center gap-1.5 text-muted hover:text-fg transition-colors"
            >
              <SubagentIcon class={`w-3.5 h-3.5 shrink-0 ${isError ? "text-bad" : "text-info"}`} />
              <span class="font-medium">
                {step.run.role} {isError ? "failed" : "finished"}
              </span>
              <Show
                when={isExpanded()}
                fallback={<ChevronRightIcon class="batten-hover-reveal w-3.5 h-3.5 text-subtle" />}
              >
                <ChevronDownIcon class="batten-hover-reveal w-3.5 h-3.5 text-subtle" />
              </Show>
            </button>
            <button
              type="button"
              onClick={() => battenStore.openSubagentInspector(step.run.subagentId)}
              class="batten-hover-reveal text-[11.5px] text-info hover:underline transition-colors"
            >
              Open
            </button>
          </div>
          <Show when={isExpanded()}>
            <div class="pl-5 flex flex-col gap-1 text-[12px] text-subtle">
              <div class="flex items-center gap-2">
                <SubagentIcon class="w-3 h-3 text-info shrink-0" />
                <span>{step.run.role} started working</span>
              </div>
              <button
                type="button"
                onClick={() => battenStore.openSubagentInspector(step.run.subagentId)}
                class="flex items-center gap-2 text-left hover:text-fg transition-colors"
              >
                <SubagentIcon class={`w-3 h-3 shrink-0 ${isError ? "text-bad" : "text-info"}`} />
                <span>
                  {step.run.role} {isError ? "failed" : "finished"}
                  {step.run.durationMs
                    ? ` (${formatWorkedDuration(step.run.durationMs)?.replace("Worked for ", "")})`
                    : ""}
                </span>
              </button>
            </div>
          </Show>
        </div>
      );
    }
    const isClusterExpanded = () => props.expandedTools[step.id] ?? false;
    return (
      <div class="flex flex-col gap-1">
        <button
          type="button"
          aria-expanded={isClusterExpanded()}
          data-revealed={isClusterExpanded() ? "true" : "false"}
          onClick={() => props.onToggleCluster(step.id, isClusterExpanded())}
          class="batten-reveal-host self-start min-h-6 py-0.5 flex items-center gap-1 text-[12.5px] text-muted hover:text-fg transition-colors"
        >
          <span>{step.summary}</span>
          <Show
            when={isClusterExpanded()}
            fallback={<ChevronRightIcon class="batten-hover-reveal w-3.5 h-3.5 text-subtle" />}
          >
            <ChevronDownIcon class="batten-hover-reveal w-3.5 h-3.5 text-subtle" />
          </Show>
        </button>
        <Show when={isClusterExpanded()}>
          <div class="pl-4 flex flex-col gap-1.5">
            <For each={step.entries}>
              {(entry) => (
                <ToolDetailCard
                  tool={entry}
                  workingDirectory={props.workingDirectory}
                  expanded={Boolean(props.expandedToolDetails[entry.callId])}
                  onToggle={() => props.onToggleToolDetail(entry.callId)}
                  onCopy={props.onCopy}
                />
              )}
            </For>
          </div>
        </Show>
      </div>
    );
  };

  return (
    <div class="flex flex-col gap-2">
      <For each={props.steps}>{(step) => renderStep(step)}</For>
    </div>
  );
}
