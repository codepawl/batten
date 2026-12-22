import { buildSnapshotIndex } from "./index-builder";
import type { CatalogItem } from "./types";

export class SnapshotCatalog {
  private readonly entries = new Map<string, CatalogItem>();
  private index: Map<string, string[]> = new Map();

  private commitMutation(): void {
    this.index = buildSnapshotIndex(this.entries);
  }

  upsert(item: CatalogItem): void {
    this.entries.set(item.id, {
      id: item.id,
      title: item.title,
      tags: [...item.tags],
    });
    this.commitMutation();
  }

  remove(id: string): boolean {
    const deleted = this.entries.delete(id);
    if (deleted) {
      this.commitMutation();
    }
    return deleted;
  }

  findByTag(tag: string): string[] {
    const normalized = tag.trim().toLowerCase();
    const hits = this.index.get(normalized);
    return hits ? [...hits] : [];
  }
}
