import type { ExecutionMode, ThreadEvent } from "@batten/protocol";
import { asRecord } from "../driver-utils";

export interface AcpModelEntry {
  modelId: string;
  name: string;
}

export interface AcpPermissionOption {
  optionId: string;
  name?: string;
  kind?: string;
}

export interface AcpNewSessionResult {
  sessionId: string;
  models?: {
    currentModelId?: string;
    availableModels?: AcpModelEntry[];
  };
  configOptions?: Array<Record<string, unknown>>;
  modes?: {
    currentModeId?: string;
    availableModes?: Array<Record<string, unknown>>;
  };
}

export interface AcpLastTurnMeta {
  threadId: string;
  branchId: string;
  turnId: string;
  onEvent: (event: ThreadEvent) => void;
}

export interface ActiveTurnState {
  threadId: string;
  branchId: string;
  turnId: string;
  workingDirectory: string;
  mode: ExecutionMode;
  additionalDirectories: string[];
  onEvent: (event: ThreadEvent) => void;
  latestUsage: {
    inputTokens: number;
    outputTokens: number;
    cachedTokens: number;
  } | null;
  subagents: Map<string, { role: string; model?: string; startedAtMs: number; output: string }>;
  toolNamesByCallId: Map<string, string>;
}

export function extractMarkdownLinks(text: string): Array<{ title: string; url: string }> {
  const sources: Array<{ title: string; url: string }> = [];
  const seen = new Set<string>();
  const linkPattern = /\[([^\]]{1,120})\]\((https?:\/\/[^\s)]+)\)/g;
  let match: RegExpExecArray | null = linkPattern.exec(text);
  while (match !== null) {
    const title = (match[1] ?? "").trim();
    const url = (match[2] ?? "").trim();
    if (url && !seen.has(url)) {
      seen.add(url);
      sources.push({ title: title || url, url });
      if (sources.length >= 16) {
        break;
      }
    }
    match = linkPattern.exec(text);
  }
  return sources;
}

export function mapExecutionModeToAcp(mode: ExecutionMode): string {
  if (mode === "ask") {
    return "default";
  }
  return mode;
}

export function findConfigOptionValues(
  configOptions: Array<Record<string, unknown>>,
  configId: string,
): string[] {
  const entry = configOptions.find((option) => option["id"] === configId);
  if (!entry || !Array.isArray(entry["options"])) {
    return [];
  }
  return entry["options"]
    .map((item) => asRecord(item)["value"])
    .filter((value): value is string => typeof value === "string");
}

export function parseUsageRecord(
  value: unknown,
): { inputTokens: number; outputTokens: number; cachedTokens: number } | null {
  const record = asRecord(value);
  const inputTokens =
    typeof record["inputTokens"] === "number" && Number.isFinite(record["inputTokens"])
      ? Math.max(0, Math.trunc(record["inputTokens"]))
      : null;
  const outputTokens =
    typeof record["outputTokens"] === "number" && Number.isFinite(record["outputTokens"])
      ? Math.max(0, Math.trunc(record["outputTokens"]))
      : null;
  if (inputTokens === null && outputTokens === null) {
    return null;
  }
  const cachedTokensRaw =
    typeof record["cachedReadTokens"] === "number" && Number.isFinite(record["cachedReadTokens"])
      ? record["cachedReadTokens"]
      : typeof record["cachedTokens"] === "number" && Number.isFinite(record["cachedTokens"])
        ? record["cachedTokens"]
        : 0;
  return {
    inputTokens: inputTokens ?? 0,
    outputTokens: outputTokens ?? 0,
    cachedTokens: Math.max(0, Math.trunc(cachedTokensRaw)),
  };
}

export function extractTextContent(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => extractTextContent(item))
      .filter((part) => part.length > 0)
      .join("");
  }
  const record = asRecord(value);
  if (typeof record["text"] === "string") {
    return record["text"];
  }
  if ("content" in record) {
    return extractTextContent(record["content"]);
  }
  return "";
}

export function extractCommandAndPaths(toolCall: Record<string, unknown>): {
  toolName: string;
  toolKind: string;
  mcpToolName: string;
  command: string;
  targetPaths: string[];
  title: string;
} {
  const rawInput = asRecord(toolCall["rawInput"]);
  const rawArgs = asRecord(toolCall["args"]);
  const mergedInput: Record<string, unknown> = { ...rawArgs, ...rawInput };
  const loweredEntries = Object.entries(mergedInput).map(
    ([key, value]) => [key.toLowerCase(), value] as const,
  );

  const explicitName = typeof toolCall["name"] === "string" ? toolCall["name"] : "";
  const kind = typeof toolCall["kind"] === "string" ? toolCall["kind"] : "";
  const title = typeof toolCall["title"] === "string" ? toolCall["title"] : "";

  let mcpToolName = "";
  for (const [lowerKey, entryValue] of loweredEntries) {
    if (lowerKey === "toolname" && typeof entryValue === "string" && entryValue.length > 0) {
      mcpToolName = entryValue;
      break;
    }
  }

  let commandValue = "";
  const commandKeys = new Set(["command", "cmd", "commandline"]);
  for (const [lowerKey, entryValue] of loweredEntries) {
    if (commandKeys.has(lowerKey) && typeof entryValue === "string" && entryValue.length > 0) {
      commandValue = entryValue;
      break;
    }
  }

  const targetPaths: string[] = [];
  if (Array.isArray(toolCall["locations"])) {
    for (const entry of toolCall["locations"]) {
      const locationRecord = asRecord(entry);
      if (typeof locationRecord["path"] === "string" && locationRecord["path"].length > 0) {
        if (!targetPaths.includes(locationRecord["path"])) {
          targetPaths.push(locationRecord["path"]);
        }
      }
    }
  }

  const pathKeys = new Set([
    "path",
    "filepath",
    "file_path",
    "targetpath",
    "targetfile",
    "searchpath",
    "directorypath",
  ]);
  for (const [lowerKey, entryValue] of loweredEntries) {
    if (pathKeys.has(lowerKey) && typeof entryValue === "string" && entryValue.length > 0) {
      if (!targetPaths.includes(entryValue)) {
        targetPaths.push(entryValue);
      }
    }
  }

  let toolName = explicitName || kind || title || "tool";
  if (commandValue.length > 0 && toolName === "execute") {
    toolName = "bash";
  }

  return { toolName, toolKind: kind, mcpToolName, command: commandValue, targetPaths, title };
}

export function pickOptionId(
  options: AcpPermissionOption[],
  preferredPrefix: "allow" | "reject",
  exactPreferred: string,
): string | null {
  const exactMatch = options.find((option) => option.kind === exactPreferred);
  if (exactMatch) {
    return exactMatch.optionId;
  }
  const disallowAlwaysEscalation = exactPreferred === "allow_once";
  const prefixMatch = options.find((option) => {
    const kind = (option.kind ?? "").toLowerCase();
    if (!kind.startsWith(preferredPrefix)) {
      return false;
    }
    if (disallowAlwaysEscalation && kind.includes("always")) {
      return false;
    }
    return true;
  });
  if (prefixMatch) {
    return prefixMatch.optionId;
  }
  return null;
}
