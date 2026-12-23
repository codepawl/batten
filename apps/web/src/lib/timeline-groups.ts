import type { SessionNode, SubagentRunRecord, WebSearchSource } from "./types";

export interface TimelineToolEntry {
  callId: string;
  toolName: string;
  category: "command" | "file_edit" | "file_read" | "web_search" | "mcp" | "other";
  target: string;
  status: string;
  exitCode?: number;
  summary: string;
  output: string;
  outputTruncated: boolean;
  sources: WebSearchSource[];
  diff?: {
    filePath: string;
    patch: string;
    additions: number;
    deletions: number;
  };
}

export type TurnStep =
  | { id: string; kind: "narrative"; text: string }
  | { id: string; kind: "activity_cluster"; summary: string; entries: TimelineToolEntry[] }
  | { id: string; kind: "compaction"; summary: string }
  | { id: string; kind: "subagent"; run: SubagentRunRecord };

const COMMAND_TOOL_PATTERN = /^(bash|shell|exec|run_command|terminal|command)$/i;
const EDIT_TOOL_PATTERN = /^(edit|edit_file|write|write_file|create_file|file_change|apply_patch|patch|str_replace)/i;
const READ_TOOL_PATTERN = /^(read|read_file|view_file|list_dir|glob|grep|rg|ws_search|ws_glob)/i;
const SEARCH_TOOL_PATTERN = /^(search_web|web_search|web_fetch|fetch_url)/i;

export function classifyToolCategory(toolName: string): TimelineToolEntry["category"] {
  if (COMMAND_TOOL_PATTERN.test(toolName)) {
    return "command";
  }
  if (EDIT_TOOL_PATTERN.test(toolName)) {
    return "file_edit";
  }
  if (READ_TOOL_PATTERN.test(toolName)) {
    return "file_read";
  }
  if (SEARCH_TOOL_PATTERN.test(toolName)) {
    return "web_search";
  }
  if (toolName.includes(".") || toolName.startsWith("mcp_")) {
    return "mcp";
  }
  return "other";
}

export function extractDomainFromUrl(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./, "");
  } catch {
    return rawUrl;
  }
}

export function extractWebSources(
  rawSources: unknown,
  fallbackText: string,
): WebSearchSource[] {
  const results: WebSearchSource[] = [];
  const seen = new Set<string>();
  const pushSource = (title: string, url: string) => {
    const cleanUrl = url.trim();
    if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl) || seen.has(cleanUrl)) {
      return;
    }
    seen.add(cleanUrl);
    results.push({
      title: title.trim() || extractDomainFromUrl(cleanUrl),
      url: cleanUrl,
      domain: extractDomainFromUrl(cleanUrl),
    });
  };

  if (Array.isArray(rawSources)) {
    for (const item of rawSources) {
      if (item && typeof item === "object") {
        const record = item as Record<string, unknown>;
        if (typeof record["url"] === "string") {
          pushSource(typeof record["title"] === "string" ? record["title"] : "", record["url"]);
        }
      }
      if (results.length >= 16) {
        return results;
      }
    }
  }

  if (results.length === 0 && fallbackText) {
    const linkPattern = /\[([^\]]{1,120})\]\((https?:\/\/[^\s)]+)\)/g;
    let match: RegExpExecArray | null = linkPattern.exec(fallbackText);
    while (match !== null && results.length < 16) {
      pushSource(match[1] ?? "", match[2] ?? "");
      match = linkPattern.exec(fallbackText);
    }
  }
  return results;
}

export function summarizeActivityCluster(entries: TimelineToolEntry[]): string {
  let commandCount = 0;
  let editCount = 0;
  let readCount = 0;
  let searchCount = 0;
  let otherCount = 0;

  for (const entry of entries) {
    if (entry.category === "command") {
      commandCount += 1;
    } else if (entry.category === "file_edit") {
      editCount += 1;
    } else if (entry.category === "file_read") {
      readCount += 1;
    } else if (entry.category === "web_search") {
      searchCount += 1;
    } else {
      otherCount += 1;
    }
  }

  const parts: string[] = [];
  if (editCount > 0) {
    parts.push(editCount === 1 ? "Edited a file" : `Edited ${editCount} files`);
  }
  if (readCount > 0) {
    parts.push(readCount === 1 ? "Read a file" : `Read ${readCount} files`);
  }
  if (commandCount > 0) {
    parts.push(commandCount === 1 ? "Ran a command" : `Ran ${commandCount} commands`);
  }
  if (searchCount > 0) {
    parts.push("Searched the web");
  }
  if (otherCount > 0) {
    parts.push(otherCount === 1 ? "Ran 1 tool" : `Ran ${otherCount} tools`);
  }

  if (parts.length === 0) {
    return "Worked";
  }
  return parts
    .map((part, index) => (index === 0 ? part : part.charAt(0).toLowerCase() + part.slice(1)))
    .join(", ");
}

