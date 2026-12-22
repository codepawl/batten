import { decodeCursor, encodeCursor } from "./cursor";
import { EventStorage } from "./storage";
import type { EventRow, PageResult } from "./types";

export class EventPaginator {
  private readonly storage: EventStorage;

  constructor(storage: EventStorage) {
    this.storage = storage;
  }

  fetchPage(pageSize: number, cursor?: string | null): PageResult<EventRow> {
    if (!Number.isInteger(pageSize) || pageSize < 1) {
      throw new Error("pageSize must be a positive integer");
    }
    const decoded = cursor ? decodeCursor(cursor) : null;
    const rows = this.storage.listDescending({
      beforeCreatedAtMs: decoded?.createdAtMs,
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
