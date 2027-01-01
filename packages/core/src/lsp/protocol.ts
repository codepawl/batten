import { relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SYMBOL_KIND_NAMES } from "./specs";
import type { LspDiagnosticItem, LspLocationItem, LspSymbolItem } from "./types";

export const HEADER_SEPARATOR = Buffer.from("\r\n\r\n", "ascii");

export function canonicalizeUri(uri: string): string {
  if (process.platform !== "win32") {
    return uri;
  }
  const normalized = uri.replace(/^file:\/\/\/([A-Z]):/i, (_match, drive: string) => {
    return `file:///${drive.toLowerCase()}:`;
  });
  return normalized.replace(/%3A/gi, ":");
}

export function filePathToCanonicalUri(filePath: string): string {
  return canonicalizeUri(pathToFileURL(resolve(filePath)).href);
}

export function uriToRelativePath(workspaceRoot: string, uri: string): string {
  try {
    const filePath = fileURLToPath(uri);
    const rel = relative(workspaceRoot, filePath);
    if (!rel || rel.startsWith("..")) {
      return filePath.replace(/\\/g, "/");
    }
    return rel.replace(/\\/g, "/");
  } catch {
    return uri;
  }
}

function severityLabel(severityCode: unknown): LspDiagnosticItem["severity"] {
  switch (severityCode) {
    case 1:
      return "error";
    case 2:
      return "warning";
    case 3:
      return "info";
    case 4:
      return "hint";
    default:
      return "warning";
  }
}

export function encodeJsonRpcFrame(payload: Record<string, unknown>): Buffer {
  const bodyBuffer = Buffer.from(JSON.stringify(payload), "utf8");
  const headerBuffer = Buffer.from(`Content-Length: ${bodyBuffer.byteLength}\r\n\r\n`, "ascii");
  return Buffer.concat([headerBuffer, bodyBuffer]);
}

export function formatDiagnosticItems(items: LspDiagnosticItem[], limit = 25): string {
  if (items.length === 0) {
    return "";
  }
  const capped = items.slice(0, limit);
  const lines = capped.map((item) => {
    const codePart = item.code !== undefined ? ` (${item.code})` : "";
    const sourcePart = item.source ? `${item.source}: ` : "";
    return `${item.filePath}:${item.line}:${item.character} [${item.severity}] ${sourcePart}${item.message}${codePart}`;
  });
  const remaining = items.length - capped.length;
  if (remaining > 0) {
    lines.push(`... (${remaining} more diagnostics)`);
  }
  return lines.join("\n");
}

