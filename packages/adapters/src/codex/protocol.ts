import type { ExecutionMode, ThreadEvent } from "@batten/protocol";
import { asRecord } from "../driver-utils";

export interface CodexModelEntry {
  id: string;
  model?: string;
  displayName?: string;
  isDefault?: boolean;
}

export interface ActiveCodexTurn {
  threadId: string;
  branchId: string;
  turnId: string;
  codexTurnId: string | null;
  workingDirectory: string;
  mode: ExecutionMode;
  additionalDirectories: string[];
  onEvent: (event: ThreadEvent) => void;
  resolveDone: () => void;
  latestUsage: {
    inputTokens: number;
    outputTokens: number;
    cachedTokens: number;
  } | null;
  subagentStarts: Map<string, { role: string; model?: string; effort?: string; startedAtMs: number }>;
}

export function countPatchDiffStats(patch: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of patch.split(/\r?\n/)) {
    if (line.startsWith("+") && !line.startsWith("+++")) {
      additions += 1;
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      deletions += 1;
    }
  }
  return { additions, deletions };
}

export function extractCodexWebSources(results: unknown): Array<{ title: string; url: string }> {
  if (!Array.isArray(results)) {
    return [];
  }
  const sources: Array<{ title: string; url: string }> = [];
  const seen = new Set<string>();
  for (const rawEntry of results) {
    const entry = asRecord(rawEntry);
    const url = typeof entry["url"] === "string" ? entry["url"].trim() : "";
    if (!url || !/^https?:\/\//i.test(url) || seen.has(url)) {
      continue;
    }
    seen.add(url);
    const title =
      typeof entry["title"] === "string" && entry["title"].trim().length > 0
        ? entry["title"].trim()
        : url;
    sources.push({ title, url });
    if (sources.length >= 16) {
      break;
    }
  }
  return sources;
}

export function extractCodexMcpText(result: Record<string, unknown>): string {
  const blocks = Array.isArray(result["content"]) ? result["content"] : [];
  const parts: string[] = [];
  for (const rawBlock of blocks) {
    const block = asRecord(rawBlock);
    if (typeof block["text"] === "string" && block["text"].length > 0) {
      parts.push(block["text"]);
    }
  }
  if (parts.length > 0) {
    return parts.join("\n");
  }
  if (result["structuredContent"] !== undefined) {
    try {
      return JSON.stringify(result["structuredContent"], null, 2);
    } catch {
      return "";
    }
  }
  return "";
}

export function mapExecutionModeToCodexPolicy(mode: ExecutionMode): string {
  if (mode === "ask" || mode === "plan") {
    return "untrusted";
  }
  return "on-request";
}
