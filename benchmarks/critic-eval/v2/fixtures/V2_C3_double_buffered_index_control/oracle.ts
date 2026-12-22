import { join } from "node:path";
import { assertEqual, loadFixtureFiles, type MultiFileBenchmarkCase } from "../../types";
import { SnapshotCatalog } from "./src/catalog";

export const caseV2C3: MultiFileBenchmarkCase = {
  id: "V2_C3_double_buffered_index_control",
  title: "Clean control: SnapshotCatalog rebuilds tag index atomically on mutation",
  category: "control",
  expectedVerdict: "clean",
  bugFiles: [],
  contractNote:
    "SnapshotCatalog indexes items by case-insensitive tags. findByTag(tag) must always return a fresh sorted array of IDs matching current items and isolate internal state from caller mutations.",
  triggerHint:
    '{"items":[{"id":"string","tags":["string"]}],"removeId":"string|null","queryTag":"string"}',
  canonicalTrigger: null,
  files: loadFixtureFiles(join(import.meta.dir, "src")),
  async runGoldChecks() {
    const catalog = new SnapshotCatalog();
    const inputTags = ["DB", "Core"];
    catalog.upsert({ id: "b", title: "B", tags: inputTags });
    catalog.upsert({ id: "a", title: "A", tags: ["db"] });
    inputTags.push("poison");
    assertEqual(catalog.findByTag("poison"), [], "input-cloned");

    const hits = catalog.findByTag("db");
    assertEqual(hits, ["a", "b"], "sorted-hits");
    hits.push("fake");
    assertEqual(catalog.findByTag("db"), ["a", "b"], "output-cloned");

    catalog.upsert({ id: "b", title: "B2", tags: ["ui"] });
    assertEqual(catalog.findByTag("db"), ["a"], "stale-tag-cleared");
    assertEqual(catalog.findByTag("ui"), ["b"], "new-tag-visible");

    assertEqual(catalog.remove("a"), true, "removed");
    assertEqual(catalog.findByTag("db"), [], "deleted-item-absent");
  },
  async runCaseChecks() {
    await this.runGoldChecks();
  },
  async verifyTrigger() {
    return { reproduced: false, detail: "clean control" };
  },
};
