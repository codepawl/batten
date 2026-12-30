import { describe, expect, test } from "bun:test";
import {
  buildFileTabId,
  canMoveTab,
  closeOtherTabsFromList,
  closeTabFromList,
  closeTabsToRightFromList,
  enforceMaxFileTabs,
  MAX_CLOSED_TAB_HISTORY,
  moveTabInOrder,
  NEW_TAB_ID,
  openNewTabEntry,
  openOrReplaceNewTab,
  orderInspectorTabs,
  pushClosedTabHistory,
  reconcileCanonicalFileTab,
  reorderInspectorTabsByDrag,
  tabKindFromId,
} from "./inspector-tabs";

describe("inspector-tabs helpers", () => {
  test("normalizes file tab IDs and identifies kinds", () => {
    const first = buildFileTabId("C:\\repo\\src\\App.tsx");
    const second = buildFileTabId("c:/repo/src/app.tsx/");
    expect(first).toBe(second);
    expect(tabKindFromId(first)).toBe("file");
    expect(tabKindFromId("trace")).toBe("trace");
    expect(tabKindFromId("terminal")).toBe("terminal");
    expect(tabKindFromId(NEW_TAB_ID)).toBe("new-tab");
  });

  test("replaces New Tab in place when opening terminal tab", () => {
    const opened = openOrReplaceNewTab(["diff", NEW_TAB_ID], NEW_TAB_ID, "terminal");
    expect(opened).toEqual({ openIds: ["diff", "terminal"], activeId: "terminal" });
  });

  test("orders pinned tabs left and preserves unpinned custom order", () => {
    const result = orderInspectorTabs(
      ["diff", "trace", "tasks", "file:a.md"],
      ["trace", "file:a.md", "diff"],
      ["tasks"],
    );
    expect(result).toEqual(["tasks", "trace", "file:a.md", "diff"]);
  });

  test("opens New Tab and replaces it in place when choosing a target", () => {
    const opened = openNewTabEntry(["diff", "trace"]);
    expect(opened).toEqual({ openIds: ["diff", "trace", NEW_TAB_ID], activeId: NEW_TAB_ID });

    const replaced = openOrReplaceNewTab(opened.openIds, opened.activeId, "file:notes.md");
    expect(replaced).toEqual({
      openIds: ["diff", "trace", "file:notes.md"],
      activeId: "file:notes.md",
    });

    const refocus = openOrReplaceNewTab(
      ["diff", "trace", NEW_TAB_ID],
      NEW_TAB_ID,
      "diff",
    );
    expect(refocus).toEqual({ openIds: ["diff", "trace"], activeId: "diff" });
  });

  test("protects pinned tabs on close and closes panel when last tab closes", () => {
    const pinnedResult = closeTabFromList(["diff", "trace"], "diff", "diff", ["diff"]);
    expect(pinnedResult.closedIds).toEqual([]);
    expect(pinnedResult.openIds).toEqual(["diff", "trace"]);

    const normalClose = closeTabFromList(["diff", "trace", "tasks"], "trace", "trace", []);
    expect(normalClose).toEqual({
      openIds: ["diff", "tasks"],
      activeId: "tasks",
      closedIds: ["trace"],
      shouldClosePanel: false,
    });

    const finalClose = closeTabFromList(["diff"], "diff", "diff", []);
    expect(finalClose).toEqual({
      openIds: [],
      activeId: null,
      closedIds: ["diff"],
      shouldClosePanel: true,
    });
  });

  test("closes others and closes right while preserving pinned tabs", () => {
    const others = closeOtherTabsFromList(
      ["diff", "trace", "file:a.md", "file:b.md"],
      "file:a.md",
      ["diff"],
    );
    expect(others).toEqual({
      openIds: ["diff", "file:a.md"],
      closedIds: ["trace", "file:b.md"],
      activeId: "file:a.md",
    });

    const right = closeTabsToRightFromList(
      ["diff", "trace", "file:a.md", "file:b.md"],
      "trace",
      "file:b.md",
      ["file:b.md"],
    );
    expect(right).toEqual({
      openIds: ["diff", "trace", "file:b.md"],
      closedIds: ["file:a.md"],
      activeId: "file:b.md",
    });
  });

  test("moves tabs strictly inside pinned or unpinned partitions", () => {
    const ordered = ["diff", "trace", "file:a.md", "file:b.md"];
    expect(canMoveTab(ordered, "diff", ["diff"], 1)).toBe(false);
    expect(canMoveTab(ordered, "trace", ["diff"], -1)).toBe(false);
    expect(canMoveTab(ordered, "trace", ["diff"], 1)).toBe(true);

    const moved = moveTabInOrder(ordered, "trace", ["diff"], 1);
    expect(moved).toEqual({
      order: ["diff", "file:a.md", "trace", "file:b.md"],
      moved: true,
    });
  });

  test("enforces max open file tabs and caps LIFO closed tab history", () => {
    const files = Array.from({ length: 10 }, (_, index) => `file:f${index}.md`);
    const enforced = enforceMaxFileTabs(["diff", ...files], ["file:f0.md"], 8);
    expect(enforced.evictedIds).toEqual(["file:f1.md", "file:f2.md"]);
    expect(enforced.openIds).toContain("file:f0.md");
    expect(enforced.openIds.length).toBe(9);

    const items = Array.from({ length: 14 }, (_, index) => ({
      id: `file:h${index}.md`,
      kind: "file" as const,
      filePath: `h${index}.md`,
    }));
    const history = pushClosedTabHistory([], items);
    expect(history.length).toBe(MAX_CLOSED_TAB_HISTORY);
    expect(history[0]?.id).toBe("file:h0.md");
  });

  test("reconciles provisional relative and canonical absolute file tabs without duplicates", () => {
    const relativeId = buildFileTabId("batten-plan.md");
    const canonicalPath = "C:/repo/notes/batten-plan.md";
    const canonicalId = buildFileTabId(canonicalPath);

    // Rename provisional relative tab to canonical absolute ID.
    const renamed = reconcileCanonicalFileTab({
      openIds: ["diff", relativeId],
      pinnedIds: [relativeId],
      activeId: relativeId,
      openFileViews: {
        [relativeId]: { path: "batten-plan.md", fullPath: "batten-plan.md" },
      },
      provisionalTabId: relativeId,
      canonicalFullPath: canonicalPath,
      record: { path: "batten-plan.md", fullPath: canonicalPath },
    });
    expect(renamed.deduped).toBe(false);
    expect(renamed.resolvedTabId).toBe(canonicalId);
    expect(renamed.openIds).toEqual(["diff", canonicalId]);
    expect(renamed.pinnedIds).toEqual([canonicalId]);
    expect(renamed.activeId).toBe(canonicalId);
    expect(renamed.openFileViews[relativeId]).toBeUndefined();
    expect(renamed.openFileViews[canonicalId]?.fullPath).toBe(canonicalPath);

    // Deduplicate when canonical tab is already open alongside a new provisional tab.
    const secondRelativeId = buildFileTabId("notes/batten-plan.md");
    const deduped = reconcileCanonicalFileTab({
      openIds: ["diff", canonicalId, secondRelativeId],
      pinnedIds: [],
      activeId: secondRelativeId,
      openFileViews: {
        [canonicalId]: { path: canonicalPath, fullPath: canonicalPath },
        [secondRelativeId]: { path: "notes/batten-plan.md" },
      },
      provisionalTabId: secondRelativeId,
      canonicalFullPath: canonicalPath,
      record: { path: "notes/batten-plan.md", fullPath: canonicalPath },
    });
    expect(deduped.deduped).toBe(true);
    expect(deduped.resolvedTabId).toBe(canonicalId);
    expect(deduped.openIds).toEqual(["diff", canonicalId]);
    expect(deduped.activeId).toBe(canonicalId);
    expect(deduped.openFileViews[secondRelativeId]).toBeUndefined();
  });

  test("reorders inspector tabs horizontally within pinned or unpinned groups", () => {
    const moveAfter = reorderInspectorTabsByDrag(
      ["diff", "trace", "tasks", NEW_TAB_ID],
      "diff",
      "tasks",
      [],
      "after",
    );
    expect(moveAfter).toEqual({
      order: ["trace", "tasks", "diff", NEW_TAB_ID],
      moved: true,
    });

    const moveBefore = reorderInspectorTabsByDrag(
      ["diff", "trace", "tasks"],
      "tasks",
      "diff",
      [],
      "before",
    );
    expect(moveBefore).toEqual({
      order: ["tasks", "diff", "trace"],
      moved: true,
    });

    const crossPinned = reorderInspectorTabsByDrag(
      ["diff", "trace", "tasks"],
      "trace",
      "diff",
      ["diff"],
      "before",
    );
    expect(crossPinned.moved).toBe(false);

    const ontoNewTab = reorderInspectorTabsByDrag(
      ["diff", "trace", NEW_TAB_ID],
      "diff",
      NEW_TAB_ID,
      [],
      "after",
    );
    expect(ontoNewTab.moved).toBe(false);

    const noOp = reorderInspectorTabsByDrag(
      ["diff", "trace", "tasks"],
      "diff",
      "trace",
      [],
      "before",
    );
    expect(noOp.moved).toBe(false);

    const pinnedSwap = reorderInspectorTabsByDrag(
      ["diff", "trace", "tasks"],
      "diff",
      "trace",
      ["diff", "trace"],
      "after",
    );
    expect(pinnedSwap).toEqual({
      order: ["trace", "diff", "tasks"],
      moved: true,
    });
  });
});