export function dedupeDiagnosticItems(
  items: LspDiagnosticItem[],
  maxItems = 40,
): LspDiagnosticItem[] {
  const seen = new Set<string>();
  const unique: LspDiagnosticItem[] = [];
  for (const item of items) {
    const key = `${item.filePath}\0${item.line}\0${item.character}\0${item.message}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(item);
    if (unique.length >= maxItems) {
      break;
    }
  }
  return unique;
}

export function formatLocationItems(items: LspLocationItem[], limit = 40): string {
  if (items.length === 0) {
    return "(no locations found)";
  }
  const capped = items.slice(0, limit);
  const lines = capped.map((item) => `${item.filePath}:${item.line}:${item.character}`);
  const remaining = items.length - capped.length;
  if (remaining > 0) {
    lines.push(`... (${remaining} more locations)`);
  }
  return lines.join("\n");
}

export function formatSymbolItems(items: LspSymbolItem[], limit = 60): string {
  if (items.length === 0) {
    return "(no symbols found)";
  }
  const capped = items.slice(0, limit);
  const lines = capped.map((item) => {
    const container = item.containerName ? ` (${item.containerName})` : "";
    return `${item.filePath}:${item.line}:${item.character} ${item.kind} ${item.name}${container}`;
  });
  const remaining = items.length - capped.length;
  if (remaining > 0) {
    lines.push(`... (${remaining} more symbols)`);
  }
  return lines.join("\n");
}

export function parseRawDiagnostics(
  workspaceRoot: string,
  fallbackUri: string,
  rawItems: unknown,
): LspDiagnosticItem[] {
  if (!Array.isArray(rawItems)) {
    return [];
  }
  const parsed: LspDiagnosticItem[] = [];
  for (const entry of rawItems) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const record = entry as Record<string, unknown>;
    const range = record["range"] as { start?: { line?: number; character?: number } } | undefined;
    const message = typeof record["message"] === "string" ? record["message"].trim() : "";
    if (!message) {
      continue;
    }
    const line = typeof range?.start?.line === "number" ? range.start.line + 1 : 1;
    const character = typeof range?.start?.character === "number" ? range.start.character + 1 : 1;
    parsed.push({
      filePath: uriToRelativePath(workspaceRoot, fallbackUri),
      line,
      character,
      severity: severityLabel(record["severity"]),
      message,
      source: typeof record["source"] === "string" ? record["source"] : undefined,
      code:
        typeof record["code"] === "string" || typeof record["code"] === "number"
          ? record["code"]
          : undefined,
    });
  }
  return parsed;
}

export function parseRawLocations(workspaceRoot: string, rawResult: unknown): LspLocationItem[] {
  if (!rawResult) {
    return [];
  }
  const entries = Array.isArray(rawResult) ? rawResult : [rawResult];
  const parsed: LspLocationItem[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const record = entry as Record<string, unknown>;
    const uri =
      typeof record["targetUri"] === "string"
        ? record["targetUri"]
        : typeof record["uri"] === "string"
          ? record["uri"]
          : "";
    const rangeRecord = (record["targetSelectionRange"] ??
      record["targetRange"] ??
      record["range"]) as
      | {
          start?: { line?: number; character?: number };
          end?: { line?: number; character?: number };
        }
      | undefined;
    if (!uri || !rangeRecord?.start) {
      continue;
    }
    parsed.push({
      filePath: uriToRelativePath(workspaceRoot, uri),
      line: typeof rangeRecord.start.line === "number" ? rangeRecord.start.line + 1 : 1,
      character:
        typeof rangeRecord.start.character === "number" ? rangeRecord.start.character + 1 : 1,
      endLine: typeof rangeRecord.end?.line === "number" ? rangeRecord.end.line + 1 : undefined,
      endCharacter:
        typeof rangeRecord.end?.character === "number" ? rangeRecord.end.character + 1 : undefined,
    });
  }
  return parsed;
}

export function flattenDocumentSymbols(
  workspaceRoot: string,
  fileUri: string,
  rawSymbols: unknown,
  parentName?: string,
  out: LspSymbolItem[] = [],
): LspSymbolItem[] {
  if (!Array.isArray(rawSymbols)) {
    return out;
  }
  for (const entry of rawSymbols) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const record = entry as Record<string, unknown>;
    const name = typeof record["name"] === "string" ? record["name"] : "";
    if (!name) {
      continue;
    }
    const kindCode = typeof record["kind"] === "number" ? record["kind"] : 0;
    const kind = SYMBOL_KIND_NAMES[kindCode] ?? "Symbol";
    const location = record["location"] as
      | { uri?: string; range?: { start?: { line?: number; character?: number } } }
      | undefined;
    const range = (record["selectionRange"] ?? record["range"] ?? location?.range) as
      | { start?: { line?: number; character?: number } }
      | undefined;
    const targetUri = typeof location?.uri === "string" ? location.uri : fileUri;
    const line = typeof range?.start?.line === "number" ? range.start.line + 1 : 1;
    const character = typeof range?.start?.character === "number" ? range.start.character + 1 : 1;
    const containerName =
      typeof record["containerName"] === "string" && record["containerName"].length > 0
        ? record["containerName"]
        : parentName;
    out.push({
      name,
      kind,
      filePath: uriToRelativePath(workspaceRoot, targetUri),
      line,
      character,
      containerName,
    });
    if (Array.isArray(record["children"])) {
      flattenDocumentSymbols(workspaceRoot, targetUri, record["children"], name, out);
    }
  }
  return out;
}
