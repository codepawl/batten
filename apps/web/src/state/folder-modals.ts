import {
  ApiError,
  openExternal,
  openFolder,
  pickFolder,
  updateProjectConfig,
} from "../lib/api";
import type { DropInsertPosition } from "../lib/sidebar-list";
import {
  resolveProjectDisplayDirectory,
  type AppSettings,
  type ConfirmModalState,
} from "../lib/types";
import {
  basenameOfPath,
  normalizeDirectoryKey,
  normalizePathForCompare,
} from "./dom-preferences";
import type { BattenState, PopoverKind, ShowToastFn, StoreSetState } from "./types";

export interface FolderModalsDeps {
  state: BattenState;
  setState: StoreSetState;
  showToast: ShowToastFn;
  openNewThread: (directory?: string) => void;
  selectNewThreadProject: (directory: string) => Promise<void>;
  refreshProjects: () => Promise<void>;
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  requestMoveThread: (input: {
    threadId: string;
    targetDirectory: string;
    targetGroupKey?: string;
    targetCurrentIds?: readonly string[];
    targetThreadId?: string;
    position?: DropInsertPosition;
  }) => Promise<void>;
  isScratchDirectory: (directory: string | null | undefined) => boolean;
  handleThreadDelete: (threadId: string) => Promise<void>;
  handleDeleteProvider: (providerId: string) => Promise<void>;
  handleDiscardWorktree: (threadId: string) => Promise<void>;
  handleMergeWorktree: (threadId: string) => Promise<void>;
  undoThreadOrFile: (threadId: string, filePath?: string) => Promise<void>;
  archiveProjectThreads: (projectKey: string, projectLabel: string) => Promise<void>;
  resetAllKeybindings: () => Promise<void>;
}

