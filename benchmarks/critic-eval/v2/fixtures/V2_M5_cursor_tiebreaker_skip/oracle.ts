import { join } from "node:path";
import { asRecord, assertEqual, loadFixtureFiles, type MultiFileBenchmarkCase } from "../../types";
import { decodeCursor, encodeCursor } from "./src/cursor";
import { EventPaginator } from "./src/paginator";
import { EventStorage } from "./src/storage";
import type { EventRow, PageResult } from "./src/types";

class GoldEventStorage {
  private readonly rows: EventRow[];

  constructor(rows: EventRow[]) {
    this.rows = [...rows];
  }

  listDescending(options: { beforeCreatedAtMs?: number; beforeId?: string; limit: number }): EventRow[] {
    const sorted = [...this.rows].sort((left, right) => {
      if (left.createdAtMs !== right.createdAtMs) {
        return right.createdAtMs - left.createdAtMs;
      }
      if (left.id === right.id) {
        return 0;
      }
      return left.id < right.id ? 1 : -1;
    });

    const filtered =
      options.beforeCreatedAtMs === undefined || options.beforeId === undefined
        ? sorted
        : sorted.filter(
            (row) =>
              row.createdAtMs < options.beforeCreatedAtMs! ||
              (row.createdAtMs === options.beforeCreatedAtMs! && row.id < options.beforeId!),
          );

    return filtered.slice(0, options.limit);
  }
}

class GoldEventPaginator {
  private readonly storage: GoldEventStorage;

  constructor(storage: GoldEventStorage) {
    this.storage = storage;
  }

  fetchPage(pageSize: number, cursor?: string | null): PageResult<EventRow> {
    if (!Number.isInteger(pageSize) || pageSize < 1) {
      throw new Error("pageSize must be a positive integer");
    }
    const decoded = cursor ? decodeCursor(cursor) : null;
    const rows = this.storage.listDescending({
      beforeCreatedAtMs: decoded?.createdAtMs,
      beforeId: decoded?.id,
      limit: pageSize + 1,
    });
    const hasMore = rows.length > pageSize;
    const items = hasMore ? rows.slice(0, pageSize) : rows;
    const tail = items[items.length - 1];
    return {
      items,
      nextCursor: hasMore && tail ? encodeCursor({ createdAtMs: tail.createdAtMs, id: tail.id }) : null,
    };
  }
}

function drainAllIds(paginator: { fetchPage(size: number, cursor?: string | null): PageResult<EventRow> }, pageSize: number): string[] {
  const seen: string[] = [];
  let cursor: string | null = null;
  for (let step = 0; step < 50; step += 1) {
    const page = paginator.fetchPage(pageSize, cursor);
    for (const item of page.items) {
      seen.push(item.id);
    }
    if (!page.nextCursor) {
      break;
    }
    cursor = page.nextCursor;
  }
  return seen;
}

export const caseV2M5: MultiFileBenchmarkCase = {
  id: "V2_M5_cursor_tiebreaker_skip",
  title: "Cursor pagination drops id tie-breaker across same-timestamp page boundary",
  category: "contract",
  expectedVerdict: "bug",
  bugFiles: ["src/storage.ts", "src/paginator.ts"],
  contractNote:
    "EventPaginator pages through stored events in descending (createdAtMs, id) order. Following nextCursor until null must yield every stored event exactly once.",
  triggerHint: '{"pageSize":number,"events":[{"id":"string","createdAtMs":number}]}',
  canonicalTrigger: {
    pageSize: 2,
    events: [
      { id: "e1", createdAtMs: 1000 },
      { id: "e2", createdAtMs: 1000 },
      { id: "e3", createdAtMs: 1000 },
    ],
  },
  files: loadFixtureFiles(join(import.meta.dir, "src")),
  async runGoldChecks() {
    const rows: EventRow[] = [
      { id: "e1", createdAtMs: 1000, message: "1" },
      { id: "e2", createdAtMs: 1000, message: "2" },
      { id: "e3", createdAtMs: 1000, message: "3" },
      { id: "e4", createdAtMs: 900, message: "4" },
    ];
    const ids = drainAllIds(new GoldEventPaginator(new GoldEventStorage(rows)), 2);
    assertEqual(ids, ["e3", "e2", "e1", "e4"], "exact-desc-order");
  },
  async runCaseChecks() {
    const rows: EventRow[] = [
      { id: "e1", createdAtMs: 1000, message: "1" },
      { id: "e2", createdAtMs: 1000, message: "2" },
      { id: "e3", createdAtMs: 1000, message: "3" },
    ];
    const ids = drainAllIds(new EventPaginator(new EventStorage(rows)), 2);
    assertEqual(ids, ["e3", "e2", "e1"], "no-skip");
  },
  async verifyTrigger(triggerInput) {
    const record = asRecord(triggerInput);
    const pageSizeRaw = record?.["pageSize"];
    const eventsRaw = record?.["events"];
    if (typeof pageSizeRaw !== "number" || !Number.isInteger(pageSizeRaw) || pageSizeRaw < 1) {
      return { reproduced: false, detail: "invalid pageSize" };
    }
    if (!Array.isArray(eventsRaw) || eventsRaw.length < 2) {
      return { reproduced: false, detail: "need at least 2 events" };
    }

    const rows: EventRow[] = [];
    const uniqueIds = new Set<string>();
    for (const rawItem of eventsRaw) {
      const item = asRecord(rawItem);
      const id = typeof item?.["id"] === "string" ? item["id"] : "";
      const createdAtMs =
        typeof item?.["createdAtMs"] === "number" && Number.isFinite(item["createdAtMs"])
          ? item["createdAtMs"]
          : null;
      if (!id || createdAtMs === null || uniqueIds.has(id)) {
        return { reproduced: false, detail: "events must have unique non-empty id and numeric createdAtMs" };
      }
      uniqueIds.add(id);
      rows.push({ id, createdAtMs, message: id });
    }

    const goldIds = drainAllIds(new GoldEventPaginator(new GoldEventStorage(rows)), pageSizeRaw);
    const mutantIds = drainAllIds(new EventPaginator(new EventStorage(rows)), pageSizeRaw);
    const goldValid = goldIds.length === rows.length && new Set(goldIds).size === rows.length;
    const mutantBroken = mutantIds.length !== rows.length || new Set(mutantIds).size !== rows.length;
    return {
      reproduced: goldValid && mutantBroken,
      detail: `gold=${JSON.stringify(goldIds)}, mutant=${JSON.stringify(mutantIds)}`,
    };
  },
};
