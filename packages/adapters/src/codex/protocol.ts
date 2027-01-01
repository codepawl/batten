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
  completedEmitted: boolean;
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
    if (
      line.startsWith("+") &&
      !/^\+\+\+(?:\s|$)/.test(line)
    ) {
      additions += 1;
    } else if (
      line.startsWith("-") &&
      !/^---(?:\s|$)/.test(line)
    ) {
      deletions += 1;
    }
  }
  return { additions, deletions };
}

export interface CodexApprovalContext {
  toolName: string;
  mcpToolName: string;
  command: string;
  cwd: string | null;
  targetPaths: string[];
}

function pushUniquePath(targetPaths: string[], value: unknown): void {
  if (typeof value === "string" && value.trim().length > 0 && !targetPaths.includes(value)) {
    targetPaths.push(value);
  }
}

export function extractCodexApprovalContext(
  method: string,
  params: Record<string, unknown>,
): CodexApprovalContext {
  const targetPaths: string[] = [];

  if (method === "item/commandExecution/requestApproval") {
    let command = typeof params["command"] === "string" ? params["command"].trim() : "";
    if (!command && Array.isArray(params["parsedCmd"])) {
      command = params["parsedCmd"]
        .map((part) => (typeof part === "string" ? part : ""))
        .filter((part) => part.length > 0)
        .join(" ");
    }
    const cwd = typeof params["cwd"] === "string" && params["cwd"].trim().length > 0
      ? params["cwd"]
      : null;
    if (Array.isArray(params["commandActions"])) {
      for (const rawAction of params["commandActions"]) {
        const action = asRecord(rawAction);
        pushUniquePath(targetPaths, action["path"]);
      }
    }
    const additionalPerms = asRecord(params["additionalPermissions"]);
    const fsPerms = asRecord(additionalPerms["fileSystem"]);
    for (const key of ["read", "write", "entries"] as const) {
      if (!Array.isArray(fsPerms[key])) {
        continue;
      }
      for (const entry of fsPerms[key]) {
        if (typeof entry === "string") {
          pushUniquePath(targetPaths, entry);
        } else {
          pushUniquePath(targetPaths, asRecord(entry)["path"]);
        }
      }
    }
    return { toolName: "bash", mcpToolName: "", command, cwd, targetPaths };
  }

  if (method === "item/fileChange/requestApproval") {
    pushUniquePath(targetPaths, params["grantRoot"]);
    const fileChanges = asRecord(params["fileChanges"]);
    for (const key of Object.keys(fileChanges)) {
      pushUniquePath(targetPaths, key);
    }
    if (Array.isArray(params["changes"])) {
      for (const rawChange of params["changes"]) {
        pushUniquePath(targetPaths, asRecord(rawChange)["path"]);
      }
    }
    return { toolName: "file_change", mcpToolName: "", command: "", cwd: null, targetPaths };
  }

  const serverName = typeof params["serverName"] === "string" ? params["serverName"].trim() : "";
  const meta = asRecord(params["_meta"]);
  let mcpToolName =
    typeof meta["toolName"] === "string" && meta["toolName"].trim().length > 0
      ? meta["toolName"].trim()
      : typeof meta["tool"] === "string" && meta["tool"].trim().length > 0
        ? meta["tool"].trim()
        : typeof meta["codex_mcp_tool"] === "string" && meta["codex_mcp_tool"].trim().length > 0
          ? meta["codex_mcp_tool"].trim()
          : "";
  if (!mcpToolName && typeof params["message"] === "string") {
    const match = /\btool\s+["'`]([A-Za-z0-9_.-]+)["'`]/i.exec(params["message"]);
    if (match?.[1]) {
      mcpToolName = match[1];
    }
  }
  const toolName =
    serverName && mcpToolName
      ? `${serverName}.${mcpToolName}`
      : serverName
        ? `${serverName}.mcp_call`
        : "mcp_call";
  return { toolName, mcpToolName, command: "", cwd: null, targetPaths };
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