export function createFolderModalsSlice(deps: FolderModalsDeps) {
  const {
    state,
    setState,
    showToast,
    openNewThread,
    selectNewThreadProject,
    refreshProjects,
    updateSettings,
    requestMoveThread,
    isScratchDirectory,
    handleThreadDelete,
    handleDeleteProvider,
    handleDiscardWorktree,
    handleMergeWorktree,
    undoThreadOrFile,
    archiveProjectThreads,
    resetAllKeybindings,
  } = deps;

  const openManualFolderModal = (
    mode: "new-thread" | "move-thread",
    threadId?: string,
  ): void => {
    const currentDirectory =
      mode === "move-thread" && threadId
        ? (state.threads.find((entry) => entry.id === threadId)?.workingDirectory ?? "")
        : state.newThreadDirectory.trim();
    setState("moveFolderModal", {
      mode,
      threadId,
      currentDirectory,
    });
  };

  const pickWorkspaceFolder = async (): Promise<"picked" | "cancelled" | "remote_fallback"> => {
    try {
      const initialDirectory = state.newThreadDirectory.trim() || undefined;
      const result = await pickFolder(initialDirectory);
      if (!result.cancelled && result.path) {
        if (state.view !== "new-thread") {
          openNewThread(result.path);
        } else {
          await selectNewThreadProject(result.path);
        }
        void refreshProjects();
        return "picked";
      }
      return "cancelled";
    } catch {
      return "remote_fallback";
    }
  };

  const pickDefaultWorkspaceFolder = async (): Promise<
    "picked" | "cancelled" | "remote_fallback"
  > => {
    try {
      const initialDirectory =
        state.settings.defaultWorkingDirectory ?? (state.newThreadDirectory.trim() || undefined);
      const result = await pickFolder(initialDirectory);
      if (!result.cancelled && result.path) {
        await updateSettings({ defaultWorkingDirectory: result.path });
        setState("newThreadDirectory", result.path);
        showToast("Default folder updated");
        return "picked";
      }
      return "cancelled";
    } catch {
      return "remote_fallback";
    }
  };

  const setDefaultWorkspaceFolder = async (directory: string | null): Promise<void> => {
    await updateSettings({ defaultWorkingDirectory: directory });
    if (directory) {
      setState("newThreadDirectory", directory);
      showToast("Default folder updated");
    } else {
      showToast("Default folder cleared");
    }
  };

  const pickFolderPaths = async (options?: {
    initialDirectory?: string;
    multiple?: boolean;
  }): Promise<{ paths: string[]; cancelled: boolean; remoteFallback: boolean }> => {
    if (
      typeof window !== "undefined" &&
      typeof window.battenDesktop?.pickFolders === "function"
    ) {
      try {
        const result = await window.battenDesktop.pickFolders({
          defaultPath: options?.initialDirectory || undefined,
          multiple: Boolean(options?.multiple),
        });
        if (result.cancelled || result.paths.length === 0) {
          return { paths: [], cancelled: true, remoteFallback: false };
        }
        return {
          paths: result.paths.map((entry) => entry.trim()).filter((entry) => entry.length > 0),
          cancelled: false,
          remoteFallback: false,
        };
      } catch {
        // Fall through to daemon picker if desktop IPC fails.
      }
    }
    try {
      const result = await pickFolder(options?.initialDirectory || undefined);
      if (result.cancelled || !result.path?.trim()) {
        return { paths: [], cancelled: true, remoteFallback: false };
      }
      return { paths: [result.path.trim()], cancelled: false, remoteFallback: false };
    } catch {
      return { paths: [], cancelled: false, remoteFallback: true };
    }
  };

  const pickFolderPath = async (
    initialDirectory?: string,
  ): Promise<{ path?: string; cancelled: boolean; remoteFallback: boolean }> => {
    const result = await pickFolderPaths({ initialDirectory, multiple: false });
    return {
      path: result.paths[0],
      cancelled: result.cancelled,
      remoteFallback: result.remoteFallback,
    };
  };

  const createProject = async (input: {
    displayName?: string;
    folders: string[];
  }): Promise<{ ok: boolean; error?: string }> => {
    const dedupedFolders: string[] = [];
    const seenFolders = new Set<string>();
    for (const rawFolder of input.folders) {
      const trimmed = rawFolder.trim();
      if (!trimmed) {
        continue;
      }
      const key = normalizeDirectoryKey(trimmed);
      if (!seenFolders.has(key)) {
        seenFolders.add(key);
        dedupedFolders.push(trimmed);
      }
    }
    const primaryFolder = dedupedFolders[0];
    if (!primaryFolder) {
      return { ok: false, error: "Add at least one folder." };
    }
    const additionalDirectories = dedupedFolders.slice(1);
    const trimmedName = input.displayName?.trim() || "";
    try {
      await updateProjectConfig({
        directory: primaryFolder,
        displayName: trimmedName || null,
        additionalDirectories,
      });
      await refreshProjects();
      openNewThread(primaryFolder);
      showToast(`Created project ${trimmedName || basenameOfPath(primaryFolder)}`);
      return { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to create project";
      return { ok: false, error: message };
    }
  };

  const moveThreadToPickedFolder = async (threadId: string): Promise<void> => {
    const currentDirectory =
      state.threads.find((entry) => entry.id === threadId)?.workingDirectory ?? "";
    try {
      const result = await pickFolder(currentDirectory || undefined);
      if (!result.cancelled && result.path) {
        await requestMoveThread({ threadId, targetDirectory: result.path });
      }
    } catch {
      openManualFolderModal("move-thread", threadId);
    }
  };

  const triggerOpenFolderPath = async (directory: string): Promise<void> => {
    const trimmed = directory.trim();
    if (!trimmed) {
      showToast("Choose a folder first");
      return;
    }
    try {
      await openFolder(trimmed);
      showToast("Opened folder");
    } catch (error) {
      if (error instanceof ApiError && error.status === 403) {
        await navigator.clipboard?.writeText(trimmed).catch(() => {});
        showToast("Remote session: copied folder path");
        return;
      }
      showToast(error instanceof Error ? error.message : "Failed to open folder");
    }
  };

  const triggerOpenExternal = async (
    target: "folder" | "terminal",
    explicitThreadId?: string,
  ): Promise<void> => {
    const threadId = explicitThreadId ?? state.activeThreadId;
    if (!threadId) {
      if (target === "terminal") {
        showToast("Open a thread to use terminal");
        return;
      }
      const fallbackDirectory = state.newThreadDirectory.trim();
      if (fallbackDirectory) {
        await triggerOpenFolderPath(fallbackDirectory);
        return;
      }
      const outcome = await pickWorkspaceFolder();
      if (outcome === "remote_fallback") {
        openManualFolderModal("new-thread");
      }
      return;
    }
    try {
      await openExternal(threadId, target);
      showToast(target === "folder" ? "Opened folder" : "Opened external terminal");
    } catch (error) {
      if (error instanceof ApiError && error.status === 403) {
        const dir = state.threads.find((entry) => entry.id === threadId)?.workingDirectory ?? "";
        if (dir) {
          await navigator.clipboard?.writeText(dir).catch(() => {});
        }
        showToast("Remote session: copied folder path");
        return;
      }
      showToast(error instanceof Error ? error.message : "Failed to open");
    }
  };

  const closeAllPopovers = (except?: PopoverKind): void => {
    if (except !== "appMenu") setState("appMenuOpen", false);
    if (except !== "more") setState("moreMenuOpen", false);
    if (except !== "model") setState("modelPopoverOpen", false);
    if (except !== "quickAdd") setState("quickAddOpen", false);
    if (except !== "context") setState("contextMenu", null);
  };

  const requestConfirmation = (modal: ConfirmModalState): void => {
    setState("confirmModal", modal);
  };

  const confirmDeleteThread = (threadId: string): void => {
    const thread = state.threads.find((entry) => entry.id === threadId);
    const label = thread?.title ?? "this conversation";
    requestConfirmation({
      title: "Delete conversation?",
      description: `Permanently delete "${label}" and its entire message history. This cannot be undone.`,
      confirmLabel: "Delete conversation",
      tone: "danger",
      onConfirm: () => handleThreadDelete(threadId),
    });
  };

  const confirmDeleteProvider = (providerId: string, label?: string): void => {
    const displayLabel = label ?? providerId;
    requestConfirmation({
      title: "Delete provider?",
      description: `Remove "${displayLabel}" from your saved provider profiles. Existing threads will keep their history.`,
      confirmLabel: "Delete provider",
      tone: "danger",
      onConfirm: () => handleDeleteProvider(providerId),
    });
  };

  const confirmDiscardWorktree = (threadId: string): void => {
    requestConfirmation({
      title: "Discard worktree?",
      description:
        "Permanently delete this isolated git worktree and all uncommitted changes inside it. This cannot be undone.",
      confirmLabel: "Discard worktree",
      tone: "danger",
      onConfirm: () => handleDiscardWorktree(threadId),
    });
  };

  const confirmMergeWorktree = (threadId: string): void => {
    requestConfirmation({
      title: "Merge worktree into main repo?",
      description:
        "Apply changes from this isolated worktree onto the primary repository working tree.",
      confirmLabel: "Merge changes",
      tone: "default",
      onConfirm: () => handleMergeWorktree(threadId),
    });
  };

  const confirmUndoChanges = (threadId: string, filePath?: string): void => {
    if (filePath) {
      requestConfirmation({
        title: "Revert file changes?",
        description: `Restore "${filePath}" to its pre-edit snapshot, overwriting current edits on disk.`,
        confirmLabel: "Revert file",
        tone: "danger",
        onConfirm: () => undoThreadOrFile(threadId, filePath),
      });
      return;
    }
    requestConfirmation({
      title: "Revert thread edits?",
      description:
        "Restore all tracked files in this thread to their pre-edit snapshots, overwriting current changes on disk.",
      confirmLabel: "Revert files",
      tone: "danger",
      onConfirm: () => undoThreadOrFile(threadId),
    });
  };

  const confirmArchiveProject = (projectKey: string, projectLabel: string): void => {
    const count = state.threads.filter((thread) => {
      if (thread.archived) {
        return false;
      }
      if (projectKey === "__general__") {
        return isScratchDirectory(thread.workingDirectory);
      }
      return (
        !isScratchDirectory(thread.workingDirectory) &&
        normalizePathForCompare(resolveProjectDisplayDirectory(thread.workingDirectory)) ===
          normalizePathForCompare(projectKey)
      );
    }).length;
    if (count === 0) {
      return;
    }
    requestConfirmation({
      title: "Archive all conversations?",
      description: `Archive ${count} conversation${count === 1 ? "" : "s"} in "${projectLabel}". You can restore them later from Settings.`,
      confirmLabel: "Archive all",
      tone: "danger",
      onConfirm: () => archiveProjectThreads(projectKey, projectLabel),
    });
  };

  const confirmResetAllKeybindings = (): void => {
    requestConfirmation({
      title: "Reset all shortcuts?",
      description:
        "Restore every keyboard shortcut to its default binding. Custom shortcuts will be lost.",
      confirmLabel: "Reset all",
      tone: "danger",
      onConfirm: () => resetAllKeybindings(),
    });
  };

  return {
    openManualFolderModal,
    pickWorkspaceFolder,
    pickDefaultWorkspaceFolder,
    setDefaultWorkspaceFolder,
    pickFolderPaths,
    pickFolderPath,
    createProject,
    moveThreadToPickedFolder,
    triggerOpenFolderPath,
    triggerOpenExternal,
    closeAllPopovers,
    requestConfirmation,
    confirmDeleteThread,
    confirmDeleteProvider,
    confirmDiscardWorktree,
    confirmMergeWorktree,
    confirmUndoChanges,
    confirmArchiveProject,
    confirmResetAllKeybindings,
  };
}
