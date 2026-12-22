export interface EventRow {
  id: string;
  createdAtMs: number;
  message: string;
}

export interface CursorPosition {
  createdAtMs: number;
  id: string;
}

export interface PageResult<T> {
  items: T[];
  nextCursor: string | null;
}
