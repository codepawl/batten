import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { RuntimeProfile, Tier1Primitive, TokenUsage } from "@batten/protocol";
import type { NativeMessage, NativeToolCall } from "../types";

export const MAX_READ_BYTES = 50 * 1024;
export const MAX_READ_LINES = 2_000;
const BASH_SPILL_THRESHOLD_BYTES = 30 * 1024;
const BASH_SPILL_HEAD_BYTES = 2_048;
const BASH_SPILL_TAIL_BYTES = 1_024;
const MASK_MIN_CHARS = 1_200;
const MASK_TOTAL_TRIGGER_CHARS = 8_000;
export const DEFAULT_MASK_KEEP_RECENT = 4;

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const sortedKeys = Object.keys(record).sort();
  return `{${sortedKeys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(",")}}`;
}

export function buildToolStepSignature(toolCalls: readonly NativeToolCall[]): string {
  return toolCalls.map((call) => `${call.name}:${stableStringify(call.arguments ?? {})}`).join("|");
}

export function defaultTitleForTier1Primitive(primitive: Tier1Primitive): string {
  switch (primitive.kind) {
    case "kpi_strip":
      return "Key Metrics";
    case "comparison_table":
      return "Comparison";
    case "decision_matrix":
      return "Decision Matrix";
    case "bar_line_chart":
      return "Chart";
    case "checklist_card":
      return "Checklist";
  }
}

export function resolveTurnModel(profile: RuntimeProfile, requestedModel?: string | null): string {
  const trimmed = typeof requestedModel === "string" ? requestedModel.trim() : "";
  return trimmed.length > 0 ? trimmed : profile.defaultModel;
}

export function capLinesAndBytes(
  text: string,
  maxLines = MAX_READ_LINES,
  maxBytes = MAX_READ_BYTES,
): string {
  const lines = text.split(/\r?\n/);
  const lineCapped = lines.length > maxLines;
  const joined = lineCapped ? lines.slice(0, maxLines).join("\n") : text;
  if (Buffer.byteLength(joined, "utf8") > maxBytes) {
    return `${joined.slice(0, maxBytes)}\n... [truncated at 50 KiB]`;
  }
  if (lineCapped) {
    return `${joined}\n... [truncated at ${maxLines} lines]`;
  }
  return joined;
}

export function computeCacheHitPercent(usage: TokenUsage): number {
  if (usage.inputTokens <= 0) {
    return 0;
  }
  return Math.round((usage.cachedTokens / usage.inputTokens) * 1000) / 10;
}

export function maskOldToolObservations(
  messages: NativeMessage[],
  keepRecent = DEFAULT_MASK_KEEP_RECENT,
): NativeMessage[] {
  const toolIndices: number[] = [];
  let totalToolChars = 0;
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (message && message.role === "tool") {
      toolIndices.push(index);
      totalToolChars += message.content.length;
    }
  }
  if (toolIndices.length <= keepRecent || totalToolChars < MASK_TOTAL_TRIGGER_CHARS) {
    return messages;
  }
  const maskCutoff = toolIndices.length - keepRecent;
  const indicesToMask = new Set(toolIndices.slice(0, maskCutoff));
  return messages.map((message, index) => {
    if (!indicesToMask.has(index) || message.role !== "tool") {
      return message;
    }
    if (message.content.length <= MASK_MIN_CHARS) {
      return message;
    }
    const lineCount = message.content.split(/\r?\n/).length;
    return {
      ...message,
      content: `[masked tool output: ${message.toolName} (${message.content.length} chars, ${lineCount} lines), re-read if needed]`,
    };
  });
}

export function joinBaseUrl(baseUrl: string, suffix: string): string {
  return `${baseUrl.replace(/\/+$/, "")}${suffix}`;
}

export function safeJsonParseObject(raw: string): Record<string, unknown> {
  if (!raw.trim()) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fall back to empty object on malformed partial tool arguments.
  }
  return {};
}

export function computeSimpleDiff(before: string, after: string): {
  patch: string;
  additions: number;
  deletions: number;
} {
  const beforeLines = before.length === 0 ? [] : before.split(/\r?\n/);
  const afterLines = after.length === 0 ? [] : after.split(/\r?\n/);
  const beforeSet = new Set(beforeLines);
  const afterSet = new Set(afterLines);
  const removed = beforeLines.filter((line) => !afterSet.has(line));
  const added = afterLines.filter((line) => !beforeSet.has(line));
  const patchLines = [
    ...removed.slice(0, 60).map((line) => `-${line}`),
    ...added.slice(0, 60).map((line) => `+${line}`),
  ];
  const header =
    patchLines.length > 0
      ? `@@ -${removed.length > 0 ? 1 : 0},${removed.length} +${added.length > 0 ? 1 : 0},${added.length} @@`
      : "";
  return {
    patch: header ? [header, ...patchLines].join("\n") : "",
    additions: added.length,
    deletions: removed.length,
  };
}

export function spillOversizedBashOutput(
  output: string,
  threadId: string,
  callId: string,
  spillRootDirectory?: string,
): { text: string; spilledPath: string | null } {
  const byteLength = Buffer.byteLength(output, "utf8");
  if (byteLength <= BASH_SPILL_THRESHOLD_BYTES) {
    return { text: output, spilledPath: null };
  }
  const safeThreadId = threadId.replace(/[^a-zA-Z0-9_-]/g, "_") || "default";
  const safeCallId = callId.replace(/[^a-zA-Z0-9_-]/g, "_") || randomUUID();
  const baseDir = spillRootDirectory ?? join(homedir(), ".batten", "tmp", "tool-out");
  const targetDir = join(baseDir, safeThreadId);
  const spilledPath = join(targetDir, `${safeCallId}.log`);
  try {
    mkdirSync(targetDir, { recursive: true });
    writeFileSync(spilledPath, output, "utf8");
  } catch {
    const head = output.slice(0, BASH_SPILL_HEAD_BYTES);
    const tail = output.slice(-BASH_SPILL_TAIL_BYTES);
    return {
      text: `${head}\n... [truncated ${byteLength - BASH_SPILL_HEAD_BYTES - BASH_SPILL_TAIL_BYTES} bytes] ...\n${tail}`,
      spilledPath: null,
    };
  }
  const rawBuffer = Buffer.from(output, "utf8");
  const head = rawBuffer.subarray(0, BASH_SPILL_HEAD_BYTES).toString("utf8");
  const tail = rawBuffer
    .subarray(Math.max(BASH_SPILL_HEAD_BYTES, rawBuffer.byteLength - BASH_SPILL_TAIL_BYTES))
    .toString("utf8");
  const omitted = Math.max(0, rawBuffer.byteLength - BASH_SPILL_HEAD_BYTES - BASH_SPILL_TAIL_BYTES);
  return {
    text: `${head}\n... [truncated ${omitted} bytes; full log saved to ${spilledPath}] ...\n${tail}`,
    spilledPath,
  };
}
