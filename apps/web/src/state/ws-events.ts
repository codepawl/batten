import { ChatWidgetPayloadSchema } from "@batten/protocol";
import { produce } from "solid-js/store";
import { connectDaemonSocket, fetchHealth, fetchThreadNodes } from "../lib/api";
import { applyUiZoomPreference } from "../lib/ui-zoom";
import { normalizePendingNativeQuestion } from "../lib/widget-state";
import { evaluateWidgetEscalation } from "../lib/widget-escalation";
import { sanitizeWidgetHtmlAndCss } from "../lib/widget-sanitizer";
import type {
  AppSettings,
  ApprovalRequest,
  AuditFindingRecord,
  AuditRunRecord,
  BackgroundTaskRecord,
  ChatWidgetPayload,
  CriticReviewResult,
  GoalLedgerState,
  PendingNativeQuestion,
  ScheduleRecord,
  SessionNode,
  SwarmRunRecord,
  ThreadRecord,
  ThreadTask,
  TurnReceiptView,
  UsageWindow,
  VerifyGateReport,
  WidgetEscalationReason,
} from "../lib/types";
import {
  applyChatWidthPreference,
  applyFontSizePreference,
  applyThemePreference,
} from "./dom-preferences";
import { createWsStreamEventsHandler } from "./ws-stream-events";
import type {
  BattenState,
  CachedThreadEntry,
  ShowToastFn,
  StoreSetState,
  SystemNotificationPayload,
} from "./types";

export interface WsEventsDeps {
  state: BattenState;
  setState: StoreSetState;
  localSubmittingThreadIds: Set<string>;
  showToast: ShowToastFn;
  upsertCachedThread: (
    threadId: string,
    branchId: string | null | undefined,
    patch: Partial<CachedThreadEntry>,
  ) => void;
  refreshMcp: () => Promise<void>;
  refreshWebSearchStatus: () => Promise<void>;
  refreshActivity: () => Promise<void>;
  refreshThreads: () => Promise<void>;
  refreshDiff: (threadId: string) => Promise<void>;
  refreshThreadTasks: (threadId: string) => Promise<void>;
  refreshTraces: (threadId?: string) => Promise<void>;
  refreshUsage: (window?: UsageWindow, refresh?: boolean) => Promise<void>;
  syncDerivedWidgetAndQuestionState: (
    threadId: string,
    branchId: string | null | undefined,
    nodes: readonly SessionNode[],
    options?: { markExistingAsSeen?: boolean },
  ) => void;
  escalateWidget: (
    threadId: string,
    branchId: string,
    widget: ChatWidgetPayload,
    reason: WidgetEscalationReason,
    options?: {
      openInspector?: boolean;
      measuredHeight?: number;
      measuredWidth?: number;
      surroundingText?: string;
    },
  ) => void;
  extractLatestReports: (nodes: SessionNode[], preserveExisting?: boolean) => void;
  drainQueuedPromptsForThread: (threadId: string) => Promise<void>;
  reconcileQueuedPrompts: () => Promise<void>;
  dispatchSystemNotification: (payload: SystemNotificationPayload) => Promise<boolean>;
  handleAuditWsUpdated: (run: AuditRunRecord) => void;
  handleAuditFindingsWsUpdated: (
    runId: string,
    findings: readonly AuditFindingRecord[],
  ) => void;
}

