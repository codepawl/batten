import { produce } from "solid-js/store";
import {
  bulkSelectAuditFindingsApi,
  cancelAuditRunApi,
  fetchAuditRunDetail,
  fetchAuditRuns,
  handoffAuditToSwarmApi,
  inspectProject,
  patchAuditFindingApi,
  remediateAuditWavesApi,
  startAuditRunApi,
  type AuditRemediationRequest,
  type StartAuditRunRequest,
} from "../lib/api";
import {
  auditScopeKeyForThread,
  buildAuditQueryForThread,
  matchesAuditRunForThread,
  normalizeAuditDirectoryKey,
  shouldAcceptIncomingAuditRun,
  sortAuditFindings,
} from "../lib/audit-ui";
import {
  resolveProjectDisplayDirectory,
  type AuditFindingRecord,
  type AuditRunRecord,
  type InspectorTab,
  type ThreadRecord,
} from "../lib/types";
import type { BattenState, ShowToastFn, StoreSetState } from "./types";

export interface AuditActionsDeps {
  state: BattenState;
  setState: StoreSetState;
  showToast: ShowToastFn;
  isScratchDirectory: (directory: string | null | undefined) => boolean;
  openInspectorTab: (tabKind: Exclude<InspectorTab, "file" | "new-tab">) => void;
}

