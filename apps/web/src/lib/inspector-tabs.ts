import type { InspectorTab } from "./types";

export const DEFAULT_INSPECTOR_TAB_IDS = ["diff", "trace"] as const;
export const NEW_TAB_ID = "new-tab";
export const FILE_TAB_PREFIX = "file:";
export const MAX_OPEN_FILE_TABS = 8;
export const MAX_CLOSED_TAB_HISTORY = 10;

export interface ClosedInspectorTab {
  id: string;
  kind: InspectorTab;
  filePath?: string;
  line?: number | null;
  lineEnd?: number | null;
}

export function buildFileTabId(filePath: string): string {
  const normalized = filePath.trim().replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  return `${FILE_TAB_PREFIX}${normalized}`;
}

export function isFileTabId(tabId: string): boolean {
  return tabId.startsWith(FILE_TAB_PREFIX);
}

export function tabKindFromId(tabId: string): InspectorTab {
  if (isFileTabId(tabId)) {
    return "file";
  }
  switch (tabId) {
    case "diff":
    case "trace":
    case "tasks":
    case "widget":
    case "subagents":
    case "artifact":
    case "background":
    case "new-tab":
      return tabId;
    default:
      return "diff";
  }
}

export function orderInspectorTabs(
  openIds: string[],
  customOrder: string[],
  pinnedIds: string[],
): string[] {
  const uniqueOpen = Array.from(new Set(openIds));
  const openSet = new Set(uniqueOpen);
  const pinnedSet = new Set(pinnedIds.filter((id) => openSet.has(id) && id !== NEW_TAB_ID));

  const pinnedOrdered: string[] = [];
  for (const id of customOrder) {
    if (pinnedSet.has(id) && !pinnedOrdered.includes(id)) {
      pinnedOrdered.push(id);
    }
  }
  for (const id of pinnedIds) {
    if (pinnedSet.has(id) && !pinnedOrdered.includes(id)) {
      pinnedOrdered.push(id);
    }
  }
  for (const id of uniqueOpen) {
    if (pinnedSet.has(id) && !pinnedOrdered.includes(id)) {
      pinnedOrdered.push(id);
    }
  }

  const unpinnedOrdered: string[] = [];
  for (const id of customOrder) {
    if (openSet.has(id) && !pinnedSet.has(id) && !unpinnedOrdered.includes(id)) {
      unpinnedOrdered.push(id);
    }
  }
  for (const id of uniqueOpen) {
    if (!pinnedSet.has(id) && !unpinnedOrdered.includes(id)) {
      unpinnedOrdered.push(id);
    }
  }

  return [...pinnedOrdered, ...unpinnedOrdered];
}

export function openNewTabEntry(openIds: string[]): { openIds: string[]; activeId: string } {
  if (openIds.includes(NEW_TAB_ID)) {
    return { openIds: [...openIds], activeId: NEW_TAB_ID };
  }
  return { openIds: [...openIds, NEW_TAB_ID], activeId: NEW_TAB_ID };
}

export function openOrReplaceNewTab(
  openIds: string[],
  activeId: string | null,
  targetId: string,
): { openIds: string[]; activeId: string } {
  const hasTarget = openIds.includes(targetId);
  if (hasTarget) {
    const nextOpen =
      activeId === NEW_TAB_ID && targetId !== NEW_TAB_ID
        ? openIds.filter((id) => id !== NEW_TAB_ID)
        : [...openIds];
    return { openIds: nextOpen, activeId: targetId };
  }
  if (activeId === NEW_TAB_ID && openIds.includes(NEW_TAB_ID)) {
    return {
      openIds: openIds.map((id) => (id === NEW_TAB_ID ? targetId : id)),
      activeId: targetId,
    };
  }
  return { openIds: [...openIds, targetId], activeId: targetId };
}

export function enforceMaxFileTabs(
  openIds: string[],
  pinnedIds: string[],
  maxFiles = MAX_OPEN_FILE_TABS,
): { openIds: string[]; evictedIds: string[] } {
  const pinnedSet = new Set(pinnedIds);
  const fileIds = openIds.filter((id) => isFileTabId(id));
  if (fileIds.length <= maxFiles) {
    return { openIds: [...openIds], evictedIds: [] };
  }
  const evictCount = fileIds.length - maxFiles;
  const evictedIds: string[] = [];
  for (const id of fileIds) {
    if (evictedIds.length >= evictCount) {
      break;
    }
    if (!pinnedSet.has(id)) {
      evictedIds.push(id);
    }
  }
  if (evictedIds.length === 0) {
    return { openIds: [...openIds], evictedIds: [] };
  }
  const evictedSet = new Set(evictedIds);
  return {
    openIds: openIds.filter((id) => !evictedSet.has(id)),
    evictedIds,
  };
}

