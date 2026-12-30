import { createEffect, createSignal, onCleanup } from "solid-js";
import { fetchWorkspaceEntries } from "../../lib/api";
import type { WorkspaceEntry } from "../../lib/types";
import type { ActiveTrigger } from "./composer-actions";

export function useWorkspaceSearch(options: {
  getActiveTrigger: () => ActiveTrigger | null;
  workingDirectory: () => string;
  onTriggerChange?: () => void;
}) {
  const [workspaceEntries, setWorkspaceEntries] = createSignal<WorkspaceEntry[]>([]);
  const [workspaceLoading, setWorkspaceLoading] = createSignal(false);
  let fetchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let activeFetchId = 0;

  createEffect(() => {
    const trigger = options.getActiveTrigger();
    options.onTriggerChange?.();
    if (!trigger || trigger.kind !== "@") {
      if (fetchDebounceTimer) {
        clearTimeout(fetchDebounceTimer);
        fetchDebounceTimer = null;
      }
      setWorkspaceLoading(false);
      return;
    }
    const directory = options.workingDirectory().trim();
    if (!directory) {
      setWorkspaceEntries([]);
      setWorkspaceLoading(false);
      return;
    }
    const query = trigger.query;
    const requestId = ++activeFetchId;
    if (fetchDebounceTimer) {
      clearTimeout(fetchDebounceTimer);
    }
    setWorkspaceLoading(true);
    fetchDebounceTimer = setTimeout(() => {
      void fetchWorkspaceEntries(directory, query)
        .then((response) => {
          if (requestId === activeFetchId) {
            setWorkspaceEntries(response.entries);
          }
        })
        .catch(() => {
          if (requestId === activeFetchId) {
            setWorkspaceEntries([]);
          }
        })
        .finally(() => {
          if (requestId === activeFetchId) {
            setWorkspaceLoading(false);
          }
        });
    }, 100);
  });

  onCleanup(() => {
    if (fetchDebounceTimer) {
      clearTimeout(fetchDebounceTimer);
    }
  });

  return {
    workspaceEntries,
    workspaceLoading,
  };
}
