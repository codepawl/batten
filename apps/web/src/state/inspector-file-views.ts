import { readLocalFile, revealOrOpenFile, writeLocalFile } from "../lib/api";
import {
  buildFileTabId,
  enforceMaxFileTabs,
  isFileTabId,
  MAX_OPEN_FILE_TABS,
  openOrReplaceNewTab,
  reconcileCanonicalFileTab,
} from "../lib/inspector-tabs";
import type {
  ArtifactView,
  InspectorTab,
  SettingsTab,
  WorkspaceFileView,
} from "../lib/types";
import { basenameOfPath } from "./dom-preferences";
import type { BattenState, ShowToastFn, StoreSetState } from "./types";

export interface InspectorFileViewsDeps {
  state: BattenState;
  setState: StoreSetState;
  showToast: ShowToastFn;
  openInspectorTab: (tabKind: Exclude<InspectorTab, "file" | "new-tab">) => void;
  closeInspectorTab: (tabId: string, visibleOrder?: string[]) => void;
  openSettings: (tab?: SettingsTab) => void;
  refreshDiff: (threadId: string) => Promise<void>;
}

export function createInspectorFileViewsSlice(deps: InspectorFileViewsDeps) {
  const {
    state,
    setState,
    showToast,
    openInspectorTab,
    closeInspectorTab,
    openSettings,
    refreshDiff,
  } = deps;

  const triggerRevealFile = async (
    filePath: string,
    action: "reveal" | "open" = "reveal",
  ): Promise<void> => {
    const cleaned = filePath.trim();
    if (!cleaned) {
      return;
    }
    try {
      await revealOrOpenFile(cleaned, action, state.activeThreadId);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not open file";
      showToast(message === "file_not_found" ? "File not found" : message);
    }
  };

  const openFileLink = async (
    filePath: string,
    options?: {
      line?: number | null;
      lineEnd?: number | null;
      threadId?: string | null;
      forceReload?: boolean;
    },
  ): Promise<void> => {
    const cleanedPath = filePath.trim();
    if (!cleanedPath) {
      return;
    }
    if (/[\\/]+$/.test(cleanedPath)) {
      void triggerRevealFile(cleanedPath, "open");
      return;
    }
    const threadId = options?.threadId ?? state.activeThreadId;
    const line = options?.line ?? null;
    const lineEnd = options?.lineEnd ?? null;
    const requestedTabId = buildFileTabId(cleanedPath);
    const matchingOpenTabId = state.openInspectorTabIds.find((tabId) => {
      if (!isFileTabId(tabId)) {
        return false;
      }
      if (tabId === requestedTabId) {
        return true;
      }
      const openView = state.openFileViews[tabId];
      if (!openView) {
        return false;
      }
      return (
        buildFileTabId(openView.path) === requestedTabId ||
        (Boolean(openView.fullPath) && buildFileTabId(openView.fullPath!) === requestedTabId)
      );
    });
    const fileTabId = matchingOpenTabId ?? requestedTabId;

    const existingView = state.openFileViews[fileTabId];
    const nextTabState = openOrReplaceNewTab(
      state.openInspectorTabIds,
      state.activeInspectorTabId,
      fileTabId,
    );
    const capped = enforceMaxFileTabs(
      nextTabState.openIds,
      state.pinnedInspectorTabIds,
      MAX_OPEN_FILE_TABS,
    );
    if (capped.evictedIds.length > 0) {
      const nextViews = { ...state.openFileViews };
      for (const evictedId of capped.evictedIds) {
        delete nextViews[evictedId];
      }
      setState("openFileViews", nextViews);
    }
    setState("openInspectorTabIds", capped.openIds);
    setState("inspectorOpen", true);
    setState("activeInspectorTabId", fileTabId);
    setState("inspectorTab", "file");

    if (existingView && !existingView.error && !options?.forceReload) {
      const updatedExisting =
        line !== null || lineEnd !== null
          ? { ...existingView, line, lineEnd }
          : existingView;
      setState("openFileViews", fileTabId, updatedExisting);
      setState("activeFileView", updatedExisting);
      setState("fileViewLoading", false);
      return;
    }

    setState("fileViewLoading", true);
    setState("activeFileView", existingView ?? null);
    let resolvedTabId = fileTabId;
    try {
      const result = await readLocalFile(cleanedPath, threadId);
      const fileRecord: WorkspaceFileView = {
        ...result,
        line,
        lineEnd,
      };
      const reconciled = reconcileCanonicalFileTab({
        openIds: state.openInspectorTabIds,
        pinnedIds: state.pinnedInspectorTabIds,
        activeId: state.activeInspectorTabId,
        openFileViews: state.openFileViews,
        provisionalTabId: fileTabId,
        canonicalFullPath: result.fullPath || result.path,
        record: fileRecord,
      });
      resolvedTabId = reconciled.resolvedTabId;
      setState("openInspectorTabIds", reconciled.openIds);
      setState("pinnedInspectorTabIds", reconciled.pinnedIds);
      setState("openFileViews", reconciled.openFileViews);
      if (
        state.activeInspectorTabId === fileTabId ||
        state.activeInspectorTabId === resolvedTabId
      ) {
        setState("activeInspectorTabId", reconciled.activeId ?? resolvedTabId);
        setState("activeFileView", fileRecord);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not read file";
      const isDirectory = message === "not_a_file";
      const errorRecord: WorkspaceFileView = {
        path: cleanedPath,
        fullPath: cleanedPath,
        name: basenameOfPath(cleanedPath),
        content: "",
        truncated: false,
        line,
        lineEnd,
        isDirectory,
        error:
          message === "file_not_found"
            ? "File not found"
            : isDirectory
              ? "This path is a folder, not a file."
              : message,
      };
      setState("openFileViews", fileTabId, errorRecord);
      if (state.activeInspectorTabId === fileTabId) {
        setState("activeFileView", errorRecord);
      }
    } finally {
      if (
        state.activeInspectorTabId === fileTabId ||
        state.activeInspectorTabId === resolvedTabId
      ) {
        setState("fileViewLoading", false);
      }
    }
  };

  const openFileViewer = async (threadId: string, relativePath: string): Promise<void> => {
    await openFileLink(relativePath, { threadId });
  };

  const saveFileView = async (
    filePath: string,
    content: string,
    options?: { expectedMtimeMs?: number; force?: boolean },
  ): Promise<WorkspaceFileView> => {
    const cleanedPath = filePath.trim();
    const threadId = state.activeThreadId;
    const saved = await writeLocalFile({
      path: cleanedPath,
      content,
      threadId,
      expectedMtimeMs: options?.expectedMtimeMs,
      force: options?.force,
    });
    const currentView = state.activeFileView;
    const updatedRecord: WorkspaceFileView = {
      ...saved,
      line: currentView?.line ?? null,
      lineEnd: currentView?.lineEnd ?? null,
    };
    const requestedTabId = buildFileTabId(cleanedPath);
    const canonicalTabId = buildFileTabId(saved.fullPath || saved.path);
    const nextViews = { ...state.openFileViews };
    if (nextViews[requestedTabId]) {
      nextViews[requestedTabId] = updatedRecord;
    }
    if (nextViews[canonicalTabId]) {
      nextViews[canonicalTabId] = updatedRecord;
    }
    if (isFileTabId(state.activeInspectorTabId)) {
      const activeOpen = state.openFileViews[state.activeInspectorTabId];
      if (
        activeOpen &&
        (activeOpen.path === currentView?.path || activeOpen.fullPath === saved.fullPath)
      ) {
        nextViews[state.activeInspectorTabId] = updatedRecord;
      }
    }
    setState("openFileViews", nextViews);
    if (
      currentView &&
      (currentView.fullPath === saved.fullPath || currentView.path === cleanedPath)
    ) {
      setState("activeFileView", updatedRecord);
    }
    if (threadId) {
      void refreshDiff(threadId);
    }
    return updatedRecord;
  };

  const closeFileView = (): void => {
    if (isFileTabId(state.activeInspectorTabId)) {
      closeInspectorTab(state.activeInspectorTabId);
      return;
    }
    setState("activeFileView", null);
    if (state.inspectorTab === "file") {
      openInspectorTab("diff");
    }
  };

  const openFileContextMenu = (input: {
    x: number;
    y: number;
    filePath: string;
    fileLine?: number | null;
    fileLineEnd?: number | null;
    fileLabel?: string;
  }): void => {
    setState("contextMenu", {
      kind: "file",
      x: input.x,
      y: input.y,
      threadId: state.activeThreadId ?? undefined,
      filePath: input.filePath,
      fileLine: input.fileLine ?? null,
      fileLineEnd: input.fileLineEnd ?? null,
      fileLabel: input.fileLabel,
    });
  };

  const openArtifactViewer = (artifact: ArtifactView): void => {
    setState("activeArtifactView", artifact);
    openInspectorTab("artifact");
  };

  const openProjectSettings = (directory: string): void => {
    setState("settingsProjectDirectory", directory);
    openSettings("project");
  };

  return {
    openFileLink,
    openFileViewer,
    saveFileView,
    closeFileView,
    triggerRevealFile,
    openFileContextMenu,
    openArtifactViewer,
    openProjectSettings,
  };
}