export function createWsEventsSlice(deps: WsEventsDeps) {
  const {
    state,
    setState,
    upsertCachedThread,
    refreshMcp,
    refreshWebSearchStatus,
    refreshActivity,
    refreshThreads,
    refreshDiff,
    refreshThreadTasks,
    refreshTraces,
    syncDerivedWidgetAndQuestionState,
    escalateWidget,
    reconcileQueuedPrompts,
    dispatchSystemNotification,
    handleAuditWsUpdated,
    handleAuditFindingsWsUpdated,
  } = deps;

  let socketHandle: { close: () => void } | null = null;
  let reconnectTickTimer: ReturnType<typeof setInterval> | null = null;

  const handleStreamEvent = createWsStreamEventsHandler(deps);

  const handleWsEvent = (event: Record<string, unknown>): void => {
    const eventType = String(event["type"] ?? "");
    const eventThreadId = typeof event["threadId"] === "string" ? event["threadId"] : null;

    if (eventType === "settings_updated" && event["settings"]) {
      const updated = event["settings"] as AppSettings;
      setState("settings", updated);
      applyThemePreference(updated.theme);
      applyFontSizePreference(updated.fontSize);
      applyChatWidthPreference(updated.chatWidth);
      applyUiZoomPreference(updated.uiZoom);
      return;
    }

    if (eventType === "mcp_updated") {
      void refreshMcp();
      void refreshWebSearchStatus();
      return;
    }

    if (eventType === "thread_updated" && event["thread"]) {
      const updated = event["thread"] as ThreadRecord;
      setState(
        produce((draft) => {
          const index = draft.threads.findIndex((entry) => entry.id === updated.id);
          if (index >= 0) {
            draft.threads[index] = updated;
          }
          draft.threads.sort((left, right) => {
            if (left.pinned !== right.pinned) {
              return left.pinned ? -1 : 1;
            }
            return right.updatedAt.localeCompare(left.updatedAt);
          });
        }),
      );
      return;
    }

    if (eventType === "handoff_created" && eventThreadId === state.activeThreadId && event["node"]) {
      setState("nodes", (previous) => [...previous, event["node"] as SessionNode]);
      return;
    }

    if (
      eventType === "branch_truncated" &&
      eventThreadId !== null &&
      eventThreadId === state.activeThreadId &&
      Array.isArray(event["nodes"])
    ) {
      const truncatedNodes = event["nodes"] as SessionNode[];
      setState("nodes", truncatedNodes);
      syncDerivedWidgetAndQuestionState(eventThreadId, state.activeBranchId, truncatedNodes, {
        markExistingAsSeen: true,
      });
      return;
    }

    if (
      eventType === "node_appended" &&
      eventThreadId !== null &&
      eventThreadId === state.activeThreadId &&
      event["node"]
    ) {
      const appendedNode = event["node"] as SessionNode;
      const currentBranchId = state.activeBranchId || "main";
      const appendedBranchId = appendedNode.branchId || "main";
      if (appendedBranchId === currentBranchId) {
        setState(
          produce((draft) => {
            if (!draft.nodes.some((entry) => entry.id === appendedNode.id)) {
              draft.nodes.push(appendedNode);
            }
          }),
        );
        upsertCachedThread(eventThreadId, currentBranchId, {
          nodes: [...state.nodes],
          fetchedAt: Date.now(),
        });
        syncDerivedWidgetAndQuestionState(eventThreadId, currentBranchId, state.nodes);
        if (
          appendedNode.kind === "system_note" &&
          appendedNode.payload["subtype"] === "chat_widget"
        ) {
          const parsedWidget = ChatWidgetPayloadSchema.safeParse(appendedNode.payload["widget"]);
          if (parsedWidget.success) {
            let sanitizedHasTabsOrFilters = false;
            if (parsedWidget.data.tier === 3 && parsedWidget.data.html) {
              sanitizedHasTabsOrFilters = sanitizeWidgetHtmlAndCss(
                parsedWidget.data.html,
              ).hasTabsOrFilters;
            }
            const decision = evaluateWidgetEscalation({
              widget: parsedWidget.data,
              sanitizedHasTabsOrFilters,
            });
            if (decision.escalated && decision.primaryReason) {
              escalateWidget(
                eventThreadId,
                currentBranchId,
                parsedWidget.data,
                decision.primaryReason,
                { openInspector: true },
              );
            }
          }
        }
        if (
          appendedNode.kind === "system_note" &&
          appendedNode.payload["subtype"] === "asking_submission"
        ) {
          const questionId =
            typeof appendedNode.payload["questionId"] === "string"
              ? appendedNode.payload["questionId"]
              : "";
          if (questionId && state.pendingNativeQuestion?.questionId === questionId) {
            setState("pendingNativeQuestion", null);
          }
        }
      }
      return;
    }

    if (eventType === "schedules_updated" && Array.isArray(event["schedules"])) {
      const activeOnly = (event["schedules"] as ScheduleRecord[]).filter(
        (entry) => entry.status === "active" || entry.status === "paused",
      );
      setState("schedules", activeOnly);
      return;
    }

    if (eventType === "background_tasks_updated" && Array.isArray(event["tasks"])) {
      setState("backgroundTasks", event["tasks"] as BackgroundTaskRecord[]);
      if (typeof event["maxConcurrent"] === "number") {
        setState("maxConcurrentBackgroundTasks", event["maxConcurrent"]);
      }
      return;
    }

    if (eventType === "prompt_suggestion_updated" && eventThreadId) {
      const suggestionText =
        typeof event["suggestion"] === "string" ? event["suggestion"].trim() : "";
      const eventBranchId = String(event["branchId"] ?? "");
      const eventTurnId = typeof event["turnId"] === "string" ? event["turnId"] : null;
      setState(
        produce((draft) => {
          draft.promptSuggestionsByThread[eventThreadId] = suggestionText
            ? { branchId: eventBranchId, turnId: eventTurnId, text: suggestionText }
            : null;
        }),
      );
      return;
    }

    if (eventType === "swarm_update" && eventThreadId && event["swarm"]) {
      const swarm = event["swarm"] as SwarmRunRecord;
      setState(
        produce((draft) => {
          const existing = draft.swarmsByThread[eventThreadId] ?? [];
          draft.swarmsByThread[eventThreadId] = [
            swarm,
            ...existing.filter((entry) => entry.id !== swarm.id),
          ].slice(0, 10);
        }),
      );
      return;
    }

    if (eventType === "audit_updated" && event["run"]) {
      handleAuditWsUpdated(event["run"] as AuditRunRecord);
      return;
    }

    if (
      eventType === "audit_findings_updated" &&
      typeof event["runId"] === "string" &&
      Array.isArray(event["findings"])
    ) {
      handleAuditFindingsWsUpdated(
        event["runId"],
        event["findings"] as AuditFindingRecord[],
      );
      return;
    }

    if (eventType === "goal_round_updated" && eventThreadId && event["ledger"]) {
      const ledger = event["ledger"] as GoalLedgerState;
      setState(
        produce((draft) => {
          if (ledger.status === "running" || ledger.status === "paused") {
            draft.activeGoalsByThread[eventThreadId] = ledger;
          } else {
            delete draft.activeGoalsByThread[eventThreadId];
          }
        }),
      );
      if (eventThreadId === state.activeThreadId) {
        setState("goalLedger", ledger);
        setState("goalRunning", ledger.status === "running");
        if (event["nodeId"]) {
          void fetchThreadNodes(eventThreadId, state.activeBranchId ?? undefined)
            .then((response) => {
              if (state.activeThreadId === eventThreadId) {
                setState("nodes", response.nodes);
              }
            })
            .catch(() => {});
        }
      }
      return;
    }

    if (eventType === "goal_completed" && eventThreadId) {
      const status = String(event["status"] ?? "failed");
      const spentUsd = typeof event["spentUsd"] === "number" ? event["spentUsd"] : 0;
      const roundsRun = typeof event["roundsRun"] === "number" ? event["roundsRun"] : 0;
      void refreshActivity();
      if (status !== "paused" && typeof document !== "undefined" && document.hidden) {
        const goalLabel = String(event["goal"] ?? "Goal").slice(0, 90);
        const costNote = spentUsd > 0 ? ` ($${spentUsd.toFixed(3)})` : "";
        void dispatchSystemNotification({
          id: `goal-${eventThreadId}-${Date.now()}`,
          title: status === "verified" ? "Goal verified" : `Goal ${status.replace(/_/g, " ")}`,
          body: `${goalLabel} (${roundsRun} rounds)${costNote}`,
          kind: "turn_completed",
          threadId: eventThreadId,
        });
      }
      return;
    }

    if (eventType === "schedule_fired" && eventThreadId) {
      void refreshActivity();
      if (typeof document !== "undefined" && document.hidden) {
        const label = String(event["label"] ?? "Scheduled check").slice(0, 90);
        const preview = String(event["preview"] ?? "").slice(0, 140);
        void dispatchSystemNotification({
          id: `sched-${String(event["scheduleId"] ?? Date.now())}-${Date.now()}`,
          title: label,
          body: preview || "Scheduled check completed.",
          kind: "turn_completed",
          threadId: eventThreadId,
        });
      }
      return;
    }

    if (
      eventType === "turn_receipt" &&
      eventThreadId === state.activeThreadId &&
      event["nodeId"] &&
      event["receipt"]
    ) {
      const targetNodeId = String(event["nodeId"]);
      const receipt = event["receipt"] as TurnReceiptView;
      setState("nodes", (previous) =>
        previous.map((node) =>
          node.id === targetNodeId ? { ...node, payload: { ...node.payload, receipt } } : node,
        ),
      );
      return;
    }

    if (eventType === "user_question_requested" && event["request"]) {
      const request = event["request"] as PendingNativeQuestion;
      if (
        eventThreadId === state.activeThreadId &&
        (request.branchId || "main") === (state.activeBranchId || "main")
      ) {
        setState("pendingNativeQuestion", request);
      }
      if (typeof document !== "undefined" && document.hidden) {
        const primaryQuestion = normalizePendingNativeQuestion(request)[0];
        const optionActions = (primaryQuestion?.options ?? [])
          .slice(0, 3)
          .map((option, index) => ({ id: `option:${index}`, text: option.label }));
        void dispatchSystemNotification({
          id: `question-${request.questionId}`,
          title: "Input needed",
          body: (primaryQuestion?.question || "Agent asked a question").slice(0, 140),
          kind: "question",
          threadId: request.threadId,
          questionId: request.questionId,
          actions: optionActions,
          hasReply: true,
          replyPlaceholder: "Type a custom answer...",
        });
      }
      return;
    }

    if (eventType === "user_question_resolved" && eventThreadId === state.activeThreadId) {
      const questionId = String(event["questionId"] ?? "");
      if (state.pendingNativeQuestion?.questionId === questionId) {
        setState("pendingNativeQuestion", null);
      }
      return;
    }

    if (
      eventType === "verify_completed" &&
      eventThreadId &&
      eventThreadId === state.activeThreadId &&
      event["report"]
    ) {
      const report = event["report"] as VerifyGateReport;
      setState("latestVerify", report);
      setState("verifyRunning", false);
      if (report.results.length > 0) {
        void fetchThreadNodes(eventThreadId, state.activeBranchId ?? undefined)
          .then((response) => {
            if (state.activeThreadId === eventThreadId) {
              setState("nodes", response.nodes);
            }
          })
          .catch(() => {
            // Keep existing nodes if background refresh fails.
          });
      }
      void refreshTraces(eventThreadId);
      return;
    }

    if (
      eventType === "critic_completed" &&
      eventThreadId &&
      eventThreadId === state.activeThreadId &&
      event["review"]
    ) {
      setState("latestCritic", event["review"] as CriticReviewResult);
      setState("criticRunning", false);
      void refreshTraces(eventThreadId);
      return;
    }

    if (eventType === "workspace_updated" && eventThreadId && eventThreadId === state.activeThreadId) {
      void refreshDiff(eventThreadId);
      void refreshThreads();
      return;
    }

    if (eventType === "tasks_updated" && eventThreadId && eventThreadId === state.activeThreadId) {
      if (Array.isArray(event["tasks"])) {
        const nextTasks = event["tasks"] as ThreadTask[];
        setState("threadTasks", nextTasks);
        upsertCachedThread(eventThreadId, state.activeBranchId || "main", {
          threadTasks: nextTasks,
        });
      } else {
        void refreshThreadTasks(eventThreadId);
      }
      return;
    }

    if (eventType === "approval_requested" && event["request"]) {
      const request = event["request"] as ApprovalRequest;
      setState(
        produce((draft) => {
          if (!draft.pendingApprovals.some((entry) => entry.approvalId === request.approvalId)) {
            draft.pendingApprovals.push(request);
          }
        }),
      );
      if (typeof document !== "undefined" && document.hidden) {
        const summary = (request.command || request.toolName)
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 140);
        void dispatchSystemNotification({
          id: `approval-${request.approvalId}`,
          title: "Approval needed",
          body: summary,
          kind: "approval",
          threadId: request.threadId,
          approvalId: request.approvalId,
          actions: [
            { id: "allow_once", text: "Allow once" },
            { id: "always_allow", text: "Always allow" },
            { id: "deny_and_continue", text: "Deny" },
          ],
          hasReply: true,
          replyPlaceholder: "Deny & reply with instructions...",
        });
      }
      return;
    }

    if (eventType === "approval_resolved" && event["decision"]) {
      const decision = event["decision"] as { approvalId: string };
      setState("pendingApprovals", (previous) =>
        previous.filter((entry) => entry.approvalId !== decision.approvalId),
      );
      return;
    }

    handleStreamEvent(eventType, eventThreadId, event);
  };

  const startSocket = (): void => {
    socketHandle?.close();
    socketHandle = connectDaemonSocket({
      onOpen: () => {
        setState("connectionState", "connected");
        setState("reconnectSeconds", 0);
        if (reconnectTickTimer) {
          clearInterval(reconnectTickTimer);
          reconnectTickTimer = null;
        }
        if (state.initialBuildId) {
          void fetchHealth()
            .then((nextHealth) => {
              if (
                nextHealth.buildId &&
                state.initialBuildId &&
                nextHealth.buildId !== state.initialBuildId
              ) {
                setState("updateAvailable", true);
              }
            })
            .catch(() => {});
        }
        void reconcileQueuedPrompts();
      },
      onEvent: handleWsEvent,
      onClose: () => {
        setState("connectionState", "reconnecting");
        setState("reconnectSeconds", 2);
        if (!reconnectTickTimer) {
          reconnectTickTimer = setInterval(() => {
            setState("reconnectSeconds", (previous) => (previous > 1 ? previous - 1 : 2));
          }, 1000);
        }
      },
    });
  };

  return {
    handleWsEvent,
    startSocket,
  };
}
