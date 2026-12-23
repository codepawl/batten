import type { PromptTokenKind } from "./prompt-tokens";

export type EditorSegment =
  | { type: "text"; text: string }
  | { type: "token"; kind: PromptTokenKind; value: string; label: string };

export interface EditorSnapshot {
  segments: EditorSegment[];
  caretOffset: number;
}

export interface RecordHistoryOptions {
  force?: boolean;
  timestamp?: number;
}

export function cloneSnapshot(snapshot: EditorSnapshot): EditorSnapshot {
  return {
    segments: snapshot.segments.map((segment) =>
      segment.type === "text"
        ? { type: "text", text: segment.text }
        : {
            type: "token",
            kind: segment.kind,
            value: segment.value,
            label: segment.label,
          },
    ),
    caretOffset: snapshot.caretOffset,
  };
}

export function areSegmentsEqual(
  left: EditorSegment[],
  right: EditorSegment[],
): boolean {
  if (left.length !== right.length) {
    return false;
  }
  for (let i = 0; i < left.length; i += 1) {
    const leftSegment = left[i]!;
    const rightSegment = right[i]!;
    if (leftSegment.type !== rightSegment.type) {
      return false;
    }
    if (leftSegment.type === "text" && rightSegment.type === "text") {
      if (leftSegment.text !== rightSegment.text) {
        return false;
      }
      continue;
    }
    if (
      leftSegment.type === "token" &&
      rightSegment.type === "token" &&
      (leftSegment.kind !== rightSegment.kind ||
        leftSegment.value !== rightSegment.value ||
        leftSegment.label !== rightSegment.label)
    ) {
      return false;
    }
  }
  return true;
}

function summarizeSegments(segments: EditorSegment[]): {
  textLength: number;
  tokenCount: number;
} {
  let textLength = 0;
  let tokenCount = 0;
  for (const segment of segments) {
    if (segment.type === "text") {
      textLength += segment.text.length;
    } else {
      tokenCount += 1;
    }
  }
  return { textLength, tokenCount };
}

export class EditorHistory {
  private stack: EditorSnapshot[] = [];
  private index = -1;
  private lastRecordedAt = 0;
  private readonly maxEntries: number;
  private readonly coalesceMs: number;

  constructor(maxEntries = 100, coalesceMs = 450) {
    this.maxEntries = maxEntries;
    this.coalesceMs = coalesceMs;
  }

  reset(snapshot: EditorSnapshot): void {
    this.stack = [cloneSnapshot(snapshot)];
    this.index = 0;
    this.lastRecordedAt = 0;
  }

  record(snapshot: EditorSnapshot, options: RecordHistoryOptions = {}): boolean {
    if (this.stack.length === 0 || this.index < 0) {
      this.reset(snapshot);
      return true;
    }
    const previous = this.stack[this.index]!;
    if (areSegmentsEqual(previous.segments, snapshot.segments)) {
      return false;
    }
    const now = options.timestamp ?? Date.now();
    this.stack = this.stack.slice(0, this.index + 1);

    const previousStats = summarizeSegments(previous.segments);
    const nextStats = summarizeSegments(snapshot.segments);
    const canCoalesce =
      !options.force &&
      this.index > 0 &&
      this.lastRecordedAt > 0 &&
      now - this.lastRecordedAt <= this.coalesceMs &&
      previousStats.tokenCount === nextStats.tokenCount &&
      Math.abs(nextStats.textLength - previousStats.textLength) <= 2;

    if (canCoalesce) {
      this.stack[this.index] = cloneSnapshot(snapshot);
    } else {
      this.stack.push(cloneSnapshot(snapshot));
      if (this.stack.length > this.maxEntries) {
        this.stack.shift();
      } else {
        this.index += 1;
      }
    }
    this.lastRecordedAt = now;
    return true;
  }

  undo(): EditorSnapshot | null {
    if (this.index <= 0) {
      return null;
    }
    this.index -= 1;
    this.lastRecordedAt = 0;
    return cloneSnapshot(this.stack[this.index]!);
  }

  redo(): EditorSnapshot | null {
    if (this.index < 0 || this.index >= this.stack.length - 1) {
      return null;
    }
    this.index += 1;
    this.lastRecordedAt = 0;
    return cloneSnapshot(this.stack[this.index]!);
  }

  canUndo(): boolean {
    return this.index > 0;
  }

  canRedo(): boolean {
    return this.index >= 0 && this.index < this.stack.length - 1;
  }

  current(): EditorSnapshot | null {
    if (this.index < 0 || this.index >= this.stack.length) {
      return null;
    }
    return cloneSnapshot(this.stack[this.index]!);
  }
}
