import { produce } from "solid-js/store";
import {
  buildWidgetScopeKey,
  extractStaticEscalatedWidgets,
  loadPersistedSubmittedQuestions,
  loadPersistedWidgetEscalations,
  markWidgetEscalatedOnce,
  persistSubmittedQuestion,
  persistWidgetEscalation,
  reconstructSubmittedQuestionsFromNodes,
} from "../lib/widget-state";
import { evaluateWidgetEscalation } from "../lib/widget-escalation";
import { sanitizeWidgetHtmlAndCss } from "../lib/widget-sanitizer";
import type {
  ChatWidgetPayload,
  EscalatedWidgetEntry,
  InspectorTab,
  SessionNode,
  SubmittedQuestionRecord,
  WidgetEscalationReason,
} from "../lib/types";
import type { BattenState, StoreSetState } from "./types";

export interface WidgetSyncDeps {
  state: BattenState;
  setState: StoreSetState;
  openInspectorTab: (tabKind: Exclude<InspectorTab, "file" | "new-tab">) => void;
}

export function createWidgetSyncSlice(deps: WidgetSyncDeps) {
  const { state, setState, openInspectorTab } = deps;
  const autoEscalatedWidgetKeys = new Set<string>();

  const dismissQuestionNode = (nodeId: string): void => {
    setState("dismissedQuestionNodeIds", nodeId, true);
  };

  const syncDerivedWidgetAndQuestionState = (
    threadId: string,
    branchId: string | null | undefined,
    nodes: readonly SessionNode[],
    options?: { markExistingAsSeen?: boolean },
  ): void => {
    const effectiveBranchId = branchId && branchId.trim().length > 0 ? branchId.trim() : "main";
    const scopeKey = buildWidgetScopeKey(threadId, effectiveBranchId);
    const persistedEscalations = loadPersistedWidgetEscalations(scopeKey);
    const derivedEscalated = extractStaticEscalatedWidgets(
      nodes,
      threadId,
      effectiveBranchId,
      persistedEscalations,
    );
    const previousEntries = state.escalatedWidgetsByScope[scopeKey] ?? [];
    const previousById = new Map(previousEntries.map((entry) => [entry.widgetId, entry]));
    const mergedEscalated = derivedEscalated.map((entry) => {
      const existing = previousById.get(entry.widgetId);
      return existing?.surroundingText
        ? { ...entry, surroundingText: existing.surroundingText }
        : entry;
    });

    if (options?.markExistingAsSeen) {
      for (const entry of mergedEscalated) {
        markWidgetEscalatedOnce(autoEscalatedWidgetKeys, scopeKey, entry.widgetId);
      }
    }

    const persistedQuestions = loadPersistedSubmittedQuestions(scopeKey);
    const reconstructedQuestions = reconstructSubmittedQuestionsFromNodes(
      nodes,
      threadId,
      effectiveBranchId,
    );
    const previousQuestions = state.submittedQuestionsByScope[scopeKey] ?? {};
    const mergedQuestions: Record<string, SubmittedQuestionRecord> = {
      ...persistedQuestions,
      ...previousQuestions,
    };
    for (const [questionId, nodeRecord] of Object.entries(reconstructedQuestions)) {
      const existingRecord = mergedQuestions[questionId];
      mergedQuestions[questionId] = existingRecord
        ? {
            ...nodeRecord,
            selections:
              Object.keys(nodeRecord.selections).length > 0
                ? nodeRecord.selections
                : existingRecord.selections,
          }
        : nodeRecord;
    }

    setState(
      produce((draft) => {
        draft.escalatedWidgetsByScope[scopeKey] = mergedEscalated;
        const currentActiveId = draft.activeWidgetIdByScope[scopeKey];
        const activeStillExists =
          typeof currentActiveId === "string" &&
          mergedEscalated.some((entry) => entry.widgetId === currentActiveId);
        if (!activeStillExists) {
          draft.activeWidgetIdByScope[scopeKey] =
            mergedEscalated[mergedEscalated.length - 1]?.widgetId ?? null;
        }
        draft.submittedQuestionsByScope[scopeKey] = mergedQuestions;
      }),
    );
  };

  const escalateWidget = (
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
  ): void => {
    const effectiveBranchId = branchId && branchId.trim().length > 0 ? branchId.trim() : "main";
    const scopeKey = buildWidgetScopeKey(threadId, effectiveBranchId);
    const existingList = state.escalatedWidgetsByScope[scopeKey] ?? [];
    const existingEntry = existingList.find((item) => item.widgetId === widget.widgetId);
    const existingPersisted = loadPersistedWidgetEscalations(scopeKey)[widget.widgetId];
    const effectiveHeight =
      options?.measuredHeight ?? existingEntry?.measuredHeight ?? existingPersisted?.measuredHeight;
    const effectiveWidth =
      options?.measuredWidth ?? existingEntry?.measuredWidth ?? existingPersisted?.measuredWidth;
    let sanitizedHasTabsOrFilters = false;
    if (widget.tier === 3 && widget.html) {
      sanitizedHasTabsOrFilters = sanitizeWidgetHtmlAndCss(widget.html).hasTabsOrFilters;
    }
    const decision = evaluateWidgetEscalation({
      widget,
      measuredHeight: effectiveHeight ?? null,
      sanitizedHasTabsOrFilters,
      manuallyEscalated: true,
    });
    const preservedReason =
      reason === "manual" && existingEntry && existingEntry.reason !== "manual"
        ? existingEntry.reason
        : reason === "manual" && existingPersisted && existingPersisted.reason !== "manual"
          ? existingPersisted.reason
          : (decision.primaryReason ?? existingEntry?.reason ?? reason);
    const preservedReasonLabel =
      reason === "manual" && existingEntry && existingEntry.reason !== "manual"
        ? existingEntry.reasonLabel
        : (decision.reasonLabel ?? existingEntry?.reasonLabel ?? "Opened in Inspector");
    const persistedMap = persistWidgetEscalation(scopeKey, {
      widgetId: widget.widgetId,
      reason: preservedReason,
      measuredHeight: effectiveHeight,
      measuredWidth: effectiveWidth,
      escalatedAt: existingPersisted?.escalatedAt ?? existingEntry?.escalatedAt,
    });
    const persistedEntry = persistedMap[widget.widgetId];
    const mergedReasons = Array.from(
      new Set<WidgetEscalationReason>([
        preservedReason,
        ...(existingEntry?.reasons ?? []),
        ...decision.reasons,
      ]),
    );
    const nextEntry: EscalatedWidgetEntry = {
      widgetId: widget.widgetId,
      threadId,
      branchId: effectiveBranchId,
      widget,
      reason: preservedReason,
      reasons: mergedReasons,
      reasonLabel: preservedReasonLabel,
      surroundingText: options?.surroundingText ?? existingEntry?.surroundingText,
      measuredHeight: effectiveHeight,
      measuredWidth: effectiveWidth,
      escalatedAt:
        persistedEntry?.escalatedAt ?? existingEntry?.escalatedAt ?? new Date().toISOString(),
    };

    const activeBranch = state.activeBranchId || "main";
    const isFirstAutoOpen =
      options?.openInspector !== false &&
      threadId === state.activeThreadId &&
      effectiveBranchId === activeBranch &&
      markWidgetEscalatedOnce(autoEscalatedWidgetKeys, scopeKey, widget.widgetId);

    setState(
      produce((draft) => {
        const list = draft.escalatedWidgetsByScope[scopeKey] ?? [];
        const existingIndex = list.findIndex((item) => item.widgetId === widget.widgetId);
        if (existingIndex >= 0) {
          const previousEntry = list[existingIndex]!;
          list[existingIndex] = {
            ...previousEntry,
            ...nextEntry,
            surroundingText: nextEntry.surroundingText ?? previousEntry.surroundingText,
          };
          if (isFirstAutoOpen) {
            draft.activeWidgetIdByScope[scopeKey] = widget.widgetId;
          }
        } else {
          list.push(nextEntry);
          if (isFirstAutoOpen || !draft.activeWidgetIdByScope[scopeKey]) {
            draft.activeWidgetIdByScope[scopeKey] = widget.widgetId;
          }
        }
        draft.escalatedWidgetsByScope[scopeKey] = list;
      }),
    );

    if (isFirstAutoOpen) {
      openInspectorTab("widget");
    }
  };

  const openWidgetInspector = (
    widget: ChatWidgetPayload,
    options?: { surroundingText?: string },
  ): void => {
    const threadId = state.activeThreadId;
    if (!threadId) {
      return;
    }
    const branchId = state.activeBranchId || "main";
    const scopeKey = buildWidgetScopeKey(threadId, branchId);
    const existing = (state.escalatedWidgetsByScope[scopeKey] ?? []).find(
      (entry) => entry.widgetId === widget.widgetId,
    );
    if (!existing) {
      escalateWidget(threadId, branchId, widget, "manual", {
        openInspector: false,
        surroundingText: options?.surroundingText,
      });
    } else if (options?.surroundingText && !existing.surroundingText) {
      setState(
        produce((draft) => {
          const list = draft.escalatedWidgetsByScope[scopeKey] ?? [];
          const target = list.find((entry) => entry.widgetId === widget.widgetId);
          if (target) {
            target.surroundingText = options.surroundingText;
          }
        }),
      );
    }
    setState("activeWidgetIdByScope", scopeKey, widget.widgetId);
    openInspectorTab("widget");
  };

  const setActiveWidgetId = (widgetId: string | null): void => {
    const threadId = state.activeThreadId;
    if (!threadId) {
      return;
    }
    const scopeKey = buildWidgetScopeKey(threadId, state.activeBranchId);
    setState("activeWidgetIdByScope", scopeKey, widgetId);
  };

  const recordSubmittedQuestion = (
    record: SubmittedQuestionRecord,
    options?: { persist?: boolean },
  ): void => {
    const threadId = record.threadId || state.activeThreadId;
    if (!threadId) {
      return;
    }
    const branchId = record.branchId || state.activeBranchId || "main";
    const scopeKey = buildWidgetScopeKey(threadId, branchId);
    const normalizedRecord: SubmittedQuestionRecord = {
      ...record,
      threadId,
      branchId,
    };
    if (options?.persist !== false) {
      persistSubmittedQuestion(scopeKey, normalizedRecord);
    }
    setState(
      produce((draft) => {
        const currentMap = draft.submittedQuestionsByScope[scopeKey] ?? {};
        currentMap[normalizedRecord.id] = normalizedRecord;
        draft.submittedQuestionsByScope[scopeKey] = currentMap;
      }),
    );
  };

  return {
    dismissQuestionNode,
    syncDerivedWidgetAndQuestionState,
    escalateWidget,
    openWidgetInspector,
    setActiveWidgetId,
    recordSubmittedQuestion,
  };
}
