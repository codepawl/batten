import { Show } from "solid-js";
import { classifyTurnError, formatErrorDebugReport, redactSecrets } from "../../lib/turn-errors";
import type { SessionNode } from "../../lib/types";
import { battenStore } from "../../state/store";
import { AlertTriangleIcon, ChevronDownIcon, ChevronRightIcon, CopyIcon } from "../Icons";
import { InlineNoticeBlock } from "../InlineNoticeBlock";
import { TimelineHairlineNotice } from "../TimelineHairlineNotice";

export interface AssistantErrorCardProps {
  assistant: SessionNode | null;
  errorMessage: string;
  modelLabel: string;
  providerLabel: string;
  matchedProfile?: { driver?: string; baseUrl?: string | null };
  debugExpanded: boolean;
  onSetDebugExpanded: (nextExpanded: boolean) => void;
  onRetry: () => void;
}

export function AssistantErrorCard(props: AssistantErrorCardProps) {
  const errorInfo = () => classifyTurnError(props.errorMessage);

  const debugReport = () =>
    formatErrorDebugReport({
      classified: errorInfo(),
      rawMessage: props.errorMessage,
      appVersion: battenStore.state.health?.version,
      buildId: battenStore.state.health?.buildId,
      providerLabel: props.providerLabel,
      providerId: props.assistant?.profileId ?? null,
      driver: props.matchedProfile?.driver ?? null,
      endpoint: props.matchedProfile?.baseUrl ?? null,
      model: props.assistant?.model ?? null,
      threadId: battenStore.state.activeThreadId,
      branchId: battenStore.state.activeBranchId,
      nodeId: props.assistant?.id ?? null,
      timestamp: props.assistant?.createdAt ?? null,
    });

  return (
    <Show
      when={errorInfo().category !== "quota"}
      fallback={
        <TimelineHairlineNotice
          dataNoticeKind="quota"
          icon={<AlertTriangleIcon class="w-3.5 h-3.5 text-warn shrink-0" />}
          message={errorInfo().summary || errorInfo().title}
          actions={
            <>
              <button
                type="button"
                onClick={() => {
                  battenStore.closeAllPopovers("model");
                  battenStore.setState("modelPopoverOpen", true);
                }}
                class="rounded-pill bg-surface-2 hover:bg-surface-hover text-fg px-3 py-1 text-[11.5px] font-medium transition-colors whitespace-nowrap shrink-0"
              >
                Switch model
              </button>
              <button
                type="button"
                onClick={() => battenStore.openSettings("usage")}
                class="rounded-pill hover:bg-surface-2 text-muted hover:text-fg px-2.5 py-1 text-[11.5px] font-medium transition-colors whitespace-nowrap shrink-0"
              >
                Open Usage
              </button>
            </>
          }
        />
      }
    >
      <InlineNoticeBlock
        dataErrorCard
        icon={<AlertTriangleIcon class="w-4 h-4 text-bad shrink-0" />}
        title={errorInfo().title}
        code={errorInfo().code}
        actions={
          <>
            <button
              type="button"
              onClick={props.onRetry}
              class="rounded-pill bg-action text-action-fg px-3.5 py-1.5 text-[12px] font-medium hover:opacity-90 transition-opacity whitespace-nowrap shrink-0"
            >
              Retry
            </button>
            <button
              type="button"
              onClick={() => {
                battenStore.closeAllPopovers("model");
                battenStore.setState("modelPopoverOpen", true);
              }}
              class="rounded-pill bg-surface border border-line hover:bg-surface-hover text-fg px-3 py-1.5 text-[12px] font-medium transition-colors whitespace-nowrap shrink-0"
            >
              Switch model
            </button>
            <Show
              when={
                errorInfo().category === "auth" ||
                errorInfo().category === "endpoint" ||
                errorInfo().category === "network"
              }
            >
              <button
                type="button"
                onClick={() => battenStore.openSettings("providers")}
                class="rounded-pill bg-surface hover:bg-surface-hover text-fg px-3 py-1.5 text-[12px] font-medium transition-colors whitespace-nowrap shrink-0"
              >
                Provider settings
              </button>
            </Show>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard
                  ?.writeText(debugReport())
                  .then(() => battenStore.showToast("Copied debug report"));
              }}
              class="rounded-pill px-2.5 py-1.5 text-[12px] text-muted hover:text-fg hover:bg-surface inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
            >
              <CopyIcon class="w-3.5 h-3.5" />
              <span>Copy debug</span>
            </button>
          </>
        }
      >
        <p class="text-[12.5px] text-fg/85 leading-relaxed break-words">
          {errorInfo().summary}
        </p>
        <p class="text-[12px] text-muted leading-snug">
          {errorInfo().hint} Source: {props.providerLabel}, {props.modelLabel}.
        </p>
        <button
          type="button"
          aria-expanded={props.debugExpanded}
          data-revealed={props.debugExpanded ? "true" : "false"}
          onClick={(event) => {
            const nextExpanded = !props.debugExpanded;
            const cardElement = event.currentTarget.closest("[data-error-card]");
            props.onSetDebugExpanded(nextExpanded);
            if (nextExpanded && cardElement instanceof HTMLElement) {
              window.setTimeout(() => {
                cardElement.scrollIntoView({ block: "nearest" });
              }, 30);
            }
          }}
          class="batten-reveal-host self-start flex items-center gap-1 text-[12px] text-muted hover:text-fg transition-colors"
        >
          <span>Debug details</span>
          <Show when={props.debugExpanded} fallback={<ChevronRightIcon class="w-3.5 h-3.5" />}>
            <ChevronDownIcon class="w-3.5 h-3.5" />
          </Show>
        </button>
        <Show when={props.debugExpanded}>
          <div class="batten-thinking-guide pl-3.5 ml-0.5 py-0.5 font-mono text-[11.5px] leading-relaxed text-fg/85 flex flex-col gap-1.5">
            <div class="grid grid-cols-[92px_minmax(0,1fr)] gap-x-2 gap-y-0.5">
              <span class="text-muted">Code</span>
              <span class="break-words">{errorInfo().code}</span>
              <span class="text-muted">Provider</span>
              <span class="break-words">
                {props.providerLabel}
                {props.assistant?.profileId ? ` (${props.assistant.profileId})` : ""}
              </span>
              <Show when={props.matchedProfile?.driver}>
                <span class="text-muted">Driver</span>
                <span>{props.matchedProfile!.driver}</span>
              </Show>
              <Show when={props.matchedProfile?.baseUrl}>
                <span class="text-muted">Endpoint</span>
                <span class="break-all">{props.matchedProfile!.baseUrl}</span>
              </Show>
              <Show when={props.assistant?.model}>
                <span class="text-muted">Model</span>
                <span class="break-words">{props.assistant!.model}</span>
              </Show>
              <Show when={battenStore.state.activeThreadId}>
                <span class="text-muted">Thread</span>
                <span class="truncate" title={battenStore.state.activeThreadId!}>
                  {battenStore.state.activeThreadId}
                </span>
              </Show>
              <Show when={props.assistant?.id}>
                <span class="text-muted">Node</span>
                <span class="truncate" title={props.assistant!.id}>
                  {props.assistant!.id}
                </span>
              </Show>
              <Show when={props.assistant?.createdAt}>
                <span class="text-muted">Time</span>
                <span class="tabular-nums">{props.assistant!.createdAt}</span>
              </Show>
            </div>
            <Show when={props.errorMessage}>
              <div class="font-mono text-[11px] text-muted whitespace-pre-wrap break-words">
                {redactSecrets(props.errorMessage)}
              </div>
            </Show>
            <button
              type="button"
              onClick={() => {
                battenStore.openInspectorTab("trace");
              }}
              class="self-start text-[11.5px] font-sans text-info hover:underline transition-colors pt-0.5"
            >
              Open Trace panel
            </button>
          </div>
        </Show>
      </InlineNoticeBlock>
    </Show>
  );
}
