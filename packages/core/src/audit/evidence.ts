import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import {
  normalizeAuditLens,
  type AuditLens,
  type AuditPriority,
} from "@batten/protocol";
import { isInsideSingleRoot, normalizePlatformPath } from "../shared/path-containment";

const BINARY_PROBE_BYTES = 4096;
const MAX_EVIDENCE_FILE_BYTES = 4 * 1024 * 1024;
const MAX_SNIPPET_CHARS = 600;
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

export interface RawWorkerFinding {
  title?: unknown;
  description?: unknown;
  file?: unknown;
  line?: unknown;
  lineEnd?: unknown;
  snippet?: unknown;
  lens?: unknown;
  priority?: unknown;
  severity?: unknown;
  rootCauseKey?: unknown;
  ownedPaths?: unknown;
}

export interface ParseWorkerAuditJsonResult {
  ok: boolean;
  findings: RawWorkerFinding[];
  error?: string;
}

export interface VerifiedWorkerFinding {
  title: string;
  description: string;
  file: string;
  line: number;
  lineEnd: number | null;
  snippet: string;
  lens: AuditLens | null;
  priorityHint: AuditPriority | null;
  severityHint: string | null;
  rootCauseKey: string | null;
  ownedPaths: string[];
  reportedBy?: string;
}

export type VerifyWorkerFindingResult =
  | { valid: true; finding: VerifiedWorkerFinding }
  | { valid: false; reason: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function tryParseJsonValue(text: string): unknown | undefined {
  try {
    return JSON.parse(text.trim());
  } catch {
    return undefined;
  }
}

function extractBalancedJsonSlices(text: string): string[] {
  const candidates: string[] = [];
  const stack: Array<{ index: number; openChar: "{" | "[" }> = [];
  let inString = false;
  let escaping = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inString) {
      if (ch === "\n" || ch === "\r") {
        inString = false;
        escaping = false;
        stack.length = 0;
        continue;
      }
      if (escaping) {
        escaping = false;
      } else if (ch === "\\") {
        escaping = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{" || ch === "[") {
      stack.push({ index: i, openChar: ch });
      continue;
    }
    if ((ch === "}" || ch === "]") && stack.length > 0) {
      const top = stack[stack.length - 1]!;
      const matches = (top.openChar === "{" && ch === "}") || (top.openChar === "[" && ch === "]");
      if (matches) {
        stack.pop();
        if (stack.length === 0 || top.openChar === "{") {
          candidates.push(text.slice(top.index, i + 1));
        }
      }
    }
  }
  return candidates;
}

function extractFindingsArray(parsed: unknown): RawWorkerFinding[] | null {
  if (Array.isArray(parsed)) {
    return parsed.filter((item): item is RawWorkerFinding => isPlainObject(item));
  }
  if (isPlainObject(parsed) && Array.isArray(parsed["findings"])) {
    return parsed["findings"].filter((item): item is RawWorkerFinding => isPlainObject(item));
  }
  return null;
}

export function parseWorkerAuditJson(rawText: string): ParseWorkerAuditJsonResult {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, findings: [], error: "Empty worker audit response." };
  }

  const direct = tryParseJsonValue(trimmed);
  if (direct !== undefined) {
    const extracted = extractFindingsArray(direct);
    if (extracted !== null) {
      return { ok: true, findings: extracted };
    }
  }

  const fencedBlocks: string[] = [];
  for (const match of rawText.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    if (match[1]) fencedBlocks.push(match[1]);
  }
  for (let i = fencedBlocks.length - 1; i >= 0; i -= 1) {
    const parsed = tryParseJsonValue(fencedBlocks[i] ?? "");
    if (parsed !== undefined) {
      const extracted = extractFindingsArray(parsed);
      if (extracted !== null) {
        return { ok: true, findings: extracted };
      }
    }
  }

  const balanced = extractBalancedJsonSlices(rawText);
  for (let i = balanced.length - 1; i >= 0; i -= 1) {
    const parsed = tryParseJsonValue(balanced[i] ?? "");
    if (parsed !== undefined) {
      const extracted = extractFindingsArray(parsed);
      if (extracted !== null) {
        return { ok: true, findings: extracted };
      }
    }
  }

  return {
    ok: false,
    findings: [],
    error: "Worker response did not contain valid audit findings JSON.",
  };
}

function normalizePriorityHint(raw: unknown): AuditPriority | null {
  if (typeof raw !== "string") return null;
  const upper = raw.trim().toUpperCase();
  if (upper === "P0" || upper === "P1" || upper === "P2" || upper === "P3") {
    return upper;
  }
  return null;
}

function splitFileLines(content: string): string[] {
  if (content.length === 0) return [];
  const trimmed = content.endsWith("\r\n")
    ? content.slice(0, -2)
    : content.endsWith("\n")
      ? content.slice(0, -1)
      : content;
  return trimmed.split(/\r?\n/);
}

function buildDiskSnippet(lines: string[], line: number, lineEnd: number | null): string {
  const startIdx = Math.max(0, line - 2);
  const endIdx = Math.min(lines.length - 1, (lineEnd ?? line));
  const slice = lines.slice(startIdx, endIdx + 1).join("\n").trim();
  return slice.length <= MAX_SNIPPET_CHARS ? slice : `${slice.slice(0, MAX_SNIPPET_CHARS)}...`;
}

