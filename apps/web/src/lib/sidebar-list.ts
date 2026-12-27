import type { ThreadRecord } from "./types";

export type SidebarSortMode = "manual" | "recent" | "oldest" | "name" | "status";
export type SidebarStatusFilter = "all" | "active" | "pinned" | "attention";
export type SidebarThreadRuntimeStatus = "running" | "error" | "attention" | "done" | "idle";
export type DropInsertPosition = "before" | "after";

export interface SidebarFilterState {
  query: string;
  sort: SidebarSortMode;
  status: SidebarStatusFilter;
  archivedOnly: boolean;
}

export const DEFAULT_SIDEBAR_FILTER_STATE: SidebarFilterState = {
  query: "",
  sort: "manual",
  status: "all",
  archivedOnly: false,
};

const STATUS_PRIORITY: Record<SidebarThreadRuntimeStatus, number> = {
  attention: 0,
  error: 1,
  running: 2,
  done: 3,
  idle: 4,
};

export function countActiveSidebarFilters(state: SidebarFilterState): number {
  let count = 0;
  if (state.query.trim().length > 0) {
    count += 1;
  }
  if (state.sort !== "manual") {
    count += 1;
  }
  if (state.status !== "all") {
    count += 1;
  }
  if (state.archivedOnly) {
    count += 1;
  }
  return count;
}

export function reorderIdList(
  savedOrder: readonly string[],
  currentIds: readonly string[],
  draggedId: string,
  targetId: string,
  position: DropInsertPosition,
): string[] {
  if (draggedId === targetId) {
    return Array.from(new Set([...savedOrder, ...currentIds]));
  }
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const id of [...currentIds, ...savedOrder]) {
    if (!seen.has(id)) {
      seen.add(id);
      merged.push(id);
    }
  }
  if (!seen.has(draggedId)) {
    merged.push(draggedId);
  }
  const withoutDragged = merged.filter((id) => id !== draggedId);
  const targetIndex = withoutDragged.indexOf(targetId);
  if (targetIndex < 0) {
    return position === "before"
      ? [draggedId, ...withoutDragged]
      : [...withoutDragged, draggedId];
  }
  const insertIndex = position === "before" ? targetIndex : targetIndex + 1;
  return [
    ...withoutDragged.slice(0, insertIndex),
    draggedId,
    ...withoutDragged.slice(insertIndex),
  ];
}

function compareTimestampsDesc(leftIso: string, rightIso: string): number {
  const leftMs = Date.parse(leftIso);
  const rightMs = Date.parse(rightIso);
  const safeLeft = Number.isFinite(leftMs) ? leftMs : 0;
  const safeRight = Number.isFinite(rightMs) ? rightMs : 0;
  return safeRight - safeLeft;
}

