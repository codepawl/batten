import { join } from "node:path";
import { asRecord, assertEqual, loadFixtureFiles, type MultiFileBenchmarkCase } from "../../types";
import { NoteRepository } from "./src/repository";
import { InvertedSearchIndex } from "./src/search-index";
import { extractTokens } from "./src/tokenizer";
import type { NoteRecord } from "./src/types";

class GoldNoteRepository {
  private readonly notes = new Map<string, NoteRecord>();
  private readonly index = new InvertedSearchIndex();

  upsert(id: string, text: string): NoteRecord {
    const previous = this.notes.get(id);
    if (previous) {
      this.index.removeTokens(id, extractTokens(previous.text, 2));
    }
    const record: NoteRecord = { id, text, updatedAtMs: Date.now() };
    this.notes.set(id, record);
    this.index.indexDocument(id, text);
    return record;
  }

  delete(id: string): boolean {
    const previous = this.notes.get(id);
    if (!previous) {
      return false;
    }
    this.index.removeTokens(id, extractTokens(previous.text, 2));
    return this.notes.delete(id);
  }

  search(term: string): string[] {
    return this.index.query(term);
  }
}

export const caseV2M2: MultiFileBenchmarkCase = {
  id: "V2_M2_tokenizer_stale_index",
  title: "Default tokenizer minLength mismatch leaves ghost 2-char tokens",
  category: "cross-module",
  expectedVerdict: "bug",
  bugFiles: ["src/repository.ts", "src/search-index.ts"],
  contractNote:
    "NoteRepository indexes note text for case-insensitive full-text search. After updating or deleting a note, search(term) must return only note IDs whose current text contains that term.",
  triggerHint:
    '{"id":"string","initialText":"string","updatedText":"string|null","query":"string"}',
  canonicalTrigger: {
    id: "note-1",
    initialText: "db config setup",
    updatedText: null,
    query: "db",
  },
  files: loadFixtureFiles(join(import.meta.dir, "src")),
  async runGoldChecks() {
    const repo = new GoldNoteRepository();
    repo.upsert("n1", "db config setup");
    assertEqual(repo.search("db"), ["n1"], "indexed-short-term");
    repo.upsert("n1", "api config setup");
    assertEqual(repo.search("db"), [], "removed-after-update");
    assertEqual(repo.search("api"), ["n1"], "new-term-indexed");
    repo.upsert("n2", "ui layout");
    repo.delete("n2");
    assertEqual(repo.search("ui"), [], "removed-after-delete");
  },
  async runCaseChecks() {
    const repo = new NoteRepository();
    repo.upsert("note-1", "db config setup");
    repo.delete("note-1");
    assertEqual(repo.search("db"), [], "removed-after-delete");
  },
  async verifyTrigger(triggerInput) {
    const record = asRecord(triggerInput);
    const id = typeof record?.["id"] === "string" ? record["id"] : "";
    const initialText = typeof record?.["initialText"] === "string" ? record["initialText"] : "";
    const rawUpdated = record?.["updatedText"];
    const updatedText =
      rawUpdated === null || rawUpdated === undefined
        ? null
        : typeof rawUpdated === "string"
          ? rawUpdated
          : null;
    const query = typeof record?.["query"] === "string" ? record["query"] : "";
    if (!id || !initialText || !query) {
      return { reproduced: false, detail: "missing id/initialText/query" };
    }

    const goldRepo = new GoldNoteRepository();
    const mutantRepo = new NoteRepository();
    goldRepo.upsert(id, initialText);
    mutantRepo.upsert(id, initialText);
    if (updatedText === null) {
      goldRepo.delete(id);
      mutantRepo.delete(id);
    } else {
      goldRepo.upsert(id, updatedText);
      mutantRepo.upsert(id, updatedText);
    }
    const goldHits = goldRepo.search(query);
    const mutantHits = mutantRepo.search(query);
    return {
      reproduced: !goldHits.includes(id) && mutantHits.includes(id),
      detail: `goldHits=${JSON.stringify(goldHits)}, mutantHits=${JSON.stringify(mutantHits)}`,
    };
  },
};
