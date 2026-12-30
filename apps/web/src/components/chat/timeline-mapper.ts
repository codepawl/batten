import { ChatWidgetPayloadSchema } from "@batten/protocol";
import { extractValidCapabilityIds, type CapabilityCardId } from "../../lib/capability-cards";
import { parseAssistantQuestion, type ParsedQuestionPrompt } from "../../lib/question-parser";
import {
  buildTurnSteps,
  classifyToolCategory,
  extractWebSources,
  type TimelineToolEntry,
  type TurnStep,
} from "../../lib/timeline-groups";
import { summarizeMarkdownPreview } from "../../lib/turn-rail";
import type {
  ChatWidgetPayload,
  PendingNativeQuestion,
  SessionNode,
  SubmittedQuestionRecord,
  VerifyGateReport,
} from "../../lib/types";
import {
  normalizePendingNativeQuestion,
  reconstructSubmittedQuestionsFromNodes,
} from "../../lib/widget-state";
import { battenStore } from "../../state/store";
import type { TurnRailEntry } from "../TurnRail";

export type TimelineItem =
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

export const RESUME_CONTINUE_PROMPT =
  "The app restarted and cut off your previous response. Resume from the exact point where you were interrupted. If you were waiting for my answer to a question (such as ask_user), ask that question again instead of assuming I skipped it or building ahead on your own. Match the exact language, tone, and conventions of my prior messages in this conversation (do not switch languages because of this instruction).";

export function formatTimeShort(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  } catch {
    return "";
  }
}

export function summarizeToolTarget(args: Record<string, unknown>): string {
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

export function splitLeadingQuote(rawText: string): { quote: string | null; body: string } {
  const matched = /^> ([^\n]+)\n\n([\s\S]+)$/.exec(rawText);
  if (!matched) {
    return { quote: null, body: rawText };
  }
  return { quote: matched[1]!.trim(), body: matched[2]! };
}

export function groupNodesIntoTimeline(nodes: SessionNode[]): TimelineItem[] {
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
      capabilitySuggestions:
        pendingCapabilities.length > 0 ? Array.from(new Set(pendingCapabilities)) : undefined,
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
        pendingStepNodes.push(node);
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

export function buildTurnRailEntries(items: TimelineItem[]): TurnRailEntry[] {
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
}

export interface ActiveQuestionContext {
  nativeQuestion: PendingNativeQuestion | null;
  activeThreadId: string | null;
  activeBranchId: string | null;
  isStreaming: boolean;
  hasPendingApprovals: boolean;
  timelineItems: TimelineItem[];
  scopeSubmitted: Record<string, SubmittedQuestionRecord>;
  dismissedQuestionNodeIds: Record<string, boolean>;
}

export function resolveActiveQuestionPrompt(
  context: ActiveQuestionContext,
): ParsedQuestionPrompt | null {
  const activeBranch = context.activeBranchId || "main";
  const { nativeQuestion } = context;
  if (
    nativeQuestion &&
    nativeQuestion.threadId === context.activeThreadId &&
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
  if (context.isStreaming || context.hasPendingApprovals) {
    return null;
  }
  const lastItem = context.timelineItems[context.timelineItems.length - 1];
  if (!lastItem || lastItem.kind !== "assistant_group" || !lastItem.assistantNode) {
    return null;
  }
  if (
    context.dismissedQuestionNodeIds[lastItem.assistantNode.id] ||
    Boolean(context.scopeSubmitted[lastItem.assistantNode.id])
  ) {
    return null;
  }
  const markdown = String(lastItem.assistantNode.payload["text"] ?? "");
  return parseAssistantQuestion(lastItem.assistantNode.id, markdown);
}

export function focusComposerEditor(): void {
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
}
