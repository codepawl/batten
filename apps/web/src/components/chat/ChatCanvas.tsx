import { formatProviderDisplayName } from "@batten/protocol";
import { createVirtualizer } from "@tanstack/solid-virtual";
import { createEffect, createMemo, createSignal, For, Match, onCleanup, Show, Switch } from "solid-js";
import { buildWidgetScopeKey } from "../../lib/widget-state";
import { battenStore } from "../../state/store";
import { ArrowDownIcon } from "../Icons";
import { TurnRail, type TurnRailEntry } from "../TurnRail";
import { ApprovalCardList } from "./ApprovalCardList";
import { AssistantGroupRow } from "./AssistantGroupRow";
import { ComposerDock } from "./ComposerDock";
import { EmptyThreadState } from "./EmptyThreadState";
import { HandoffNodeRow } from "./HandoffNodeRow";
import { InlineTaskChecklistCard } from "./InlineTaskChecklistCard";
import { StreamingTurnView } from "./StreamingTurnView";
import {
  buildTurnRailEntries,
  focusComposerEditor,
  groupNodesIntoTimeline,
  resolveActiveQuestionPrompt,
} from "./timeline-mapper";
import { useChatAutoScroll } from "./use-chat-autoscroll";
import { UserMessageRow } from "./UserMessageRow";

