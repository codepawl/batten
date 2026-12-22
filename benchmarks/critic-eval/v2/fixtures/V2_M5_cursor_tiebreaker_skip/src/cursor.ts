import type { CursorPosition } from "./types";

export function encodeCursor(position: CursorPosition): string {
  return Buffer.from(JSON.stringify(position), "utf8").toString("base64url");
}

export function decodeCursor(cursor: string): CursorPosition {
  const decoded = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as Partial<CursorPosition>;
  if (typeof decoded.createdAtMs !== "number" || !Number.isFinite(decoded.createdAtMs) || typeof decoded.id !== "string" || decoded.id.length === 0) {
    throw new Error("Invalid pagination cursor");
  }
  return {
    createdAtMs: decoded.createdAtMs,
    id: decoded.id,
  };
}
