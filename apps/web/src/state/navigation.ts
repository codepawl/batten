import { produce } from "solid-js/store";
import { fetchApprovals, fetchPendingQuestions, fetchThreadNodes } from "../lib/api";
import {
  DEFAULT_INSPECTOR_TAB_IDS,
  isFileTabId,
  NEW_TAB_ID,
  orderInspectorTabs,
} from "../lib/inspector-tabs";
import { resolveThreadModelSelection, type SessionModelChoice } from "../lib/session-model";
import { buildWidgetScopeKey } from "../lib/widget-state";
import {
  resolveProjectDisplayDirectory,
  type ActiveView,
  type GoalLedgerState,
  type PendingNativeQuestion,
  type ReasoningEffort,
  type RuntimeProfile,
  type SessionNode,
  type SettingsTab,
  type VerifyGateReport,
} from "../lib/types";
import {
  VALID_SETTINGS_TABS,
  type BattenState,
  type CachedThreadEntry,
  type NavEntry,
  type ShowToastFn,
  type StoreSetState,
} from "./types";

export interface NavigationDeps {
  state: BattenState;
  setState: StoreSetState;
  showToast: ShowToastFn;
  readCachedThread: (threadId: string, branchId?: string | null) => CachedThreadEntry | null;
  upsertCachedThread: (
    threadId: string,
    branchId: string | null | undefined,
    patch: Partial<CachedThreadEntry>,
  ) => void;
  getInflightThreadPrefetch: (
    threadId: string,
    branchId?: string | null,
  ) => Promise<SessionNode[] | null> | undefined;
  applySelectionLocally: (choice: SessionModelChoice) => void;
  setPendingThreadModelRestoreId: (threadId: string | null) => void;
  applyLastGlobalSelectionIfAvailable: (profiles: RuntimeProfile[]) => void;
  updateLocalThreadModelFields: (
    threadId: string,
    profileId: string,
    model: string,
    effort: ReasoningEffort,
  ) => void;
  syncDerivedWidgetAndQuestionState: (
    threadId: string,
    branchId: string | null | undefined,
    nodes: readonly SessionNode[],
    options?: { markExistingAsSeen?: boolean },
  ) => void;
  syncActiveTabState: (tabId: string) => void;
  refreshActivity: () => Promise<void>;
  refreshDiff: (threadId: string) => Promise<void>;
  refreshAuditForThread: (threadId: string) => Promise<void>;
  refreshThreadTasks: (threadId: string) => Promise<void>;
  refreshTraces: (threadId?: string) => Promise<void>;
  refreshProviders: () => Promise<void>;
  refreshMcp: () => Promise<void>;
  refreshWebSearchStatus: () => Promise<void>;
  refreshUsage: () => Promise<void>;
  isScratchDirectory: (directory: string | null | undefined) => boolean;
  selectNewThreadProject: (directory: string) => Promise<void>;
}