export function formatWorkedDuration(durationMs: number | null | undefined): string | null {
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs <= 0) {
    return null;
  }
  const totalSeconds = Math.max(1, Math.round(durationMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes === 0) {
    return `Worked for ${seconds}s`;
  }
  return seconds === 0 ? `Worked for ${minutes}m` : `Worked for ${minutes}m ${seconds}s`;
}

export function isQuotaLimitError(message: string | null | undefined): boolean {
  if (!message) {
    return false;
  }
  return /quota|rate[_\s-]?limit|usage\s+limit|out of usage|too many requests|\b429\b|billing|insufficient[_\s-]?credit/i.test(
    message,
  );
}

export function buildTurnSteps(
  toolCalls: TimelineToolEntry[],
  diffs: SessionNode[],
  stepNodes: SessionNode[],
): TurnStep[] {
  const steps: TurnStep[] = [];
  let pendingCluster: TimelineToolEntry[] = [];

  const flushCluster = () => {
    if (pendingCluster.length === 0) {
      return;
    }
    const entries = pendingCluster;
    pendingCluster = [];
    steps.push({
      id: `cluster-${entries[0]!.callId}`,
      kind: "activity_cluster",
      summary: summarizeActivityCluster(entries),
      entries,
    });
  };

  if (stepNodes.length === 0) {
    const usedDiffIds = new Set<string>();
    for (const tool of toolCalls) {
      if (tool.category === "file_edit" && !tool.diff && diffs.length > 0) {
        const match = diffs.find((diffNode) => !usedDiffIds.has(diffNode.id));
        if (match) {
          usedDiffIds.add(match.id);
          tool.diff = {
            filePath: String(match.payload["filePath"] ?? "file"),
            patch: String(match.payload["patch"] ?? ""),
            additions: Number(match.payload["additions"] ?? 0),
            deletions: Number(match.payload["deletions"] ?? 0),
          };
        }
      }
      pendingCluster.push(tool);
    }
    flushCluster();
    return steps;
  }

  const toolByCallId = new Map<string, TimelineToolEntry>();
  for (const tool of toolCalls) {
    toolByCallId.set(tool.callId, tool);
  }
  const seenCallIds = new Set<string>();
  const usedDiffIds = new Set<string>();

  for (const node of stepNodes) {
    if (node.kind === "tool_call") {
      const callId = String(node.payload["callId"] ?? node.id);
      const entry = toolByCallId.get(callId);
      if (entry && !seenCallIds.has(callId)) {
        seenCallIds.add(callId);
        pendingCluster.push(entry);
      }
      continue;
    }
    if (node.kind === "file_diff") {
      const filePath = String(node.payload["filePath"] ?? "file");
      const diffInfo = {
        filePath,
        patch: String(node.payload["patch"] ?? ""),
        additions: Number(node.payload["additions"] ?? 0),
        deletions: Number(node.payload["deletions"] ?? 0),
      };
      const existingEdit = [...pendingCluster]
        .reverse()
        .find((entry) => entry.category === "file_edit" && !entry.diff);
      if (existingEdit && !usedDiffIds.has(node.id)) {
        usedDiffIds.add(node.id);
        existingEdit.diff = diffInfo;
        if (!existingEdit.target) {
          existingEdit.target = filePath;
        }
      } else if (!usedDiffIds.has(node.id)) {
        usedDiffIds.add(node.id);
        pendingCluster.push({
          callId: node.id,
          toolName: "file_change",
          category: "file_edit",
          target: filePath,
          status: "ok",
          summary: `${diffInfo.additions > 0 ? `+${diffInfo.additions}` : "+0"} -${diffInfo.deletions}`,
          output: "",
          outputTruncated: false,
          sources: [],
          diff: diffInfo,
        });
      }
      continue;
    }
    if (node.kind === "system_note") {
      const subtype = String(node.payload["subtype"] ?? "");
      if (subtype === "assistant_step") {
        const text = String(node.payload["text"] ?? "").trim();
        if (text.length > 0) {
          flushCluster();
          steps.push({ id: node.id, kind: "narrative", text });
        }
      } else if (subtype === "context_compacted") {
        flushCluster();
        steps.push({
          id: node.id,
          kind: "compaction",
          summary: String(node.payload["summary"] ?? "Context automatically compacted"),
        });
      } else if (subtype === "subagent_run") {
        flushCluster();
        steps.push({
          id: node.id,
          kind: "subagent",
          run: {
            subagentId: String(node.payload["subagentId"] ?? node.id),
            role: String(node.payload["role"] ?? "Subagent"),
            model: typeof node.payload["model"] === "string" ? node.payload["model"] : null,
            effort: typeof node.payload["effort"] === "string" ? node.payload["effort"] : null,
            status: node.payload["status"] === "failed" ? "failed" : "completed",
            text: String(node.payload["text"] ?? ""),
            durationMs:
              typeof node.payload["durationMs"] === "number" ? node.payload["durationMs"] : null,
            createdAt: node.createdAt,
          },
        });
      }
    }
  }

  for (const tool of toolCalls) {
    if (!seenCallIds.has(tool.callId)) {
      pendingCluster.push(tool);
    }
  }
  flushCluster();
  return steps;
}
