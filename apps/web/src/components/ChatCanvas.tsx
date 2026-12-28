import {
  ChatWidgetPayloadSchema,
  formatModelDisplayName,
  formatProviderDisplayName,
} from "@batten/protocol";
import { createVirtualizer } from "@tanstack/solid-virtual";
import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { createAutoScrollController, type ScrollMetrics } from "../lib/chat-autoscroll";
import { attachDismissHandlers } from "../lib/dismiss";
import { formatGuidedReceiptSummary } from "../lib/experience-profile";
import { splitTextWithSessionMentions } from "../lib/session-dnd";
import {
  buildTurnSteps,
  classifyToolCategory,
  extractWebSources,
  formatDisplayPath,
  formatWorkedDuration,
  inferCodeFenceLang,
  parseFileReadOutput,
  parseShellOutput,
  tokenizeShellLine,
  type TimelineToolEntry,
  type TurnStep,
} from "../lib/timeline-groups";
import {
  resolveProjectDisplayDirectory,
  type ChatWidgetPayload,
  type SessionNode,
  type StreamingTurnState,
  type SubmittedQuestionRecord,
  type TurnReceiptView,
  type VerifyGateReport,
} from "../lib/types";
import { basenameOfPath, battenStore } from "../state/store";
import {
  AlertTriangleIcon,
  ArrowDownIcon,
  CheckCircleIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  CloseIcon,
  CompactIcon,
  CopyIcon,
  ChatIcon,
  CornerDownRightIcon,
  EditIcon,
  FileIcon,
  FolderIcon,
  ForkIcon,
  GitBranchIcon,
  GlobeIcon,
  MoreIcon,
  RetryIcon,
  SubagentIcon,
  TerminalIcon,
  UndoIcon,
} from "./Icons";
import { AskingPanel } from "./AskingPanel";
import { ChatWidgetHost } from "./ChatWidgetHost";
import { CapabilityCardList } from "./CapabilityCardList";
import { extractValidCapabilityIds, type CapabilityCardId } from "../lib/capability-cards";
import { FileTypeIcon } from "./FileTypeIcon";
import { InlineNoticeBlock } from "./InlineNoticeBlock";
import { LiveActivityBar } from "./LiveActivityBar";
import { SwarmBoardCard } from "./SwarmBoardCard";
import { TimelineHairlineNotice } from "./TimelineHairlineNotice";
import { StreamingMarkdown } from "./StreamingMarkdown";
import { MarkdownBlock } from "./MarkdownBlock";
import { PromptComposer } from "./PromptComposer";
import { ProviderLogo, resolveModelBrand } from "./ProviderLogo";
import { TerminalDrawer } from "./TerminalDrawer";
import { TurnRail, type TurnRailEntry } from "./TurnRail";
import { summarizeMarkdownPreview } from "../lib/turn-rail";
import { classifyTurnError, formatErrorDebugReport, redactSecrets } from "../lib/turn-errors";
import {
  attachmentUrlFromStagedPath,
  extractAttachedImagesFromUserText,
  fileNameFromPath,
} from "../lib/image-annotations";
import {
  parseAssistantQuestion,
  type ParsedQuestionPrompt,
} from "../lib/question-parser";
import {
  buildConciseSummaryChipText,
  buildWidgetScopeKey,
  normalizeAskQuestionItems,
  normalizePendingNativeQuestion,
  reconstructSubmittedQuestionsFromNodes,
} from "../lib/widget-state";

type TimelineItem =
  | { id: string; kind: "handoff"; node: SessionNode }
  | { id: string; kind: "user"; node: SessionNode }
  | {
      id: string;
      kind: "assistant_group";
      anchorNode: SessionNode;
      assistantNode: SessionNode | null;
      toolCalls: TimelineToolEntry[];
      diffs: SessionNode[];
      steps: TurnStep[];
      widgets: Array<{ node: SessionNode; widget: ChatWidgetPayload }>;
      submittedQuestions: SubmittedQuestionRecord[];
      verifyReport?: VerifyGateReport | null;
      interruptedNote?: SessionNode | null;
      scheduleReports?: SessionNode[];
      capabilitySuggestions?: CapabilityCardId[];
    };

function formatTimeShort(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  } catch {
    return "";
  }
}

