import { InvertedSearchIndex } from "./search-index";
import { extractTokens } from "./tokenizer";
import type { NoteRecord } from "./types";

export class NoteRepository {
  private readonly notes = new Map<string, NoteRecord>();
  private readonly index = new InvertedSearchIndex();

  upsert(id: string, text: string): NoteRecord {
    const previous = this.notes.get(id);
    if (previous) {
      this.index.removeTokens(id, extractTokens(previous.text));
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
    this.index.removeTokens(id, extractTokens(previous.text));
    return this.notes.delete(id);
  }

  get(id: string): NoteRecord | undefined {
    return this.notes.get(id);
  }

  search(term: string): string[] {
    return this.index.query(term);
  }
}