export function createNavigationSlice(deps: NavigationDeps) {
  const {
    state,
    setState,
    showToast,
    readCachedThread,
    upsertCachedThread,
    getInflightThreadPrefetch,
    applySelectionLocally,
    setPendingThreadModelRestoreId,
    applyLastGlobalSelectionIfAvailable,
    updateLocalThreadModelFields,
    syncDerivedWidgetAndQuestionState,
    syncActiveTabState,
    refreshActivity,
    refreshDiff,
    refreshAuditForThread,
    refreshThreadTasks,
    refreshTraces,
    refreshProviders,
    refreshMcp,
    refreshWebSearchStatus,
    refreshUsage,
    isScratchDirectory,
    selectNewThreadProject,
  } = deps;

  let activeThreadLoadId = 0;

  const pushHistory = (entry: NavEntry): void => {
    setState(
      produce((draft) => {
        const sliced = draft.navHistory.slice(0, draft.navIndex + 1);
        const last = sliced[sliced.length - 1];
        if (
          last &&
          last.view === entry.view &&
          last.threadId === entry.threadId &&
          last.settingsTab === entry.settingsTab
        ) {
          return;
        }
        sliced.push(entry);
        draft.navHistory = sliced;
        draft.navIndex = sliced.length - 1;
      }),
    );
  };

  const syncUrlForState = (
    view: ActiveView,
    threadId: string | null,
    settingsTab: SettingsTab,
  ): void => {
    if (typeof window === "undefined" || typeof window.history?.replaceState !== "function") {
      return;
    }
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has("pair") || url.hash.includes("token=")) {
        return;
      }
      url.searchParams.delete("thread");
      url.searchParams.delete("settings");
      if (view === "thread" && threadId) {
        url.searchParams.set("thread", threadId);
      } else if (view === "settings") {
        url.searchParams.set("settings", settingsTab);
      }
      const nextUrl = `${url.pathname}${url.search}${url.hash}`;
      const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      if (nextUrl !== currentUrl) {
        window.history.replaceState(null, "", nextUrl);
      }
    } catch {
      // Ignore URL update errors in non-standard environments.
    }
  };

  const extractLatestReports = (nodes: SessionNode[], preserveExisting = false): void => {
    const lastVerifyNode = [...nodes]
      .reverse()
      .find(
        (node) => node.kind === "system_note" && node.payload["subtype"] === "verify_report",
      );
    if (lastVerifyNode) {
      setState("latestVerify", lastVerifyNode.payload["report"] as VerifyGateReport);
    } else if (!preserveExisting) {
      setState("latestVerify", null);
    }
    const lastGoalNode = [...nodes].reverse().find((node) => node.kind === "goal_ledger");
    if (lastGoalNode) {
      const ledger = lastGoalNode.payload as unknown as GoalLedgerState;
      setState("goalLedger", ledger);
      setState("goalRunning", ledger.status === "running");
    } else if (!preserveExisting) {
      setState("goalLedger", null);
      setState("goalRunning", false);
    }
  };

  const openThread = async (
    threadId: string,
    options: { skipHistory?: boolean; branchId?: string } = {},
  ): Promise<void> => {
    const previousThreadId = state.activeThreadId;
    const targetThread = state.threads.find((entry) => entry.id === threadId);
    const branchId = options.branchId ?? targetThread?.activeBranchId;
    setState("view", "thread");
    setState("activeThreadId", threadId);
    setState("activeBranchId", branchId ?? null);
    const effectiveTargetBranch = branchId || "main";
    if (
      state.pendingNativeQuestion &&
      (state.pendingNativeQuestion.threadId !== threadId ||
        (state.pendingNativeQuestion.branchId || "main") !== effectiveTargetBranch)
    ) {
      setState("pendingNativeQuestion", null);
    }
    const requestId = ++activeThreadLoadId;
    const loadedProfiles = state.providers?.profiles ?? [];
    if (previousThreadId !== threadId) {
      if (loadedProfiles.length > 0) {
        const restored = resolveThreadModelSelection({
          thread: targetThread ?? null,
          nodes: [],
          profiles: loadedProfiles,
          fallbackEffort: state.selectedEffort,
        });
        if (restored) {
          applySelectionLocally(restored);
        }
        setPendingThreadModelRestoreId(null);
      } else {
        setPendingThreadModelRestoreId(threadId);
      }
    }
    const cachedEntry =
      previousThreadId !== threadId
        ? readCachedThread(threadId, branchId ?? targetThread?.activeBranchId ?? null)
        : null;
    const hasWarmCache = Boolean(cachedEntry && cachedEntry.nodes.length > 0);
    if (previousThreadId !== threadId) {
      if (hasWarmCache && cachedEntry) {
        setState("nodes", cachedEntry.nodes);
        setState("liveDiff", cachedEntry.liveDiff);
        setState("threadTasks", cachedEntry.threadTasks ?? []);
        setState("threadLoading", false);
        setState("diffLoading", cachedEntry.liveDiff === null);
        const warmBranchId = branchId ?? targetThread?.activeBranchId ?? "main";
        syncDerivedWidgetAndQuestionState(threadId, warmBranchId, cachedEntry.nodes, {
          markExistingAsSeen: true,
        });
        extractLatestReports(cachedEntry.nodes, false);
      } else {
        setState("nodes", []);
        setState("liveDiff", null);
        setState("threadTasks", []);
        setState("threadLoading", true);
        setState("diffLoading", true);
      }
      setState("gitShipStatus", null);
      setState("activeProjectInspection", null);
      setState("diffComments", []);
      setState("quotedSnippets", []);
      if (!hasWarmCache) {
        setState("latestVerify", null);
        setState("latestCritic", null);
      }
      setState("goalLedger", null);
      setState("goalRunning", false);
      setState("pendingNativeQuestion", null);
      setState("activeSubagentId", null);
      setState("activeFileView", null);
      setState("activeArtifactView", null);
      setState("openFileViews", {});
      setState("dismissedInspectorTabIds", []);
      setState("closedInspectorTabs", []);
      const corePinned = state.pinnedInspectorTabIds.filter(
        (id) => !isFileTabId(id) && id !== NEW_TAB_ID,
      );
      const resetTabIds = orderInspectorTabs(
        [...DEFAULT_INSPECTOR_TAB_IDS, ...corePinned],
        [...DEFAULT_INSPECTOR_TAB_IDS],
        corePinned,
      );
      setState("openInspectorTabIds", resetTabIds);
      if (!resetTabIds.includes(state.activeInspectorTabId)) {
        syncActiveTabState(resetTabIds[0] ?? "diff");
      }
      setState("quotedReply", null);
      setState("quotedSnippets", []);
      if (state.traceScope === "thread") {
        setState("traces", []);
      }
      if (state.inspectorOpen && state.inspectorTab === "trace") {
        setState("tracesLoading", true);
      }
      if (state.streamingTurn && state.streamingTurn.threadId !== threadId) {
        setState("streamingTurn", null);
      }
    }
    if (typeof window !== "undefined" && window.innerWidth < 768) {
      setState("sidebarOpen", false);
      setState("inspectorOpen", false);
    } else {
      setState("inspectorOpen", true);
    }
    setState("modelPopoverOpen", false);
    setState(
      produce((draft) => {
        if (draft.threadStatusById[threadId] === "done") {
          delete draft.threadStatusById[threadId];
        }
      }),
    );
    setState("quickAddOpen", false);
    setState("moreMenuOpen", false);
    setState("appMenuOpen", false);
    setState("contextMenu", null);
    if (!options.skipHistory) {
      pushHistory({ view: "thread", threadId, settingsTab: state.settingsTab });
    }
    syncUrlForState("thread", threadId, state.settingsTab);

    void refreshActivity();
    void fetchApprovals()
      .then((approvalsRes) => {
        if (requestId === activeThreadLoadId) {
          setState("pendingApprovals", approvalsRes.approvals);
        }
      })
      .catch(() => {
        // Ignore transient approvals fetch errors.
      });

    void fetchPendingQuestions(threadId, effectiveTargetBranch)
      .then((pendingResponse) => {
        if (
          requestId !== activeThreadLoadId ||
          state.activeThreadId !== threadId ||
          (state.activeBranchId || "main") !== effectiveTargetBranch ||
          state.pendingNativeQuestion
        ) {
          return;
        }
        const latest = pendingResponse.questions[pendingResponse.questions.length - 1];
        if (latest) {
          setState("pendingNativeQuestion", latest as unknown as PendingNativeQuestion);
        }
      })
      .catch(() => {
        // Ignore transient pending-question fetch errors.
      });

    try {
      const inflight = getInflightThreadPrefetch(
        threadId,
        branchId ?? targetThread?.activeBranchId ?? null,
      );
      const loadedNodes = inflight
        ? ((await inflight) ?? (await fetchThreadNodes(threadId, branchId)).nodes)
        : (await fetchThreadNodes(threadId, branchId)).nodes;
      if (requestId !== activeThreadLoadId) {
        return;
      }
      const loadedBranchId = branchId ?? targetThread?.activeBranchId ?? "main";
      upsertCachedThread(threadId, loadedBranchId, {
        nodes: loadedNodes,
        fetchedAt: Date.now(),
      });
      const currentLastId = state.nodes[state.nodes.length - 1]?.id;
      const nextLastId = loadedNodes[loadedNodes.length - 1]?.id;
      const nodesChanged =
        !hasWarmCache ||
        state.nodes.length !== loadedNodes.length ||
        currentLastId !== nextLastId;
      if (nodesChanged) {
        setState("nodes", loadedNodes);
        syncDerivedWidgetAndQuestionState(threadId, loadedBranchId, loadedNodes, {
          markExistingAsSeen: true,
        });
        extractLatestReports(loadedNodes, previousThreadId === threadId);
      }
      if (
        state.inspectorTab === "widget" &&
        (state.escalatedWidgetsByScope[buildWidgetScopeKey(threadId, loadedBranchId)]?.length ??
          0) === 0
      ) {
        syncActiveTabState(
          state.openInspectorTabIds.includes("diff")
            ? "diff"
            : (state.openInspectorTabIds[0] ?? "diff"),
        );
      }
      const currentThreadRecord =
        state.threads.find((entry) => entry.id === threadId) ?? targetThread ?? null;
      const profilesAfterLoad = state.providers?.profiles ?? [];
      if (
        previousThreadId !== threadId &&
        !currentThreadRecord?.lastProfileId &&
        profilesAfterLoad.length > 0
      ) {
        const fallbackChoice = resolveThreadModelSelection({
          thread: currentThreadRecord,
          nodes: loadedNodes,
          profiles: profilesAfterLoad,
          fallbackEffort: state.selectedEffort,
        });
        if (fallbackChoice) {
          applySelectionLocally(fallbackChoice);
          updateLocalThreadModelFields(
            threadId,
            fallbackChoice.profileId,
            fallbackChoice.model,
            fallbackChoice.effort,
          );
        }
      }
    } catch (error) {
      if (requestId === activeThreadLoadId) {
        showToast(error instanceof Error ? error.message : "Failed to load thread");
      }
    } finally {
      if (requestId === activeThreadLoadId) {
        setState("threadLoading", false);
      }
    }
    if (requestId === activeThreadLoadId) {
      void refreshDiff(threadId);
      void refreshAuditForThread(threadId);
      void refreshThreadTasks(threadId);
      if (state.inspectorOpen && state.inspectorTab === "trace") {
        void refreshTraces(threadId);
      }
    }
  };

  const openNewThread = (directory?: string): void => {
    setState("view", "new-thread");
    setState("activeThreadId", null);
    setState("activeBranchId", null);
    setState("nodes", []);
    setState("liveDiff", null);
    setState("activeProjectInspection", null);
    setState("diffLoading", false);
    setState("tracesLoading", false);
    setState("latestVerify", null);
    setState("latestCritic", null);
    setState("activeSubagentId", null);
    setState("pendingNativeQuestion", null);
    setState("quotedReply", null);
    setState("quotedSnippets", []);
    setState("diffComments", []);
    setState("inspectorOpen", false);
    setState("contextMenu", null);
    setState("modelPopoverOpen", false);
    setState("quickAddOpen", false);
    setState("moreMenuOpen", false);
    setState("appMenuOpen", false);
    if (typeof window !== "undefined" && window.innerWidth < 768) {
      setState("sidebarOpen", false);
    }
    if (directory) {
      const targetDirectory = isScratchDirectory(directory)
        ? ""
        : resolveProjectDisplayDirectory(directory);
      void selectNewThreadProject(targetDirectory);
    } else {
      setState("newThreadDirectory", state.settings.defaultWorkingDirectory ?? "");
      applyLastGlobalSelectionIfAvailable(state.providers?.profiles ?? []);
    }
    pushHistory({ view: "new-thread", threadId: null, settingsTab: state.settingsTab });
    syncUrlForState("new-thread", null, state.settingsTab);
  };

  const openSettings = (tab: SettingsTab = state.settingsTab): void => {
    const wasInSettings = state.view === "settings";
    setState("view", "settings");
    setState("settingsTab", tab);
    setState("inspectorOpen", false);
    setState("contextMenu", null);
    setState("modelPopoverOpen", false);
    setState("quickAddOpen", false);
    setState("moreMenuOpen", false);
    setState("appMenuOpen", false);
    if (typeof window !== "undefined" && window.innerWidth < 768) {
      setState("sidebarOpen", false);
    }
    if (wasInSettings) {
      setState(
        produce((draft) => {
          const currentEntry = draft.navHistory[draft.navIndex];
          if (currentEntry && currentEntry.view === "settings") {
            currentEntry.settingsTab = tab;
          }
        }),
      );
    } else {
      pushHistory({ view: "settings", threadId: state.activeThreadId, settingsTab: tab });
    }
    syncUrlForState("settings", state.activeThreadId, tab);
    void refreshProviders();
    void refreshMcp();
    void refreshWebSearchStatus();
    void refreshTraces(state.activeThreadId ?? undefined);
    if (tab === "usage" || !state.usageReport) {
      void refreshUsage();
    }
  };

  const closeSettings = (): void => {
    if (state.view !== "settings") {
      return;
    }
    if (
      state.activeThreadId &&
      state.threads.some((entry) => entry.id === state.activeThreadId)
    ) {
      void openThread(state.activeThreadId);
      return;
    }
    openNewThread();
  };

  const handlePopState = (): void => {
    if (typeof window === "undefined" || state.authRequired || state.booting) {
      return;
    }
    const params = new URLSearchParams(window.location.search);
    const threadParam = params.get("thread");
    const settingsParam = params.get("settings");
    if (threadParam && state.threads.some((entry) => entry.id === threadParam)) {
      if (state.view !== "thread" || state.activeThreadId !== threadParam) {
        void openThread(threadParam, { skipHistory: true });
      }
      return;
    }
    if (settingsParam && VALID_SETTINGS_TABS.has(settingsParam)) {
      openSettings(settingsParam as SettingsTab);
      return;
    }
    if (state.view !== "new-thread") {
      openNewThread();
    }
  };

  const navigateHistory = (delta: number): void => {
    const nextIndex = state.navIndex + delta;
    const entry = state.navHistory[nextIndex];
    if (!entry) {
      return;
    }
    setState("navIndex", nextIndex);
    if (entry.view === "settings") {
      setState("view", "settings");
      setState("settingsTab", entry.settingsTab);
      setState("inspectorOpen", false);
      syncUrlForState("settings", state.activeThreadId, entry.settingsTab);
      return;
    }
    if (entry.view === "thread" && entry.threadId) {
      void openThread(entry.threadId, { skipHistory: true });
      return;
    }
    setState("view", "new-thread");
    setState("inspectorOpen", false);
    syncUrlForState("new-thread", null, state.settingsTab);
  };

  return {
    syncUrlForState,
    extractLatestReports,
    openThread,
    openNewThread,
    openSettings,
    closeSettings,
    handlePopState,
    navigateHistory,
  };
}