export function closeTabFromList(
  orderedIds: string[],
  activeId: string | null,
  targetId: string,
  pinnedIds: string[],
): {
  openIds: string[];
  activeId: string | null;
  closedIds: string[];
  shouldClosePanel: boolean;
} {
  if (!orderedIds.includes(targetId) || pinnedIds.includes(targetId)) {
    return {
      openIds: [...orderedIds],
      activeId,
      closedIds: [],
      shouldClosePanel: orderedIds.length === 0,
    };
  }
  const targetIndex = orderedIds.indexOf(targetId);
  const nextOpen = orderedIds.filter((id) => id !== targetId);
  if (nextOpen.length === 0) {
    return {
      openIds: [],
      activeId: null,
      closedIds: [targetId],
      shouldClosePanel: true,
    };
  }
  let nextActive = activeId;
  if (activeId === targetId || !activeId || !nextOpen.includes(activeId)) {
    nextActive = nextOpen[targetIndex] ?? nextOpen[targetIndex - 1] ?? nextOpen[0] ?? null;
  }
  return {
    openIds: nextOpen,
    activeId: nextActive,
    closedIds: [targetId],
    shouldClosePanel: false,
  };
}

export function closeOtherTabsFromList(
  orderedIds: string[],
  keepId: string,
  pinnedIds: string[],
): { openIds: string[]; closedIds: string[]; activeId: string } {
  const pinnedSet = new Set(pinnedIds);
  const nextOpen = orderedIds.filter((id) => id === keepId || pinnedSet.has(id));
  const closedIds = orderedIds.filter((id) => id !== keepId && !pinnedSet.has(id));
  return { openIds: nextOpen, closedIds, activeId: keepId };
}

export function closeTabsToRightFromList(
  orderedIds: string[],
  targetId: string,
  activeId: string | null,
  pinnedIds: string[],
): { openIds: string[]; closedIds: string[]; activeId: string | null } {
  const targetIndex = orderedIds.indexOf(targetId);
  if (targetIndex < 0) {
    return { openIds: [...orderedIds], closedIds: [], activeId };
  }
  const pinnedSet = new Set(pinnedIds);
  const nextOpen: string[] = [];
  const closedIds: string[] = [];
  for (let index = 0; index < orderedIds.length; index += 1) {
    const id = orderedIds[index]!;
    if (index <= targetIndex || pinnedSet.has(id)) {
      nextOpen.push(id);
    } else {
      closedIds.push(id);
    }
  }
  const nextActive = activeId && nextOpen.includes(activeId) ? activeId : targetId;
  return { openIds: nextOpen, closedIds, activeId: nextActive };
}

export function moveTabInOrder(
  orderedIds: string[],
  targetId: string,
  pinnedIds: string[],
  delta: -1 | 1,
): { order: string[]; moved: boolean } {
  if (targetId === NEW_TAB_ID) {
    return { order: [...orderedIds], moved: false };
  }
  const pinnedSet = new Set(pinnedIds);
  const isPinned = pinnedSet.has(targetId);
  const group = orderedIds.filter((id) => pinnedSet.has(id) === isPinned);
  const otherGroup = orderedIds.filter((id) => pinnedSet.has(id) !== isPinned);
  const groupIndex = group.indexOf(targetId);
  const nextIndex = groupIndex + delta;
  if (groupIndex < 0 || nextIndex < 0 || nextIndex >= group.length) {
    return { order: [...orderedIds], moved: false };
  }
  const swapped = [...group];
  const [item] = swapped.splice(groupIndex, 1);
  swapped.splice(nextIndex, 0, item!);
  return {
    order: isPinned ? [...swapped, ...otherGroup] : [...otherGroup, ...swapped],
    moved: true,
  };
}

export function canMoveTab(
  orderedIds: string[],
  targetId: string,
  pinnedIds: string[],
  delta: -1 | 1,
): boolean {
  return moveTabInOrder(orderedIds, targetId, pinnedIds, delta).moved;
}

export function pushClosedTabHistory(
  history: ClosedInspectorTab[],
  entries: ClosedInspectorTab[],
): ClosedInspectorTab[] {
  const validEntries = entries.filter((entry) => entry.id !== NEW_TAB_ID);
  if (validEntries.length === 0) {
    return history;
  }
  const addedIds = new Set(validEntries.map((entry) => entry.id));
  const filtered = history.filter((entry) => !addedIds.has(entry.id));
  return [...validEntries, ...filtered].slice(0, MAX_CLOSED_TAB_HISTORY);
}
