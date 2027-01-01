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

const MAX_OUTLINE_CHARS = 360;
const READ_SYMBOL_RE =
  /^(?:\s*(?:export\s+(?:default\s+)?(?:async\s+)?(?:function|class|const|let|type|interface|enum)|pub(?:\([^)]*\))?\s+(?:async\s+)?(?:fn|struct|enum|trait|const|type)|(?:async\s+)?(?:def|class)|#{1,3})\s+[^\r\n]{1,72})/;
const BASH_SUMMARY_RE = /\b(?:error|fail(?:ed|ure)?|pass(?:ed)?|spilled|full log saved to|exit\s+\d+)\b/i;

function buildDistilledOutline(toolName: string, content: string): string {
  const lines = content.split(/\r?\n/).map((line) => line.trimEnd());
  const hints: string[] = [];
  if (toolName === "read") {
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed && READ_SYMBOL_RE.test(trimmed)) {
        hints.push(trimmed.slice(0, 68));
        if (hints.length >= 8) {
          break;
        }
      }
    }
    if (hints.length === 0) {
      const nonEmpty = lines.map((line) => line.trim()).filter(Boolean);
      if (nonEmpty.length > 0) {
        hints.push(nonEmpty[0]!.slice(0, 80));
        if (nonEmpty.length > 1) {
          hints.push(`... ${nonEmpty[nonEmpty.length - 1]!.slice(0, 80)}`);
        }
      }
    }
  } else if (toolName === "grep" || toolName === "glob") {
    const uniquePaths = new Set<string>();
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) {
        continue;
      }
      const pathPart = toolName === "grep" ? (trimmed.split(":", 1)[0] ?? trimmed) : trimmed;
      if (pathPart) {
        uniquePaths.add(pathPart.slice(0, 64));
        if (uniquePaths.size >= 6) {
          break;
        }
      }
    }
    if (uniquePaths.size > 0) {
      hints.push(`paths(${uniquePaths.size}+): ${Array.from(uniquePaths).join(", ")}`);
    }
  } else if (toolName === "bash") {
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed && BASH_SUMMARY_RE.test(trimmed)) {
        hints.push(trimmed.slice(0, 80));
        if (hints.length >= 4) {
          break;
        }
      }
    }
    const lastNonEmpty = [...lines].reverse().find((line) => line.trim().length > 0)?.trim();
    if (lastNonEmpty && !hints.includes(lastNonEmpty.slice(0, 80))) {
      hints.push(`tail: ${lastNonEmpty.slice(0, 80)}`);
    }
  }
  const joined = hints.join(" | ").trim();
  if (!joined) {
    return "";
  }
  return joined.length > MAX_OUTLINE_CHARS ? `${joined.slice(0, MAX_OUTLINE_CHARS - 3)}...` : joined;
}

export function maskOldToolObservations(
  messages: NativeMessage[],
  keepRecent = DEFAULT_MASK_KEEP_RECENT,
  options?: { triggerChars?: number },
): NativeMessage[] {
  const triggerChars = options?.triggerChars ?? MASK_TOTAL_TRIGGER_CHARS;
  const toolIndices: number[] = [];
  let totalToolChars = 0;
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (message && message.role === "tool") {
      toolIndices.push(index);
      totalToolChars += message.content.length;
    }
  }
  if (toolIndices.length <= keepRecent || totalToolChars < triggerChars) {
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
    const outline = buildDistilledOutline(message.toolName, message.content);
    const suffix = outline ? ` | outline: ${outline}` : "";
    return {
      ...message,
      content: `[masked tool output: ${message.toolName} (${message.content.length} chars, ${lineCount} lines), re-read if needed${suffix}]`,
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
