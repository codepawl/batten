export interface DocumentRecord {
  workspaceId: string;
  path: string;
  content: string;
  updatedAtMs: number;
}

export interface DocumentStore {
  get(key: string): DocumentRecord | undefined;
  set(key: string, record: DocumentRecord): void;
  delete(key: string): boolean;
  keys(): string[];
}
