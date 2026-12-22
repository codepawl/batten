import type { EventRow } from "./types";

export class EventStorage {
  private readonly rows: EventRow[];

  constructor(rows: EventRow[]) {
    this.rows = [...rows];
  }

  listDescending(options: { beforeCreatedAtMs?: number; limit: number }): EventRow[] {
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
      options.beforeCreatedAtMs === undefined
        ? sorted
        : sorted.filter((row) => row.createdAtMs < options.beforeCreatedAtMs!);

    return filtered.slice(0, options.limit);
  }
}