function summarizeToolTarget(args: Record<string, unknown>): string {
  const targetThreadId = args["threadId"];
  if (typeof targetThreadId === "string" && targetThreadId.trim().length > 0) {
    const action = typeof args["action"] === "string" ? args["action"].trim() : "";
    const resolvedTitle = battenStore.resolveThreadTitle(targetThreadId.trim());
    return action ? `${action} ${resolvedTitle}` : resolvedTitle;
  }
  const candidates = ["command", "CommandLine", "file_path", "path", "Path", "Target", "query", "url"];
  for (const key of candidates) {
    const value = args[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }
  const paths = args["paths"];
  if (Array.isArray(paths) && typeof paths[0] === "string") {
    return paths[0];
  }
  return "";
}

const RESUME_CONTINUE_PROMPT =
  "The app restarted and cut off your previous response. Resume from the exact point where you were interrupted. If you were waiting for my answer to a question (such as ask_user), ask that question again instead of assuming I skipped it or building ahead on your own. Match the exact language, tone, and conventions of my prior messages in this conversation (do not switch languages because of this instruction).";

function groupNodesIntoTimeline(nodes: SessionNode[]): TimelineItem[] {
  const items: TimelineItem[] = [];
  let pendingTools: TimelineToolEntry[] = [];
  let pendingDiffs: SessionNode[] = [];
  let pendingStepNodes: SessionNode[] = [];
  let pendingWidgets: Array<{ node: SessionNode; widget: ChatWidgetPayload }> = [];
  let pendingAskingNotes: SessionNode[] = [];
  let pendingAnchor: SessionNode | null = null;
  let pendingInterruptedNote: SessionNode | null = null;
  let pendingScheduleReports: SessionNode[] = [];
  let pendingCapabilities: CapabilityCardId[] = [];

  const flushPendingGroup = (assistantNode: SessionNode | null) => {
    const anchor = assistantNode ?? pendingAnchor;
    if (!anchor) {
      return;
    }
    const steps = buildTurnSteps(pendingTools, pendingDiffs, pendingStepNodes);
    const reconstructedSubmissions = Object.values(
      reconstructSubmittedQuestionsFromNodes(
        pendingAskingNotes,
        anchor.threadId,
        anchor.branchId || "main",
      ),
    );
    items.push({
      id: anchor.id,
      kind: "assistant_group",
      anchorNode: anchor,
      assistantNode,
      toolCalls: pendingTools,
      diffs: pendingDiffs,
      steps,
      widgets: pendingWidgets,
      submittedQuestions: reconstructedSubmissions,
      interruptedNote: pendingInterruptedNote,
      scheduleReports: pendingScheduleReports.length > 0 ? pendingScheduleReports : undefined,
      capabilitySuggestions: pendingCapabilities.length > 0 ? Array.from(new Set(pendingCapabilities)) : undefined,
    });
    pendingTools = [];
    pendingDiffs = [];
    pendingStepNodes = [];
    pendingWidgets = [];
    pendingAskingNotes = [];
    pendingAnchor = null;
    pendingInterruptedNote = null;
    pendingScheduleReports = [];
    pendingCapabilities = [];
  };

  for (const node of nodes) {
    if (node.kind === "handoff_checkpoint") {
      flushPendingGroup(null);
      items.push({ id: node.id, kind: "handoff", node });
      continue;
    }
    if (node.kind === "user_message") {
      flushPendingGroup(null);
      if (Boolean(node.payload["hidden"])) {
        continue;
      }
      items.push({ id: node.id, kind: "user", node });
      continue;
    }
    if (node.kind === "tool_call") {
      pendingAnchor = pendingAnchor ?? node;
      pendingStepNodes.push(node);
      const args = (node.payload["arguments"] as Record<string, unknown>) ?? {};
      const toolName = String(node.payload["toolName"] ?? "tool");
      pendingTools.push({
        callId: String(node.payload["callId"] ?? node.id),
        toolName,
        category: classifyToolCategory(toolName),
        target: summarizeToolTarget(args),
        status: "running",
        summary: "",
        output: "",
        outputTruncated: false,
        sources: [],
      });
      continue;
    }
    if (node.kind === "tool_result") {
      pendingAnchor = pendingAnchor ?? node;
      const callId = String(node.payload["callId"] ?? "");
      const matching = pendingTools.find((entry) => entry.callId === callId);
      if (matching) {
        matching.status = String(node.payload["status"] ?? "ok");
        matching.exitCode =
          typeof node.payload["exitCode"] === "number" ? node.payload["exitCode"] : undefined;
        matching.summary = String(node.payload["summary"] ?? "");
        matching.output = typeof node.payload["output"] === "string" ? node.payload["output"] : "";
        matching.outputTruncated = Boolean(node.payload["outputTruncated"]);
        if (matching.category === "web_search") {
          matching.sources = extractWebSources(
            node.payload["sources"],
            matching.output || matching.summary,
          );
        }
      }
      continue;
    }
    if (node.kind === "file_diff") {
      pendingAnchor = pendingAnchor ?? node;
      pendingDiffs.push(node);
      pendingStepNodes.push(node);
      continue;
    }
    if (node.kind === "system_note") {
      const subtype = String(node.payload["subtype"] ?? "");
      if (
        subtype === "assistant_step" ||
        subtype === "context_compacted" ||
        subtype === "subagent_run"
      ) {
        pendingAnchor = pendingAnchor ?? node;
        pendingStepNodes.push(node);
      } else if (subtype === "chat_widget") {
        const parsedWidget = ChatWidgetPayloadSchema.safeParse(node.payload["widget"]);
        if (parsedWidget.success) {
          pendingAnchor = pendingAnchor ?? node;
          pendingWidgets.push({ node, widget: parsedWidget.data });
        }
      } else if (subtype === "asking_submission") {
        pendingAnchor = pendingAnchor ?? node;
        pendingAskingNotes.push(node);
      } else if (subtype === "turn_interrupted") {
        pendingAnchor = pendingAnchor ?? node;
        pendingInterruptedNote = node;
      } else if (subtype === "schedule_report") {
        pendingAnchor = pendingAnchor ?? node;
        pendingScheduleReports.push(node);
      } else if (subtype === "capability_suggestion") {
        const ids = extractValidCapabilityIds(node.payload["capabilities"]);
        if (ids.length > 0) {
          pendingAnchor = pendingAnchor ?? node;
          pendingCapabilities.push(...ids);
        }
      } else if (subtype === "verify_report" && node.payload["report"]) {
        const report = node.payload["report"] as VerifyGateReport;
        if (report.results.length > 0) {
          const lastItem = items[items.length - 1];
          if (lastItem && lastItem.kind === "assistant_group") {
            lastItem.verifyReport = report;
          }
        }
      }
      continue;
    }
    if (node.kind === "assistant_message") {
      flushPendingGroup(node);
      continue;
    }
  }

  flushPendingGroup(null);
  return items;
}

function StreamingThinkingPanel(props: {
  turnId: string;
  reasoning: string;
  active: boolean;
}) {
  let containerRef: HTMLDivElement | undefined;
  let innerContentRef: HTMLDivElement | undefined;
  const thinkingScroll = createAutoScrollController({ requireUserIntentToUnpin: true });
  let scrollRafId: number | null = null;
  let lastTouchY: number | null = null;
  let releasePointerListeners: (() => void) | null = null;
  let previousTurnId = props.turnId;

  const readMetrics = (): ScrollMetrics | null => {
    if (!containerRef) {
      return null;
    }
    return {
      scrollTop: containerRef.scrollTop,
      scrollHeight: containerRef.scrollHeight,
      clientHeight: containerRef.clientHeight,
    };
  };

  const cancelPendingScroll = () => {
    if (scrollRafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(scrollRafId);
    }
    scrollRafId = null;
  };

  const scrollToBottomNow = () => {
    if (!containerRef) {
      return;
    }
    containerRef.scrollTop = containerRef.scrollHeight;
    const updatedMetrics = readMetrics();
    if (updatedMetrics) {
      thinkingScroll.recordProgrammaticScroll(updatedMetrics);
    }
  };

  const scheduleScrollToBottom = () => {
    if (!thinkingScroll.shouldAutoScroll()) {
      return;
    }
    if (
      (typeof document !== "undefined" && document.hidden) ||
      typeof requestAnimationFrame !== "function"
    ) {
      scrollToBottomNow();
      return;
    }
    if (scrollRafId !== null) {
      return;
    }
    scrollRafId = requestAnimationFrame(() => {
      scrollRafId = null;
      if (thinkingScroll.shouldAutoScroll()) {
        scrollToBottomNow();
      }
    });
  };

  const cleanupPointerListeners = () => {
    if (releasePointerListeners) {
      releasePointerListeners();
      releasePointerListeners = null;
    }
  };

  if (typeof document !== "undefined") {
    const handleVisibilityChange = () => {
      if (document.hidden) {
        cancelPendingScroll();
      } else if (thinkingScroll.shouldAutoScroll()) {
        scrollToBottomNow();
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    onCleanup(() => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    });
  }

  onMount(() => {
    thinkingScroll.pinToBottom();
    scrollToBottomNow();
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const resizeObserver = new ResizeObserver(() => {
      const metrics = readMetrics();
      if (!metrics) {
        return;
      }
      const result = thinkingScroll.onContentResize(metrics);
      if (result.shouldScroll) {
        scheduleScrollToBottom();
      }
    });
    if (innerContentRef) {
      resizeObserver.observe(innerContentRef);
    }
    if (containerRef) {
      resizeObserver.observe(containerRef);
    }
    onCleanup(() => {
      resizeObserver.disconnect();
    });
  });

  onCleanup(() => {
    cancelPendingScroll();
    cleanupPointerListeners();
  });

  createEffect(() => {
    const currentTurnId = props.turnId;
    void props.reasoning;
    if (currentTurnId !== previousTurnId) {
      previousTurnId = currentTurnId;
      thinkingScroll.pinToBottom();
    }
    if (thinkingScroll.shouldAutoScroll()) {
      scheduleScrollToBottom();
    }
  });

  const handleScroll = () => {
    const metrics = readMetrics();
    if (!metrics) {
      return;
    }
    thinkingScroll.onScroll(metrics);
  };

  const handleWheel = (event: WheelEvent) => {
    if (!containerRef) {
      return;
    }
    const canScrollUp = containerRef.scrollTop > 0;
    const canScrollDown =
      containerRef.scrollTop + containerRef.clientHeight < containerRef.scrollHeight - 1;
    if (event.deltaY < 0) {
      if (canScrollUp) {
        event.stopPropagation();
        cancelPendingScroll();
        thinkingScroll.onUserScrollUp();
      }
    } else if (event.deltaY > 0 && canScrollDown) {
      event.stopPropagation();
    }
  };

  const handleTouchStart = (event: TouchEvent) => {
    lastTouchY = event.touches[0]?.clientY ?? null;
    thinkingScroll.setUserInteracting(true);
    cancelPendingScroll();
  };

  const handleTouchMove = (event: TouchEvent) => {
    const currentY = event.touches[0]?.clientY ?? null;
    if (lastTouchY !== null && currentY !== null && currentY - lastTouchY > 4) {
      cancelPendingScroll();
      thinkingScroll.onUserScrollUp();
    }
    lastTouchY = currentY;
  };

  const handleTouchEnd = () => {
    lastTouchY = null;
    const metrics = readMetrics();
    thinkingScroll.setUserInteracting(false, metrics ?? undefined);
  };

  const handlePointerDown = (event: PointerEvent) => {
    if (!containerRef) {
      return;
    }
    const rect = containerRef.getBoundingClientRect();
    const isOnScrollbar = event.clientX >= rect.right - 20;
    if (!isOnScrollbar) {
      return;
    }
    event.stopPropagation();
    cancelPendingScroll();
    cleanupPointerListeners();
    thinkingScroll.setUserInteracting(true);
    const finishInteraction = () => {
      cleanupPointerListeners();
      const metrics = readMetrics();
      thinkingScroll.setUserInteracting(false, metrics ?? undefined);
    };
    window.addEventListener("pointerup", finishInteraction, { once: true });
    window.addEventListener("pointercancel", finishInteraction, { once: true });
    releasePointerListeners = () => {
      window.removeEventListener("pointerup", finishInteraction);
      window.removeEventListener("pointercancel", finishInteraction);
    };
  };

  return (
    <div
      ref={containerRef}
      data-thinking-scroll="true"
      class="batten-thinking-guide pl-3.5 ml-1.5 py-0.5 max-h-52 overflow-y-auto batten-scroll-contain"
      onScroll={handleScroll}
      onWheel={handleWheel}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onPointerDown={handlePointerDown}
    >
      <div ref={innerContentRef}>
        <StreamingMarkdown
          markdown={props.reasoning}
          active={props.active}
          class="batten-thinking-prose"
        />
      </div>
    </div>
  );
}

export function ChatCanvas() {
  let scrollElementRef: HTMLDivElement | undefined;
  let contentWrapperRef: HTMLDivElement | undefined;
  const autoScroll = createAutoScrollController({ requireUserIntentToUnpin: true });
  const [showJumpToBottom, setShowJumpToBottom] = createSignal(false);
  let autoScrollRafId: number | null = null;
  let lastTouchY: number | null = null;
  let releasePointerListeners: (() => void) | null = null;
  let previousThreadId: string | null | undefined;
  let previousBranchId: string | null | undefined;
  let previousTurnId: string | null = null;
  let previousUserMessageCount = 0;
  let previousApprovalSignature = "";
  let previousQuestionKey: string | null = null;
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
  let activeForkMenuContainer: HTMLDivElement | undefined;
  let activeForkMenuButton: HTMLButtonElement | undefined;

  createEffect(() => {
    if (!openForkMenuNodeId()) {
      return;
    }
    const cleanup = attachDismissHandlers(
      () => [activeForkMenuContainer, activeForkMenuButton],
      () => setOpenForkMenuNodeId(null),
    );
    onCleanup(cleanup);
  });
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

  const timelineItems = createMemo(() =>
    groupNodesIntoTimeline(battenStore.state.nodes),
  );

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

  const turnRailEntries = createMemo<TurnRailEntry[]>(() => {
    const items = timelineItems();
    const entries: TurnRailEntry[] = [];
    for (let index = 0; index < items.length; index += 1) {
      const current = items[index];
      if (!current || current.kind !== "user") {
        continue;
      }
      const nextItem = items[index + 1];
      const assistantGroup =
        nextItem && nextItem.kind === "assistant_group" ? nextItem : null;
      const diffCount = assistantGroup ? assistantGroup.diffs.length : 0;
      const toolCount = assistantGroup ? assistantGroup.toolCalls.length : 0;
      const assistantMarkdown = assistantGroup?.assistantNode
        ? String(assistantGroup.assistantNode.payload["text"] ?? "")
        : "";
      const hasError = assistantGroup
        ? assistantGroup.toolCalls.some(
            (tool) => tool.status === "error" || tool.status === "blocked",
          )
        : false;
      const rawText = String(current.node.payload["text"] ?? "").trim().replace(/\s+/g, " ");
      entries.push({
        turnNumber: entries.length + 1,
        timelineIndex: index,
        nodeId: current.node.id,
        preview: rawText,
        assistantPreview: summarizeMarkdownPreview(assistantMarkdown),
        hasDiff: diffCount > 0,
        diffCount,
        toolCount,
        hasError,
      });
    }
    return entries;
  });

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

  const activeQuestionPrompt = createMemo<ParsedQuestionPrompt | null>(() => {
    const nativeQuestion = battenStore.state.pendingNativeQuestion;
    const activeBranch = battenStore.state.activeBranchId || "main";
    if (
      nativeQuestion &&
      nativeQuestion.threadId === battenStore.state.activeThreadId &&
      (nativeQuestion.branchId || "main") === activeBranch
    ) {
      const normalizedQuestions = normalizePendingNativeQuestion(nativeQuestion);
      const primaryQuestion = normalizedQuestions[0];
      if (!primaryQuestion) {
        return null;
      }
      return {
        id: `native:${nativeQuestion.questionId}`,
        question: primaryQuestion.question,
        multiSelect: primaryQuestion.multiSelect,
        allowFreeText: true,
        options: primaryQuestion.options,
        questions: normalizedQuestions.map((questionItem) => ({
          id: questionItem.id,
          question: questionItem.question,
          options: questionItem.options,
          multiSelect: questionItem.multiSelect,
          allowFreeText: true,
        })),
      };
    }
    if (isStreaming() || activeApprovals().length > 0) {
      return null;
    }
    const items = timelineItems();
    const lastItem = items[items.length - 1];
    if (!lastItem || lastItem.kind !== "assistant_group" || !lastItem.assistantNode) {
      return null;
    }
    const scopeSubmitted =
      battenStore.state.submittedQuestionsByScope[activeScopeKey()] ?? {};
    if (
      battenStore.state.dismissedQuestionNodeIds[lastItem.assistantNode.id] ||
      Boolean(scopeSubmitted[lastItem.assistantNode.id])
    ) {
      return null;
    }
    const markdown = String(lastItem.assistantNode.payload["text"] ?? "");
    return parseAssistantQuestion(lastItem.assistantNode.id, markdown);
  });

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

  const readScrollMetrics = (): ScrollMetrics | null => {
    if (!scrollElementRef) {
      return null;
    }
    return {
      scrollTop: scrollElementRef.scrollTop,
      scrollHeight: scrollElementRef.scrollHeight,
      clientHeight: scrollElementRef.clientHeight,
    };
  };

  const cancelPendingAutoScroll = () => {
    if (autoScrollRafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(autoScrollRafId);
    }
    autoScrollRafId = null;
  };

  const scrollToBottomNow = () => {
    if (!scrollElementRef) {
      return;
    }
    scrollElementRef.scrollTop = scrollElementRef.scrollHeight;
    const updatedMetrics = readScrollMetrics();
    if (updatedMetrics) {
      autoScroll.recordProgrammaticScroll(updatedMetrics);
    }
    setShowJumpToBottom(false);
    updateActiveTurnFromScroll();
  };

  const scheduleStickToBottom = () => {
    if (!autoScroll.shouldAutoScroll()) {
      return;
    }
    if (
      (typeof document !== "undefined" && document.hidden) ||
      typeof requestAnimationFrame !== "function"
    ) {
      scrollToBottomNow();
      return;
    }
    if (autoScrollRafId !== null) {
      return;
    }
    autoScrollRafId = requestAnimationFrame(() => {
      autoScrollRafId = null;
      if (autoScroll.shouldAutoScroll()) {
        scrollToBottomNow();
      }
    });
  };

  if (typeof document !== "undefined") {
    const handleVisibilityChange = () => {
      if (document.hidden) {
        cancelPendingAutoScroll();
      } else if (autoScroll.shouldAutoScroll()) {
        scrollToBottomNow();
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    onCleanup(() => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    });
  }

  const cleanupPointerListeners = () => {
    if (releasePointerListeners) {
      releasePointerListeners();
      releasePointerListeners = null;
    }
  };

  onMount(() => {
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const resizeObserver = new ResizeObserver(() => {
      const metrics = readScrollMetrics();
      if (!metrics) {
        return;
      }
      const result = autoScroll.onContentResize(metrics);
      setShowJumpToBottom(result.showJumpToBottom);
      if (result.shouldScroll) {
        scheduleStickToBottom();
      }
    });
    if (contentWrapperRef) {
      resizeObserver.observe(contentWrapperRef);
    }
    if (scrollElementRef) {
      resizeObserver.observe(scrollElementRef);
    }
    onCleanup(() => {
      resizeObserver.disconnect();
    });
  });

  onCleanup(() => {
    cancelPendingAutoScroll();
    cleanupPointerListeners();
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
    if (autoScroll.shouldAutoScroll()) {
      scheduleStickToBottom();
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
            if (!row.isConnected) {
              return;
            }
            virtualizer.measureElement(row);
          });
        };
        queueMicrotask(remeasureVisibleRows);
        if (typeof requestAnimationFrame === "function") {
          requestAnimationFrame(remeasureVisibleRows);
        }
      }
    }

    if (threadChanged || newStreamingTurn || newUserMessage || newApproval || newQuestion) {
      autoScroll.pinToBottom();
      setShowJumpToBottom(false);
      scheduleStickToBottom();
      if (newApproval || newQuestion) {
        queueMicrotask(() => {
          scheduleStickToBottom();
        });
      }
    }
  });

  const handleScroll = () => {
    const metrics = readScrollMetrics();
    if (!metrics) {
      return;
    }
    const nextState = autoScroll.onScroll(metrics);
    setShowJumpToBottom(nextState.showJumpToBottom);
    updateActiveTurnFromScroll();
  };

  const handleWheel = (event: WheelEvent) => {
    if (event.deltaY < 0 && scrollElementRef && scrollElementRef.scrollTop > 0) {
      cancelPendingAutoScroll();
      autoScroll.onUserScrollUp();
    }
  };

  const handleScrollKeyDown = (event: KeyboardEvent) => {
    if (
      (event.key === "PageUp" || event.key === "ArrowUp" || event.key === "Home") &&
      scrollElementRef &&
      scrollElementRef.scrollTop > 0 &&
      event.target === scrollElementRef
    ) {
      cancelPendingAutoScroll();
      autoScroll.onUserScrollUp();
    }
  };

  const handleTouchStart = (event: TouchEvent) => {
    lastTouchY = event.touches[0]?.clientY ?? null;
    autoScroll.setUserInteracting(true);
    cancelPendingAutoScroll();
  };

  const handleTouchMove = (event: TouchEvent) => {
    const currentY = event.touches[0]?.clientY ?? null;
    if (lastTouchY !== null && currentY !== null && currentY - lastTouchY > 4) {
      cancelPendingAutoScroll();
      autoScroll.onUserScrollUp();
    }
    lastTouchY = currentY;
  };

  const handleTouchEnd = () => {
    lastTouchY = null;
    const metrics = readScrollMetrics();
    const nextState = autoScroll.setUserInteracting(false, metrics ?? undefined);
    setShowJumpToBottom(nextState.showJumpToBottom);
  };

  const handlePointerDown = (event: PointerEvent) => {
    if (!scrollElementRef) {
      return;
    }
    const rect = scrollElementRef.getBoundingClientRect();
    const isOnScrollbar = event.clientX >= rect.right - 20;
    if (!isOnScrollbar) {
      return;
    }
    cancelPendingAutoScroll();
    cleanupPointerListeners();
    autoScroll.setUserInteracting(true);
    const finishInteraction = () => {
      cleanupPointerListeners();
      const metrics = readScrollMetrics();
      const nextState = autoScroll.setUserInteracting(false, metrics ?? undefined);
      setShowJumpToBottom(nextState.showJumpToBottom);
    };
    window.addEventListener("pointerup", finishInteraction, { once: true });
    window.addEventListener("pointercancel", finishInteraction, { once: true });
    releasePointerListeners = () => {
      window.removeEventListener("pointerup", finishInteraction);
      window.removeEventListener("pointercancel", finishInteraction);
    };
  };

  const handleJumpToTurn = (timelineIndex: number, nodeId: string) => {
    cancelPendingAutoScroll();
    autoScroll.unpin();
    virtualizer.scrollToIndex(timelineIndex, { align: "start", behavior: "smooth" });
    setHighlightedNodeId(nodeId);
    if (highlightTimer) {
      clearTimeout(highlightTimer);
    }
    highlightTimer = setTimeout(() => {
      setHighlightedNodeId(null);
    }, 900);
    const matchingIndex = turnRailEntries().findIndex((entry) => entry.nodeId === nodeId);
    if (matchingIndex >= 0) {
      setActiveTurnIndex(matchingIndex);
    }
  };

  const copyText = (text: string) => {
    void navigator.clipboard?.writeText(text).then(() => battenStore.showToast("Copied"));
  };

  const focusComposerEditor = () => {
    const editor = document.querySelector<HTMLElement>(
      '[contenteditable="true"][role="textbox"]',
    );
    if (!editor) {
      return;
    }
    editor.focus();
    const selection = window.getSelection();
    if (!selection) {
      return;
    }
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
  };

  const renderHandoff = (node: SessionNode) => {
    const isExpanded = () => Boolean(expandedHandoffs()[node.id]);
    const sourceId = String(node.payload["sourceProfileId"] ?? "");
    const targetId = String(node.payload["targetProfileId"] ?? "");
    const isDirectoryChanged = Boolean(node.payload["directoryChanged"]);
    const targetDirectory = String(node.payload["targetDirectory"] ?? "").trim();
    const goal = String(node.payload["goal"] ?? "").trim();
    const changed = Array.isArray(node.payload["changedFiles"])
      ? (node.payload["changedFiles"] as string[])
      : [];
    const diffSnippet = String(node.payload["gitDiff"] ?? "");
    const hasUniqueGoal = () => {
      if (!goal) {
        return false;
      }
      const list = battenStore.state.nodes;
      const nodeIndex = list.findIndex((entry) => entry.id === node.id);
      const adjacentText = [
        nodeIndex > 0 ? list[nodeIndex - 1] : null,
        nodeIndex >= 0 && nodeIndex + 1 < list.length ? list[nodeIndex + 1] : null,
      ]
        .filter((entry): entry is SessionNode => Boolean(entry && entry.kind === "user_message"))
        .map((entry) => String(entry.payload["text"] ?? "").trim());
      return !adjacentText.includes(goal);
    };
    const hasDetails = () => hasUniqueGoal() || changed.length > 0 || diffSnippet.trim().length > 0;

    return (
      <div class="flex flex-col gap-1.5 py-1">
        <button
          type="button"
          disabled={!hasDetails()}
          aria-expanded={hasDetails() ? isExpanded() : undefined}
          data-revealed={isExpanded() ? "true" : "false"}
          onClick={() => {
            if (hasDetails()) {
              setExpandedHandoffs((previous) => ({ ...previous, [node.id]: !previous[node.id] }));
            }
          }}
          class={`batten-reveal-host w-full flex items-center gap-2.5 text-[11.5px] text-muted transition-colors ${
            hasDetails() ? "hover:text-fg cursor-pointer" : "cursor-default"
          }`}
        >
          <span aria-hidden="true" class="flex-1 h-px bg-line/70" />
          <span class="relative inline-flex items-center shrink-0 max-w-[82%]">
            <span class="truncate">
              <Show
                when={isDirectoryChanged}
                fallback={
                  <>
                    Switched from {providerDisplayName(sourceId)}
                    <Show when={targetId && targetId !== sourceId}>
                      <span class="text-subtle"> → {providerDisplayName(targetId)}</span>
                    </Show>
                  </>
                }
              >
                {targetDirectory
                  ? `Moved to ${basenameOfPath(resolveProjectDisplayDirectory(targetDirectory))}`
                  : "Moved workspace folder"}
              </Show>
            </span>
            <Show when={hasDetails()}>
              <span class="batten-hover-reveal absolute left-full top-1/2 -translate-y-1/2 ml-1.5 bg-surface pl-1 pr-1.5 inline-flex items-center gap-0.5 text-subtle whitespace-nowrap">
                <span>Details</span>
                <Show
                  when={isExpanded()}
                  fallback={<ChevronRightIcon class="w-3 h-3" />}
                >
                  <ChevronDownIcon class="w-3 h-3" />
                </Show>
              </span>
            </Show>
          </span>
          <span aria-hidden="true" class="flex-1 h-px bg-line/70" />
        </button>
        <Show when={hasDetails() && isExpanded()}>
          <div class="batten-thinking-guide pl-3.5 ml-1.5 py-0.5 text-[12px] flex flex-col gap-1.5">
            <Show when={hasUniqueGoal()}>
              <div class="text-fg/85">{goal}</div>
            </Show>
            <Show when={changed.length > 0}>
              <div class="font-mono text-[11.5px] text-muted">
                Files: {changed.join(", ")}
              </div>
            </Show>
            <Show when={diffSnippet.trim().length > 0}>
              <pre class="font-mono text-[11px] text-fg/85 overflow-x-auto max-h-40 whitespace-pre">
                {diffSnippet.slice(0, 1200)}
              </pre>
            </Show>
          </div>
        </Show>
      </div>
    );
  };

  const splitLeadingQuote = (rawText: string): { quote: string | null; body: string } => {
    const matched = /^> ([^\n]+)\n\n([\s\S]+)$/.exec(rawText);
    if (!matched) {
      return { quote: null, body: rawText };
    }
    return { quote: matched[1]!.trim(), body: matched[2]! };
  };

  const renderUser = (node: SessionNode) => {
    const text = String(node.payload["text"] ?? "");
    const parsed = splitLeadingQuote(text);
    const extracted = extractAttachedImagesFromUserText(parsed.body);
    const crossSessionMeta = node.payload["crossSession"] as
      | { fromThreadId?: string | null; fromTitle?: string; mode?: string }
      | undefined;
    const textSegments = splitTextWithSessionMentions(extracted.cleanText);
    return (
      <div class="group self-end max-w-[min(78%,520px)] flex flex-col items-end gap-1.5 ml-auto">
        <Show when={crossSessionMeta?.fromTitle}>
          <button
            type="button"
            onClick={() => {
              if (crossSessionMeta?.fromThreadId) {
                void battenStore.openThread(crossSessionMeta.fromThreadId);
              }
            }}
            class="inline-flex items-center gap-1.5 px-2 py-0.5 text-[11.5px] text-subtle hover:text-fg transition-colors"
            title={
              crossSessionMeta?.fromThreadId
                ? `Open session ${crossSessionMeta.fromTitle}`
                : undefined
            }
          >
            <ChatIcon class="w-3 h-3 shrink-0" />
            <span class="truncate max-w-[260px]">From {crossSessionMeta?.fromTitle}</span>
          </button>
        </Show>
        <Show when={parsed.quote}>
          <div class="flex items-start gap-1.5 px-2.5 py-0.5 text-[12px] text-subtle max-w-full">
            <CornerDownRightIcon class="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span class="line-clamp-2 break-words leading-snug">{parsed.quote}</span>
          </div>
        </Show>
        <Show when={extracted.attachmentPaths.length > 0}>
          <div class="flex flex-wrap justify-end gap-1.5 max-w-full">
            <For each={extracted.attachmentPaths}>
              {(stagedPath) => {
                const imageUrl = attachmentUrlFromStagedPath(stagedPath) ?? "";
                const imageName = fileNameFromPath(stagedPath);
                return (
                  <button
                    type="button"
                    title={`Annotate ${imageName}`}
                    onClick={() =>
                      battenStore.openImageAnnotator({
                        sourceKey: `msg-${node.id}-${stagedPath}`,
                        src: imageUrl,
                        name: imageName,
                      })
                    }
                    class="w-16 h-16 rounded-control border border-line overflow-hidden bg-surface-2 hover:border-fg/40 transition-colors cursor-zoom-in shrink-0"
                  >
                    <img
                      src={imageUrl}
                      alt={imageName}
                      class="w-full h-full object-cover"
                    />
                  </button>
                );
              }}
            </For>
          </div>
        </Show>
        <Show when={extracted.cleanText.length > 0}>
          <div class="rounded-plate bg-surface-2 px-4 py-2.5 text-[13.5px] leading-normal text-fg whitespace-pre-wrap break-words">
            <For each={textSegments}>
              {(segment) =>
                segment.type === "text" ? (
                  segment.text
                ) : (
                  <button
                    type="button"
                    onClick={() => void battenStore.openThread(segment.threadId)}
                    title={`Open session ${battenStore.resolveThreadTitle(segment.threadId)}`}
                    class="batten-token batten-token-session hover:border-fg/35 transition-colors cursor-pointer"
                  >
                    <ChatIcon class="w-3 h-3 shrink-0" />
                    <span>{battenStore.resolveThreadTitle(segment.threadId)}</span>
                  </button>
                )
              }
            </For>
          </div>
        </Show>
        <div class="flex items-center gap-2 px-1 text-[11.5px] text-subtle opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
          <span class="tabular-nums">{formatTimeShort(node.createdAt)}</span>
          <button
            type="button"
            aria-label="Copy"
            title="Copy"
            onClick={() => copyText(extracted.cleanText || parsed.body)}
            class="w-6 h-6 rounded-control hover:bg-surface-2 hover:text-fg flex items-center justify-center transition-colors"
          >
            <CopyIcon class="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            aria-label="Edit"
            title="Edit"
            onClick={() => {
              battenStore.setState("composerDraft", extracted.cleanText || parsed.body);
              battenStore.setState(
                "quotedReply",
                parsed.quote
                  ? { nodeId: node.id, preview: parsed.quote, rawText: parsed.quote }
                  : null,
              );
              queueMicrotask(focusComposerEditor);
              battenStore.showToast("Loaded into composer");
            }}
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
    const errorMessage = assistant ? String(assistant.payload["errorMessage"] ?? "").trim() : "";
    const assistantStatus = assistant ? String(assistant.payload["status"] ?? "completed") : "completed";
    const isFailed = assistantStatus === "failed" || errorMessage.length > 0;
    const classifiedError = isFailed ? classifyTurnError(errorMessage) : null;
    const isErrorDebugExpanded = () => Boolean(expandedErrorDebug()[item.id]);
    const workedLabel = assistant
      ? formatWorkedDuration(
          typeof assistant.payload["durationMs"] === "number"
            ? assistant.payload["durationMs"]
            : null,
        )
      : null;
    const modelLabel = assistant?.model ? formatModelDisplayName(assistant.model) : providerDisplayName(assistant?.profileId ?? null);
    const matchedProfile = (battenStore.state.providers?.profiles ?? []).find(
      (entry) => entry.id === assistant?.profileId,
    );
    const modelBrand = resolveModelBrand(assistant?.model, matchedProfile, assistant?.profileId);
    const isMessageMenuOpen = () =>
      Boolean(
        assistant &&
          battenStore.state.contextMenu?.kind === "message" &&
          battenStore.state.contextMenu?.messageNodeId === assistant.id,
      );
    const findPrecedingUserNode = (): SessionNode | null => {
      const nodes = battenStore.state.nodes;
      if (assistant) {
        const assistantIndex = nodes.findIndex((entry) => entry.id === assistant.id);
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
    const totalAdds = item.diffs.reduce((sum, entry) => sum + Number(entry.payload["additions"] ?? 0), 0);
    const totalDels = item.diffs.reduce((sum, entry) => sum + Number(entry.payload["deletions"] ?? 0), 0);
    const hasSteps = item.steps.length > 0;
    const defaultWorkedExpanded =
      item.steps.length <= 2 && item.toolCalls.length <= 3;
    const isWorkedExpanded = () => expandedWorked()[item.id] ?? defaultWorkedExpanded;
    const isReasonExpanded = () => Boolean(expandedReasoning()[item.id]);

    const renderToolDetailCard = (tool: TimelineToolEntry) => {
      const isExpanded = () => Boolean(expandedToolDetails()[tool.callId]);
      const toggleDetail = () =>
        setExpandedToolDetails((previous) => ({ ...previous, [tool.callId]: !previous[tool.callId] }));
      const isCommand = tool.category === "command";
      const isEdit = tool.category === "file_edit" && Boolean(tool.diff);
      const isRead = tool.category === "file_read";
      const isSearch = tool.category === "web_search";
      const displayTarget =
        tool.target || (isSearch ? tool.summary : tool.toolName);
      const shortTarget =
        isRead || isEdit
          ? formatDisplayPath(displayTarget, activeThread()?.workingDirectory)
          : displayTarget;
      const isErrorStatus = tool.status === "error" || tool.status === "blocked";
      const parsedShell = isCommand ? parseShellOutput(tool.output, tool.exitCode) : null;
      const parsedRead = isRead ? parseFileReadOutput(tool.output) : null;
      const buildReadMarkdown = (body: string) => {
        const snippet = body.slice(0, 12000);
        const longestRun = Math.max(0, ...(snippet.match(/`+/g) ?? []).map((run) => run.length));
        const fence = "`".repeat(Math.max(3, longestRun + 1));
        return `${fence}${inferCodeFenceLang(tool.target)}\n${snippet}\n${fence}`;
      };
      const hasBody =
        (isCommand && (tool.output.length > 0 || tool.target.length > 0)) ||
        isEdit ||
        (isSearch && tool.sources.length > 0) ||
        tool.output.length > 0;

      return (
        <div class="flex flex-col gap-1.5">
          <button
            type="button"
            disabled={!hasBody}
            aria-expanded={hasBody ? isExpanded() : undefined}
            onClick={() => {
              if (hasBody) {
                toggleDetail();
              }
            }}
            onContextMenu={(event) => {
              const targetFilePath = isEdit && tool.diff ? tool.diff.filePath : isRead ? displayTarget : "";
              if (!targetFilePath) {
                return;
              }
              event.preventDefault();
              event.stopPropagation();
              battenStore.openFileContextMenu({
                x: event.clientX,
                y: event.clientY,
                filePath: targetFilePath,
                fileLabel: shortTarget || targetFilePath,
              });
            }}
            data-revealed={isExpanded() ? "true" : "false"}
            class={`batten-reveal-host w-fit max-w-full px-1 py-0.5 flex items-center gap-2 text-left text-[12.5px] transition-colors rounded-control ${
              hasBody ? "hover:text-fg text-muted cursor-pointer" : "text-muted cursor-default"
            }`}
          >
            <Show when={isCommand}>
              <TerminalIcon class={`w-3.5 h-3.5 shrink-0 ${isErrorStatus ? "text-bad" : "text-info"}`} />
            </Show>
            <Show when={isEdit}>
              <FileTypeIcon path={tool.diff!.filePath} class="w-3.5 h-3.5 shrink-0" />
            </Show>
            <Show when={isRead}>
              <FileTypeIcon path={displayTarget} class="w-3.5 h-3.5 shrink-0" />
            </Show>
            <Show when={isSearch}>
              <GlobeIcon class="w-3.5 h-3.5 shrink-0 text-info" />
            </Show>
            <Show when={!isCommand && !isEdit && !isRead && !isSearch}>
              <TerminalIcon class="w-3.5 h-3.5 shrink-0 text-subtle" />
            </Show>
            <span class="min-w-0 inline-flex items-baseline gap-1.5 leading-snug">
              <Show when={isCommand}>
                <span class={`font-sans text-[12.5px] leading-snug shrink-0 ${isErrorStatus ? "text-bad" : "text-muted"}`}>
                  {isErrorStatus ? "Command failed" : "Ran"}
                </span>
                <span class="font-mono text-[12px] leading-snug text-fg/85 batten-truncate-baseline min-w-0" title={displayTarget}>
                  {displayTarget}
                </span>
              </Show>
              <Show when={isRead}>
                <span class="font-sans text-[12.5px] leading-snug text-muted shrink-0">Read</span>
                <span class="font-mono text-[12px] leading-snug text-fg/85 batten-truncate-baseline min-w-0" title={displayTarget}>
                  {shortTarget}
                </span>
              </Show>
              <Show when={isEdit && tool.diff}>
                <span class="font-sans text-[12.5px] leading-snug text-muted shrink-0">
                  {tool.diff!.deletions === 0 && tool.diff!.additions > 0 ? "Created" : "Edited"}
                </span>
                <span
                  class="font-mono text-[12px] leading-snug text-fg/85 batten-truncate-baseline min-w-0"
                  title={tool.diff!.filePath}
                >
                  {formatDisplayPath(tool.diff!.filePath, activeThread()?.workingDirectory)}
                </span>
                <span class="font-mono text-[11.5px] leading-snug text-ok shrink-0">+{tool.diff!.additions}</span>
                <span class="font-mono text-[11.5px] leading-snug text-bad shrink-0">-{tool.diff!.deletions}</span>
              </Show>
              <Show when={isSearch}>
                <span class="font-sans text-[12.5px] leading-snug batten-truncate-baseline min-w-0">
                  Searched the web for &ldquo;{displayTarget}&rdquo;
                </span>
              </Show>
              <Show when={!isCommand && !isRead && !isEdit && !isSearch}>
                <span class="font-mono text-[12px] leading-snug text-fg/85 batten-truncate-baseline min-w-0" title={displayTarget}>
                  {displayTarget}
                </span>
              </Show>
            </span>
            <Show when={!isCommand && isErrorStatus}>
              <span class="text-[11px] font-mono text-bad shrink-0">{tool.status}</span>
            </Show>
            <Show when={hasBody}>
              <Show when={isExpanded()} fallback={<ChevronRightIcon class="batten-hover-reveal w-3.5 h-3.5 text-subtle shrink-0" />}>
                <ChevronDownIcon class="batten-hover-reveal w-3.5 h-3.5 text-subtle shrink-0" />
              </Show>
            </Show>
          </button>

          <Show when={hasBody && isExpanded()}>
            <Show when={isCommand && parsedShell}>
              <div class="batten-reveal-host batten-thinking-guide pl-3.5 ml-1.5 py-0.5 flex flex-col gap-1.5">
                <div class="flex items-center justify-between gap-3 text-[11.5px] min-w-0">
                  <div class="flex items-center gap-1.5 min-w-0 flex-1">
                    <span class="font-mono text-[11.5px] text-info shrink-0">$</span>
                    <span class="font-mono text-[11.5px] text-muted truncate" title={tool.target}>
                      {tool.target}
                    </span>
                  </div>
                  <div class="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      aria-label="Copy command output"
                      title="Copy command output"
                      onClick={() =>
                        copyText(
                          parsedShell!.text
                            ? `$ ${tool.target}\n${parsedShell!.text}`
                            : tool.target,
                        )
                      }
                      class="batten-hover-reveal w-6 h-6 rounded-control text-muted hover:bg-surface-hover hover:text-fg flex items-center justify-center transition-colors"
                    >
                      <CopyIcon class="w-3 h-3" />
                    </button>
                    <Show
                      when={tool.status === "ok"}
                      fallback={
                        <span class="text-bad font-medium">
                          {tool.status === "blocked"
                            ? "Blocked by guard"
                            : `Failed${parsedShell!.exitCode !== undefined ? ` (exit ${parsedShell!.exitCode})` : ""}`}
                        </span>
                      }
                    >
                      <span class="inline-flex items-center gap-1 text-ok font-medium">
                        <CheckIcon class="w-3 h-3 shrink-0" />
                        <span>Success</span>
                      </span>
                    </Show>
                  </div>
                </div>
                <Show
                  when={!parsedShell!.isEmpty}
                  fallback={
                    <div class="font-mono text-[11.5px] text-subtle italic">(no output)</div>
                  }
                >
                  <div class="font-mono text-[11.5px] leading-[1.6] overflow-y-auto overflow-x-hidden max-h-60 whitespace-pre-wrap break-words batten-scroll-contain">
                    <For each={parsedShell!.text.split(/\r?\n/)}>
                      {(line) => {
                        const tokens = tokenizeShellLine(line);
                        const isHashLine = tokens[0]?.tone === "hash";
                        return (
                          <div class={isHashLine ? "pl-[8ch] -indent-[8ch]" : undefined}>
                            <For each={tokens}>
                              {(token) => (
                                <span class={`batten-shell-tone-${token.tone}`}>{token.text}</span>
                              )}
                            </For>
                          </div>
                        );
                      }}
                    </For>
                    <Show when={tool.outputTruncated}>
                      <div class="text-subtle">... output truncated to last 16 KB</div>
                    </Show>
                  </div>
                </Show>
              </div>
            </Show>

            <Show when={isRead && parsedRead}>
              <div class="batten-reveal-host batten-thinking-guide pl-3.5 ml-1.5 py-0.5 flex flex-col gap-1.5">
                <div class="flex items-center justify-between gap-3 text-[11.5px] min-w-0">
                  <div class="flex items-center gap-2 min-w-0 flex-1">
                    <span class="font-mono text-[11.5px] text-muted truncate" title={displayTarget}>
                      {shortTarget}
                    </span>
                    <Show when={parsedRead!.rangeLabel}>
                      <span class="text-[11px] text-subtle tabular-nums shrink-0">
                        {parsedRead!.rangeLabel}
                      </span>
                    </Show>
                  </div>
                  <button
                    type="button"
                    aria-label="Copy file content"
                    title="Copy file content"
                    onClick={() => copyText(parsedRead!.body)}
                    class="batten-hover-reveal w-6 h-6 rounded-control text-muted hover:bg-surface-hover hover:text-fg flex items-center justify-center shrink-0 transition-colors"
                  >
                    <CopyIcon class="w-3 h-3" />
                  </button>
                </div>
                <MarkdownBlock
                  markdown={buildReadMarkdown(parsedRead!.body)}
                  class="batten-tool-code batten-scroll-contain"
                  loadingLabel="Loading file preview..."
                  loadingLines={5}
                />
              </div>
            </Show>

            <Show when={isEdit && tool.diff}>
              <div class="batten-reveal-host batten-thinking-guide pl-3.5 ml-1.5 py-0.5 flex flex-col gap-1.5">
                <div class="flex items-center justify-between gap-2 text-[11.5px]">
                  <div class="flex items-center gap-2 font-mono min-w-0">
                    <span class="font-medium text-fg truncate" title={tool.diff!.filePath}>
                      {formatDisplayPath(tool.diff!.filePath, activeThread()?.workingDirectory)}
                    </span>
                    <span class="text-ok shrink-0">+{tool.diff!.additions}</span>
                    <span class="text-bad shrink-0">-{tool.diff!.deletions}</span>
                  </div>
                  <div class="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        battenStore.openInspectorTab("diff");
                      }}
                      class="rounded-pill px-2 py-0.5 text-[11px] font-medium text-muted hover:text-fg hover:bg-surface-hover transition-colors"
                    >
                      Diff pane
                    </button>
                    <button
                      type="button"
                      aria-label="Copy patch"
                      title="Copy patch"
                      onClick={() => copyText(tool.diff!.patch)}
                      class="batten-hover-reveal w-6 h-6 rounded-control text-muted hover:text-fg hover:bg-surface-hover flex items-center justify-center transition-colors"
                    >
                      <CopyIcon class="w-3 h-3" />
                    </button>
                  </div>
                </div>
                <div class="font-mono text-[11.5px] leading-relaxed overflow-x-auto max-h-64 whitespace-pre batten-scroll-contain">
                  <For each={tool.diff!.patch.split(/\r?\n/).slice(0, 200)}>
                    {(line) => {
                      const isMeta =
                        line.startsWith("diff ") ||
                        line.startsWith("index ") ||
                        line.startsWith("---") ||
                        line.startsWith("+++");
                      if (isMeta) {
                        return null;
                      }
                      const isAdd = line.startsWith("+");
                      const isDel = line.startsWith("-");
                      const isHunk = line.startsWith("@@");
                      return (
                        <div
                          class={`px-2 ${
                            isHunk
                              ? "text-info"
                              : isAdd
                                ? "bg-ok/[0.08] text-fg"
                                : isDel
                                  ? "bg-bad/[0.08] text-bad"
                                  : "text-muted"
                          }`}
                        >
                          {line || " "}
                        </div>
                      );
                    }}
                  </For>
                </div>
              </div>
            </Show>

            <Show when={isSearch && tool.sources.length > 0}>
              <div class="grid grid-cols-2 sm:grid-cols-4 gap-1.5 pt-0.5">
                <For each={tool.sources}>
                  {(source) => (
                    <a
                      href={source.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={`${source.title} (${source.domain})`}
                      class="rounded-control bg-surface-2/70 hover:bg-surface-hover px-2 py-1.5 flex items-center gap-1.5 text-[11.5px] text-fg transition-colors min-w-0"
                    >
                      <span class="w-4 h-4 rounded-[4px] bg-surface text-muted font-mono text-[10px] font-medium flex items-center justify-center shrink-0 uppercase">
                        {source.domain.charAt(0)}
                      </span>
                      <span class="truncate">{source.title}</span>
                    </a>
                  )}
                </For>
              </div>
            </Show>

            <Show when={!isCommand && !isEdit && !isRead && !isSearch && tool.output.length > 0}>
              <div class="batten-thinking-guide pl-3.5 ml-1.5 py-0.5">
                <pre class="font-mono text-[11.5px] leading-[1.6] text-fg/85 overflow-x-auto max-h-48 whitespace-pre batten-scroll-contain">
                  {tool.output}
                </pre>
              </div>
            </Show>
          </Show>
        </div>
      );
    };

    const renderStep = (step: TurnStep) => {
      if (step.kind === "narrative") {
        return <MarkdownBlock markdown={step.text} />;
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
        const isExpanded = () => Boolean(expandedSubagents()[step.id]);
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
                onClick={() =>
                  setExpandedSubagents((previous) => ({
                    ...previous,
                    [step.id]: !previous[step.id],
                  }))
                }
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
      const isClusterExpanded = () => expandedTools()[step.id] ?? false;
      return (
        <div class="flex flex-col gap-1">
          <button
            type="button"
            aria-expanded={isClusterExpanded()}
            data-revealed={isClusterExpanded() ? "true" : "false"}
            onClick={() =>
              setExpandedTools((previous) => ({
                ...previous,
                [step.id]: !isClusterExpanded(),
              }))
            }
            class="batten-reveal-host self-start flex items-center gap-1 text-[12.5px] text-muted hover:text-fg transition-colors"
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
              <For each={step.entries}>{(entry) => renderToolDetailCard(entry)}</For>
            </div>
          </Show>
        </div>
      );
    };

    return (
      <div class="group flex flex-col gap-2.5 w-full">
        <Show when={workedLabel && hasSteps}>
          <button
            type="button"
            aria-expanded={isWorkedExpanded()}
            data-revealed={isWorkedExpanded() ? "true" : "false"}
            onClick={() =>
              setExpandedWorked((previous) => ({
                ...previous,
                [item.id]: !isWorkedExpanded(),
              }))
            }
            class="batten-reveal-host self-start flex items-center gap-1 text-[12px] text-subtle hover:text-fg transition-colors"
          >
            <span>{workedLabel}</span>
            <Show
              when={isWorkedExpanded()}
              fallback={<ChevronRightIcon class="batten-hover-reveal w-3.5 h-3.5" />}
            >
              <ChevronDownIcon class="batten-hover-reveal w-3.5 h-3.5" />
            </Show>
          </button>
        </Show>

        <Show when={reasoning.trim().length > 0}>
          <div class="flex flex-col gap-1">
            <button
              type="button"
              data-revealed={isReasonExpanded() ? "true" : "false"}
              onClick={() =>
                setExpandedReasoning((previous) => ({ ...previous, [item.id]: !previous[item.id] }))
              }
              class="batten-reveal-host self-start flex items-center gap-1 text-[12px] text-muted hover:text-fg transition-colors"
            >
              <span>Thought process</span>
              <Show when={isReasonExpanded()} fallback={<ChevronRightIcon class="batten-hover-reveal w-3.5 h-3.5" />}>
                <ChevronDownIcon class="batten-hover-reveal w-3.5 h-3.5" />
              </Show>
            </button>
            <Show when={isReasonExpanded()}>
              <div class="batten-thinking-guide pl-3.5 ml-1.5 py-0.5">
                <MarkdownBlock
                  markdown={reasoning}
                  class="batten-thinking-prose"
                  loadingLabel="Formatting thought process..."
                  loadingLines={3}
                />
              </div>
            </Show>
          </div>
        </Show>

        <Show when={hasSteps && (!workedLabel || isWorkedExpanded())}>
          <div class="flex flex-col gap-2">
            <For each={item.steps}>{(step) => renderStep(step)}</For>
          </div>
        </Show>

        <Show when={text.trim().length > 0}>
          <MarkdownBlock markdown={text} />
        </Show>

        <Show when={item.widgets.length > 0}>
          <div class="flex flex-col gap-2.5">
            <For each={item.widgets}>
              {(widgetEntry) => {
                const escalatedEntry = () =>
                  (
                    battenStore.state.escalatedWidgetsByScope[activeScopeKey()] ?? []
                  ).find((entry) => entry.widgetId === widgetEntry.widget.widgetId);
                return (
                  <ChatWidgetHost
                    widget={widgetEntry.widget}
                    mode="inline"
                    surroundingText={text}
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
                          surroundingText: text,
                        },
                      );
                    }}
                    onOpenInspector={(widget) =>
                      battenStore.openWidgetInspector(widget, { surroundingText: text })
                    }
                    onActionPrompt={(promptText) => void battenStore.submitPrompt(promptText)}
                  />
                );
              }}
            </For>
          </div>
        </Show>

        {(() => {
          const groupSubmittedQuestions = createMemo(() => {
            const scopeSubmitted =
              battenStore.state.submittedQuestionsByScope[activeScopeKey()] ?? {};
            const recordsById = new Map<string, SubmittedQuestionRecord>();
            for (const record of item.submittedQuestions) {
              const enriched = scopeSubmitted[record.id];
              recordsById.set(record.id, enriched ?? record);
            }
            if (assistant && scopeSubmitted[assistant.id]) {
              recordsById.set(assistant.id, scopeSubmitted[assistant.id]!);
            }
            return Array.from(recordsById.values());
          });
          return (
            <Show when={groupSubmittedQuestions().length > 0}>
              <div class="flex flex-col gap-2">
                <For each={groupSubmittedQuestions()}>
                  {(submittedRecord) => (
                    <AskingPanel submittedRecord={submittedRecord} />
                  )}
                </For>
              </div>
            </Show>
          );
        })()}

        <Show when={isFailed && classifiedError}>
          {(errorInfo) => {
            if (errorInfo().category === "quota") {
              return (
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
              );
            }
            const debugReport = () =>
              formatErrorDebugReport({
                classified: errorInfo(),
                rawMessage: errorMessage,
                appVersion: battenStore.state.health?.version,
                buildId: battenStore.state.health?.buildId,
                providerLabel: providerDisplayName(assistant?.profileId ?? null),
                providerId: assistant?.profileId ?? null,
                driver: matchedProfile?.driver ?? null,
                endpoint: matchedProfile?.baseUrl ?? null,
                model: assistant?.model ?? null,
                threadId: battenStore.state.activeThreadId,
                branchId: battenStore.state.activeBranchId,
                nodeId: assistant?.id ?? null,
                timestamp: assistant?.createdAt ?? null,
              });
            return (
              <InlineNoticeBlock
                dataErrorCard
                icon={<AlertTriangleIcon class="w-4 h-4 text-bad shrink-0" />}
                title={errorInfo().title}
                code={errorInfo().code}
                actions={
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        const targetUser = findPrecedingUserNode();
                        if (targetUser) {
                          void battenStore.submitPrompt(String(targetUser.payload["text"] ?? ""), {
                            retryFromUserNodeId: targetUser.id,
                          });
                        }
                      }}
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
                    <Show when={errorInfo().category === "quota"}>
                      <button
                        type="button"
                        onClick={() => battenStore.openSettings("usage")}
                        class="rounded-pill bg-surface hover:bg-surface-hover text-fg px-3 py-1.5 text-[12px] font-medium transition-colors whitespace-nowrap shrink-0"
                      >
                        Open Usage
                      </button>
                    </Show>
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
                  {errorInfo().hint} Source: {providerDisplayName(assistant?.profileId ?? null)}, {modelLabel}.
                </p>
                <button
                  type="button"
                  aria-expanded={isErrorDebugExpanded()}
                  data-revealed={isErrorDebugExpanded() ? "true" : "false"}
                  onClick={(event) => {
                    const nextExpanded = !isErrorDebugExpanded();
                    const cardElement = event.currentTarget.closest("[data-error-card]");
                    setExpandedErrorDebug((previous) => ({
                      ...previous,
                      [item.id]: nextExpanded,
                    }));
                    if (nextExpanded && cardElement instanceof HTMLElement) {
                      window.setTimeout(() => {
                        cardElement.scrollIntoView({ block: "nearest" });
                      }, 30);
                    }
                  }}
                  class="batten-reveal-host self-start flex items-center gap-1 text-[12px] text-muted hover:text-fg transition-colors"
                >
                  <span>Debug details</span>
                  <Show
                    when={isErrorDebugExpanded()}
                    fallback={<ChevronRightIcon class="w-3.5 h-3.5" />}
                  >
                    <ChevronDownIcon class="w-3.5 h-3.5" />
                  </Show>
                </button>
                <Show when={isErrorDebugExpanded()}>
                  <div class="batten-thinking-guide pl-3.5 ml-0.5 py-0.5 font-mono text-[11.5px] leading-relaxed text-fg/85 flex flex-col gap-1.5">
                    <div class="grid grid-cols-[92px_minmax(0,1fr)] gap-x-2 gap-y-0.5">
                      <span class="text-muted">Code</span>
                      <span class="break-words">{errorInfo().code}</span>
                      <span class="text-muted">Provider</span>
                      <span class="break-words">
                        {providerDisplayName(assistant?.profileId ?? null)}
                        {assistant?.profileId ? ` (${assistant.profileId})` : ""}
                      </span>
                      <Show when={matchedProfile?.driver}>
                        <span class="text-muted">Driver</span>
                        <span>{matchedProfile!.driver}</span>
                      </Show>
                      <Show when={matchedProfile?.baseUrl}>
                        <span class="text-muted">Endpoint</span>
                        <span class="break-all">{matchedProfile!.baseUrl}</span>
                      </Show>
                      <Show when={assistant?.model}>
                        <span class="text-muted">Model</span>
                        <span class="break-words">{assistant!.model}</span>
                      </Show>
                      <Show when={battenStore.state.activeThreadId}>
                        <span class="text-muted">Thread</span>
                        <span class="truncate" title={battenStore.state.activeThreadId!}>
                          {battenStore.state.activeThreadId}
                        </span>
                      </Show>
                      <Show when={assistant?.id}>
                        <span class="text-muted">Node</span>
                        <span class="truncate" title={assistant!.id}>
                          {assistant!.id}
                        </span>
                      </Show>
                      <Show when={assistant?.createdAt}>
                        <span class="text-muted">Time</span>
                        <span class="tabular-nums">{assistant!.createdAt}</span>
                      </Show>
                    </div>
                    <Show when={errorMessage}>
                      <div class="font-mono text-[11px] text-muted whitespace-pre-wrap break-words">
                        {redactSecrets(errorMessage)}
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
            );
          }}
        </Show>

        <Show when={item.scheduleReports && item.scheduleReports.length > 0}>
          <For each={item.scheduleReports}>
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

        <Show when={item.interruptedNote}>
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
            const canResume = () => {
              const items = timelineItems();
              return !isStreaming() && items[items.length - 1]?.id === item.id;
            };
            return (
              <TimelineHairlineNotice
                dataNoticeKind="turn_interrupted"
                icon={<AlertTriangleIcon class="w-3.5 h-3.5 text-muted shrink-0" />}
                message={message()}
                actions={
                  <Show when={canResume()}>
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

        <Show when={item.diffs.length > 0}>
          <InlineNoticeBlock
            compact
            icon={<FileIcon class="w-4 h-4 text-muted shrink-0" />}
            title={
              <span class="inline-flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[12.5px] leading-none">
                <span class="font-medium text-fg whitespace-nowrap">
                  Edited {item.diffs.length} {item.diffs.length === 1 ? "file" : "files"}
                </span>
                <span class="inline-flex items-baseline gap-1.5 whitespace-nowrap">
                  <span class="font-mono text-[12px] font-medium tabular-nums text-ok">+{totalAdds}</span>
                  <span class="font-mono text-[12px] font-medium tabular-nums text-bad">-{totalDels}</span>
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

        <Show when={item.verifyReport && item.verifyReport.results.length > 0}>
          {(() => {
            const report = () => item.verifyReport!;
            const passedCount = () => report().results.filter((entry) => entry.passed).length;
            const totalCount = () => report().results.length;
            const isExpanded = () => expandedChecks()[item.id] ?? !report().passed;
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
                    onClick={() =>
                      setExpandedChecks((previous) => ({
                        ...previous,
                        [item.id]: !isExpanded(),
                      }))
                    }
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

        <Show when={item.capabilitySuggestions && item.capabilitySuggestions.length > 0}>
          <CapabilityCardList
            capabilityIds={item.capabilitySuggestions!}
            threadId={battenStore.state.activeThreadId}
          />
        </Show>

        <Show when={assistant}>
          {(() => {
            const nodeId = assistant!.id;
            const rawReceipt = assistant!.payload["receipt"] as TurnReceiptView | undefined;
            const hasReceipt = Boolean(rawReceipt && rawReceipt.totalActions > 0);
            const isReceiptExpanded = () =>
              hasReceipt && Boolean(expandedReceiptNodeIds()[nodeId]);
            const summaryParts: string[] = [];
            let hasCommandFailure = false;
            if (rawReceipt && hasReceipt) {
              if (battenStore.state.settings.experienceProfile === "guided") {
                summaryParts.push(
                  formatGuidedReceiptSummary({
                    filesEdited: rawReceipt.filesEdited,
                    verifyStatus: rawReceipt.verifyStatus,
                    commandsRun: rawReceipt.commandsRun,
                  }),
                );
                hasCommandFailure = rawReceipt.commandsRun.some(
                  (cmd) => !cmd.passed || (cmd.exitCode !== null && cmd.exitCode !== 0),
                );
              } else {
                if (rawReceipt.filesRead.length > 0) {
                  summaryParts.push(`${rawReceipt.filesRead.length} read`);
                }
                if (rawReceipt.filesEdited.length > 0) {
                  summaryParts.push(`${rawReceipt.filesEdited.length} edited`);
                }
                if (rawReceipt.commandsRun.length > 0) {
                  const failedCmd = rawReceipt.commandsRun.find(
                    (cmd) => !cmd.passed || (cmd.exitCode !== null && cmd.exitCode !== 0),
                  );
                  hasCommandFailure = Boolean(failedCmd);
                  const exitSuffix =
                    failedCmd && failedCmd.exitCode !== null ? ` (exit ${failedCmd.exitCode})` : "";
                  summaryParts.push(
                    `${rawReceipt.commandsRun.length} ${rawReceipt.commandsRun.length === 1 ? "cmd" : "cmds"}${exitSuffix}`,
                  );
                }
              }
            }
            const verifyLabel =
              rawReceipt && hasReceipt
                ? rawReceipt.verifyStatus === "passed"
                  ? rawReceipt.verifySummary ?? "Verified"
                  : rawReceipt.verifyStatus === "failed"
                    ? rawReceipt.verifySummary ?? "Checks failed"
                    : rawReceipt.unverifiedEditsWarning
                      ? "Unverified"
                      : ""
                : "";
            const hasReceiptFailure =
              hasCommandFailure || rawReceipt?.verifyStatus === "failed";
            return (
              <>
                <div
                  class={`flex items-center flex-wrap gap-x-1.5 gap-y-0.5 text-[11px] text-subtle pt-0.5 transition-opacity ${
                    isMessageMenuOpen() ||
                    Boolean(openForkMenuNodeId() === nodeId) ||
                    isReceiptExpanded() ||
                    hasReceiptFailure
                      ? "opacity-100"
                      : "opacity-0 group-hover:opacity-100 focus-within:opacity-100"
                  }`}
                >
                  <div class="flex items-center gap-0.5 shrink-0">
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
                  const targetUser = findPrecedingUserNode();
                  if (targetUser) {
                    void battenStore.submitPrompt(String(targetUser.payload["text"] ?? ""), {
                      retryFromUserNodeId: targetUser.id,
                    });
                  }
                }}
                class="w-6 h-6 rounded-control hover:bg-surface-2 hover:text-fg flex items-center justify-center transition-colors"
              >
                <RetryIcon class="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                aria-label="Undo turn"
                title="Undo turn (restore files & prompt)"
                onClick={() => {
                  const threadId = battenStore.state.activeThreadId;
                  const targetUser = findPrecedingUserNode();
                  if (threadId && targetUser) {
                    void battenStore.handleTimeTravelUndo(threadId, targetUser.id);
                  }
                }}
                class="w-6 h-6 rounded-control hover:bg-surface-2 hover:text-fg flex items-center justify-center transition-colors"
              >
                <UndoIcon class="w-3.5 h-3.5" />
              </button>
              <div class="relative inline-flex items-center">
                <button
                  ref={(node) => {
                    if (assistant && openForkMenuNodeId() === assistant.id) {
                      activeForkMenuButton = node;
                    }
                  }}
                  type="button"
                  aria-label="Fork here"
                  title="Fork here"
                  aria-haspopup="menu"
                  aria-expanded={Boolean(assistant && openForkMenuNodeId() === assistant.id)}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (!assistant) {
                      return;
                    }
                    activeForkMenuButton = event.currentTarget;
                    battenStore.closeAllPopovers();
                    setOpenForkMenuNodeId((previous) =>
                      previous === assistant.id ? null : assistant.id,
                    );
                  }}
                  class="w-6 h-6 rounded-control hover:bg-surface-2 hover:text-fg flex items-center justify-center transition-colors"
                >
                  <ForkIcon class="w-3.5 h-3.5" />
                </button>
                <Show when={assistant && openForkMenuNodeId() === assistant.id}>
                  {(() => {
                    const currentThread = activeThread();
                    const canWorktree = Boolean(
                      currentThread && !battenStore.isScratchDirectory(currentThread.workingDirectory),
                    );
                    return (
                      <div
                        ref={(node) => {
                          activeForkMenuContainer = node;
                        }}
                        role="menu"
                        aria-label="Fork options"
                        class="absolute bottom-full left-0 mb-1.5 z-40 w-[184px] rounded-card bg-surface border border-glass-border ring-1 ring-glass-ring shadow-glass p-1 flex flex-col gap-0.5 text-[12px] leading-[1.25] whitespace-nowrap"
                      >
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            const targetThreadId = battenStore.state.activeThreadId;
                            const targetNodeId = assistant?.id;
                            setOpenForkMenuNodeId(null);
                            if (targetThreadId && targetNodeId) {
                              void battenStore.handleQuickFork({
                                threadId: targetThreadId,
                                fromNodeId: targetNodeId,
                                workspaceMode: "current",
                              });
                            }
                          }}
                          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 text-left text-fg transition-colors"
                        >
                          Fork in Current Folder
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          disabled={!canWorktree}
                          title={
                            canWorktree
                              ? "Creates a separate Git worktree so file edits stay isolated."
                              : "Requires a Git repository"
                          }
                          onClick={() => {
                            const targetThreadId = battenStore.state.activeThreadId;
                            const targetNodeId = assistant?.id;
                            setOpenForkMenuNodeId(null);
                            if (targetThreadId && targetNodeId) {
                              void battenStore.handleQuickFork({
                                threadId: targetThreadId,
                                fromNodeId: targetNodeId,
                                workspaceMode: "auto-worktree",
                              });
                            }
                          }}
                          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 disabled:opacity-45 disabled:hover:bg-transparent disabled:cursor-not-allowed text-left text-fg transition-colors"
                        >
                          Fork in New Git Worktree
                        </button>
                      </div>
                    );
                  })()}
                </Show>
              </div>
              <button
                type="button"
                aria-label="More"
                title="More"
                aria-haspopup="menu"
                aria-expanded={isMessageMenuOpen()}
                onClick={(event) => {
                  event.stopPropagation();
                  if (!assistant) {
                    return;
                  }
                  if (isMessageMenuOpen()) {
                    battenStore.setState("contextMenu", null);
                    return;
                  }
                  const rect = event.currentTarget.getBoundingClientRect();
                  const precedingUser = findPrecedingUserNode();
                  battenStore.closeAllPopovers("context");
                  battenStore.setState("contextMenu", {
                    kind: "message",
                    x: rect.left,
                    y: rect.bottom + 6,
                    anchorRect: {
                      top: rect.top,
                      bottom: rect.bottom,
                      left: rect.left,
                      right: rect.right,
                    },
                    threadId: battenStore.state.activeThreadId ?? undefined,
                    messageNodeId: assistant.id,
                    messageText: text,
                    turnUserNodeId: precedingUser?.id,
                  });
                }}
                class="w-6 h-6 rounded-control flex items-center justify-center transition-colors hover:bg-surface-2 hover:text-fg"
              >
                <MoreIcon class="w-3.5 h-3.5" />
              </button>
            </div>
                  <span class="inline-flex items-center gap-1 tabular-nums pl-1 whitespace-nowrap shrink-0">
                    <ProviderLogo brand={modelBrand} class="w-3.5 h-3.5 text-muted shrink-0" />
                    <span>
                      {modelLabel}, {formatTimeShort(assistant!.createdAt)}
                    </span>
                  </span>
                  <Show when={hasReceipt && summaryParts.length > 0}>
                    <button
                      type="button"
                      data-receipt-toggle="true"
                      aria-expanded={isReceiptExpanded()}
                      onClick={() =>
                        setExpandedReceiptNodeIds((previous) => ({
                          ...previous,
                          [nodeId]: !previous[nodeId],
                        }))
                      }
                      class={`inline-flex items-center gap-0.5 rounded-control px-1 py-0.5 text-[11px] hover:bg-surface-2 hover:text-fg transition-colors tabular-nums whitespace-nowrap shrink-0 ${
                        hasReceiptFailure ? "text-bad font-medium" : "text-subtle"
                      }`}
                    >
                      <span>{summaryParts.join(", ")}</span>
                      <Show when={verifyLabel.length > 0}>
                        <span
                          class={
                            rawReceipt?.verifyStatus === "passed"
                              ? "text-ok font-medium"
                              : rawReceipt?.verifyStatus === "failed"
                                ? "text-bad font-medium"
                                : "text-warn font-medium"
                          }
                        >
                          {verifyLabel}
                        </span>
                      </Show>
                      <Show
                        when={isReceiptExpanded()}
                        fallback={<ChevronRightIcon class="w-3 h-3 shrink-0" />}
                      >
                        <ChevronDownIcon class="w-3 h-3 shrink-0" />
                      </Show>
                    </button>
                  </Show>
                </div>
                <Show when={isReceiptExpanded() && rawReceipt}>
                  <div class="mt-1.5 rounded-control border border-line bg-surface-2/40 p-2.5 flex flex-col gap-1.5 text-[11px] font-mono">
                    <Show when={rawReceipt!.filesRead.length > 0}>
                      <div class="flex flex-col gap-0.5">
                        <span class="text-subtle font-sans font-medium">Files read</span>
                        <For each={rawReceipt!.filesRead}>
                          {(filePath) => <span class="text-muted truncate">{filePath}</span>}
                        </For>
                      </div>
                    </Show>
                    <Show when={rawReceipt!.filesEdited.length > 0}>
                      <div class="flex flex-col gap-0.5">
                        <span class="text-subtle font-sans font-medium">Files edited</span>
                        <For each={rawReceipt!.filesEdited}>
                          {(entry) => (
                            <span class="text-fg truncate">
                              {entry.path} (+{entry.additions}/-{entry.deletions})
                            </span>
                          )}
                        </For>
                      </div>
                    </Show>
                    <Show when={rawReceipt!.commandsRun.length > 0}>
                      <div class="flex flex-col gap-0.5">
                        <span class="text-subtle font-sans font-medium">Commands run</span>
                        <For each={rawReceipt!.commandsRun}>
                          {(commandEntry) => (
                            <span
                              class={`truncate ${commandEntry.passed ? "text-ok" : "text-bad"}`}
                            >
                              [exit {commandEntry.exitCode ?? "?"}] {commandEntry.command}
                            </span>
                          )}
                        </For>
                      </div>
                    </Show>
                  </div>
                </Show>
              </>
            );
          })()}
        </Show>
      </div>
    );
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
        onScroll={handleScroll}
        onWheel={handleWheel}
        onKeyDown={handleScrollKeyDown}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
        onPointerDown={handlePointerDown}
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
            {(thread) => {
              const isGeneral = () => battenStore.isScratchDirectory(thread().workingDirectory);
              const displayDir = () => resolveProjectDisplayDirectory(thread().workingDirectory);
              const repoName = () =>
                isGeneral() ? "General conversation" : basenameOfPath(displayDir());
              const branchName = () => battenStore.state.gitShipStatus?.branch ?? null;
              const workspaceModeLabel = () => {
                if (isGeneral()) {
                  return "General";
                }
                return thread().workspaceMode === "auto-worktree" ? "Worktree" : "Direct";
              };
              const starterPrompts = () =>
                isGeneral()
                  ? [
                      "Brainstorm an architecture",
                      "Draft a technical plan",
                      "Debug an error snippet",
                    ]
                  : [
                      "Explain the codebase structure",
                      "Review uncommitted changes",
                      "Run checks and fix any failures",
                      "Find and fix bugs",
                    ];
              return (
                <div
                  data-empty-thread-context="true"
                  class="min-h-[240px] py-10 px-4 flex flex-col items-center justify-center gap-4 text-center batten-fade-in"
                >
                  <div class="w-full max-w-[560px] rounded-card border border-line bg-surface-2/40 p-5 flex flex-col items-center gap-3">
                    <div class="flex items-center justify-center gap-2 flex-wrap">
                      <FolderIcon class="w-4 h-4 text-muted shrink-0" />
                      <h2 class="text-[16px] font-medium tracking-tight text-fg">
                        {repoName()}
                      </h2>
                      <span class="rounded-chip border border-line bg-surface px-2 py-0.5 text-[11px] font-medium text-muted">
                        {workspaceModeLabel()}
                      </span>
                      <Show when={branchName()}>
                        {(branch) => (
                          <span class="inline-flex items-center gap-1 rounded-chip border border-line bg-surface px-2 py-0.5 font-mono text-[11px] text-fg/85">
                            <GitBranchIcon class="w-3 h-3 text-muted shrink-0" />
                            <span>{branch()}</span>
                          </span>
                        )}
                      </Show>
                    </div>
                    <Show when={!isGeneral() && displayDir()}>
                      <p class="font-mono text-[11.5px] text-muted break-all max-w-full">
                        {displayDir()}
                      </p>
                    </Show>
                    <div class="pt-1 flex flex-wrap items-center justify-center gap-2">
                      <For each={starterPrompts()}>
                        {(starter) => (
                          <button
                            type="button"
                            title={`Use starter prompt: ${starter}`}
                            onClick={() => {
                              battenStore.setState("composerDraft", starter);
                              queueMicrotask(focusComposerEditor);
                            }}
                            class="rounded-pill border border-line bg-surface hover:bg-surface-hover px-3 py-1.5 text-[12px] text-fg transition-colors"
                          >
                            {starter}
                          </button>
                        )}
                      </For>
                    </div>
                  </div>
                </div>
              );
            }}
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
              const rowKey = createMemo(() => {
                const current = item();
                return current ? `${current.kind}:${current.id}` : "";
              });
              createEffect(() => {
                void rowKey();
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
                  <Show when={rowKey()} keyed>
                    {(_key) => {
                      const entry = item();
                      if (!entry) return null;
                      if (entry.kind === "handoff") return renderHandoff(entry.node);
                      if (entry.kind === "user") return renderUser(entry.node);
                      return renderAssistantGroup(entry);
                    }}
                  </Show>
                </div>
              );
            }}
          </For>
          </div>

          <Show when={battenStore.state.streamingTurn}>
            {(live) => {
              const visibleTools = () => {
                const persisted = persistedTrailingCallIds();
                const tools = live().tools;
                if (persisted.size === 0) {
                  return tools;
                }
                return tools.filter(
                  (tool) => tool.status === "running" || !persisted.has(tool.callId),
                );
              };
              const activeTool = () =>
                visibleTools().find((tool) => tool.status === "running") ?? null;
              const hasReasoning = () => live().reasoning.trim().length > 0;
              const hasText = () => live().text.length > 0;
              const isThinkingExpanded = () => {
                const override = streamingReasoningOverride();
                if (override !== null) {
                  return override;
                }
                return hasReasoning() && !hasText();
              };
              const isActivelyWorking = () => !hasText() || Boolean(activeTool());
              const streamingProfileId = () =>
                live().profileId ?? battenStore.state.selectedProfileId;
              const streamingModel = () =>
                live().model ?? battenStore.state.selectedModel;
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
                                onClick={() =>
                                  setStreamingReasoningOverride(!isThinkingExpanded())
                                }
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
                              turnId={live().turnId}
                              reasoning={live()?.reasoning ?? ""}
                              active={isActivelyWorking()}
                            />
                          </Show>
                          <Show when={(live()?.compactedCount ?? 0) > 0}>
                            <div class="flex items-center gap-2 text-[12px] text-subtle">
                              <CompactIcon class="w-3.5 h-3.5 shrink-0" />
                              <span>Context automatically compacted</span>
                            </div>
                          </Show>
                          <Show when={(live()?.subagents.length ?? 0) > 0}>
                            <div class="flex flex-col gap-1">
                              <For each={live()?.subagents ?? []}>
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
                                    const pending = activeApprovals();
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
                                  const isExpanded = () => Boolean(expandedToolDetails()[detailKey]);
                                  const toggleDetail = () =>
                                    setExpandedToolDetails((previous) => ({
                                      ...previous,
                                      [detailKey]: !previous[detailKey],
                                    }));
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
                                            toggleDetail();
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
                          <Show when={live()?.text}>
                            {(streamingText) => <StreamingMarkdown markdown={streamingText()} active={Boolean(live())} />}
                          </Show>
                          <Show when={Boolean(live()) && !activeTool() && (hasText() || visibleTools().length > 0)}>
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
            }}
          </Show>

          <For each={activeApprovals()}>
            {(approval) => (
              <InlineNoticeBlock
                dataApprovalCard
                class="w-full mb-3"
                icon={<AlertTriangleIcon class="w-4 h-4 text-warn shrink-0" />}
                title="Allow this command?"
                actions={
                  <>
                    <button
                      type="button"
                      onClick={() => void battenStore.decideApproval(approval.approvalId, "allow_once")}
                      class="rounded-pill bg-action text-action-fg px-3.5 py-1.5 text-[12px] font-medium hover:opacity-90 transition-opacity whitespace-nowrap shrink-0"
                    >
                      Allow once
                    </button>
                    <button
                      type="button"
                      title="Always allow matching command prefixes"
                      onClick={() => void battenStore.decideApproval(approval.approvalId, "always_allow")}
                      class="rounded-pill bg-surface border border-line hover:bg-surface-hover text-fg px-3.5 py-1.5 text-[12px] font-medium transition-colors whitespace-nowrap shrink-0"
                    >
                      Always allow
                    </button>
                    <button
                      type="button"
                      onClick={() => void battenStore.decideApproval(approval.approvalId, "deny_and_continue")}
                      class="rounded-pill bg-surface border border-line hover:bg-surface-hover text-fg px-3.5 py-1.5 text-[12px] font-medium transition-colors whitespace-nowrap shrink-0"
                    >
                      Deny
                    </button>
                  </>
                }
              >
                <Show
                  when={approval.command}
                  fallback={
                    <div class="rounded-control border border-line bg-surface px-3 py-2 text-[12.5px] leading-relaxed text-fg/90 whitespace-pre-wrap break-words">
                      {approval.reason}
                    </div>
                  }
                >
                  {(commandText) => (
                    <div class="flex flex-col gap-2">
                      <div class="rounded-control border border-line bg-code-bg overflow-hidden">
                        <div class="px-2.5 py-1.5 bg-surface-2/60 flex items-center justify-between gap-2 text-[11px] text-muted">
                          <span class="inline-flex items-center gap-1.5 min-w-0">
                            <TerminalIcon class="w-3 h-3 shrink-0 text-info" />
                            <span class="font-medium text-fg/85">Command</span>
                          </span>
                          <button
                            type="button"
                            aria-label="Copy command"
                            title="Copy command"
                            onClick={() => copyText(commandText())}
                            class="w-5 h-5 rounded-control text-muted hover:text-fg hover:bg-surface-hover flex items-center justify-center transition-colors shrink-0"
                          >
                            <CopyIcon class="w-3 h-3" />
                          </button>
                        </div>
                        <pre class="m-0 px-3 py-2 font-mono text-[12px] leading-[1.55] overflow-x-auto max-h-[220px] overflow-y-auto whitespace-pre-wrap break-words text-fg/90">
                          <For each={commandText().split(/\r?\n/)}>
                            {(line, lineIndex) => {
                              const tokens = tokenizeShellLine(line);
                              return (
                                <>
                                  <Show when={lineIndex() > 0}>{"\n"}</Show>
                                  <For each={tokens}>
                                    {(token) => (
                                      <span class={`batten-shell-tone-${token.tone}`}>
                                        {token.text}
                                      </span>
                                    )}
                                  </For>
                                </>
                              );
                            }}
                          </For>
                        </pre>
                      </div>
                      <Show when={approval.reason && approval.reason.trim() !== commandText().trim()}>
                        <p class="m-0 text-[12px] text-muted leading-snug">
                          {approval.reason}
                        </p>
                      </Show>
                    </div>
                  )}
                </Show>
              </InlineNoticeBlock>
            )}
          </For>
        </div>
      </div>
      <div
        aria-hidden="true"
        class="pointer-events-none absolute inset-x-0 bottom-0 h-5 bg-gradient-to-t from-surface via-surface/85 to-transparent z-[5]"
      />
      <Show when={showJumpToBottom() && !activeQuestionPrompt()}>
        <button
          type="button"
          aria-label="Jump to bottom"
          onClick={() => {
            autoScroll.pinToBottom();
            scrollToBottomNow();
          }}
          class="absolute bottom-3 right-4 sm:right-6 z-10 w-8 h-8 rounded-pill bg-surface border border-line shadow-glass flex items-center justify-center text-muted hover:text-fg hover:bg-surface-2 transition-colors"
        >
          <ArrowDownIcon class="w-3.5 h-3.5" />
        </button>
      </Show>
      </div>

      <TerminalDrawer />

      <div class="px-4 sm:px-6 pb-3.5 pt-1 shrink-0 relative">
        <div class="w-full max-w-[var(--batten-chat-width,680px)] mx-auto flex flex-col gap-2">
        <Show when={activeQuestionPrompt()}>
          {(prompt) => (
            <AskingPanel
              prompt={prompt()}
              onSubmit={(formattedAnswer, metadata) => {
                const currentPrompt = prompt();
                const nativeQuestion = battenStore.state.pendingNativeQuestion;
                if (nativeQuestion && currentPrompt.id === `native:${nativeQuestion.questionId}`) {
                  void battenStore.submitNativeQuestionAnswer(nativeQuestion, formattedAnswer, {
                    selections: metadata?.selections,
                    questions: metadata?.questions,
                    summaryChipText: metadata?.summaryChipText,
                    status: "submitted",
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
              }}
              onSkip={() => {
                const currentPrompt = prompt();
                const nativeQuestion = battenStore.state.pendingNativeQuestion;
                if (nativeQuestion && currentPrompt.id === `native:${nativeQuestion.questionId}`) {
                  void battenStore.submitNativeQuestionAnswer(nativeQuestion, "", {
                    status: "skipped",
                    summaryChipText: buildConciseSummaryChipText("", "skipped"),
                  });
                  return;
                }
                battenStore.dismissQuestionNode(currentPrompt.id);
              }}
              onDismiss={() => {
                const currentPrompt = prompt();
                const nativeQuestion = battenStore.state.pendingNativeQuestion;
                if (nativeQuestion && currentPrompt.id === `native:${nativeQuestion.questionId}`) {
                  void battenStore.submitNativeQuestionAnswer(nativeQuestion, "", {
                    status: "skipped",
                    summaryChipText: buildConciseSummaryChipText("", "skipped"),
                  });
                  return;
                }
                battenStore.dismissQuestionNode(currentPrompt.id);
              }}
            />
          )}
        </Show>
        <LiveActivityBar threadId={activeThread()?.id ?? null} />
        <SwarmBoardCard threadId={activeThread()?.id ?? null} />
        <PromptComposer
          placement="top"
          workingDirectory={() => activeThread()?.workingDirectory ?? ""}
          isStreaming={isStreaming}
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

              <Show when={battenStore.getQueuedPrompts(activeThread()?.id).length > 0}>
                <div
                  data-queue-tray="true"
                  class={`bg-surface-2/70 px-3 py-1.5 flex flex-col gap-1 text-[12px] ${
                    battenStore.state.connectionState === "connected" ? "rounded-t-[inherit]" : ""
                  }`}
                >
                  <For each={battenStore.getQueuedPrompts(activeThread()?.id)}>
                    {(queuedItem) => (
                      <div class="flex items-center justify-between gap-2 min-w-0">
                        <span class="text-muted truncate min-w-0">
                          <span class="text-subtle font-medium">Queued</span>{" "}
                          {queuedItem.text}
                        </span>
                        <div class="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={battenStore.isInterruptingThread(activeThread()?.id)}
                            onClick={() => {
                              const threadId = activeThread()?.id;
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
                              const threadId = activeThread()?.id;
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
    </main>
  );
}
