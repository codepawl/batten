import {
  closeOtherTabsFromList,
  closeTabFromList,
  closeTabsToRightFromList,
  DEFAULT_INSPECTOR_TAB_IDS,
  isFileTabId,
  moveTabInOrder,
  NEW_TAB_ID,
  openNewTabEntry,
  openOrReplaceNewTab,
  orderInspectorTabs,
  pushClosedTabHistory,
  reorderInspectorTabsByDrag,
  tabKindFromId,
  type ClosedInspectorTab,
} from "../lib/inspector-tabs";
import type { InspectorTab } from "../lib/types";
import { writeStoredPinnedInspectorTabs } from "./dom-preferences";
import type { BattenState, ShowToastFn, StoreSetState } from "./types";

export interface InspectorTabsDeps {
  state: BattenState;
  setState: StoreSetState;
  showToast: ShowToastFn;
  refreshDiff: (threadId: string) => Promise<void>;
  refreshTraces: (threadId?: string) => Promise<void>;
  refreshThreadTasks: (threadId: string) => Promise<void>;
  refreshActivity: () => Promise<void>;
  refreshBackgroundTasks: () => Promise<void>;
  openFileLink: (
    filePath: string,
    options?: {
      line?: number | null;
      lineEnd?: number | null;
      threadId?: string | null;
      forceReload?: boolean;
    },
  ) => Promise<void>;
}

