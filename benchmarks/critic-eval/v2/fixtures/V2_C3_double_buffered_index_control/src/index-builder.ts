import type { CatalogItem } from "./types";

export function buildSnapshotIndex(
  entries: ReadonlyMap<string, CatalogItem>,
): Map<string, string[]> {
  const nextIndex = new Map<string, Set<string>>();
  for (const [id, item] of entries) {
    for (const rawTag of item.tags) {
      const tag = rawTag.trim().toLowerCase();
      if (!tag) {
        continue;
      }
      let bucket = nextIndex.get(tag);
      if (!bucket) {
        bucket = new Set<string>();
        nextIndex.set(tag, bucket);
      }
      bucket.add(id);
    }
  }
  const frozen = new Map<string, string[]>();
  for (const [tag, ids] of nextIndex) {
    frozen.set(tag, Array.from(ids).sort());
  }
  return frozen;
}
