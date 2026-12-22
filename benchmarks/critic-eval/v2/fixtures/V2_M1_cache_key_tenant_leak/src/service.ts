import { assertValidWorkspaceId } from "./auth";
import { ReadThroughCache } from "./cache";
import { buildDocumentKey, buildWorkspacePrefix, normalizeDocumentPath } from "./normalizer";
import type { DocumentRecord, DocumentStore } from "./types";

export class InMemoryDocumentStore implements DocumentStore {
  private readonly records = new Map<string, DocumentRecord>();

  get(key: string): DocumentRecord | undefined {
    return this.records.get(key);
  }

  set(key: string, record: DocumentRecord): void {
    this.records.set(key, record);
  }

  delete(key: string): boolean {
    return this.records.delete(key);
  }

  keys(): string[] {
    return Array.from(this.records.keys());
  }
}

export class DocumentService {
  private readonly store: DocumentStore;
  private readonly cache = new ReadThroughCache<string>();

  constructor(store: DocumentStore = new InMemoryDocumentStore()) {
    this.store = store;
  }

  writeDocument(workspaceId: string, path: string, content: string): void {
    assertValidWorkspaceId(workspaceId);
    const normalizedPath = normalizeDocumentPath(path);
    const key = buildDocumentKey(workspaceId, normalizedPath);
    this.store.set(key, {
      workspaceId,
      path: normalizedPath,
      content,
      updatedAtMs: Date.now(),
    });
    this.cache.delete(key);
  }

  readDocument(workspaceId: string, path: string): string | null {
    assertValidWorkspaceId(workspaceId);
    const key = buildDocumentKey(workspaceId, path);
    const cached = this.cache.get(key);
    if (cached !== undefined) {
      return cached;
    }
    const record = this.store.get(key);
    if (!record) {
      return null;
    }
    this.cache.set(key, record.content);
    return record.content;
  }

  purgeWorkspace(workspaceId: string): void {
    assertValidWorkspaceId(workspaceId);
    const prefix = buildWorkspacePrefix(workspaceId);
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
      }
    }
    this.cache.deleteByPrefix(prefix);
  }
}
