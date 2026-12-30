import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  DEFAULT_WATCH_COOLDOWN_SECONDS,
  MAX_LOG_RING_LINES,
  type BackgroundTaskEvent,
  type InternalTaskEntry,
} from "./types";

export function appendOutputLinesToEntry(
  entry: InternalTaskEntry,
  chunkText: string,
  emit: (event: BackgroundTaskEvent) => void,
): void {
  if (!chunkText) {
    return;
  }
  const normalized = chunkText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const parts = normalized.split("\n").filter((line) => line.length > 0);
  for (const line of parts) {
    entry.snapshot.logTail.push(line);
  }
  if (entry.snapshot.logTail.length > MAX_LOG_RING_LINES) {
    entry.snapshot.logTail.splice(0, entry.snapshot.logTail.length - MAX_LOG_RING_LINES);
  }
  if (entry.snapshot.logPath) {
    try {
      mkdirSync(dirname(entry.snapshot.logPath), { recursive: true });
      appendFileSync(entry.snapshot.logPath, chunkText, "utf8");
    } catch {
      // Ignore transient log write failures.
    }
  }
  emit({ type: "output", task: entry.snapshot, message: chunkText });
  if (entry.watchRegex && parts.length > 0 && entry.snapshot.status === "running") {
    const cooldownSeconds =
      entry.snapshot.watchCooldownSeconds ?? DEFAULT_WATCH_COOLDOWN_SECONDS;
    const cooldownMs = Math.max(0, cooldownSeconds * 1000);
    const nowMs = Date.now();
    if (nowMs - entry.lastWatchNotifyMs >= cooldownMs) {
      const matchedLine = parts.find((line) => entry.watchRegex!.test(line));
      if (matchedLine) {
        entry.lastWatchNotifyMs = nowMs;
        emit({
          type: "pattern_match",
          task: entry.snapshot,
          matchedLine: matchedLine.slice(0, 600),
          message: `Task '${entry.snapshot.label}' matched pattern '${entry.snapshot.watchPattern ?? ""}'.`,
        });
      }
    }
  }
}

export async function pumpTaskStream(
  entry: InternalTaskEntry,
  stream: ReadableStream<Uint8Array> | null,
  emit: (event: BackgroundTaskEvent) => void,
): Promise<void> {
  if (!stream) {
    return;
  }
  const decoder = new TextDecoder();
  const reader = stream.getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      if (value && value.byteLength > 0) {
        appendOutputLinesToEntry(entry, decoder.decode(value, { stream: true }), emit);
      }
    }
    const trailing = decoder.decode();
    if (trailing.length > 0) {
      appendOutputLinesToEntry(entry, trailing, emit);
    }
  } catch {
    // Ignore stream cancellation errors during kill/dispose.
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore double-release.
    }
  }
}

export function readTaskLogTail(entry: InternalTaskEntry, maxLines = 50): string[] {
  const clampedLines = Math.max(1, Math.min(500, Math.trunc(maxLines)));
  if (entry.snapshot.logTail.length > 0) {
    return entry.snapshot.logTail.slice(-clampedLines);
  }
  if (entry.snapshot.logPath && existsSync(entry.snapshot.logPath)) {
    try {
      const content = readFileSync(entry.snapshot.logPath, "utf8");
      return content
        .replace(/\r\n/g, "\n")
        .split("\n")
        .filter((line) => line.length > 0)
        .slice(-clampedLines);
    } catch {
      return [];
    }
  }
  return [];
}
