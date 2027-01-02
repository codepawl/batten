import { formatModelDisplayName } from "@batten/protocol";
import { createMemo, For, Show } from "solid-js";
import { formatWorkedDuration } from "../../lib/timeline-groups";
import type { SessionNode, SubmittedQuestionRecord, ThreadRecord } from "../../lib/types";
import { battenStore } from "../../state/store";
import { AskingPanel } from "../AskingPanel";
import { CapabilityCardList } from "../CapabilityCardList";
import { ChatWidgetHost } from "../ChatWidgetHost";
import {
  AlertTriangleIcon,
  CheckCircleIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  FileIcon,
  RetryIcon,
  UndoIcon,
} from "../Icons";
import { InlineNoticeBlock } from "../InlineNoticeBlock";
import { MarkdownBlock } from "../MarkdownBlock";
import { resolveModelBrand } from "../ProviderLogo";
import { TimelineHairlineNotice } from "../TimelineHairlineNotice";
import { AssistantErrorCard } from "./AssistantErrorCard";
import { AssistantFooterBar } from "./AssistantFooterBar";
import { AssistantStepsList } from "./AssistantStepsList";
import { RESUME_CONTINUE_PROMPT, type TimelineItem } from "./timeline-mapper";

export interface AssistantGroupRowProps {
  item: Extract<TimelineItem, { kind: "assistant_group" }>;
  activeThread: ThreadRecord | null;
  activeScopeKey: string;
  canResume: boolean;
  providerDisplayName: (profileId: string | null) => string;
  expandedTools: Record<string, boolean>;
  expandedToolDetails: Record<string, boolean>;
  expandedSubagents: Record<string, boolean>;
  expandedWorked: Record<string, boolean>;
  expandedChecks: Record<string, boolean>;
  expandedReasoning: Record<string, boolean>;
  expandedErrorDebug: Record<string, boolean>;
  openForkMenuNodeId: string | null;
  expandedReceiptNodeIds: Record<string, boolean>;
  onToggleCluster: (stepId: string, currentlyExpanded: boolean) => void;
  onToggleToolDetail: (callId: string) => void;
  onToggleSubagent: (stepId: string) => void;
  onToggleWorked: (groupId: string, currentlyExpanded: boolean) => void;
  onToggleChecks: (groupId: string, currentlyExpanded: boolean) => void;
  onToggleReasoning: (groupId: string) => void;
  onSetErrorDebugExpanded: (groupId: string, nextExpanded: boolean) => void;
  onToggleForkMenu: (nodeId: string) => void;
  onCloseForkMenu: (nodeId: string) => void;
  onToggleReceipt: (nodeId: string) => void;
  onCopy: (text: string) => void;
}