export function verifyWorkerFindingOnDisk(
  workingDirectory: string,
  rawFinding: RawWorkerFinding,
): VerifyWorkerFindingResult {
  if (!isPlainObject(rawFinding)) {
    return { valid: false, reason: "Finding is not an object." };
  }

  const rawFile = typeof rawFinding.file === "string" ? rawFinding.file.trim() : "";
  if (!rawFile) {
    return { valid: false, reason: "Missing or empty file path." };
  }

  const rawLine = rawFinding.line;
  if (typeof rawLine !== "number" || !Number.isInteger(rawLine) || rawLine < 1) {
    return { valid: false, reason: `Invalid line number: ${String(rawLine)}.` };
  }

  const resolvedRoot = resolve(normalizePlatformPath(workingDirectory));
  let realRoot: string;
  try {
    realRoot = realpathSync(resolvedRoot);
  } catch {
    return { valid: false, reason: `Workspace root does not exist: ${resolvedRoot}` };
  }

  const cleanedFile = normalizePlatformPath(rawFile, realRoot);
  const absTarget = isAbsolute(cleanedFile)
    ? resolve(cleanedFile)
    : resolve(realRoot, cleanedFile);

  if (!isInsideSingleRoot(absTarget, realRoot)) {
    return { valid: false, reason: `Path escapes workspace root: ${rawFile}` };
  }

  if (!existsSync(absTarget)) {
    return { valid: false, reason: `Cited file does not exist: ${rawFile}` };
  }

  let realTarget: string;
  try {
    const lst = lstatSync(absTarget);
    if (lst.isSymbolicLink()) {
      realTarget = realpathSync(absTarget);
      if (!isInsideSingleRoot(realTarget, realRoot)) {
        return { valid: false, reason: `Symlink escapes workspace root: ${rawFile}` };
      }
    } else {
      realTarget = realpathSync(absTarget);
    }
    const st = statSync(realTarget);
    if (!st.isFile()) {
      return { valid: false, reason: `Cited path is not a regular file: ${rawFile}` };
    }
    if (st.size > MAX_EVIDENCE_FILE_BYTES) {
      return { valid: false, reason: `Cited file exceeds maximum inspection size: ${rawFile}` };
    }
  } catch {
    return { valid: false, reason: `Unable to stat cited file: ${rawFile}` };
  }

  const compareRoot = process.platform === "win32" ? realRoot.toLowerCase() : realRoot;
  const compareTarget = process.platform === "win32" ? realTarget.toLowerCase() : realTarget;
  const relCheck = relative(compareRoot, compareTarget);
  if (!relCheck || relCheck === ".." || relCheck.startsWith("../") || relCheck.startsWith("..\\") || isAbsolute(relCheck)) {
    return { valid: false, reason: `Path resolves outside workspace root: ${rawFile}` };
  }
  const normalizedFile = relative(realRoot, realTarget).replaceAll("\\", "/");

  let buffer: Buffer;
  try {
    buffer = readFileSync(realTarget);
  } catch {
    return { valid: false, reason: `Unable to read cited file: ${normalizedFile}` };
  }

  if (buffer.subarray(0, Math.min(buffer.length, BINARY_PROBE_BYTES)).includes(0)) {
    return { valid: false, reason: `Cited file is binary: ${normalizedFile}` };
  }

  let content: string;
  try {
    content = utf8Decoder.decode(buffer);
  } catch {
    return { valid: false, reason: `Cited file is not valid UTF-8: ${normalizedFile}` };
  }

  const lines = splitFileLines(content);
  if (rawLine > lines.length) {
    return {
      valid: false,
      reason: `Cited line ${rawLine} exceeds file length (${lines.length}) in ${normalizedFile}.`,
    };
  }

  let lineEnd: number | null = null;
  if (
    typeof rawFinding.lineEnd === "number" &&
    Number.isInteger(rawFinding.lineEnd) &&
    rawFinding.lineEnd >= rawLine &&
    rawFinding.lineEnd <= lines.length
  ) {
    lineEnd = rawFinding.lineEnd;
  }

  const diskSnippet = buildDiskSnippet(lines, rawLine, lineEnd);
  const title =
    typeof rawFinding.title === "string" && rawFinding.title.trim().length > 0
      ? rawFinding.title.trim().slice(0, 240)
      : `Issue at ${normalizedFile}:${rawLine}`;
  const description =
    typeof rawFinding.description === "string" ? rawFinding.description.trim() : "";

  const ownedPaths = new Set<string>([normalizedFile]);
  if (Array.isArray(rawFinding.ownedPaths)) {
    for (const entry of rawFinding.ownedPaths) {
      if (typeof entry !== "string") continue;
      const trimmed = entry.trim();
      if (!trimmed) continue;
      const absOwned = isAbsolute(trimmed)
        ? resolve(normalizePlatformPath(trimmed, realRoot))
        : resolve(realRoot, normalizePlatformPath(trimmed, realRoot));
      if (isInsideSingleRoot(absOwned, realRoot)) {
        const relOwned = relative(realRoot, absOwned).replaceAll("\\", "/").replace(/\/+$/, "");
        if (relOwned && relOwned !== "." && !relOwned.startsWith("../")) {
          ownedPaths.add(relOwned);
        }
      }
    }
  }

  const lens =
    typeof rawFinding.lens === "string" ? normalizeAuditLens(rawFinding.lens) : null;

  return {
    valid: true,
    finding: {
      title,
      description: description || title,
      file: normalizedFile,
      line: rawLine,
      lineEnd,
      snippet: diskSnippet,
      lens,
      priorityHint: normalizePriorityHint(rawFinding.priority),
      severityHint:
        typeof rawFinding.severity === "string" ? rawFinding.severity.trim().toLowerCase() : null,
      rootCauseKey:
        typeof rawFinding.rootCauseKey === "string" && rawFinding.rootCauseKey.trim().length > 0
          ? rawFinding.rootCauseKey.trim()
          : null,
      ownedPaths: Array.from(ownedPaths),
    },
  };
}
