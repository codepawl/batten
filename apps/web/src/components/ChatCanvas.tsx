import {
  formatModelDisplayName,
  formatProviderDisplayName,
} from "@batten/protocol";
import { createVirtualizer } from "@tanstack/solid-virtual";
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { searchFiles } from "../lib/api";
import { attachDismissHandlers } from "../lib/dismiss";
import type { SessionNode, StreamingTurnState } from "../lib/types";
import { battenStore } from "../state/store";
import {
  AlertTriangleIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  CopyIcon,
  EditIcon,
  FileIcon,
  ForkIcon,
  MoreIcon,
  PlusIcon,
  RetryIcon,
  SpinnerIcon,
  UndoIcon,
} from "./Icons";
import { MarkdownBlock } from "./MarkdownBlock";
import { ModelEffortPopover, QuickAddMcpPopover } from "./Overlays";
import { ProviderLogo } from "./ProviderLogo";
import { TerminalDrawer } from "./TerminalDrawer";

type TimelineItem =
  | { id: string; kind: "handoff"; node: SessionNode }
  | { id: string; kind: "user"; node: SessionNode }
  | {
      id: string;
      kind: "assistant_group";
      anchorNode: SessionNode;
      assistantNode: SessionNode | null;
      toolCalls: Array<{
        callId: string;
        toolName: string;
        target: string;
        status: string;
        summary: string;
      }>;
      diffs: SessionNode[];
    }
  | { id: string; kind: "streaming"; streaming: StreamingTurnState };

const EFFORT_LABELS: Record<string, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Max",
  max: "Max",
  ultra: "Max",
  persistent: "Max",
};

function formatTimeShort(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  } catch {
    return "";
  }
}