export function AssistantGroupRow(props: AssistantGroupRowProps) {
  const assistant = () => props.item.assistantNode;
  const text = () => {
    const node = assistant();
    return node ? String(node.payload["text"] ?? "") : "";
  };
  const reasoning = () => {
    const node = assistant();
    return node ? String(node.payload["reasoning"] ?? "") : "";
  };
  const errorMessage = () => {
    const node = assistant();
    return node ? String(node.payload["errorMessage"] ?? "").trim() : "";
  };
  const isFailed = () => {
    const node = assistant();
    const status = node ? String(node.payload["status"] ?? "completed") : "completed";
    return status === "failed" || errorMessage().length > 0;
  };
  const workedLabel = () => {
    const node = assistant();
    return node
      ? formatWorkedDuration(
          typeof node.payload["durationMs"] === "number"
            ? node.payload["durationMs"]
            : null,
        )
      : null;
  };
  const providerLabel = () => props.providerDisplayName(assistant()?.profileId ?? null);
  const modelLabel = () => {
    const node = assistant();
    return node?.model ? formatModelDisplayName(node.model) : providerLabel();
  };
  const matchedProfile = () =>
    (battenStore.state.providers?.profiles ?? []).find(
      (entry) => entry.id === assistant()?.profileId,
    );
  const modelBrand = () =>
    resolveModelBrand(assistant()?.model, matchedProfile(), assistant()?.profileId);
  const isMessageMenuOpen = () => {
    const node = assistant();
    return Boolean(
      node &&
        battenStore.state.contextMenu?.kind === "message" &&
        battenStore.state.contextMenu?.messageNodeId === node.id,
    );
  };

  const findPrecedingUserNode = (): SessionNode | null => {
    const nodes = battenStore.state.nodes;
    const node = assistant();
    if (node) {
      const assistantIndex = nodes.findIndex((entry) => entry.id === node.id);
      if (assistantIndex > 0) {
        for (let index = assistantIndex - 1; index >= 0; index -= 1) {
          const candidate = nodes[index];
          if (candidate?.kind === "user_message" && !Boolean(candidate.payload["hidden"])) {
            return candidate;
          }
        }
      }
    }
    return (
      [...nodes]
        .reverse()
        .find((entry) => entry.kind === "user_message" && !Boolean(entry.payload["hidden"])) ??
      null
    );
  };

  const totalAdds = () =>
    props.item.diffs.reduce((sum, entry) => sum + Number(entry.payload["additions"] ?? 0), 0);
  const totalDels = () =>
    props.item.diffs.reduce((sum, entry) => sum + Number(entry.payload["deletions"] ?? 0), 0);
  const hasSteps = () => props.item.steps.length > 0;
  const defaultWorkedExpanded = () =>
    props.item.steps.length <= 2 && props.item.toolCalls.length <= 3;
  const isWorkedExpanded = () =>
    props.expandedWorked[props.item.id] ?? defaultWorkedExpanded();
  const isReasonExpanded = () => Boolean(props.expandedReasoning[props.item.id]);

  const inlineSubmittedQuestionIds = createMemo(() => {
    const ids = new Set<string>();
    for (const step of props.item.steps) {
      if (step.kind === "question_submission") {
        ids.add(step.record.id);
      }
    }
    return ids;
  });

  const groupSubmittedQuestions = createMemo(() => {
    const scopeSubmitted =
      battenStore.state.submittedQuestionsByScope[props.activeScopeKey] ?? {};
    const inlineIds = inlineSubmittedQuestionIds();
    const recordsById = new Map<string, SubmittedQuestionRecord>();
    for (const record of props.item.submittedQuestions) {
      if (inlineIds.has(record.id)) {
        continue;
      }
      const enriched = scopeSubmitted[record.id];
      recordsById.set(record.id, enriched ?? record);
    }
    const node = assistant();
    if (node && scopeSubmitted[node.id] && !inlineIds.has(node.id)) {
      recordsById.set(node.id, scopeSubmitted[node.id]!);
    }
    return Array.from(recordsById.values());
  });

  return (
    <div class="group flex flex-col gap-2.5 w-full">
      <Show when={workedLabel() && hasSteps()}>
        <button
          type="button"
          aria-expanded={isWorkedExpanded()}
          data-revealed={isWorkedExpanded() ? "true" : "false"}
          onClick={() => props.onToggleWorked(props.item.id, isWorkedExpanded())}
          class="batten-reveal-host self-start min-h-6 py-0.5 flex items-center gap-1 text-[12px] text-muted hover:text-fg transition-colors"
        >
          <span>{workedLabel()}</span>
          <Show
            when={isWorkedExpanded()}
            fallback={<ChevronRightIcon class="batten-hover-reveal w-3.5 h-3.5" />}
          >
            <ChevronDownIcon class="batten-hover-reveal w-3.5 h-3.5" />
          </Show>
        </button>
      </Show>

      <Show when={reasoning().trim().length > 0}>
        <div class="flex flex-col gap-1">
          <button
            type="button"
            data-revealed={isReasonExpanded() ? "true" : "false"}
            onClick={() => props.onToggleReasoning(props.item.id)}
            class="batten-reveal-host self-start min-h-6 py-0.5 flex items-center gap-1 text-[12px] text-muted hover:text-fg transition-colors"
          >
            <span>Thought process</span>
            <Show
              when={isReasonExpanded()}
              fallback={<ChevronRightIcon class="batten-hover-reveal w-3.5 h-3.5" />}
            >
              <ChevronDownIcon class="batten-hover-reveal w-3.5 h-3.5" />
            </Show>
          </button>
          <Show when={isReasonExpanded()}>
            <div class="batten-thinking-guide pl-3.5 ml-1.5 py-0.5">
              <MarkdownBlock
                markdown={reasoning()}
                class="batten-thinking-prose"
                loadingLabel="Formatting thought process..."
                loadingLines={3}
              />
            </div>
          </Show>
        </div>
      </Show>

      <Show when={hasSteps() && (!workedLabel() || isWorkedExpanded())}>
        <AssistantStepsList
          steps={props.item.steps}
          workingDirectory={props.activeThread?.workingDirectory}
          scopeSubmitted={battenStore.state.submittedQuestionsByScope[props.activeScopeKey] ?? {}}
          expandedTools={props.expandedTools}
          expandedToolDetails={props.expandedToolDetails}
          expandedSubagents={props.expandedSubagents}
          onToggleCluster={props.onToggleCluster}
          onToggleToolDetail={props.onToggleToolDetail}
          onToggleSubagent={props.onToggleSubagent}
          onCopy={props.onCopy}
        />
      </Show>

      <Show when={text().trim().length > 0}>
        <MarkdownBlock markdown={text()} />
      </Show>

      <Show when={props.item.widgets.length > 0}>
        <div class="flex flex-col gap-2.5">
          <For each={props.item.widgets}>
            {(widgetEntry) => {
              const escalatedEntry = () =>
                (
                  battenStore.state.escalatedWidgetsByScope[props.activeScopeKey] ?? []
                ).find((entry) => entry.widgetId === widgetEntry.widget.widgetId);
              return (
                <ChatWidgetHost
                  widget={widgetEntry.widget}
                  mode="inline"
                  surroundingText={text()}
                  escalated={Boolean(escalatedEntry())}
                  escalationReasonLabel={escalatedEntry()?.reasonLabel ?? null}
                  onEscalate={(reason, metrics) => {
                    const threadId = battenStore.state.activeThreadId;
                    if (!threadId) {
                      return;
                    }
                    battenStore.escalateWidget(
                      threadId,
                      battenStore.state.activeBranchId || "main",
                      widgetEntry.widget,
                      reason,
                      {
                        openInspector: true,
                        measuredHeight: metrics?.height,
                        measuredWidth: metrics?.width,
                        surroundingText: text(),
                      },
                    );
                  }}
                  onOpenInspector={(widget) =>
                    battenStore.openWidgetInspector(widget, { surroundingText: text() })
                  }
                  onActionPrompt={(promptText) => void battenStore.submitPrompt(promptText)}
                />
              );
            }}
          </For>
        </div>
      </Show>

      <Show when={groupSubmittedQuestions().length > 0}>
        <div class="flex flex-col gap-2">
          <For each={groupSubmittedQuestions()}>
            {(submittedRecord) => (
              <AskingPanel submittedRecord={submittedRecord} />
            )}
          </For>
        </div>
      </Show>

      <Show when={isFailed()}>
        <AssistantErrorCard
          assistant={assistant()}
          errorMessage={errorMessage()}
          modelLabel={modelLabel()}
          providerLabel={providerLabel()}
          matchedProfile={matchedProfile()}
          debugExpanded={Boolean(props.expandedErrorDebug[props.item.id])}
          onSetDebugExpanded={(nextExpanded) =>
            props.onSetErrorDebugExpanded(props.item.id, nextExpanded)
          }
          onRetry={() => {
            const targetUser = findPrecedingUserNode();
            if (targetUser) {
              void battenStore.submitPrompt(String(targetUser.payload["text"] ?? ""), {
                retryFromUserNodeId: targetUser.id,
              });
            }
          }}
        />
      </Show>

      <Show when={props.item.scheduleReports && props.item.scheduleReports.length > 0}>
        <For each={props.item.scheduleReports}>
          {(reportNode) => (
            <InlineNoticeBlock
              icon={<ClockIcon class="w-3.5 h-3.5 text-muted shrink-0" />}
              title={String(reportNode.payload["label"] ?? "Scheduled update")}
              code={
                typeof reportNode.payload["model"] === "string"
                  ? `isolated (${reportNode.payload["model"]})`
                  : "isolated"
              }
            >
              <div class="text-[12.5px] text-fg leading-relaxed whitespace-pre-wrap">
                {String(reportNode.payload["text"] ?? "")}
              </div>
            </InlineNoticeBlock>
          )}
        </For>
      </Show>

      <Show when={props.item.interruptedNote}>
        {(note) => {
          const message = () => {
            const raw = String(note().payload["message"] ?? "").trim();
            if (raw) {
              return raw;
            }
            return note().payload["reason"] === "user_stopped"
              ? "Response stopped"
              : "Response interrupted when batten restarted";
          };
          return (
            <TimelineHairlineNotice
              dataNoticeKind="turn_interrupted"
              icon={<AlertTriangleIcon class="w-3.5 h-3.5 text-muted shrink-0" />}
              message={message()}
              actions={
                <Show when={props.canResume}>
                  <button
                    type="button"
                    onClick={() =>
                      void battenStore.submitPrompt(RESUME_CONTINUE_PROMPT, {
                        hiddenUserPrompt: true,
                      })
                    }
                    class="rounded-pill bg-surface-2 hover:bg-surface-hover text-fg px-3 py-1 text-[11.5px] font-medium transition-colors whitespace-nowrap shrink-0"
                  >
                    Resume
                  </button>
                </Show>
              }
            />
          );
        }}
      </Show>

      <Show when={props.item.diffs.length > 0}>
        <InlineNoticeBlock
          compact
          icon={<FileIcon class="w-4 h-4 text-muted shrink-0" />}
          title={
            <span class="inline-flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[12.5px] leading-none">
              <span class="font-medium text-fg whitespace-nowrap">
                Edited {props.item.diffs.length} {props.item.diffs.length === 1 ? "file" : "files"}
              </span>
              <span class="inline-flex items-baseline gap-1.5 whitespace-nowrap">
                <span class="font-mono text-[12px] font-medium tabular-nums text-ok">
                  +{totalAdds()}
                </span>
                <span class="font-mono text-[12px] font-medium tabular-nums text-bad">
                  -{totalDels()}
                </span>
              </span>
            </span>
          }
          trailing={
            <>
              <button
                type="button"
                onClick={() => {
                  if (battenStore.state.activeThreadId) {
                    battenStore.confirmUndoChanges(battenStore.state.activeThreadId);
                  }
                }}
                class="h-7 rounded-pill px-2.5 text-[12px] font-sans font-medium leading-none text-muted hover:text-fg hover:bg-surface inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
              >
                <UndoIcon class="w-3.5 h-3.5 shrink-0" />
                <span>Undo</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  battenStore.openInspectorTab("diff");
                }}
                class="h-7 rounded-pill bg-surface hover:bg-surface-hover px-3 text-[12px] font-sans font-medium leading-none text-fg inline-flex items-center transition-colors whitespace-nowrap"
              >
                View changes
              </button>
            </>
          }
        />
      </Show>

      <Show when={props.item.verifyReport && props.item.verifyReport.results.length > 0}>
        {(() => {
          const report = () => props.item.verifyReport!;
          const passedCount = () => report().results.filter((entry) => entry.passed).length;
          const totalCount = () => report().results.length;
          const isExpanded = () => props.expandedChecks[props.item.id] ?? !report().passed;
          return (
            <InlineNoticeBlock
              compact
              class="batten-reveal-host"
              icon={
                <Show
                  when={report().passed}
                  fallback={<AlertTriangleIcon class="w-4 h-4 text-bad shrink-0" />}
                >
                  <CheckCircleIcon class="w-4 h-4 text-ok shrink-0" />
                </Show>
              }
              title={
                <button
                  type="button"
                  aria-expanded={isExpanded()}
                  data-revealed={isExpanded() ? "true" : "false"}
                  onClick={() => props.onToggleChecks(props.item.id, isExpanded())}
                  class="flex items-center gap-2 min-w-0 text-left text-[12.5px]"
                >
                  <span class={report().passed ? "text-fg" : "text-bad"}>
                    {report().passed
                      ? `Checks passed (${passedCount()}/${totalCount()})`
                      : `${totalCount() - passedCount()} of ${totalCount()} checks failed`}
                  </span>
                  <Show when={report().source === "auto_detected"}>
                    <span class="text-[11px] font-normal text-subtle shrink-0">Auto-detected</span>
                  </Show>
                  <Show
                    when={isExpanded()}
                    fallback={<ChevronRightIcon class="batten-hover-reveal w-3.5 h-3.5 text-muted shrink-0" />}
                  >
                    <ChevronDownIcon class="batten-hover-reveal w-3.5 h-3.5 text-muted shrink-0" />
                  </Show>
                </button>
              }
              trailing={
                <>
                  <Show when={report().source === "auto_detected" && battenStore.state.activeThreadId}>
                    <button
                      type="button"
                      onClick={() => {
                        if (battenStore.state.activeThreadId) {
                          void battenStore.saveDetectedVerifyConfig(battenStore.state.activeThreadId);
                        }
                      }}
                      class="h-7 rounded-pill bg-surface hover:bg-surface-hover px-2.5 text-[11.5px] font-medium leading-none text-fg inline-flex items-center whitespace-nowrap transition-colors"
                    >
                      Save verify.toml
                    </button>
                  </Show>
                  <button
                    type="button"
                    aria-label="Re-run checks"
                    title="Re-run checks"
                    disabled={battenStore.state.verifyRunning || !battenStore.state.activeThreadId}
                    onClick={() => {
                      if (battenStore.state.activeThreadId) {
                        void battenStore.triggerVerify(battenStore.state.activeThreadId);
                      }
                    }}
                    class="batten-hover-reveal w-7 h-7 rounded-control text-muted hover:text-fg hover:bg-surface disabled:opacity-50 flex items-center justify-center transition-colors"
                  >
                    <RetryIcon class="w-3.5 h-3.5" />
                  </button>
                </>
              }
            >
              <Show when={isExpanded()}>
                <div class="batten-thinking-guide pl-3.5 ml-0.5 py-0.5 flex flex-col gap-1.5">
                  <For each={report().results}>
                    {(check) => (
                      <div class="flex flex-col gap-1 text-[12px]">
                        <div class="flex items-center justify-between gap-2">
                          <span class="font-medium text-fg">{check.name}</span>
                          <span class={`font-mono text-[11px] ${check.passed ? "text-ok" : "text-bad"}`}>
                            {check.passed ? "pass" : "fail"} ({Math.round(check.durationMs)}ms)
                          </span>
                        </div>
                        <Show when={!check.passed && check.outputTail}>
                          <pre class="font-mono text-[11px] text-muted overflow-auto max-h-36 whitespace-pre-wrap break-words">
                            {check.outputTail}
                          </pre>
                        </Show>
                      </div>
                    )}
                  </For>
                </div>
              </Show>
            </InlineNoticeBlock>
          );
        })()}
      </Show>

      <Show when={props.item.capabilitySuggestions && props.item.capabilitySuggestions.length > 0}>
        <CapabilityCardList
          capabilityIds={props.item.capabilitySuggestions!}
          threadId={battenStore.state.activeThreadId}
        />
      </Show>

      <Show when={assistant()}>
        {(node) => (
          <AssistantFooterBar
            assistant={node()}
            text={text()}
            modelLabel={modelLabel()}
            modelBrand={modelBrand()}
            activeThread={props.activeThread}
            isMessageMenuOpen={isMessageMenuOpen()}
            isForkMenuOpen={props.openForkMenuNodeId === node().id}
            onToggleForkMenu={() => props.onToggleForkMenu(node().id)}
            onCloseForkMenu={() => props.onCloseForkMenu(node().id)}
            receiptExpanded={Boolean(props.expandedReceiptNodeIds[node().id])}
            onToggleReceipt={() => props.onToggleReceipt(node().id)}
            onCopy={props.onCopy}
            findPrecedingUserNode={findPrecedingUserNode}
          />
        )}
      </Show>
    </div>
  );
}
