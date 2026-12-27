import { describe, expect, test } from "bun:test";
import type { ThreadRecord } from "./types";
import {
  classifyThreadMove,
  countActiveSidebarFilters,
  DEFAULT_SIDEBAR_FILTER_STATE,
  filterAndSortThreads,
  reorderIdList,
  sortProjectGroups,
  type SidebarThreadRuntimeStatus,
} from "./sidebar-list";

function makeThread(
  id: string,
  title: string,
  updatedAt: string,
  overrides: Partial<ThreadRecord> = {},
): ThreadRecord {
  return {
    id,
    title,
    workingDirectory: "/repo",
    activeBranchId: `branch-${id}`,
    defaultProfileId: "native",
    defaultModel: "test-model",
    workspaceMode: "direct",
    archived: false,
    pinned: false,
    createdAt: updatedAt,
    updatedAt,
    ...overrides,
  };
}

describe("sidebar-list helpers", () => {
  test("counts active filters cleanly", () => {
    expect(countActiveSidebarFilters(DEFAULT_SIDEBAR_FILTER_STATE)).toBe(0);
    expect(
      countActiveSidebarFilters({
        query: "mcp",
        sort: "name",
        status: "pinned",
        archivedOnly: true,
      }),
    ).toBe(4);
  });

  test("reorders IDs before and after target and preserves unseen saved IDs", () => {
    expect(reorderIdList([], ["a", "b", "c"], "c", "a", "before")).toEqual(["c", "a", "b"]);
    expect(reorderIdList([], ["a", "b", "c"], "a", "b", "after")).toEqual(["b", "a", "c"]);
    expect(reorderIdList(["x"], ["a", "b", "c"], "c", "b", "before")).toEqual([
      "a",
      "c",
      "b",
      "x",
    ]);
    expect(reorderIdList(["a", "b"], ["a", "b"], "d", "a", "before")).toEqual(["d", "a", "b"]);
  });

  test("filters by query and status and sorts across manual, recent, oldest, name, and status", () => {
    const threads = [
      makeThread("t1", "Zebra task", "2026-12-24T10:00:00.000Z"),
      makeThread("t2", "Alpha task", "2026-12-24T12:00:00.000Z", { pinned: true }),
      makeThread("t3", "Middle task", "2026-12-24T11:00:00.000Z"),
    ];
    const statuses: Record<string, SidebarThreadRuntimeStatus> = {
      t1: "attention",
      t2: "idle",
      t3: "running",
    };
    const statusById = (id: string): SidebarThreadRuntimeStatus => statuses[id] ?? "idle";

    expect(
      filterAndSortThreads(threads, DEFAULT_SIDEBAR_FILTER_STATE, {
        orderIds: ["t3", "t1", "t2"],
        statusById,
      }).map((entry) => entry.id),
    ).toEqual(["t2", "t3", "t1"]);

    expect(
      filterAndSortThreads(
        threads,
        { ...DEFAULT_SIDEBAR_FILTER_STATE, sort: "name" },
        { orderIds: [], statusById },
      ).map((entry) => entry.id),
    ).toEqual(["t2", "t3", "t1"]);

    expect(
      filterAndSortThreads(
        threads,
        { ...DEFAULT_SIDEBAR_FILTER_STATE, sort: "oldest" },
        { orderIds: [], statusById },
      ).map((entry) => entry.id),
    ).toEqual(["t2", "t1", "t3"]);

    expect(
      filterAndSortThreads(
        threads,
        { ...DEFAULT_SIDEBAR_FILTER_STATE, sort: "recent" },
        { orderIds: [], statusById },
      ).map((entry) => entry.id),
    ).toEqual(["t2", "t3", "t1"]);

    expect(
      filterAndSortThreads(
        threads,
        { ...DEFAULT_SIDEBAR_FILTER_STATE, sort: "status" },
        { orderIds: [], statusById },
      ).map((entry) => entry.id),
    ).toEqual(["t2", "t1", "t3"]);

    expect(
      filterAndSortThreads(
        threads,
        { ...DEFAULT_SIDEBAR_FILTER_STATE, query: "middle" },
        { orderIds: [], statusById },
      ).map((entry) => entry.id),
    ).toEqual(["t3"]);

    expect(
      filterAndSortThreads(
        threads,
        { ...DEFAULT_SIDEBAR_FILTER_STATE, status: "active" },
        { orderIds: [], statusById },
      ).map((entry) => entry.id),
    ).toEqual(["t3"]);

    expect(
      filterAndSortThreads(
        threads,
        { ...DEFAULT_SIDEBAR_FILTER_STATE, status: "attention" },
        { orderIds: [], statusById },
      ).map((entry) => entry.id),
    ).toEqual(["t1"]);

    const archivedThread = makeThread("t4", "Old archived", "2026-12-20T10:00:00.000Z", {
      archived: true,
    });
    expect(
      filterAndSortThreads(
        [...threads, archivedThread],
        { ...DEFAULT_SIDEBAR_FILTER_STATE, archivedOnly: true },
        { orderIds: [], statusById },
      ).map((entry) => entry.id),
    ).toEqual(["t4"]);
    expect(
      filterAndSortThreads(
        [...threads, archivedThread],
        DEFAULT_SIDEBAR_FILTER_STATE,
        { orderIds: [], statusById },
      ).some((entry) => entry.id === "t4"),
    ).toBe(false);
    expect(
      filterAndSortThreads(
        threads,
        { ...DEFAULT_SIDEBAR_FILTER_STATE, query: "repo-name" },
        { orderIds: [], statusById, projectLabelMatch: true },
      ).length,
    ).toBe(3);
  });

  test("sorts project groups honoring pins, manual order, name, and recency", () => {
    const groups = [
      { key: "/b", label: "beta", threads: [makeThread("b1", "b1", "2026-12-24T09:00:00.000Z")] },
      { key: "/a", label: "alpha", threads: [makeThread("a1", "a1", "2026-12-24T12:00:00.000Z")] },
      { key: "/c", label: "gamma", threads: [makeThread("c1", "c1", "2026-12-24T10:00:00.000Z")] },
    ];

    expect(
      sortProjectGroups(groups, DEFAULT_SIDEBAR_FILTER_STATE, {
        projectOrder: ["/c", "/b", "/a"],
        pinnedProjectKeys: ["/b"],
      }).map((entry) => entry.key),
    ).toEqual(["/b", "/c", "/a"]);

    expect(
      sortProjectGroups(
        groups,
        { ...DEFAULT_SIDEBAR_FILTER_STATE, sort: "name" },
        { projectOrder: [], pinnedProjectKeys: [] },
      ).map((entry) => entry.key),
    ).toEqual(["/a", "/b", "/c"]);

    expect(
      sortProjectGroups(
        groups,
        { ...DEFAULT_SIDEBAR_FILTER_STATE, sort: "recent" },
        { projectOrder: [], pinnedProjectKeys: [] },
      ).map((entry) => entry.key),
    ).toEqual(["/a", "/c", "/b"]);
  });

  test("classifies thread move tiers across same dir, running, general, empty, and real projects", () => {
    expect(
      classifyThreadMove({
        sameDirectory: true,
        isRunning: false,
        sourceIsGeneral: false,
        targetIsGeneral: false,
        hasMessages: true,
        confirmEnabled: true,
      }),
    ).toBe("noop");

    expect(
      classifyThreadMove({
        sameDirectory: false,
        isRunning: true,
        sourceIsGeneral: false,
        targetIsGeneral: false,
        hasMessages: true,
        confirmEnabled: true,
      }),
    ).toBe("block_running");

    expect(
      classifyThreadMove({
        sameDirectory: false,
        isRunning: false,
        sourceIsGeneral: true,
        targetIsGeneral: false,
        hasMessages: true,
        confirmEnabled: true,
      }),
    ).toBe("delay_undo");

    expect(
      classifyThreadMove({
        sameDirectory: false,
        isRunning: false,
        sourceIsGeneral: false,
        targetIsGeneral: true,
        hasMessages: true,
        confirmEnabled: true,
      }),
    ).toBe("delay_undo");

    expect(
      classifyThreadMove({
        sameDirectory: false,
        isRunning: false,
        sourceIsGeneral: false,
        targetIsGeneral: false,
        hasMessages: false,
        confirmEnabled: true,
      }),
    ).toBe("delay_undo");

    expect(
      classifyThreadMove({
        sameDirectory: false,
        isRunning: false,
        sourceIsGeneral: false,
        targetIsGeneral: false,
        hasMessages: true,
        confirmEnabled: false,
      }),
    ).toBe("delay_undo");

    expect(
      classifyThreadMove({
        sameDirectory: false,
        isRunning: false,
        sourceIsGeneral: false,
        targetIsGeneral: false,
        hasMessages: true,
        confirmEnabled: true,
      }),
    ).toBe("confirm");
  });
});