function summarizeToolTarget(args: Record<string, unknown>): string {
  const candidates = ["command", "file_path", "path", "Path", "Target", "query", "url"];
  for (const key of candidates) {
    const value = args[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }
  return "";
}

function groupNodesIntoTimeline(
  nodes: SessionNode[],
  streaming: StreamingTurnState | null,
): TimelineItem[] {
  const items: TimelineItem[] = [];
  let pendingTools: Array<{
    callId: string;
    toolName: string;
    target: string;
    status: string;
    summary: string;
  }> = [];
  let pendingDiffs: SessionNode[] = [];
  let pendingAnchor: SessionNode | null = null;

  const flushPendingGroup = (assistantNode: SessionNode | null) => {
    const anchor = assistantNode ?? pendingAnchor;
    if (!anchor) {
      return;
    }
    items.push({
      id: anchor.id,
      kind: "assistant_group",
      anchorNode: anchor,
      assistantNode,
      toolCalls: pendingTools,
      diffs: pendingDiffs,
    });
    pendingTools = [];
    pendingDiffs = [];
    pendingAnchor = null;
  };

  for (const node of nodes) {
    if (node.kind === "handoff_checkpoint") {
      flushPendingGroup(null);
      items.push({ id: node.id, kind: "handoff", node });
      continue;
    }
    if (node.kind === "user_message") {
      flushPendingGroup(null);
      items.push({ id: node.id, kind: "user", node });
      continue;
    }
    if (node.kind === "tool_call") {
      pendingAnchor = pendingAnchor ?? node;
      const args = (node.payload["arguments"] as Record<string, unknown>) ?? {};
      pendingTools.push({
        callId: String(node.payload["callId"] ?? node.id),
        toolName: String(node.payload["toolName"] ?? "tool"),
        target: summarizeToolTarget(args),
        status: "running",
        summary: "",
      });
      continue;
    }
    if (node.kind === "tool_result") {
      pendingAnchor = pendingAnchor ?? node;
      const callId = String(node.payload["callId"] ?? "");
      const matching = pendingTools.find((entry) => entry.callId === callId);
      if (matching) {
        matching.status = String(node.payload["status"] ?? "ok");
        matching.summary = String(node.payload["summary"] ?? "");
      }
      continue;
    }
    if (node.kind === "file_diff") {
      pendingAnchor = pendingAnchor ?? node;
      pendingDiffs.push(node);
      continue;
    }
    if (node.kind === "assistant_message") {
      flushPendingGroup(node);
      continue;
    }
  }

  flushPendingGroup(null);
  if (streaming) {
    items.push({ id: `stream-${streaming.turnId}`, kind: "streaming", streaming });
  }
  return items;
}

export function ChatCanvas() {
  let scrollElementRef: HTMLDivElement | undefined;
  let composerBoxRef: HTMLDivElement | undefined;
  let slashMenuRef: HTMLDivElement | undefined;
  let fileMenuRef: HTMLDivElement | undefined;
  let quickAddButtonRef: HTMLButtonElement | undefined;
  let modelButtonRef: HTMLButtonElement | undefined;
  let composerTextareaRef: HTMLTextAreaElement | undefined;
  const [showJumpToBottom, setShowJumpToBottom] = createSignal(false);

  const autoResizeComposer = () => {
    if (!composerTextareaRef) {
      return;
    }
    composerTextareaRef.style.height = "auto";
    composerTextareaRef.style.height = `${Math.min(160, composerTextareaRef.scrollHeight)}px`;
  };

  createEffect(() => {
    if (battenStore.state.composerDraft === "" && composerTextareaRef) {
      composerTextareaRef.style.height = "auto";
    }
  });
  const [expandedHandoffs, setExpandedHandoffs] = createSignal<Record<string, boolean>>({});
  const [expandedTools, setExpandedTools] = createSignal<Record<string, boolean>>({});
  const [expandedReasoning, setExpandedReasoning] = createSignal<Record<string, boolean>>({});
  const [streamingReasoningOverride, setStreamingReasoningOverride] = createSignal<boolean | null>(
    null,
  );
  const [fileSuggestions, setFileSuggestions] = createSignal<string[]>([]);
  const [slashOpen, setSlashOpen] = createSignal(false);

  createEffect(() => {
    void battenStore.state.streamingTurn?.turnId;
    setStreamingReasoningOverride(null);
  });

  const isStreaming = createMemo(() => Boolean(battenStore.state.streamingTurn));
  const hasDraft = createMemo(() => battenStore.state.composerDraft.trim().length > 0);

  createEffect(() => {
    if (!slashOpen() && fileSuggestions().length === 0) {
      return;
    }
    const cleanup = attachDismissHandlers(
      () => [composerBoxRef, slashMenuRef, fileMenuRef],
      () => {
        setSlashOpen(false);
        setFileSuggestions([]);
      },
    );
    onCleanup(cleanup);
  });

  const timelineItems = createMemo(() =>
    groupNodesIntoTimeline(battenStore.state.nodes, battenStore.state.streamingTurn),
  );

  const virtualizer = createVirtualizer({
    get count() {
      return timelineItems().length;
    },
    getScrollElement: () => scrollElementRef ?? null,
    estimateSize: () => 140,
    overscan: 6,
  });

  const activeApprovals = createMemo(() =>
    battenStore.state.pendingApprovals.filter(
      (entry) => entry.threadId === battenStore.state.activeThreadId,
    ),
  );

  const activeProfile = createMemo(
    () =>
      (battenStore.state.providers?.profiles ?? []).find(
        (entry) => entry.id === battenStore.state.selectedProfileId,
      ) ?? null,
  );

  const activeModelLabel = createMemo(() => {
    const model = battenStore.state.selectedModel;
    return model ? formatModelDisplayName(model) : "Select AI";
  });

  const providerDisplayName = (profileId: string | null): string => {
    if (!profileId) {
      return "Assistant";
    }
    const found = battenStore.state.providers?.profiles.find((entry) => entry.id === profileId);
    return found ? formatProviderDisplayName(found) : profileId;
  };

  createEffect(() => {
    const itemCount = timelineItems().length;
    if (itemCount > 0 && scrollElementRef && !showJumpToBottom()) {
      queueMicrotask(() => {
        if (scrollElementRef) {
          scrollElementRef.scrollTop = scrollElementRef.scrollHeight;
        }
      });
    }
  });

  const handleScroll = () => {
    if (!scrollElementRef) {
      return;
    }
    const distance =
      scrollElementRef.scrollHeight - scrollElementRef.scrollTop - scrollElementRef.clientHeight;
    setShowJumpToBottom(distance > 120);
  };

  const handleComposerInput = (value: string) => {
    battenStore.setState("composerDraft", value);
    setSlashOpen(value.startsWith("/") && !value.includes(" "));
    const atMatch = /@([^\s]*)$/.exec(value);
    if (atMatch && battenStore.state.activeThreadId) {
      void searchFiles(battenStore.state.activeThreadId, atMatch[1] ?? "")
        .then((response) => setFileSuggestions(response.files.slice(0, 6)))
        .catch(() => setFileSuggestions([]));
    } else {
      setFileSuggestions([]);
    }
  };

  const insertFileSuggestion = (filePath: string) => {
    const next = battenStore.state.composerDraft.replace(/@([^\s]*)$/, `@${filePath} `);
    battenStore.setState("composerDraft", next);
    setFileSuggestions([]);
  };

  const copyText = (text: string) => {
    void navigator.clipboard?.writeText(text).then(() => battenStore.showToast("Copied"));
  };

  const renderHandoff = (node: SessionNode) => {
    const isExpanded = () => Boolean(expandedHandoffs()[node.id]);
    const sourceId = String(node.payload["sourceProfileId"] ?? "");
    const goal = String(node.payload["goal"] ?? "");
    const changed = Array.isArray(node.payload["changedFiles"])
      ? (node.payload["changedFiles"] as string[])
      : [];
    const diffSnippet = String(node.payload["gitDiff"] ?? "");

    return (
      <div class="flex flex-col gap-1.5">
        <button
          type="button"
          onClick={() =>
            setExpandedHandoffs((previous) => ({ ...previous, [node.id]: !previous[node.id] }))
          }
          class="w-full rounded-card bg-surface-2 hover:bg-surface-hover px-3.5 py-2 flex items-center justify-between text-[12.5px] text-muted transition-colors"
        >
          <span class="flex items-center gap-2">
            <Show when={isExpanded()} fallback={<ChevronRightIcon class="w-3.5 h-3.5" />}>
              <ChevronDownIcon class="w-3.5 h-3.5" />
            </Show>
            <span>Continued from {providerDisplayName(sourceId)}</span>
          </span>
          <span class="text-[11.5px] text-subtle">Summary</span>
        </button>
        <Show when={isExpanded()}>
          <div class="rounded-card border border-line bg-code-bg p-3 text-[12px] flex flex-col gap-2">
            <Show when={goal}>
              <div class="text-fg font-medium">{goal}</div>
            </Show>
            <Show when={changed.length > 0}>
              <div class="font-mono text-[11.5px] text-muted">
                Files: {changed.join(", ")}
              </div>
            </Show>
            <Show when={diffSnippet.trim().length > 0}>
              <pre class="font-mono text-[11px] text-fg overflow-x-auto max-h-40 whitespace-pre">
                {diffSnippet.slice(0, 1200)}
              </pre>
            </Show>
          </div>
        </Show>
      </div>
    );
  };

  const renderUser = (node: SessionNode) => {
    const text = String(node.payload["text"] ?? "");
    return (
      <div class="group self-end max-w-[540px] flex flex-col items-end gap-1 ml-auto">
        <div class="rounded-plate bg-surface-2 px-4 py-2.5 text-[13.5px] leading-normal text-fg whitespace-pre-wrap break-words">
          {text}
        </div>
        <div class="flex items-center gap-2 px-1 text-[11.5px] text-subtle opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
          <span class="tabular-nums">{formatTimeShort(node.createdAt)}</span>
          <button
            type="button"
            aria-label="Copy"
            title="Copy"
            onClick={() => copyText(text)}
            class="w-6 h-6 rounded-control hover:bg-surface-2 hover:text-fg flex items-center justify-center transition-colors"
          >
            <CopyIcon class="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            aria-label="Edit"
            title="Edit"
            onClick={() => battenStore.setState("composerDraft", text)}
            class="w-6 h-6 rounded-control hover:bg-surface-2 hover:text-fg flex items-center justify-center transition-colors"
          >
            <EditIcon class="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    );
  };

  const renderAssistantGroup = (item: Extract<TimelineItem, { kind: "assistant_group" }>) => {
    const assistant = item.assistantNode;
    const text = assistant ? String(assistant.payload["text"] ?? "") : "";
    const reasoning = assistant ? String(assistant.payload["reasoning"] ?? "") : "";
    const modelLabel = assistant?.model ? formatModelDisplayName(assistant.model) : providerDisplayName(assistant?.profileId ?? null);
    const totalAdds = item.diffs.reduce((sum, entry) => sum + Number(entry.payload["additions"] ?? 0), 0);
    const totalDels = item.diffs.reduce((sum, entry) => sum + Number(entry.payload["deletions"] ?? 0), 0);
    const isToolsExpanded = () => expandedTools()[item.id] ?? true;
    const isReasonExpanded = () => Boolean(expandedReasoning()[item.id]);

    return (
      <div class="group flex flex-col gap-2.5 max-w-[660px]">
        <Show when={reasoning.trim().length > 0}>
          <div class="flex flex-col gap-1">
            <button
              type="button"
              onClick={() =>
                setExpandedReasoning((previous) => ({ ...previous, [item.id]: !previous[item.id] }))
              }
              class="self-start flex items-center gap-1 text-[12px] text-muted hover:text-fg transition-colors"
            >
              <span>Thought process</span>
              <Show when={isReasonExpanded()} fallback={<ChevronRightIcon class="w-3.5 h-3.5" />}>
                <ChevronDownIcon class="w-3.5 h-3.5" />
              </Show>
            </button>
            <Show when={isReasonExpanded()}>
              <div class="rounded-card bg-surface-2 px-3 py-2 text-[12px] text-muted whitespace-pre-wrap">
                {reasoning}
              </div>
            </Show>
          </div>
        </Show>

        <Show when={item.toolCalls.length > 0}>
          <div class="flex flex-col gap-1.5">
            <button
              type="button"
              onClick={() =>
                setExpandedTools((previous) => ({ ...previous, [item.id]: !isToolsExpanded() }))
              }
              class="self-start flex items-center gap-1.5 text-[12.5px] font-medium text-fg"
            >
              <Show when={isToolsExpanded()} fallback={<ChevronRightIcon class="w-3.5 h-3.5 text-muted" />}>
                <ChevronDownIcon class="w-3.5 h-3.5 text-muted" />
              </Show>
              <span>
                {item.toolCalls.length} tool {item.toolCalls.length === 1 ? "call" : "calls"}
              </span>
              <span class="text-subtle font-normal">
                ({Array.from(new Set(item.toolCalls.map((tool) => tool.toolName))).slice(0, 3).join(", ")})
              </span>
            </button>
            <Show when={isToolsExpanded()}>
              <div class="pl-4 flex flex-col gap-1">
                <For each={item.toolCalls}>
                  {(tool) => (
                    <div class="rounded-control bg-code-bg px-3 py-1 flex items-center justify-between gap-2 font-mono text-[11.5px]">
                      <span class="text-fg truncate">
                        <span class="text-muted mr-2">{tool.toolName}</span>
                        {tool.target || tool.summary}
                      </span>
                      <span
                        class={`shrink-0 ${
                          tool.status === "ok"
                            ? "text-ok"
                            : tool.status === "error" || tool.status === "blocked"
                              ? "text-bad"
                              : "text-warn"
                        }`}
                      >
                        {tool.status}
                      </span>
                    </div>
                  )}
                </For>
              </div>
            </Show>
          </div>
        </Show>

        <Show when={text.trim().length > 0}>
          <MarkdownBlock markdown={text} />
        </Show>

        <Show when={item.diffs.length > 0}>
          <div class="rounded-card border border-line bg-surface px-3.5 py-2 flex items-center justify-between">
            <div class="flex items-center gap-2 text-[12.5px]">
              <FileIcon class="w-4 h-4 text-muted" />
              <span class="font-medium text-fg">
                Edited {item.diffs.length} {item.diffs.length === 1 ? "file" : "files"}
              </span>
              <span class="font-mono text-[12px] text-ok">+{totalAdds}</span>
              <span class="font-mono text-[12px] text-bad">-{totalDels}</span>
            </div>
            <div class="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  if (battenStore.state.activeThreadId) {
                    void battenStore.undoThreadOrFile(battenStore.state.activeThreadId);
                  }
                }}
                class="rounded-pill px-3 py-1 text-[12px] font-medium text-muted hover:text-fg hover:bg-surface-2 flex items-center gap-1.5 transition-colors"
              >
                <UndoIcon class="w-3.5 h-3.5" />
                <span>Undo</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  battenStore.setState("inspectorOpen", true);
                  battenStore.setState("inspectorTab", "diff");
                }}
                class="rounded-pill bg-surface-2 hover:bg-surface-hover px-3 py-1 text-[12px] font-medium text-fg transition-colors"
              >
                View changes
              </button>
            </div>
          </div>
        </Show>

        <Show when={assistant}>
          <div class="flex items-center justify-between text-[11.5px] text-subtle pt-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
            <div class="flex items-center gap-1.5">
              <button
                type="button"
                aria-label="Copy"
                title="Copy"
                onClick={() => copyText(text)}
                class="w-6 h-6 rounded-control hover:bg-surface-2 hover:text-fg flex items-center justify-center transition-colors"
              >
                <CopyIcon class="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                aria-label="Retry"
                title="Retry"
                onClick={() => {
                  const lastUser = [...battenStore.state.nodes]
                    .reverse()
                    .find((entry) => entry.kind === "user_message");
                  if (lastUser) {
                    void battenStore.submitPrompt(String(lastUser.payload["text"] ?? ""));
                  }
                }}
                class="w-6 h-6 rounded-control hover:bg-surface-2 hover:text-fg flex items-center justify-center transition-colors"
              >
                <RetryIcon class="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                aria-label="Fork here"
                title="Fork here"
                onClick={() => {
                  if (battenStore.state.activeThreadId && assistant) {
                    battenStore.setState("forkModal", {
                      threadId: battenStore.state.activeThreadId,
                      fromNodeId: assistant.id,
                      defaultLabel: `fork-${Date.now().toString(36).slice(-4)}`,
                    });
                  }
                }}
                class="w-6 h-6 rounded-control hover:bg-surface-2 hover:text-fg flex items-center justify-center transition-colors"
              >
                <ForkIcon class="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                aria-label="More"
                title="More"
                onClick={() => {
                  battenStore.setState("inspectorOpen", true);
                  battenStore.setState("inspectorTab", "trace");
                }}
                class="w-6 h-6 rounded-control hover:bg-surface-2 hover:text-fg flex items-center justify-center transition-colors"
              >
                <MoreIcon class="w-3.5 h-3.5" />
              </button>
            </div>
            <span class="tabular-nums">
              {modelLabel}, {formatTimeShort(assistant!.createdAt)}
            </span>
          </div>
        </Show>
      </div>
    );
  };

  return (
    <main class="flex-1 bg-surface rounded-viewport border border-line relative flex flex-col overflow-hidden shadow-viewport min-w-0">
      <div
        aria-hidden="true"
        class="absolute left-2 top-5 bottom-36 w-2 flex flex-col gap-2 pointer-events-none"
      >
        <For each={timelineItems().slice(0, 12)}>
          {(_entry, index) => (
            <div
              class={`h-1 rounded-pill ${
                index() === timelineItems().slice(0, 12).length - 1
                  ? "w-2.5 bg-fg/40"
                  : index() % 2 === 0
                    ? "w-1.5 bg-line"
                    : "w-2 bg-line"
              }`}
            />
          )}
        </For>
      </div>

      <div
        ref={scrollElementRef}
        onScroll={handleScroll}
        class="flex-1 overflow-y-auto px-12 pt-4 pb-10 batten-scroll-contain min-h-0"
      >
        <div
          style={{
            height: `${virtualizer.getTotalSize()}px`,
            width: "100%",
            position: "relative",
          }}
        >
          <For each={virtualizer.getVirtualItems()}>
            {(virtualRow) => {
              const item = createMemo(() => timelineItems()[virtualRow.index]);
              const rowKey = createMemo(() => {
                const current = item();
                return current ? `${current.kind}:${current.id}` : "";
              });
              return (
                <div
                  data-index={virtualRow.index}
                  ref={(element) => queueMicrotask(() => virtualizer.measureElement(element))}
                  style={{
                    position: "absolute",
                    top: "0",
                    left: "0",
                    width: "100%",
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                  class="pb-3.5"
                >
                  <Show when={rowKey()} keyed>
                    {(_key) => {
                      const entry = item();
                      if (!entry) return null;
                      if (entry.kind === "handoff") return renderHandoff(entry.node);
                      if (entry.kind === "user") return renderUser(entry.node);
                      if (entry.kind === "assistant_group") return renderAssistantGroup(entry);
                      const live = () => battenStore.state.streamingTurn;
                      const activeTool = () =>
                        live()?.tools.find((tool) => tool.status === "running") ?? null;
                      const hasReasoning = () => (live()?.reasoning.trim().length ?? 0) > 0;
                      const hasText = () => (live()?.text.length ?? 0) > 0;
                      const isThinkingExpanded = () => {
                        const override = streamingReasoningOverride();
                        if (override !== null) {
                          return override;
                        }
                        return hasReasoning() && !hasText();
                      };
                      const statusLabel = () => {
                        const tool = activeTool();
                        if (tool) {
                          return `Running ${tool.toolName}...`;
                        }
                        if (hasText()) {
                          return "Thought process";
                        }
                        return "Thinking...";
                      };
                      return (
                        <div class="flex flex-col gap-2 max-w-[660px]">
                          <Show when={!hasText() || hasReasoning() || activeTool()}>
                            <Show
                              when={hasReasoning()}
                              fallback={
                                <div class="flex items-center gap-1.5 text-[12.5px] text-muted">
                                  <SpinnerIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                                  <span>{statusLabel()}</span>
                                </div>
                              }
                            >
                              <button
                                type="button"
                                onClick={() =>
                                  setStreamingReasoningOverride(!isThinkingExpanded())
                                }
                                class="self-start flex items-center gap-1.5 text-[12px] text-muted hover:text-fg transition-colors"
                              >
                                <Show when={!hasText() || activeTool()}>
                                  <SpinnerIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                                </Show>
                                <span>{statusLabel()}</span>
                                <Show
                                  when={isThinkingExpanded()}
                                  fallback={<ChevronRightIcon class="w-3.5 h-3.5" />}
                                >
                                  <ChevronDownIcon class="w-3.5 h-3.5" />
                                </Show>
                              </button>
                            </Show>
                          </Show>
                          <Show when={hasReasoning() && isThinkingExpanded()}>
                            <div class="rounded-card bg-surface-2/80 border border-line/60 px-3 py-2 text-[12px] leading-relaxed text-muted whitespace-pre-wrap max-h-48 overflow-y-auto">
                              {live()?.reasoning}
                            </div>
                          </Show>
                          <Show when={live()?.tools.length}>
                            <div class="pl-4 flex flex-col gap-1">
                              <For each={live()?.tools ?? []}>
                                {(tool) => (
                                  <div class="rounded-control bg-code-bg px-3 py-1 flex items-center justify-between font-mono text-[11.5px]">
                                    <span class="text-fg truncate">
                                      <span class="text-muted mr-2">{tool.toolName}</span>
                                      {summarizeToolTarget(tool.arguments) || tool.summary}
                                    </span>
                                    <span class={tool.status === "ok" ? "text-ok" : "text-warn"}>
                                      {tool.status}
                                    </span>
                                  </div>
                                )}
                              </For>
                            </div>
                          </Show>
                          <Show when={live()?.text}>
                            {(streamingText) => <MarkdownBlock markdown={streamingText()} />}
                          </Show>
                        </div>
                      );
                    }}
                  </Show>
                </div>
              );
            }}
          </For>
        </div>

        <For each={activeApprovals()}>
          {(approval) => (
            <div class="max-w-[660px] mb-3 rounded-card bg-warn/[0.06] border border-warn/25 p-3 flex flex-col gap-2">
              <div class="flex items-center gap-2 text-[13px] font-medium text-fg">
                <AlertTriangleIcon class="w-4 h-4 text-warn shrink-0" />
                <span>Allow this command?</span>
              </div>
              <div class="rounded-control bg-surface border border-line px-3 py-1.5 font-mono text-[12px] text-fg">
                {approval.command || approval.reason}
              </div>
              <div class="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void battenStore.decideApproval(approval.approvalId, "allow_once")}
                  class="rounded-pill bg-action text-action-fg px-3.5 py-1.5 text-[12px] font-medium hover:opacity-90 transition-opacity"
                >
                  Allow once
                </button>
                <button
                  type="button"
                  onClick={() => void battenStore.decideApproval(approval.approvalId, "allow_task")}
                  class="rounded-pill bg-surface border border-line text-fg px-3.5 py-1.5 text-[12px] font-medium hover:bg-surface-2 transition-colors"
                >
                  Allow task
                </button>
                <button
                  type="button"
                  onClick={() => void battenStore.decideApproval(approval.approvalId, "deny_and_continue")}
                  class="rounded-pill bg-surface border border-line text-fg px-3.5 py-1.5 text-[12px] font-medium hover:bg-surface-2 transition-colors"
                >
                  Deny &amp; continue
                </button>
                <button
                  type="button"
                  onClick={() => void battenStore.decideApproval(approval.approvalId, "deny_stop")}
                  class="rounded-pill text-bad px-3 py-1.5 text-[12px] font-medium hover:bg-bad/5 transition-colors"
                >
                  Stop
                </button>
              </div>
            </div>
          )}
        </For>
      </div>

      <Show when={showJumpToBottom()}>
        <button
          type="button"
          aria-label="Jump to bottom"
          onClick={() => {
            if (scrollElementRef) {
              scrollElementRef.scrollTop = scrollElementRef.scrollHeight;
              setShowJumpToBottom(false);
            }
          }}
          class="absolute bottom-[102px] left-1/2 -translate-x-1/2 z-10 w-7 h-7 rounded-pill bg-surface border border-line shadow-glass flex items-center justify-center text-muted hover:text-fg transition-colors"
        >
          <ArrowDownIcon class="w-3.5 h-3.5" />
        </button>
      </Show>

      <TerminalDrawer />

      <div class="px-6 pb-3.5 pt-1 flex flex-col gap-2 shrink-0 relative">
        <Show when={fileSuggestions().length > 0}>
          <div
            ref={fileMenuRef}
            class="absolute bottom-[98px] left-6 z-30 w-80 rounded-card bg-surface/95 backdrop-blur-[14px] border border-glass-border ring-1 ring-glass-ring shadow-glass p-1.5 flex flex-col gap-0.5"
          >
            <For each={fileSuggestions()}>
              {(filePath) => (
                <button
                  type="button"
                  onClick={() => insertFileSuggestion(filePath)}
                  class="px-2.5 py-1.5 rounded-control hover:bg-surface-2 text-left font-mono text-[12px] text-fg truncate"
                >
                  {filePath}
                </button>
              )}
            </For>
          </div>
        </Show>

        <Show when={slashOpen()}>
          <div
            ref={slashMenuRef}
            class="absolute bottom-[98px] left-6 z-30 w-60 rounded-card bg-surface/95 backdrop-blur-[14px] border border-glass-border ring-1 ring-glass-ring shadow-glass p-1.5 flex flex-col gap-0.5 text-[12.5px]"
          >
            {[
              { cmd: "/checks", desc: "Run workspace checks" },
              { cmd: "/review", desc: "Run code review" },
              { cmd: "/fork", desc: "Fork thread" },
            ].map((entry) => (
              <button
                type="button"
                onClick={() => {
                  setSlashOpen(false);
                  void battenStore.submitPrompt(entry.cmd);
                }}
                class="px-2.5 py-1.5 rounded-control hover:bg-surface-2 flex items-center justify-between text-left"
              >
                <span class="font-mono text-fg">{entry.cmd}</span>
                <span class="text-[11px] text-subtle">{entry.desc}</span>
              </button>
            ))}
          </div>
        </Show>

        <div
          ref={composerBoxRef}
          class="w-full rounded-composer border border-line bg-surface shadow-viewport flex flex-col relative"
        >
          <Show when={battenStore.state.connectionState !== "connected"}>
            <div class="rounded-t-[inherit] bg-warn/[0.08] px-4 py-2 flex items-center gap-2 text-[12px] text-fg">
              <AlertTriangleIcon class="w-3.5 h-3.5 text-warn shrink-0" />
              <span>
                Disconnected from host | Reconnecting ({battenStore.state.reconnectSeconds}s)...
              </span>
            </div>
          </Show>

          <Show when={battenStore.state.queuedPrompts.length > 0}>
            <div
              class={`bg-surface-2/70 px-4 py-1.5 flex items-center justify-between gap-2 text-[12px] ${
                battenStore.state.connectionState === "connected" ? "rounded-t-[inherit]" : ""
              }`}
            >
              <span class="text-muted truncate">
                Queued: {battenStore.state.queuedPrompts[0]}
                <Show when={battenStore.state.queuedPrompts.length > 1}>
                  <span class="text-subtle">
                    {" "}
                    (+{battenStore.state.queuedPrompts.length - 1})
                  </span>
                </Show>
              </span>
              <button
                type="button"
                aria-label="Remove queued message"
                title="Remove queued message"
                onClick={() =>
                  battenStore.setState("queuedPrompts", (previous) => previous.slice(1))
                }
                class="w-6 h-6 rounded-control text-muted hover:text-fg hover:bg-surface-hover flex items-center justify-center shrink-0 transition-colors"
              >
                <CloseIcon class="w-3.5 h-3.5" />
              </button>
            </div>
          </Show>

          <div class="px-4 pt-3 pb-2.5 flex flex-col gap-2">
            <textarea
              ref={composerTextareaRef}
              rows={1}
              aria-label="Message prompt"
              value={battenStore.state.composerDraft}
              onInput={(event) => {
                handleComposerInput(event.currentTarget.value);
                autoResizeComposer();
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  setSlashOpen(false);
                  setFileSuggestions([]);
                  void battenStore.submitPrompt();
                }
              }}
              placeholder="Message batten...  (/checks, /review, @file)"
              class="w-full resize-none bg-transparent text-[13.5px] text-fg placeholder:text-subtle focus:outline-none min-h-6"
            />
            <div class="flex items-center justify-between">
              <div class="flex items-center gap-2">
                <button
                  ref={quickAddButtonRef}
                  type="button"
                  aria-label="Add context"
                  aria-expanded={battenStore.state.quickAddOpen}
                  onClick={() => {
                    const next = !battenStore.state.quickAddOpen;
                    battenStore.closeAllPopovers(next ? "quickAdd" : undefined);
                    battenStore.setState("quickAddOpen", next);
                  }}
                  class="w-7 h-7 rounded-pill bg-surface-2 hover:bg-surface-hover text-fg flex items-center justify-center transition-colors"
                >
                  <PlusIcon class="w-4 h-4" />
                </button>
              </div>
              <div class="flex items-center gap-2">
                <button
                  ref={modelButtonRef}
                  type="button"
                  aria-label="Model and effort"
                  aria-expanded={battenStore.state.modelPopoverOpen}
                  onClick={() => {
                    const next = !battenStore.state.modelPopoverOpen;
                    battenStore.closeAllPopovers(next ? "model" : undefined);
                    battenStore.setState("modelPopoverOpen", next);
                  }}
                  class="rounded-pill px-2.5 py-1 text-[12px] text-muted hover:text-fg hover:bg-surface-2 flex items-center gap-1.5 transition-colors"
                >
                  <Show when={activeProfile()}>
                    {(profile) => (
                      <ProviderLogo profile={profile()} class="w-3.5 h-3.5 text-fg shrink-0" />
                    )}
                  </Show>
                  <span class="font-medium text-fg">{activeModelLabel()}</span>
                  <span>{EFFORT_LABELS[battenStore.state.selectedEffort] ?? "Medium"}</span>
                  <ChevronDownIcon class="w-3.5 h-3.5" />
                </button>
                <div class="flex items-center gap-1.5">
                  <Show when={isStreaming() && hasDraft()}>
                    <button
                      type="button"
                      aria-label="Stop streaming"
                      title="Stop generating"
                      onClick={() => void battenStore.stopActiveTurn()}
                      class="w-7 h-7 rounded-pill bg-surface-2 hover:bg-surface-hover text-fg flex items-center justify-center transition-colors"
                    >
                      <span class="w-2.5 h-2.5 bg-fg rounded-[2px]" />
                    </button>
                  </Show>
                  <Show
                    when={isStreaming() && !hasDraft()}
                    fallback={
                      <button
                        type="button"
                        aria-label={isStreaming() ? "Queue message" : "Send message"}
                        title={isStreaming() ? "Queue follow-up" : "Send message"}
                        onClick={() => void battenStore.submitPrompt()}
                        class="w-7 h-7 rounded-pill bg-action text-action-fg flex items-center justify-center hover:opacity-90 transition-opacity"
                      >
                        <ArrowUpIcon class="w-3.5 h-3.5" />
                      </button>
                    }
                  >
                    <button
                      type="button"
                      aria-label="Stop streaming"
                      title="Stop generating"
                      onClick={() => void battenStore.stopActiveTurn()}
                      class="w-7 h-7 rounded-pill bg-action text-action-fg flex items-center justify-center hover:opacity-90 transition-all"
                    >
                      <span class="w-2.5 h-2.5 bg-action-fg rounded-[2px]" />
                    </button>
                  </Show>
                </div>
              </div>
            </div>
          </div>
          <Show when={battenStore.state.quickAddOpen}>
            <QuickAddMcpPopover anchorEl={() => quickAddButtonRef} />
          </Show>
          <Show when={battenStore.state.modelPopoverOpen}>
            <ModelEffortPopover anchorEl={() => modelButtonRef} />
          </Show>
        </div>
      </div>
    </main>
  );
}
