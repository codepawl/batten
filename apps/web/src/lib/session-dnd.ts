export const BATTEN_THREAD_MIME = "application/x-batten-thread";

export interface DraggedSessionPayload {
  threadId: string;
  title: string;
  workingDirectory: string;
  branchId: string;
}

export type SessionMentionSegment =
  | { type: "text"; text: string }
  | { type: "session"; threadId: string; raw: string };

const SESSION_MENTION_INLINE_PATTERN = /@session:([A-Za-z0-9_-]+)/g;
const SESSION_MENTION_EXACT_PATTERN = /^@session:([A-Za-z0-9_-]+)$/;

export function formatSessionMentionValue(threadId: string): string {
  return `@session:${threadId.trim()}`;
}

export function parseSessionMentionToken(rawValue: string): string | null {
  const match = SESSION_MENTION_EXACT_PATTERN.exec(rawValue.trim());
  return match?.[1] ?? null;
}

export function truncateSessionChipLabel(title: string, maxChars = 34): string {
  const collapsed = title.replace(/\s+/g, " ").trim();
  if (!collapsed) {
    return "session";
  }
  if (collapsed.length <= maxChars) {
    return collapsed;
  }
  return `${collapsed.slice(0, Math.max(0, maxChars - 3))}...`;
}

export function serializeDraggedSession(payload: DraggedSessionPayload): string {
  return JSON.stringify(payload);
}

export function hasDraggedSession(dataTransfer: DataTransfer | null | undefined): boolean {
  if (!dataTransfer) {
    return false;
  }
  return Array.from(dataTransfer.types ?? []).includes(BATTEN_THREAD_MIME);
}

export function parseDraggedSession(
  dataTransfer: DataTransfer | null | undefined,
): DraggedSessionPayload | null {
  if (!dataTransfer) {
    return null;
  }
  const raw = dataTransfer.getData(BATTEN_THREAD_MIME);
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<DraggedSessionPayload>;
    if (
      typeof parsed.threadId === "string" &&
      parsed.threadId.trim().length > 0 &&
      typeof parsed.title === "string"
    ) {
      return {
        threadId: parsed.threadId.trim(),
        title: parsed.title,
        workingDirectory: typeof parsed.workingDirectory === "string" ? parsed.workingDirectory : "",
        branchId: typeof parsed.branchId === "string" ? parsed.branchId : "",
      };
    }
  } catch {
    return null;
  }
  return null;
}

export function splitTextWithSessionMentions(text: string): SessionMentionSegment[] {
  if (!text) {
    return [];
  }
  const segments: SessionMentionSegment[] = [];
  let cursor = 0;
  SESSION_MENTION_INLINE_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null = SESSION_MENTION_INLINE_PATTERN.exec(text);
  while (match !== null) {
    const startIndex = match.index;
    const raw = match[0] ?? "";
    const threadId = match[1] ?? "";
    if (threadId) {
      if (startIndex > cursor) {
        segments.push({ type: "text", text: text.slice(cursor, startIndex) });
      }
      segments.push({ type: "session", threadId, raw });
      cursor = startIndex + raw.length;
    }
    match = SESSION_MENTION_INLINE_PATTERN.exec(text);
  }
  if (cursor < text.length) {
    segments.push({ type: "text", text: text.slice(cursor) });
  }
  return segments;
}
