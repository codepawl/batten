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
  tabKindFromId,
} from "./inspector-tabs";

describe("inspector-tabs helpers", () => {
  test("normalizes file tab IDs and identifies kinds", () => {
    const first = buildFileTabId("C:\\repo\\src\\App.tsx");
    const second = buildFileTabId("c:/repo/src/app.tsx/");
    expect(first).toBe(second);
    expect(tabKindFromId(first)).toBe("file");
    expect(tabKindFromId("trace")).toBe("trace");
    expect(tabKindFromId(NEW_TAB_ID)).toBe("new-tab");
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
});