export function ChatCanvas() {
  let scrollElementRef: HTMLDivElement | undefined;
  let contentWrapperRef: HTMLDivElement | undefined;
  let previousThreadId: string | null | undefined;
  let previousBranchId: string | null | undefined;
  let previousTurnId: string | null = null;
  let previousUserMessageCount = 0;
  let previousApprovalSignature = "";
  let previousQuestionKey: string | null = null;

  // All expand/collapse state maps live here so virtualizer row recycling preserves them.
  const [expandedHandoffs, setExpandedHandoffs] = createSignal<Record<string, boolean>>({});
  const [expandedTools, setExpandedTools] = createSignal<Record<string, boolean>>({});
  const [expandedToolDetails, setExpandedToolDetails] = createSignal<Record<string, boolean>>({});
  const [expandedSubagents, setExpandedSubagents] = createSignal<Record<string, boolean>>({});
  const [expandedWorked, setExpandedWorked] = createSignal<Record<string, boolean>>({});
  const [expandedChecks, setExpandedChecks] = createSignal<Record<string, boolean>>({});
  const [expandedReasoning, setExpandedReasoning] = createSignal<Record<string, boolean>>({});
  const [expandedErrorDebug, setExpandedErrorDebug] = createSignal<Record<string, boolean>>({});
  const [openForkMenuNodeId, setOpenForkMenuNodeId] = createSignal<string | null>(null);
  const [expandedReceiptNodeIds, setExpandedReceiptNodeIds] = createSignal<Record<string, boolean>>({});
  const [streamingReasoningOverride, setStreamingReasoningOverride] = createSignal<boolean | null>(
    null,
  );
  const [activeTurnIndex, setActiveTurnIndex] = createSignal(0);
  const [highlightedNodeId, setHighlightedNodeId] = createSignal<string | null>(null);
  let highlightTimer: ReturnType<typeof setTimeout> | null = null;

  createEffect(() => {
    void battenStore.state.streamingTurn?.turnId;
    setStreamingReasoningOverride(null);
  });

  const isStreaming = createMemo(() => Boolean(battenStore.state.streamingTurn));
  const activeThread = createMemo(
    () =>
      battenStore.state.threads.find((entry) => entry.id === battenStore.state.activeThreadId) ??
      null,
  );
  const timelineItems = createMemo(() => groupNodesIntoTimeline(battenStore.state.nodes));

  const persistedTrailingCallIds = createMemo(() => {
    const items = timelineItems();
    const lastItem = items[items.length - 1];
    if (!lastItem || lastItem.kind !== "assistant_group" || lastItem.assistantNode !== null) {
      return new Set<string>();
    }
    return new Set(lastItem.toolCalls.map((tool) => tool.callId));
  });

  createEffect(() => {
    const thread = activeThread();
    if (
      thread &&
      timelineItems().length === 0 &&
      !battenStore.isScratchDirectory(thread.workingDirectory) &&
      !battenStore.state.gitShipStatus
    ) {
      void battenStore.refreshGitShipStatus(thread.id);
    }
  });

  const turnRailEntries = createMemo<TurnRailEntry[]>(() =>
    buildTurnRailEntries(timelineItems()),
  );

  const virtualizer = createVirtualizer({
    get count() {
      return timelineItems().length;
    },
    getScrollElement: () => scrollElementRef ?? null,
    getItemKey: (index) => {
      const entry = timelineItems()[index];
      return entry ? `${entry.kind}:${entry.id}` : index;
    },
    estimateSize: () => 72,
    measureElement: (element, entry) => {
      const box = entry?.borderBoxSize?.[0];
      if (box) {
        return Math.ceil(box.blockSize);
      }
      return Math.ceil(element.getBoundingClientRect().height);
    },
    overscan: 8,
  });

  const activeApprovals = createMemo(() =>
    battenStore.state.pendingApprovals.filter(
      (entry) => entry.threadId === battenStore.state.activeThreadId,
    ),
  );

  const activeScopeKey = createMemo(() =>
    buildWidgetScopeKey(
      battenStore.state.activeThreadId,
      battenStore.state.activeBranchId,
    ),
  );

  const activeQuestionPrompt = createMemo(() =>
    resolveActiveQuestionPrompt({
      nativeQuestion: battenStore.state.pendingNativeQuestion,
      activeThreadId: battenStore.state.activeThreadId,
      activeBranchId: battenStore.state.activeBranchId,
      isStreaming: isStreaming(),
      hasPendingApprovals: activeApprovals().length > 0,
      timelineItems: timelineItems(),
      scopeSubmitted: battenStore.state.submittedQuestionsByScope[activeScopeKey()] ?? {},
      dismissedQuestionNodeIds: battenStore.state.dismissedQuestionNodeIds,
    }),
  );

  const providerDisplayName = (profileId: string | null): string => {
    if (!profileId) {
      return "Assistant";
    }
    const found = battenStore.state.providers?.profiles.find((entry) => entry.id === profileId);
    return found ? formatProviderDisplayName(found) : profileId;
  };

  const updateActiveTurnFromScroll = () => {
    const entries = turnRailEntries();
    if (entries.length === 0) {
      setActiveTurnIndex(0);
      return;
    }
    const visible = virtualizer.getVirtualItems();
    const topIndex = visible[0]?.index ?? 0;
    let activePosition = 0;
    for (let entryIndex = 0; entryIndex < entries.length; entryIndex += 1) {
      if (entries[entryIndex]!.timelineIndex <= topIndex) {
        activePosition = entryIndex;
      }
    }
    setActiveTurnIndex(activePosition);
  };

  const scroll = useChatAutoScroll({
    getScrollElement: () => scrollElementRef,
    getContentWrapper: () => contentWrapperRef,
    onAfterScrollToBottom: updateActiveTurnFromScroll,
    onScrollPositionChange: updateActiveTurnFromScroll,
  });

  const userMessageCount = createMemo(
    () =>
      battenStore.state.nodes.filter(
        (entry) => entry.kind === "user_message" && !Boolean(entry.payload["hidden"]),
      ).length,
  );

  // Follow virtualizer and streaming turn updates while pinned.
  createEffect(() => {
    void virtualizer.getTotalSize();
    void battenStore.state.streamingTurn?.text.length;
    void battenStore.state.streamingTurn?.tools.length;
    if (scroll.shouldAutoScroll()) {
      scroll.scheduleStickToBottom();
    }
  });

  // Re-pin on navigation, new turns, or newly mounted inline approval/question panels.
  createEffect(() => {
    const activeThreadId = battenStore.state.activeThreadId;
    const activeBranchId = battenStore.state.activeBranchId || "main";
    const currentTimelineCount = timelineItems().length;
    const streamingTurnId = battenStore.state.streamingTurn?.turnId ?? null;
    const currentUserCount = userMessageCount();
    const currentApprovalSignature = activeApprovals()
      .map((entry) => entry.approvalId)
      .join(",");
    const currentQuestionKey = activeQuestionPrompt()?.id ?? null;

    const threadChanged = activeThreadId !== previousThreadId;
    const branchChanged = activeBranchId !== previousBranchId;
    const newStreamingTurn =
      streamingTurnId !== null && streamingTurnId !== previousTurnId;
    const newUserMessage = !threadChanged && currentUserCount > previousUserMessageCount;
    const newApproval =
      !threadChanged &&
      currentApprovalSignature.length > 0 &&
      currentApprovalSignature !== previousApprovalSignature;
    const newQuestion =
      !threadChanged &&
      currentQuestionKey !== null &&
      currentQuestionKey !== previousQuestionKey;

    previousThreadId = activeThreadId;
    previousBranchId = activeBranchId;
    previousTurnId = streamingTurnId;
    previousUserMessageCount = currentUserCount;
    previousApprovalSignature = currentApprovalSignature;
    previousQuestionKey = currentQuestionKey;

    if (threadChanged || branchChanged || currentTimelineCount === 0) {
      virtualizer.measure();
      if (currentTimelineCount > 0) {
        const remeasureVisibleRows = () => {
          const rows = scrollElementRef?.querySelectorAll<HTMLElement>("[data-index]");
          rows?.forEach((row) => {
            if (row.isConnected) {
              virtualizer.measureElement(row);
            }
          });
        };
        queueMicrotask(remeasureVisibleRows);
        if (typeof requestAnimationFrame === "function") {
          requestAnimationFrame(remeasureVisibleRows);
        }
      }
    }

    if (threadChanged || newStreamingTurn || newUserMessage || newApproval || newQuestion) {
      scroll.pinAndScrollToBottom();
      if (newApproval || newQuestion) {
        queueMicrotask(() => {
          scroll.scheduleStickToBottom();
        });
      }
    }
  });

  const handleJumpToTurn = (timelineIndex: number, nodeId: string) => {
    scroll.unpinForJump();
    virtualizer.scrollToIndex(timelineIndex, { align: "start", behavior: "smooth" });
    setHighlightedNodeId(nodeId);
    if (highlightTimer) {
      clearTimeout(highlightTimer);
    }
    highlightTimer = setTimeout(() => setHighlightedNodeId(null), 900);
    const matchingIndex = turnRailEntries().findIndex((entry) => entry.nodeId === nodeId);
    if (matchingIndex >= 0) {
      setActiveTurnIndex(matchingIndex);
    }
  };

  const copyText = (text: string) => {
    void navigator.clipboard?.writeText(text).then(() => battenStore.showToast("Copied"));
  };

  return (
    <main class="flex-1 bg-surface rounded-viewport border border-line relative flex flex-col overflow-hidden shadow-viewport min-w-0">
      <div class="relative flex-1 min-h-0 flex flex-col">
        <TurnRail
          entries={turnRailEntries}
          activeTurnIndex={activeTurnIndex}
          bookmarkedNodeIds={() =>
            battenStore.getThreadTurnBookmarks(battenStore.state.activeThreadId)
          }
          onJumpToTurn={handleJumpToTurn}
          onToggleBookmark={(nodeId) =>
            battenStore.toggleTurnBookmark(battenStore.state.activeThreadId, nodeId)
          }
          onCopyPrompt={copyText}
          onOpenDiff={(timelineIndex, nodeId) => {
            handleJumpToTurn(timelineIndex, nodeId);
            battenStore.openInspectorTab("diff");
          }}
        />

        <div
          aria-hidden="true"
          class="pointer-events-none absolute inset-x-0 top-0 h-5 bg-gradient-to-b from-surface via-surface/85 to-transparent z-[5]"
        />
        <div
          ref={scrollElementRef}
          tabIndex={-1}
          onScroll={scroll.handleScroll}
          onWheel={scroll.handleWheel}
          onKeyDown={scroll.handleScrollKeyDown}
          onTouchStart={scroll.handleTouchStart}
          onTouchMove={scroll.handleTouchMove}
          onTouchEnd={scroll.handleTouchEnd}
          onTouchCancel={scroll.handleTouchEnd}
          onPointerDown={scroll.handlePointerDown}
          class="flex-1 overflow-y-auto px-5 sm:px-12 pt-5 pb-3 batten-scroll-contain min-h-0"
        >
          <div ref={contentWrapperRef} class="w-full max-w-[var(--batten-chat-width,680px)] mx-auto select-text">
            <Show when={battenStore.state.threadLoading && timelineItems().length === 0 && !isStreaming()}>
              <div class="py-6 flex flex-col gap-5" aria-busy="true" aria-label="Loading conversation">
                <div class="self-end w-[220px] max-w-[70%] h-9 rounded-plate batten-skeleton-bar" />
                <div class="flex flex-col gap-2 max-w-[560px]">
                  <div class="h-3 rounded-[4px] batten-skeleton-bar" style={{ width: "86%" }} />
                  <div class="h-3 rounded-[4px] batten-skeleton-bar" style={{ width: "68%" }} />
                  <div class="h-3 rounded-[4px] batten-skeleton-bar" style={{ width: "76%" }} />
                </div>
              </div>
            </Show>
            <Show when={!battenStore.state.threadLoading && timelineItems().length === 0 && !isStreaming() && activeThread()}>
              {(thread) => (
                <EmptyThreadState
                  thread={thread()}
                  onUseStarter={(starter) => {
                    battenStore.setState("composerDraft", starter);
                    queueMicrotask(focusComposerEditor);
                  }}
                />
              )}
            </Show>
            <div
              style={{
                height: `${virtualizer.getTotalSize()}px`,
                width: "100%",
                position: "relative",
              }}
            >
              <For each={virtualizer.getVirtualItems()}>
                {(virtualRow) => {
                  let rowElement: HTMLDivElement | undefined;
                  let rowResizeObserver: ResizeObserver | null = null;
                  const item = createMemo(() => timelineItems()[virtualRow.index]);
                  const itemFingerprint = createMemo(() => {
                    const current = item();
                    if (!current) {
                      return "";
                    }
                    if (current.kind !== "assistant_group") {
                      return `${current.kind}:${current.id}`;
                    }
                    return `${current.kind}:${current.id}:${current.steps.length}:${current.toolCalls.length}:${current.diffs.length}:${current.widgets.length}:${current.submittedQuestions.length}:${current.assistantNode?.id ?? "none"}`;
                  });
                  createEffect(() => {
                    void itemFingerprint();
                    void virtualRow.index;
                    if (rowElement) {
                      const targetRow = rowElement;
                      queueMicrotask(() => {
                        if (targetRow.isConnected) {
                          virtualizer.measureElement(targetRow);
                        }
                      });
                    }
                  });
                  onCleanup(() => {
                    rowResizeObserver?.disconnect();
                    rowResizeObserver = null;
                    virtualizer.measureElement(null);
                  });
                  return (
                    <div
                      data-index={virtualRow.index}
                      ref={(element) => {
                        rowElement = element;
                        virtualizer.measureElement(element);
                        rowResizeObserver?.disconnect();
                        if (typeof ResizeObserver !== "undefined") {
                          rowResizeObserver = new ResizeObserver(() => {
                            if (element.isConnected) {
                              virtualizer.measureElement(element);
                            }
                          });
                          rowResizeObserver.observe(element);
                        }
                      }}
                      style={{
                        position: "absolute",
                        top: "0",
                        left: "0",
                        width: "100%",
                        transform: `translateY(${Math.round(virtualRow.start)}px)`,
                      }}
                      class={`pb-3.5 transition-[background-color,box-shadow] duration-200 ${
                        highlightedNodeId() && item()?.id === highlightedNodeId()
                          ? "rounded-card ring-2 ring-info/35 bg-info/[0.04]"
                          : ""
                      }`}
                    >
                      <Show when={item()}>
                        <Switch>
                          <Match when={item()?.kind === "handoff"}>
                            <HandoffNodeRow
                              node={(item() as Extract<NonNullable<ReturnType<typeof item>>, { kind: "handoff" }>).node}
                              expanded={Boolean(expandedHandoffs()[item()!.id])}
                              onToggle={() => {
                                const id = item()!.id;
                                setExpandedHandoffs((prev) => ({
                                  ...prev,
                                  [id]: !prev[id],
                                }));
                              }}
                              providerDisplayName={providerDisplayName}
                            />
                          </Match>
                          <Match when={item()?.kind === "user"}>
                            <UserMessageRow
                              node={(item() as Extract<NonNullable<ReturnType<typeof item>>, { kind: "user" }>).node}
                              onCopy={copyText}
                              onFocusComposer={focusComposerEditor}
                            />
                          </Match>
                          <Match when={item()?.kind === "assistant_group"}>
                            <AssistantGroupRow
                              item={item() as Extract<NonNullable<ReturnType<typeof item>>, { kind: "assistant_group" }>}
                              activeThread={activeThread()}
                              activeScopeKey={activeScopeKey()}
                              canResume={
                                !isStreaming() &&
                                timelineItems()[timelineItems().length - 1]?.id === item()!.id
                              }
                              providerDisplayName={providerDisplayName}
                              expandedTools={expandedTools()}
                              expandedToolDetails={expandedToolDetails()}
                              expandedSubagents={expandedSubagents()}
                              expandedWorked={expandedWorked()}
                              expandedChecks={expandedChecks()}
                              expandedReasoning={expandedReasoning()}
                              expandedErrorDebug={expandedErrorDebug()}
                              openForkMenuNodeId={openForkMenuNodeId()}
                              expandedReceiptNodeIds={expandedReceiptNodeIds()}
                              onToggleCluster={(stepId, currentlyExpanded) =>
                                setExpandedTools((prev) => ({ ...prev, [stepId]: !currentlyExpanded }))
                              }
                              onToggleToolDetail={(callId) =>
                                setExpandedToolDetails((prev) => ({ ...prev, [callId]: !prev[callId] }))
                              }
                              onToggleSubagent={(stepId) =>
                                setExpandedSubagents((prev) => ({ ...prev, [stepId]: !prev[stepId] }))
                              }
                              onToggleWorked={(groupId, currentlyExpanded) =>
                                setExpandedWorked((prev) => ({ ...prev, [groupId]: !currentlyExpanded }))
                              }
                              onToggleChecks={(groupId, currentlyExpanded) =>
                                setExpandedChecks((prev) => ({ ...prev, [groupId]: !currentlyExpanded }))
                              }
                              onToggleReasoning={(groupId) =>
                                setExpandedReasoning((prev) => ({ ...prev, [groupId]: !prev[groupId] }))
                              }
                              onSetErrorDebugExpanded={(groupId, nextExpanded) =>
                                setExpandedErrorDebug((prev) => ({ ...prev, [groupId]: nextExpanded }))
                              }
                              onToggleForkMenu={(nodeId) =>
                                setOpenForkMenuNodeId((prev) => (prev === nodeId ? null : nodeId))
                              }
                              onCloseForkMenu={(nodeId) =>
                                setOpenForkMenuNodeId((prev) => (prev === nodeId ? null : prev))
                              }
                              onToggleReceipt={(nodeId) =>
                                setExpandedReceiptNodeIds((prev) => ({ ...prev, [nodeId]: !prev[nodeId] }))
                              }
                              onCopy={copyText}
                            />
                          </Match>
                        </Switch>
                      </Show>
                    </div>
                  );
                }}
              </For>
            </div>

            <InlineTaskChecklistCard
              tasks={battenStore.state.threadTasks}
              isStreaming={isStreaming()}
            />

            <Show when={battenStore.state.streamingTurn}>
              {(live) => (
                <StreamingTurnView
                  live={live()}
                  persistedTrailingCallIds={persistedTrailingCallIds()}
                  activeApprovals={activeApprovals()}
                  reasoningOverride={streamingReasoningOverride()}
                  onSetReasoningOverride={setStreamingReasoningOverride}
                  expandedToolDetails={expandedToolDetails()}
                  onToggleToolDetail={(detailKey) =>
                    setExpandedToolDetails((prev) => ({ ...prev, [detailKey]: !prev[detailKey] }))
                  }
                />
              )}
            </Show>

            <ApprovalCardList approvals={activeApprovals()} onCopy={copyText} />
          </div>
        </div>
        <div
          aria-hidden="true"
          class="pointer-events-none absolute inset-x-0 bottom-0 h-5 bg-gradient-to-t from-surface via-surface/85 to-transparent z-[5]"
        />
        <Show when={scroll.showJumpToBottom() && !activeQuestionPrompt()}>
          <button
            type="button"
            aria-label="Jump to bottom"
            onClick={scroll.pinAndScrollToBottomNow}
            class="absolute bottom-3 right-4 sm:right-6 z-10 w-8 h-8 rounded-pill bg-surface border border-line shadow-glass flex items-center justify-center text-muted hover:text-fg hover:bg-surface-2 transition-colors"
          >
            <ArrowDownIcon class="w-3.5 h-3.5" />
          </button>
        </Show>
      </div>

      <ComposerDock
        activeThread={activeThread}
        activeQuestionPrompt={activeQuestionPrompt}
        isStreaming={isStreaming}
      />
    </main>
  );
}
