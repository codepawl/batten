import { extractTokens } from "./tokenizer";

export class InvertedSearchIndex {
  private readonly postings = new Map<string, Set<string>>();

  indexDocument(id: string, text: string): void {
    for (const token of extractTokens(text, 2)) {
      let bucket = this.postings.get(token);
      if (!bucket) {
        bucket = new Set<string>();
        this.postings.set(token, bucket);
      }
      bucket.add(id);
    }
  }

  removeTokens(id: string, tokens: string[]): void {
    for (const rawToken of tokens) {
      const token = rawToken.toLowerCase();
      const bucket = this.postings.get(token);
      if (!bucket) {
        continue;
      }
      bucket.delete(id);
      if (bucket.size === 0) {
        this.postings.delete(token);
      }
    }
  }

  query(term: string): string[] {
    const normalized = term.trim().toLowerCase();
    const bucket = this.postings.get(normalized);
    if (!bucket) {
      return [];
    }
    return Array.from(bucket).sort();
  }
}
