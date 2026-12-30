import { produce } from "solid-js/store";
import {
  deleteThread,
  fetchProjects,
  fetchThreadNodes,
  forkThread,
  inspectProject,
  patchThread,
  switchBranch,
} from "../lib/api";
import {
  resolveProjectDisplayDirectory,
  type ProjectListEntry,
} from "../lib/types";
import { basenameOfPath, normalizePathForCompare } from "./dom-preferences";
import type { BattenState, ShowToastFn, StoreSetState } from "./types";

const RECENT_PROJECTS_STORAGE_KEY = "batten-recent-projects";

export interface ProjectsDeps {
  state: BattenState;
  setState: StoreSetState;
  showToast: ShowToastFn;
  refreshThreads: () => Promise<void>;
  refreshSkills: (directory?: string) => Promise<void>;
  openNewThread: (directory?: string) => void;
  openThread: (
    threadId: string,
    options?: { skipHistory?: boolean; branchId?: string },
  ) => Promise<void>;
}

export function createProjectsSlice(deps: ProjectsDeps) {
  const { state, setState, showToast, refreshThreads, refreshSkills, openNewThread, openThread } =
    deps;

  const isScratchDirectory = (directory: string | null | undefined): boolean => {
    const scratch = state.health?.defaultScratchDirectory;
    if (!directory || !scratch) {
      return false;
    }
    return normalizePathForCompare(directory) === normalizePathForCompare(scratch);
  };

  const readRecentProjectPaths = (): string[] => {
    try {
      const raw = localStorage.getItem(RECENT_PROJECTS_STORAGE_KEY);
      if (!raw) {
        return [];
      }
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) {
        return [];
      }
      return parsed
        .filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
        .slice(0, 12);
    } catch {
      return [];
    }
  };

  const saveRecentProjectPath = (directory: string): void => {
    const trimmed = resolveProjectDisplayDirectory(directory);
    if (!trimmed || isScratchDirectory(trimmed)) {
      return;
    }
    const normalized = normalizePathForCompare(trimmed);
    const next = [
      trimmed,
      ...readRecentProjectPaths()
        .map((entry) => resolveProjectDisplayDirectory(entry))
        .filter((entry) => entry && normalizePathForCompare(entry) !== normalized),
    ].slice(0, 12);
    try {
      localStorage.setItem(RECENT_PROJECTS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors.
    }
  };

  const mergeProjects = (serverProjects: ProjectListEntry[]): ProjectListEntry[] => {
    const merged: ProjectListEntry[] = [];
    const seen = new Set<string>();
    const pushEntry = (rawEntry: ProjectListEntry) => {
      const displayPath = resolveProjectDisplayDirectory(rawEntry.path);
      if (!displayPath || isScratchDirectory(displayPath)) {
        return;
      }
      const entry: ProjectListEntry =
        displayPath === rawEntry.path
          ? rawEntry
          : {
              ...rawEntry,
              path: displayPath,
              name: basenameOfPath(displayPath),
            };
      const key = normalizePathForCompare(entry.path);
      if (seen.has(key)) {
        return;
      }
      seen.add(key);
      merged.push(entry);
    };
    const byKey = new Map<string, ProjectListEntry>();
    for (const entry of serverProjects) {
      const displayPath = resolveProjectDisplayDirectory(entry.path);
      if (displayPath) {
        byKey.set(normalizePathForCompare(displayPath), {
          ...entry,
          path: displayPath,
          name: basenameOfPath(displayPath),
        });
      }
    }
    for (const storedPath of readRecentProjectPaths()) {
      const displayStored = resolveProjectDisplayDirectory(storedPath);
      if (!displayStored) {
        continue;
      }
      const existing = byKey.get(normalizePathForCompare(displayStored));
      if (existing) {
        pushEntry({ ...existing, source: "recent" });
      } else {
        pushEntry({
          path: displayStored,
          name: basenameOfPath(displayStored),
          isGitRepo: false,
          source: "recent",
        });
      }
    }
    for (const entry of serverProjects) {
      pushEntry(entry);
    }
    return merged;
  };

  const refreshProjects = async (): Promise<void> => {
    try {
      const response = await fetchProjects();
      setState("knownProjects", mergeProjects(response.projects));
    } catch {
      // Keep existing project list on transient errors.
    }
  };

  const selectNewThreadProject = async (directory: string): Promise<void> => {
    const trimmed = directory.trim();
    setState("newThreadDirectory", trimmed);
    setState("newThreadWorkspaceMode", "default");
    if (!trimmed) {
      setState("newThreadProjectInfo", null);
      void refreshSkills(undefined);
      return;
    }
    void refreshSkills(trimmed);
    saveRecentProjectPath(trimmed);
    setState("knownProjects", (previous) =>
      mergeProjects([
        {
          path: trimmed,
          name: basenameOfPath(trimmed),
          isGitRepo: false,
          source: "recent",
        },
        ...previous,
      ]),
    );
    try {
      const info = await inspectProject(trimmed);
      if (normalizePathForCompare(state.newThreadDirectory) !== normalizePathForCompare(trimmed)) {
        return;
      }
      setState("newThreadProjectInfo", info);
      if (info.exists) {
        setState("knownProjects", (previous) =>
          previous.map((entry) =>
            normalizePathForCompare(entry.path) === normalizePathForCompare(trimmed)
              ? { ...entry, name: info.name, isGitRepo: info.isGitRepo }
              : entry,
          ),
        );
      }
    } catch {
      if (normalizePathForCompare(state.newThreadDirectory) === normalizePathForCompare(trimmed)) {
        setState("newThreadProjectInfo", null);
      }
    }
  };

  const getThreadTurnBookmarks = (threadId: string | null): string[] => {
    if (!threadId) {
      return [];
    }
    return state.bookmarkedTurnNodeIdsByThread[threadId] ?? [];
  };

  const toggleTurnBookmark = (threadId: string | null, nodeId: string): void => {
    if (!threadId) {
      return;
    }
    const existing = state.bookmarkedTurnNodeIdsByThread[threadId] ?? [];
    const isBookmarked = existing.includes(nodeId);
    const nextList = isBookmarked
      ? existing.filter((entry) => entry !== nodeId)
      : [...existing, nodeId];
    setState("bookmarkedTurnNodeIdsByThread", threadId, nextList);
    try {
      const snapshot: Record<string, string[]> = {};
      for (const [key, list] of Object.entries(state.bookmarkedTurnNodeIdsByThread)) {
        if (list.length > 0) {
          snapshot[key] = list;
        }
      }
      localStorage.setItem("batten-turn-bookmarks", JSON.stringify(snapshot));
    } catch {
      // Ignore storage quota errors.
    }
    showToast(isBookmarked ? "Bookmark removed" : "Turn bookmarked");
  };

  const togglePinProject = (projectKey: string): void => {
    const isPinned = state.pinnedProjectKeys.includes(projectKey);
    const next = isPinned
      ? state.pinnedProjectKeys.filter((entry) => entry !== projectKey)
      : [projectKey, ...state.pinnedProjectKeys];
    setState("pinnedProjectKeys", next);
    try {
      localStorage.setItem("batten-pinned-projects", JSON.stringify(next));
    } catch {
      // Ignore storage quota errors.
    }
    showToast(isPinned ? "Unpinned project" : "Pinned project");
  };

  const toggleThreadUnread = (threadId: string): void => {
    const isMarked = state.threadStatusById[threadId] === "done";
    setState(
      produce((draft) => {
        if (isMarked) {
          delete draft.threadStatusById[threadId];
        } else {
          draft.threadStatusById[threadId] = "done";
        }
      }),
    );
    showToast(isMarked ? "Marked read" : "Marked unread");
  };

  const archiveProjectThreads = async (
    projectKey: string,
    projectLabel: string,
  ): Promise<void> => {
    const targets = state.threads.filter((thread) => {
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
    });
    if (targets.length === 0) {
      return;
    }
    try {
      await Promise.all(targets.map((thread) => patchThread(thread.id, { archived: true })));
      if (state.activeThreadId && targets.some((entry) => entry.id === state.activeThreadId)) {
        openNewThread();
      }
      await refreshThreads();
      showToast(
        `Archived ${targets.length} thread${targets.length === 1 ? "" : "s"} from ${projectLabel}`,
      );
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to archive project threads");
    }
  };

  const resolveThreadTitle = (threadId: string): string => {
    const matched = state.threads.find((entry) => entry.id === threadId);
    if (matched?.title?.trim()) {
      return matched.title.trim();
    }
    return threadId.length > 16 ? `${threadId.slice(0, 13)}...` : threadId;
  };

  const handleQuickFork = async (input: {
    threadId: string;
    fromNodeId?: string;
    workspaceMode?: "current" | "auto-worktree";
    label?: string;
  }): Promise<void> => {
    const workspaceMode = input.workspaceMode ?? "current";
    try {
      let fromNodeId = input.fromNodeId;
      if (!fromNodeId) {
        if (state.activeThreadId === input.threadId && state.nodes.length > 0) {
          fromNodeId = state.nodes[state.nodes.length - 1]?.id;
        } else {
          const nodeResponse = await fetchThreadNodes(input.threadId);
          fromNodeId = nodeResponse.nodes[nodeResponse.nodes.length - 1]?.id;
        }
      }
      if (!fromNodeId) {
        showToast("Send a message before forking");
        return;
      }
      const forkResponse = await forkThread(input.threadId, {
        fromNodeId,
        label: input.label ?? `fork-${Date.now().toString(36).slice(-4)}`,
        workspaceMode,
        switchToNewBranch: true,
      });
      await refreshThreads();
      if (forkResponse.thread) {
        await openThread(forkResponse.thread.id);
        showToast("Forked in new Git worktree");
      } else {
        await openThread(input.threadId, { branchId: forkResponse.branch.id });
        showToast("Forked in current folder");
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Fork failed");
    }
  };

  const handleSwitchBranch = async (threadId: string, branchId: string): Promise<void> => {
    try {
      await switchBranch(threadId, branchId);
      await refreshThreads();
      await openThread(threadId, { branchId });
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Branch switch failed");
    }
  };

  const handleThreadPatch = async (
    threadId: string,
    patch: { title?: string; pinned?: boolean; archived?: boolean; workingDirectory?: string },
  ): Promise<void> => {
    try {
      await patchThread(threadId, patch);
      await refreshThreads();
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Update failed");
    }
  };

  const handleThreadDelete = async (threadId: string): Promise<void> => {
    try {
      await deleteThread(threadId);
      setState(
        produce((draft) => {
          delete draft.runningThreadIds[threadId];
          delete draft.threadStatusById[threadId];
        }),
      );
      await refreshThreads();
      if (state.activeThreadId === threadId) {
        openNewThread();
      }
      showToast("Thread deleted");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Delete failed");
    }
  };

  return {
    isScratchDirectory,
    refreshProjects,
    selectNewThreadProject,
    getThreadTurnBookmarks,
    toggleTurnBookmark,
    togglePinProject,
    toggleThreadUnread,
    archiveProjectThreads,
    resolveThreadTitle,
    handleQuickFork,
    handleSwitchBranch,
    handleThreadPatch,
    handleThreadDelete,
  };
}