export function filterAndSortThreads(
  threads: readonly ThreadRecord[],
  filter: SidebarFilterState,
  options: {
    orderIds: readonly string[];
    statusById: (threadId: string) => SidebarThreadRuntimeStatus;
    projectLabelMatch?: boolean;
  },
): ThreadRecord[] {
  const normalizedQuery = filter.query.trim().toLowerCase();
  const orderIndex = new Map<string, number>();
  options.orderIds.forEach((id, index) => {
    orderIndex.set(id, index);
  });

  const filtered = threads.filter((thread) => {
    if (Boolean(thread.archived) !== filter.archivedOnly) {
      return false;
    }
    if (
      normalizedQuery.length > 0 &&
      !options.projectLabelMatch &&
      !thread.title.toLowerCase().includes(normalizedQuery)
    ) {
      return false;
    }
    const status = options.statusById(thread.id);
    if (filter.status === "pinned" && !thread.pinned) {
      return false;
    }
    if (filter.status === "active" && status !== "running") {
      return false;
    }
    if (
      filter.status === "attention" &&
      status !== "attention" &&
      status !== "error" &&
      status !== "done"
    ) {
      return false;
    }
    return true;
  });

  return [...filtered].sort((left, right) => {
    if (Boolean(left.pinned) !== Boolean(right.pinned)) {
      return left.pinned ? -1 : 1;
    }
    if (filter.sort === "name") {
      return left.title.toLowerCase().localeCompare(right.title.toLowerCase());
    }
    if (filter.sort === "oldest") {
      return compareTimestampsDesc(right.updatedAt, left.updatedAt);
    }
    if (filter.sort === "recent") {
      return compareTimestampsDesc(left.updatedAt, right.updatedAt);
    }
    if (filter.sort === "status") {
      const leftRank = STATUS_PRIORITY[options.statusById(left.id)];
      const rightRank = STATUS_PRIORITY[options.statusById(right.id)];
      if (leftRank !== rightRank) {
        return leftRank - rightRank;
      }
      return compareTimestampsDesc(left.updatedAt, right.updatedAt);
    }
    const leftOrder = orderIndex.get(left.id);
    const rightOrder = orderIndex.get(right.id);
    if (leftOrder !== undefined && rightOrder !== undefined) {
      return leftOrder - rightOrder;
    }
    if (leftOrder !== undefined) {
      return -1;
    }
    if (rightOrder !== undefined) {
      return 1;
    }
    return compareTimestampsDesc(left.updatedAt, right.updatedAt);
  });
}

export interface SortableProjectGroup {
  key: string;
  label: string;
  threads: ThreadRecord[];
}

export function sortProjectGroups<T extends SortableProjectGroup>(
  groups: readonly T[],
  filter: SidebarFilterState,
  options: {
    projectOrder: readonly string[];
    pinnedProjectKeys: readonly string[];
  },
): T[] {
  const pinnedSet = new Set(options.pinnedProjectKeys);
  const orderIndex = new Map<string, number>();
  options.projectOrder.forEach((key, index) => {
    orderIndex.set(key, index);
  });

  const latestTimestamp = (group: T): string => {
    let newest = "";
    for (const thread of group.threads) {
      if (!newest || compareTimestampsDesc(thread.updatedAt, newest) < 0) {
        newest = thread.updatedAt;
      }
    }
    return newest;
  };

  return [...groups].sort((left, right) => {
    const leftPinned = pinnedSet.has(left.key);
    const rightPinned = pinnedSet.has(right.key);
    if (leftPinned !== rightPinned) {
      return leftPinned ? -1 : 1;
    }
    if (filter.sort === "name") {
      return left.label.toLowerCase().localeCompare(right.label.toLowerCase());
    }
    if (filter.sort === "recent") {
      return compareTimestampsDesc(latestTimestamp(left), latestTimestamp(right));
    }
    if (filter.sort === "oldest") {
      return compareTimestampsDesc(latestTimestamp(right), latestTimestamp(left));
    }
    const leftOrder = orderIndex.get(left.key);
    const rightOrder = orderIndex.get(right.key);
    if (leftOrder !== undefined && rightOrder !== undefined) {
      return leftOrder - rightOrder;
    }
    if (leftOrder !== undefined) {
      return -1;
    }
    if (rightOrder !== undefined) {
      return 1;
    }
    return compareTimestampsDesc(latestTimestamp(left), latestTimestamp(right));
  });
}

export type ThreadMoveDecision = "noop" | "block_running" | "confirm" | "delay_undo";

export function classifyThreadMove(input: {
  sameDirectory: boolean;
  isRunning: boolean;
  sourceIsGeneral: boolean;
  targetIsGeneral: boolean;
  hasMessages: boolean;
  confirmEnabled: boolean;
}): ThreadMoveDecision {
  if (input.sameDirectory) {
    return "noop";
  }
  if (input.isRunning) {
    return "block_running";
  }
  const betweenRealProjects = !input.sourceIsGeneral && !input.targetIsGeneral;
  if (betweenRealProjects && input.hasMessages && input.confirmEnabled) {
    return "confirm";
  }
  return "delay_undo";
}