export function createInspectorTabsSlice(deps: InspectorTabsDeps) {
  const {
    state,
    setState,
    showToast,
    refreshDiff,
    refreshTraces,
    refreshThreadTasks,
    refreshActivity,
    refreshBackgroundTasks,
    openFileLink,
  } = deps;

  const getOrderedInspectorIds = (visibleOrder?: string[]): string[] =>
    orderInspectorTabs(
      visibleOrder && visibleOrder.length > 0 ? visibleOrder : state.openInspectorTabIds,
      visibleOrder && visibleOrder.length > 0 ? visibleOrder : state.openInspectorTabIds,
      state.pinnedInspectorTabIds,
    );

  const syncActiveTabState = (tabId: string): void => {
    const kind = tabKindFromId(tabId);
    setState("activeInspectorTabId", tabId);
    setState("inspectorTab", kind);
    if (kind === "file") {
      setState("activeFileView", state.openFileViews[tabId] ?? null);
    }
  };

  const refreshDataForTabKind = (kind: InspectorTab): void => {
    const threadId = state.activeThreadId;
    if (kind === "trace") {
      void refreshTraces(threadId ?? undefined);
    } else if (kind === "tasks" && threadId) {
      void refreshThreadTasks(threadId);
    } else if (kind === "background") {
      void refreshActivity();
    }
  };

  const openInspectorTab = (tabKind: Exclude<InspectorTab, "file" | "new-tab">): void => {
    if (state.dismissedInspectorTabIds.includes(tabKind)) {
      setState(
        "dismissedInspectorTabIds",
        state.dismissedInspectorTabIds.filter((id) => id !== tabKind),
      );
    }
    const next = openOrReplaceNewTab(
      state.openInspectorTabIds,
      state.activeInspectorTabId,
      tabKind,
    );
    setState("openInspectorTabIds", next.openIds);
    if (tabKind === "terminal") {
      setState("terminalOpen", true);
    }
    setState("inspectorOpen", true);
    syncActiveTabState(next.activeId);
    refreshDataForTabKind(tabKind);
  };

  const openTerminalTab = (): void => {
    if (state.view !== "thread" || !state.activeThreadId) {
      showToast("Open a thread to use terminal");
      return;
    }
    openInspectorTab("terminal");
  };

  const toggleTerminalTab = (): void => {
    if (state.view !== "thread" || !state.activeThreadId) {
      showToast("Open a thread to use terminal");
      return;
    }
    if (state.inspectorOpen && state.inspectorTab === "terminal") {
      closeInspectorTab("terminal");
      return;
    }
    openInspectorTab("terminal");
  };

  const openSubagentInspector = (subagentId: string): void => {
    setState("activeSubagentId", subagentId);
    openInspectorTab("subagents");
  };

  const openInspectorNewTab = (): void => {
    const next = openNewTabEntry(state.openInspectorTabIds);
    setState("openInspectorTabIds", next.openIds);
    setState("inspectorOpen", true);
    syncActiveTabState(next.activeId);
    void refreshActivity();
  };

  const selectInspectorTab = (tabId: string): void => {
    if (!state.openInspectorTabIds.includes(tabId)) {
      setState("openInspectorTabIds", [...state.openInspectorTabIds, tabId]);
    }
    if (tabKindFromId(tabId) === "terminal") {
      setState("terminalOpen", true);
    }
    setState("inspectorOpen", true);
    syncActiveTabState(tabId);
    refreshDataForTabKind(tabKindFromId(tabId));
  };

  const toggleInspector = (forceOpen?: boolean): void => {
    if (!state.activeThreadId || state.view !== "thread") {
      return;
    }
    const next = forceOpen !== undefined ? forceOpen : !state.inspectorOpen;
    if (next && state.openInspectorTabIds.length === 0) {
      setState(
        "dismissedInspectorTabIds",
        state.dismissedInspectorTabIds.filter((id) => id !== "diff"),
      );
      setState("openInspectorTabIds", ["diff"]);
      syncActiveTabState("diff");
    }
    setState("inspectorOpen", next);
    if (next && state.inspectorTab === "trace") {
      void refreshTraces(state.activeThreadId ?? undefined);
    }
  };

  const recordClosedTabIds = (closedIds: string[]): void => {
    if (closedIds.length === 0) {
      return;
    }
    const entries: ClosedInspectorTab[] = [];
    const nextDismissed = new Set(state.dismissedInspectorTabIds);
    const nextFileViews = { ...state.openFileViews };
    for (const id of closedIds) {
      if (id === NEW_TAB_ID) {
        continue;
      }
      if (isFileTabId(id)) {
        const view = nextFileViews[id];
        if (view) {
          entries.push({
            id,
            kind: "file",
            filePath: view.fullPath || view.path,
            line: view.line ?? null,
            lineEnd: view.lineEnd ?? null,
          });
          delete nextFileViews[id];
        }
      } else {
        const kind = tabKindFromId(id);
        entries.push({ id, kind });
        nextDismissed.add(id);
        if (id === "terminal") {
          setState("terminalOpen", false);
        }
      }
    }
    setState("openFileViews", nextFileViews);
    setState("dismissedInspectorTabIds", Array.from(nextDismissed));
    if (entries.length > 0) {
      setState("closedInspectorTabs", pushClosedTabHistory(state.closedInspectorTabs, entries));
    }
  };

  const closeInspectorTab = (tabId: string, visibleOrder?: string[]): void => {
    const ordered = getOrderedInspectorIds(visibleOrder);
    const result = closeTabFromList(
      ordered,
      state.activeInspectorTabId,
      tabId,
      state.pinnedInspectorTabIds,
    );
    if (result.closedIds.length === 0) {
      return;
    }
    recordClosedTabIds(result.closedIds);
    setState("openInspectorTabIds", result.openIds);
    if (result.shouldClosePanel || !result.activeId) {
      setState("activeFileView", null);
      setState("inspectorOpen", false);
      return;
    }
    syncActiveTabState(result.activeId);
  };

  const closeOtherInspectorTabs = (keepId: string, visibleOrder?: string[]): void => {
    const ordered = getOrderedInspectorIds(visibleOrder);
    const result = closeOtherTabsFromList(ordered, keepId, state.pinnedInspectorTabIds);
    if (result.closedIds.length === 0) {
      return;
    }
    recordClosedTabIds(result.closedIds);
    setState("openInspectorTabIds", result.openIds);
    syncActiveTabState(result.activeId);
  };

  const closeInspectorTabsToRight = (targetId: string, visibleOrder?: string[]): void => {
    const ordered = getOrderedInspectorIds(visibleOrder);
    const result = closeTabsToRightFromList(
      ordered,
      targetId,
      state.activeInspectorTabId,
      state.pinnedInspectorTabIds,
    );
    if (result.closedIds.length === 0) {
      return;
    }
    recordClosedTabIds(result.closedIds);
    setState("openInspectorTabIds", result.openIds);
    if (result.activeId) {
      syncActiveTabState(result.activeId);
    }
  };

  const togglePinInspectorTab = (tabId: string, visibleOrder?: string[]): void => {
    if (tabId === NEW_TAB_ID) {
      return;
    }
    const isPinned = state.pinnedInspectorTabIds.includes(tabId);
    const nextPinned = isPinned
      ? state.pinnedInspectorTabIds.filter((id) => id !== tabId)
      : [...state.pinnedInspectorTabIds, tabId];
    setState("pinnedInspectorTabIds", nextPinned);
    writeStoredPinnedInspectorTabs(nextPinned);
    const baseList =
      visibleOrder && visibleOrder.length > 0 ? visibleOrder : state.openInspectorTabIds;
    const reordered = orderInspectorTabs(baseList, baseList, nextPinned);
    setState("openInspectorTabIds", reordered);
  };

  const moveInspectorTab = (tabId: string, delta: -1 | 1, visibleOrder?: string[]): void => {
    const ordered = getOrderedInspectorIds(visibleOrder);
    const moved = moveTabInOrder(ordered, tabId, state.pinnedInspectorTabIds, delta);
    if (!moved.moved) {
      return;
    }
    setState("openInspectorTabIds", moved.order);
  };

  const reorderInspectorTab = (
    draggedId: string,
    targetId: string,
    position: "before" | "after",
    visibleOrder?: string[],
  ): void => {
    const ordered = getOrderedInspectorIds(visibleOrder);
    const moved = reorderInspectorTabsByDrag(
      ordered,
      draggedId,
      targetId,
      state.pinnedInspectorTabIds,
      position,
    );
    if (!moved.moved) {
      return;
    }
    setState("openInspectorTabIds", moved.order);
    if (state.pinnedInspectorTabIds.includes(draggedId)) {
      const pinnedSet = new Set(state.pinnedInspectorTabIds);
      const nextPinned = moved.order.filter((id) => pinnedSet.has(id));
      setState("pinnedInspectorTabIds", nextPinned);
      writeStoredPinnedInspectorTabs(nextPinned);
    }
  };

  const reopenClosedInspectorTab = (): void => {
    const history = state.closedInspectorTabs;
    if (history.length === 0) {
      return;
    }
    const [latest, ...rest] = history;
    setState("closedInspectorTabs", rest);
    if (!latest) {
      return;
    }
    if (latest.kind === "file" && latest.filePath) {
      void openFileLink(latest.filePath, {
        line: latest.line ?? null,
        lineEnd: latest.lineEnd ?? null,
      });
      return;
    }
    if (latest.kind !== "file" && latest.kind !== "new-tab") {
      openInspectorTab(latest.kind);
    }
  };

  const resetInspectorTabs = (): void => {
    setState("dismissedInspectorTabIds", []);
    setState("closedInspectorTabs", []);
    const restored = orderInspectorTabs(
      [...DEFAULT_INSPECTOR_TAB_IDS, ...state.pinnedInspectorTabIds.filter((id) => !isFileTabId(id))],
      [...DEFAULT_INSPECTOR_TAB_IDS],
      state.pinnedInspectorTabIds,
    );
    setState("openInspectorTabIds", restored);
    setState("inspectorOpen", true);
    syncActiveTabState("diff");
  };

  const reloadInspectorTab = async (tabId: string): Promise<void> => {
    if (isFileTabId(tabId)) {
      const existing = state.openFileViews[tabId];
      if (!existing) {
        return;
      }
      await openFileLink(existing.fullPath || existing.path, {
        line: existing.line ?? null,
        lineEnd: existing.lineEnd ?? null,
        forceReload: true,
      });
      return;
    }
    const kind = tabKindFromId(tabId);
    const threadId = state.activeThreadId;
    if (kind === "diff" && threadId) {
      await refreshDiff(threadId);
    } else if (kind === "trace") {
      await refreshTraces(threadId ?? undefined);
    } else if (kind === "tasks" && threadId) {
      await refreshThreadTasks(threadId);
    } else if (kind === "background") {
      await refreshBackgroundTasks();
    }
  };

  const openInspectorTabContextMenu = (input: {
    x: number;
    y: number;
    tabId?: string;
    tabKind?: InspectorTab;
    tabLabel?: string;
    tabPinned?: boolean;
    tabFilePath?: string;
    canCloseOthers?: boolean;
    canCloseRight?: boolean;
    canMoveLeft?: boolean;
    canMoveRight?: boolean;
    emptyStrip?: boolean;
  }): void => {
    setState("contextMenu", {
      kind: "inspector-tab",
      x: input.x,
      y: input.y,
      threadId: state.activeThreadId ?? undefined,
      inspectorTabId: input.tabId,
      inspectorTabKind: input.tabKind,
      inspectorTabLabel: input.tabLabel,
      inspectorTabPinned: input.tabPinned,
      inspectorTabFilePath: input.tabFilePath,
      inspectorTabCanCloseOthers: input.canCloseOthers,
      inspectorTabCanCloseRight: input.canCloseRight,
      inspectorTabCanMoveLeft: input.canMoveLeft,
      inspectorTabCanMoveRight: input.canMoveRight,
      inspectorTabEmptyStrip: input.emptyStrip,
    });
  };

  return {
    syncActiveTabState,
    openInspectorTab,
    openTerminalTab,
    toggleTerminalTab,
    openSubagentInspector,
    openInspectorNewTab,
    selectInspectorTab,
    toggleInspector,
    closeInspectorTab,
    closeOtherInspectorTabs,
    closeInspectorTabsToRight,
    togglePinInspectorTab,
    moveInspectorTab,
    reorderInspectorTab,
    reopenClosedInspectorTab,
    resetInspectorTabs,
    reloadInspectorTab,
    openInspectorTabContextMenu,
  };
}