export function createAuditActionsSlice(deps: AuditActionsDeps) {
  const { state, setState, showToast, isScratchDirectory, openInspectorTab } = deps;

  let activeAuditLoadToken = 0;

  const findThreadById = (threadId: string | null | undefined): ThreadRecord | null => {
    if (!threadId) {
      return null;
    }
    return state.threads.find((entry) => entry.id === threadId) ?? null;
  };

  const getScopeKeyForThread = (thread: ThreadRecord | null): string => {
    if (!thread) {
      return "";
    }
    return auditScopeKeyForThread(thread, isScratchDirectory(thread.workingDirectory));
  };

  const getActiveAuditScopeKey = (): string => {
    return getScopeKeyForThread(findThreadById(state.activeThreadId));
  };

  const getActiveThreadAuditRuns = (): AuditRunRecord[] => {
    const key = getActiveAuditScopeKey();
    if (!key) {
      return [];
    }
    return state.auditRunsByKey[key] ?? [];
  };

  const getActiveAuditRun = (): AuditRunRecord | null => {
    const key = getActiveAuditScopeKey();
    if (!key) {
      return null;
    }
    const runs = state.auditRunsByKey[key] ?? [];
    if (runs.length === 0) {
      return null;
    }
    const selectedId = state.activeAuditRunIdByKey[key];
    return (selectedId ? runs.find((entry) => entry.id === selectedId) : null) ?? runs[0] ?? null;
  };

  const getActiveAuditFindings = (): AuditFindingRecord[] => {
    const run = getActiveAuditRun();
    if (!run) {
      return [];
    }
    return state.auditFindingsByRunId[run.id] ?? [];
  };

  const sortRunsNewestFirst = (runs: readonly AuditRunRecord[]): AuditRunRecord[] =>
    [...runs].sort((left, right) => right.createdAt.localeCompare(left.createdAt));

  const upsertAuditRunInState = (
    run: AuditRunRecord,
    options?: { selectAsActive?: boolean },
  ): void => {
    const candidateKeys = new Set<string>();
    const dirKey = normalizeAuditDirectoryKey(run.workingDirectory);
    if (dirKey && !isScratchDirectory(run.workingDirectory)) {
      candidateKeys.add(`dir:${dirKey}`);
    }
    if (run.threadId) {
      const thread = findThreadById(run.threadId);
      if (thread) {
        candidateKeys.add(getScopeKeyForThread(thread));
      } else {
        candidateKeys.add(`thread:${run.threadId}`);
      }
    }
    for (const existingKey of Object.keys(state.auditRunsByKey)) {
      const existingList = state.auditRunsByKey[existingKey] ?? [];
      if (existingList.some((entry) => entry.id === run.id)) {
        candidateKeys.add(existingKey);
      }
    }
    const activeThread = findThreadById(state.activeThreadId);
    if (
      activeThread &&
      matchesAuditRunForThread(run, activeThread, isScratchDirectory(activeThread.workingDirectory))
    ) {
      candidateKeys.add(getScopeKeyForThread(activeThread));
    }

    setState(
      produce((draft) => {
        for (const key of candidateKeys) {
          const existing = draft.auditRunsByKey[key] ?? [];
          const previousRun = existing.find((entry) => entry.id === run.id);
          const acceptedRun =
            previousRun && !shouldAcceptIncomingAuditRun(previousRun, run)
              ? previousRun
              : run;
          const next = sortRunsNewestFirst([
            acceptedRun,
            ...existing.filter((entry) => entry.id !== run.id),
          ]);
          draft.auditRunsByKey[key] = next;
          if (options?.selectAsActive || !draft.activeAuditRunIdByKey[key]) {
            draft.activeAuditRunIdByKey[key] = run.id;
          }
        }
      }),
    );
  };

  const mergeAuditFindingsInState = (
    runId: string,
    incoming: readonly AuditFindingRecord[],
    options?: { replace?: boolean },
  ): void => {
    setState(
      produce((draft) => {
        if (options?.replace || !draft.auditFindingsByRunId[runId]) {
          draft.auditFindingsByRunId[runId] = sortAuditFindings(incoming);
          return;
        }
        const byId = new Map<string, AuditFindingRecord>();
        for (const existing of draft.auditFindingsByRunId[runId] ?? []) {
          byId.set(existing.id, existing);
        }
        for (const item of incoming) {
          byId.set(item.id, item);
        }
        draft.auditFindingsByRunId[runId] = sortAuditFindings(Array.from(byId.values()));
      }),
    );
  };

  const loadAuditRunDetail = async (runId: string): Promise<void> => {
    try {
      const detail = await fetchAuditRunDetail(runId);
      upsertAuditRunInState(detail.run);
      mergeAuditFindingsInState(runId, detail.findings, { replace: true });
    } catch {
      // Ignore transient detail fetch failures.
    }
  };

  const refreshAuditForThread = async (threadId: string): Promise<void> => {
    const thread = findThreadById(threadId);
    if (!thread) {
      return;
    }
    const isScratch = isScratchDirectory(thread.workingDirectory);
    const scopeKey = getScopeKeyForThread(thread);
    const existingRuns = state.auditRunsByKey[scopeKey] ?? [];
    const hasThreadAuditRun = existingRuns.some((entry) => entry.threadId === thread.id);
    const query = buildAuditQueryForThread(thread, { isScratch, hasThreadAuditRun });
    const requestToken = ++activeAuditLoadToken;

    if (!isScratch && thread.workingDirectory.trim()) {
      const displayDir = resolveProjectDisplayDirectory(thread.workingDirectory);
      void inspectProject(displayDir)
        .then((inspection) => {
          if (requestToken === activeAuditLoadToken && state.activeThreadId === threadId) {
            setState("activeProjectInspection", inspection);
          }
        })
        .catch(() => {
          if (requestToken === activeAuditLoadToken && state.activeThreadId === threadId) {
            setState("activeProjectInspection", null);
          }
        });
    } else if (state.activeThreadId === threadId) {
      setState("activeProjectInspection", null);
    }

    if (!query) {
      return;
    }

    if (state.activeThreadId === threadId) {
      setState("auditLoading", true);
    }
    try {
      const response = await fetchAuditRuns({ ...query, limit: 20 });
      if (requestToken !== activeAuditLoadToken) {
        return;
      }
      const sortedRuns = sortRunsNewestFirst(response.runs);
      setState(
        produce((draft) => {
          draft.auditRunsByKey[scopeKey] = sortedRuns;
          const currentSelected = draft.activeAuditRunIdByKey[scopeKey];
          if (!currentSelected || !sortedRuns.some((entry) => entry.id === currentSelected)) {
            if (sortedRuns[0]) {
              draft.activeAuditRunIdByKey[scopeKey] = sortedRuns[0].id;
            } else {
              delete draft.activeAuditRunIdByKey[scopeKey];
            }
          }
        }),
      );
      const selectedId = state.activeAuditRunIdByKey[scopeKey] ?? sortedRuns[0]?.id;
      if (selectedId) {
        await loadAuditRunDetail(selectedId);
      }
    } catch {
      // Ignore transient audit list fetch errors.
    } finally {
      if (state.activeThreadId === threadId) {
        setState("auditLoading", false);
      }
    }
  };

  const selectAuditRun = async (runId: string): Promise<void> => {
    const scopeKey = getActiveAuditScopeKey();
    if (scopeKey) {
      setState("activeAuditRunIdByKey", scopeKey, runId);
    }
    setState("auditLoading", true);
    try {
      await loadAuditRunDetail(runId);
    } finally {
      setState("auditLoading", false);
    }
  };

  const startAudit = async (
    options?: Omit<StartAuditRunRequest, "threadId" | "workingDirectory">,
  ): Promise<AuditRunRecord | null> => {
    const thread = findThreadById(state.activeThreadId);
    if (!thread) {
      showToast("Open or create a thread first to run /audit");
      return null;
    }
    const isScratch = isScratchDirectory(thread.workingDirectory);
    const workingDirectory = isScratch
      ? thread.workingDirectory
      : resolveProjectDisplayDirectory(thread.workingDirectory);
    setState("auditLoading", true);
    try {
      const response = await startAuditRunApi({
        threadId: thread.id,
        workingDirectory,
        profileId: options?.profileId ?? (state.selectedProfileId || undefined),
        model: options?.model ?? (state.selectedModel || undefined),
        lenses: options?.lenses,
        hotspotLoc: options?.hotspotLoc,
        staticOnly: options?.staticOnly,
        architect: options?.architect,
      });
      upsertAuditRunInState(response.run, { selectAsActive: true });
      if (!state.auditFindingsByRunId[response.run.id]) {
        mergeAuditFindingsInState(response.run.id, [], { replace: true });
      }
      openInspectorTab("audit");
      const label = options?.staticOnly
        ? options?.architect
          ? "Started static repo audit + architect"
          : "Started static repo audit"
        : options?.architect
          ? "Started whole-repo audit + architect"
          : "Started whole-repo audit";
      showToast(label);
      return response.run;
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to start audit");
      return null;
    } finally {
      setState("auditLoading", false);
    }
  };

  const cancelAudit = async (runId: string): Promise<void> => {
    try {
      await cancelAuditRunApi(runId);
      showToast("Cancelling audit...");
      await loadAuditRunDetail(runId);
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to cancel audit");
    }
  };

  const toggleFindingSelected = async (
    runId: string,
    findingId: string,
    selected: boolean,
  ): Promise<void> => {
    const previousList = state.auditFindingsByRunId[runId] ?? [];
    const previousItem = previousList.find((entry) => entry.id === findingId);
    if (!previousItem) {
      return;
    }

    const optimisticStatus =
      !selected && (previousItem.status === "open" || previousItem.status === "reopened")
        ? "skipped"
        : selected && previousItem.status === "skipped"
          ? "open"
          : previousItem.status;

    setState(
      produce((draft) => {
        const list = draft.auditFindingsByRunId[runId];
        if (!list) return;
        const target = list.find((entry) => entry.id === findingId);
        if (target) {
          target.selected = selected;
          target.status = optimisticStatus;
        }
      }),
    );

    try {
      const response = await patchAuditFindingApi(runId, findingId, { selected });
      mergeAuditFindingsInState(runId, [response.finding]);
      void loadAuditRunDetail(runId);
    } catch (error) {
      setState(
        produce((draft) => {
          const list = draft.auditFindingsByRunId[runId];
          if (!list) return;
          const idx = list.findIndex((entry) => entry.id === findingId);
          if (idx >= 0) {
            list[idx] = previousItem;
          }
        }),
      );
      showToast(error instanceof Error ? error.message : "Failed to update finding");
    }
  };

  const bulkSelectFindings = async (
    runId: string,
    findingIds: string[],
    selected: boolean,
  ): Promise<void> => {
    if (findingIds.length === 0 || state.auditActionPending) {
      return;
    }
    setState("auditActionPending", true);
    try {
      const response = await bulkSelectAuditFindingsApi(runId, findingIds, selected);
      mergeAuditFindingsInState(runId, response.findings);
      await loadAuditRunDetail(runId);
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to update findings");
    } finally {
      setState("auditActionPending", false);
    }
  };

  const handoffToSwarm = async (
    runId: string,
    options?: AuditRemediationRequest,
  ): Promise<void> => {
    if (state.auditActionPending) {
      return;
    }
    const defaultPreset =
      state.settings.experienceProfile === "guided"
        ? "guided_auto"
        : state.settings.experienceProfile === "pro"
          ? "pro_custom"
          : "builder_balanced";
    setState("auditActionPending", true);
    try {
      const response = await handoffAuditToSwarmApi(runId, {
        threadId: state.activeThreadId ?? undefined,
        preset: options?.preset ?? defaultPreset,
        ...options,
      });
      mergeAuditFindingsInState(runId, response.findings);
      setState(
        produce((draft) => {
          const existing = draft.swarmsByThread[response.threadId] ?? [];
          draft.swarmsByThread[response.threadId] = [
            response.swarm,
            ...existing.filter((entry) => entry.id !== response.swarm.id),
          ].slice(0, 10);
        }),
      );
      await loadAuditRunDetail(runId);
      showToast("Dispatched selected findings to Swarm");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to handoff to Swarm");
    } finally {
      setState("auditActionPending", false);
    }
  };

  const startWaveRemediation = async (
    runId: string,
    options?: AuditRemediationRequest,
  ): Promise<void> => {
    if (state.auditActionPending) {
      return;
    }
    const defaultPreset =
      state.settings.experienceProfile === "guided"
        ? "guided_auto"
        : state.settings.experienceProfile === "pro"
          ? "pro_custom"
          : "builder_balanced";
    setState("auditActionPending", true);
    try {
      const response = await remediateAuditWavesApi(runId, {
        threadId: state.activeThreadId ?? undefined,
        preset: options?.preset ?? defaultPreset,
        ...options,
      });
      upsertAuditRunInState(response.run, { selectAsActive: true });
      showToast("Started Layer 4 wave remediation");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to start wave remediation");
    } finally {
      setState("auditActionPending", false);
    }
  };

  const handleAuditWsUpdated = (run: AuditRunRecord): void => {
    upsertAuditRunInState(run);
  };

  const handleAuditFindingsWsUpdated = (
    runId: string,
    findings: readonly AuditFindingRecord[],
  ): void => {
    mergeAuditFindingsInState(runId, findings);
  };

  return {
    getActiveAuditScopeKey,
    getActiveThreadAuditRuns,
    getActiveAuditRun,
    getActiveAuditFindings,
    refreshAuditForThread,
    selectAuditRun,
    startAudit,
    cancelAudit,
    toggleFindingSelected,
    bulkSelectFindings,
    handoffToSwarm,
    startWaveRemediation,
    handleAuditWsUpdated,
    handleAuditFindingsWsUpdated,
  };
}
