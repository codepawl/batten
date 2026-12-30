import type { ApprovalRequest } from "@batten/protocol";
import { For, Show } from "solid-js";
import { classifyToolCategory, tokenizeShellLine } from "../../lib/timeline-groups";
import type { StreamingTurnState } from "../../lib/types";
import { battenStore } from "../../state/store";
import { FileTypeIcon } from "../FileTypeIcon";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CompactIcon,
  GlobeIcon,
  SubagentIcon,
  TerminalIcon,
} from "../Icons";
import { ProviderLogo, resolveModelBrand } from "../ProviderLogo";
import { StreamingMarkdown } from "../StreamingMarkdown";
import { StreamingThinkingPanel } from "./StreamingThinkingPanel";
import { summarizeToolTarget } from "./timeline-mapper";

export interface StreamingTurnViewProps {
  live: StreamingTurnState;
  persistedTrailingCallIds: Set<string>;
  activeApprovals: ApprovalRequest[];
  reasoningOverride: boolean | null;
  onSetReasoningOverride: (value: boolean) => void;
  expandedToolDetails: Record<string, boolean>;
  onToggleToolDetail: (detailKey: string) => void;
}

export function StreamingTurnView(props: StreamingTurnViewProps) {
  const visibleTools = () => {
    const persisted = props.persistedTrailingCallIds;
    const tools = props.live.tools;
    if (persisted.size === 0) {
      return tools;
    }
    return tools.filter(
      (tool) => tool.status === "running" || !persisted.has(tool.callId),
    );
  };
  const activeTool = () =>
    visibleTools().find((tool) => tool.status === "running") ?? null;
  const hasReasoning = () => props.live.reasoning.trim().length > 0;
  const hasText = () => props.live.text.length > 0;
  const isThinkingExpanded = () => {
    if (props.reasoningOverride !== null) {
      return props.reasoningOverride;
    }
    return hasReasoning() && !hasText();
  };
  const isActivelyWorking = () => !hasText() || Boolean(activeTool());
  const streamingProfileId = () =>
    props.live.profileId ?? battenStore.state.selectedProfileId;
  const streamingModel = () =>
    props.live.model ?? battenStore.state.selectedModel;
  const streamingBrand = () => {
    const profileId = streamingProfileId();
    const matched = (battenStore.state.providers?.profiles ?? []).find(
      (entry) => entry.id === profileId,
    );
    return resolveModelBrand(streamingModel(), matched, profileId);
  };
  const statusLabel = () => {
    const tool = activeTool();
    if (tool) {
      return `Running ${tool.toolName}`;
    }
    if (hasText()) {
      return "Thought process";
    }
    return "Thinking";
  };

  return (
    <div class="pb-3.5 flex flex-col gap-2 w-full" data-streaming-turn="true">
      <Show when={!hasText() || hasReasoning() || activeTool()}>
        <Show
          when={hasReasoning()}
          fallback={
            <div class="flex items-center gap-2 text-[12.5px]">
              <ProviderLogo
                brand={streamingBrand()}
                class={`w-3.5 h-3.5 text-fg/85 shrink-0 ${isActivelyWorking() ? "batten-breath" : ""}`}
              />
              <span class={isActivelyWorking() ? "batten-shimmer-text" : "text-muted"}>
                {statusLabel()}
              </span>
            </div>
          }
        >
          <button
            type="button"
            data-revealed={isThinkingExpanded() ? "true" : "false"}
            onClick={() => props.onSetReasoningOverride(!isThinkingExpanded())}
            class="batten-reveal-host self-start flex items-center gap-2 text-[12px] text-muted hover:text-fg transition-colors"
          >
            <Show when={isActivelyWorking()}>
              <ProviderLogo
                brand={streamingBrand()}
                class="w-3.5 h-3.5 text-fg/85 shrink-0 batten-breath"
              />
            </Show>
            <span class={isActivelyWorking() ? "batten-shimmer-text" : "text-muted"}>
              {statusLabel()}
            </span>
            <Show
              when={isThinkingExpanded()}
              fallback={<ChevronRightIcon class="batten-hover-reveal w-3.5 h-3.5" />}
            >
              <ChevronDownIcon class="batten-hover-reveal w-3.5 h-3.5" />
            </Show>
          </button>
        </Show>
      </Show>
      <Show when={hasReasoning() && isThinkingExpanded()}>
        <StreamingThinkingPanel
          turnId={props.live.turnId}
          reasoning={props.live.reasoning}
          active={isActivelyWorking()}
        />
      </Show>
      <Show when={(props.live.compactedCount ?? 0) > 0}>
        <div class="flex items-center gap-2 text-[12px] text-subtle">
          <CompactIcon class="w-3.5 h-3.5 shrink-0" />
          <span>Context automatically compacted</span>
        </div>
      </Show>
      <Show when={props.live.subagents.length > 0}>
        <div class="flex flex-col gap-1">
          <For each={props.live.subagents}>
            {(run) => (
              <button
                type="button"
                onClick={() => battenStore.openSubagentInspector(run.subagentId)}
                class="self-start flex items-center gap-1.5 text-[12.5px] text-muted hover:text-fg transition-colors"
              >
                <SubagentIcon class={`w-3.5 h-3.5 shrink-0 ${run.status === "failed" ? "text-bad" : "text-info"}`} />
                <span>
                  {run.role}{" "}
                  {run.status === "started"
                    ? "started working"
                    : run.status === "failed"
                      ? "failed"
                      : "finished"}
                </span>
              </button>
            )}
          </For>
        </div>
      </Show>
      <Show when={visibleTools().length > 0}>
        <div class="pl-4 flex flex-col gap-1">
          <For each={visibleTools()}>
            {(tool) => {
              const category = () => classifyToolCategory(tool.toolName);
              const isRunning = () => tool.status === "running";
              const isBlocked = () => tool.status === "blocked";
              const isError = () => tool.status === "error" || tool.status === "blocked";
              const targetText = () => summarizeToolTarget(tool.arguments) || tool.summary;
              const isWaitingApproval = () => {
                if (!isRunning()) {
                  return false;
                }
                const pending = props.activeApprovals;
                if (pending.length === 0) {
                  return false;
                }
                const cmd = typeof tool.arguments["command"] === "string"
                  ? tool.arguments["command"]
                  : "";
                const exactMatch = pending.some(
                  (approvalRequest) =>
                    approvalRequest.toolName === tool.toolName &&
                    (!approvalRequest.command || !cmd || approvalRequest.command === cmd),
                );
                if (exactMatch) {
                  return true;
                }
                const runningTools = visibleTools().filter(
                  (entry) => entry.status === "running",
                );
                const lastRunning = runningTools[runningTools.length - 1];
                return Boolean(lastRunning && lastRunning.callId === tool.callId);
              };
              const verb = () => {
                if (isWaitingApproval()) {
                  return "Waiting for approval";
                }
                const kind = category();
                if (isError()) {
                  if (kind === "command") {
                    return isBlocked() ? "Command blocked" : "Command failed";
                  }
                  return isBlocked() ? "Blocked" : "Failed";
                }
                if (kind === "file_edit") return isRunning() ? "Editing" : "Edited";
                if (kind === "command") return isRunning() ? "Running" : "Ran";
                if (kind === "web_search") return isRunning() ? "Searching" : "Searched";
                if (kind === "file_read") return isRunning() ? "Reading" : "Read";
                return tool.toolName;
              };
              const detailKey = `live-tool:${tool.callId}`;
              const detailText = () => tool.outputTail.trim() || (isError() ? tool.summary.trim() : "");
              const hasDetail = () => detailText().length > 0;
              const isExpanded = () => Boolean(props.expandedToolDetails[detailKey]);
              const errorPreviewLine = () => {
                if (!isError() || isExpanded()) {
                  return "";
                }
                const source = detailText();
                if (!source) {
                  return "";
                }
                const firstMeaningful = source
                  .split(/\r?\n/)
                  .map((line) => line.trim())
                  .find((line) => line.length > 0);
                return firstMeaningful ?? "";
              };
              const rightStatusLabel = () => {
                if (isRunning()) {
                  return "";
                }
                if (isBlocked()) {
                  return "blocked";
                }
                if (tool.status === "error") {
                  return tool.exitCode !== null && tool.exitCode !== undefined
                    ? `exit ${tool.exitCode}`
                    : "failed";
                }
                return "ok";
              };
              const iconColorClass = () => {
                if (isError()) {
                  return "text-bad";
                }
                if (isWaitingApproval()) {
                  return "text-warn";
                }
                return category() === "other" || category() === "mcp"
                  ? "text-subtle"
                  : "text-info";
              };
              const verbClass = () => {
                if (isWaitingApproval()) {
                  return "text-warn font-medium";
                }
                if (isError()) {
                  return "text-bad font-medium";
                }
                if (isRunning()) {
                  return "batten-shimmer-text";
                }
                return "text-muted";
              };
              return (
                <div class="flex flex-col gap-0.5 min-w-0">
                  <button
                    type="button"
                    disabled={!hasDetail()}
                    aria-expanded={hasDetail() ? isExpanded() : undefined}
                    onClick={() => {
                      if (hasDetail()) {
                        props.onToggleToolDetail(detailKey);
                      }
                    }}
                    data-revealed={isExpanded() ? "true" : "false"}
                    class={`batten-reveal-host py-0.5 px-1 -mx-1 rounded-control flex items-center gap-2 text-[12px] text-left w-fit max-w-full min-w-0 transition-colors ${
                      hasDetail()
                        ? "hover:bg-surface-hover/60 cursor-pointer"
                        : "cursor-default"
                    }`}
                  >
                    <span
                      class={
                        isRunning() && !isWaitingApproval()
                          ? "batten-breath inline-flex shrink-0"
                          : "inline-flex shrink-0"
                      }
                    >
                      <Show when={category() === "file_edit" || category() === "file_read"}>
                        <FileTypeIcon
                          path={targetText()}
                          class="w-3.5 h-3.5 shrink-0"
                        />
                      </Show>
                      <Show when={category() === "command"}>
                        <TerminalIcon class={`w-3.5 h-3.5 shrink-0 ${iconColorClass()}`} />
                      </Show>
                      <Show when={category() === "web_search"}>
                        <GlobeIcon class={`w-3.5 h-3.5 shrink-0 ${iconColorClass()}`} />
                      </Show>
                      <Show when={category() === "other" || category() === "mcp"}>
                        <TerminalIcon class={`w-3.5 h-3.5 shrink-0 ${iconColorClass()}`} />
                      </Show>
                    </span>
                    <Show when={!isRunning()}>
                      <span
                        class={`font-mono text-[11px] shrink-0 ${
                          tool.status === "ok" ? "text-ok" : "text-bad"
                        }`}
                      >
                        {rightStatusLabel()}
                      </span>
                    </Show>
                    <span class="inline-flex items-baseline gap-1.5 min-w-0 flex-1 leading-snug">
                      <span class={`text-[12px] leading-snug shrink-0 ${verbClass()}`}>
                        {verb()}
                      </span>
                      <span
                        class={`font-mono text-[11.5px] leading-snug batten-truncate-baseline min-w-0 ${
                          isError() ? "text-bad/90" : "text-fg/85"
                        }`}
                        title={targetText()}
                      >
                        {targetText()}
                      </span>
                    </span>
                    <Show when={hasDetail()}>
                      <Show
                        when={isExpanded()}
                        fallback={<ChevronRightIcon class="batten-hover-reveal w-3.5 h-3.5 text-subtle shrink-0" />}
                      >
                        <ChevronDownIcon class="batten-hover-reveal w-3.5 h-3.5 text-subtle shrink-0" />
                      </Show>
                    </Show>
                  </button>
                  <Show when={errorPreviewLine()}>
                    <div
                      class="pl-6 font-mono text-[11px] leading-snug text-bad/85 truncate"
                      title={errorPreviewLine()}
                    >
                      {errorPreviewLine()}
                    </div>
                  </Show>
                  <Show when={hasDetail() && isExpanded()}>
                    <div class="batten-thinking-guide pl-3.5 ml-1.5 py-0.5 font-mono text-[11.5px] leading-[1.6] overflow-y-auto overflow-x-hidden max-h-48 whitespace-pre-wrap break-words batten-scroll-contain">
                      <Show
                        when={category() === "command"}
                        fallback={
                          <div class={isError() ? "text-bad/90" : "text-fg/85"}>
                            {detailText()}
                          </div>
                        }
                      >
                        <For each={detailText().split(/\r?\n/)}>
                          {(line) => {
                            const tokens = tokenizeShellLine(line);
                            return (
                              <div>
                                <For each={tokens}>
                                  {(token) => (
                                    <span class={`batten-shell-tone-${token.tone}`}>
                                      {token.text}
                                    </span>
                                  )}
                                </For>
                              </div>
                            );
                          }}
                        </For>
                      </Show>
                    </div>
                  </Show>
                </div>
              );
            }}
          </For>
        </div>
      </Show>
      <Show when={props.live.text}>
        <StreamingMarkdown markdown={props.live.text} active={true} />
      </Show>
      <Show when={!activeTool() && (hasText() || visibleTools().length > 0)}>
        <div class="flex items-center gap-2 text-[12.5px] pt-0.5" data-live-thinking="true">
          <ProviderLogo
            brand={streamingBrand()}
            class="w-3.5 h-3.5 text-fg/85 shrink-0 batten-breath"
          />
          <span class="batten-shimmer-text">Thinking</span>
        </div>
      </Show>
    </div>
  );
}
