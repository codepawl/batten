import type { Database } from "bun:sqlite";
import type { NodeKind, SessionNode } from "@batten/protocol";
import { escapeFtsQuery } from "./codec";
import type {
  SearchHit,
  StoredRecentPromptRow,
  StoredSearchRow,
  ThreadRecord,
} from "./types";

export interface ThreadExportReader {
  getThread(threadId: string): ThreadRecord | null;
  getBranchNodes(threadId: string, branchId?: string): SessionNode[];
}

export function searchText(
  database: Database,
  query: string,
  limit = 20,
  options?: { threadId?: string; workingDirectory?: string },
): SearchHit[] {
  const ftsQuery = escapeFtsQuery(query);
  if (!ftsQuery) {
    return [];
  }
  const clampedLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
  const conditions: string[] = [
    "nodes_fts MATCH ?",
    "nodes.undone_by_checkpoint_id IS NULL",
  ];
  const params: Array<string | number> = [ftsQuery];
  let joinThreads = "";
  if (options?.workingDirectory && options.workingDirectory.trim().length > 0) {
    joinThreads = "INNER JOIN threads ON threads.id = nodes.thread_id";
    conditions.push("threads.working_directory = ?");
    params.push(options.workingDirectory.trim());
  }
  if (options?.threadId && options.threadId.trim().length > 0) {
    conditions.push("nodes.thread_id = ?");
    params.push(options.threadId.trim());
  }
  params.push(clampedLimit);

  const rows = database
    .query(
      `SELECT nodes_fts.node_id,
              nodes_fts.thread_id,
              nodes_fts.branch_id,
              nodes.kind,
              nodes.created_at,
              snippet(nodes_fts, 3, '[', ']', '...', 12) AS snippet
       FROM nodes_fts
       INNER JOIN nodes ON nodes.id = nodes_fts.node_id
       ${joinThreads}
       WHERE ${conditions.join(" AND ")}
       ORDER BY bm25(nodes_fts), nodes.created_at DESC
       LIMIT ?`,
    )
    .all(...params) as StoredSearchRow[];

  return rows.map((row) => ({
    nodeId: row.node_id,
    threadId: row.thread_id,
    branchId: row.branch_id,
    kind: row.kind as NodeKind,
    createdAt: row.created_at,
    snippet: row.snippet,
  }));
}

export function listRecentUserPrompts(
  database: Database,
  options?: {
    threadId?: string;
    workingDirectory?: string;
    prefix?: string;
    limit?: number;
  },
): string[] {
  const limit = Math.max(1, Math.min(50, Math.trunc(options?.limit ?? 8)));
  const prefix = options?.prefix ?? "";
  const prefixLower = prefix.toLowerCase();
  const threadId = options?.threadId?.trim() || "";
  const workingDirectory = options?.workingDirectory?.trim() || "";
  const scanLimit = prefixLower.length > 0 ? 500 : Math.max(60, limit * 8);

  const rows = database
    .query(
      `SELECT nodes.search_text AS text,
              nodes.thread_id AS thread_id,
              threads.working_directory AS working_directory,
              nodes.created_at AS created_at
       FROM nodes
       INNER JOIN threads ON threads.id = nodes.thread_id
       WHERE nodes.kind = 'user_message'
         AND nodes.undone_by_checkpoint_id IS NULL
         AND length(nodes.search_text) > 0
       ORDER BY
         CASE
           WHEN ? <> '' AND nodes.thread_id = ? THEN 0
           WHEN ? <> '' AND threads.working_directory = ? THEN 1
           ELSE 2
         END ASC,
         nodes.created_at DESC
       LIMIT ?`,
    )
    .all(threadId, threadId, workingDirectory, workingDirectory, scanLimit) as StoredRecentPromptRow[];

  const results: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const cleaned = row.text.trim();
    if (cleaned.length === 0 || cleaned.length > 240 || cleaned.includes("\n")) {
      continue;
    }
    if (
      cleaned.startsWith("/") ||
      cleaned.startsWith("[System note]") ||
      cleaned.startsWith("[Batten Context Bridge]")
    ) {
      continue;
    }
    const lowered = cleaned.toLowerCase();
    if (prefixLower.length > 0) {
      if (!lowered.startsWith(prefixLower) || cleaned.length <= prefix.length) {
        continue;
      }
    }
    if (seen.has(lowered)) {
      continue;
    }
    seen.add(lowered);
    results.push(cleaned);
    if (results.length >= limit) {
      break;
    }
  }
  return results;
}

export function exportJsonl(
  reader: ThreadExportReader,
  threadId: string,
  branchId?: string,
): string {
  const nodes = reader.getBranchNodes(threadId, branchId);
  return nodes.map((node) => JSON.stringify(node)).join("\n");
}

function appendNodeMarkdown(lines: string[], node: SessionNode): void {
  const actor = node.profileId ? ` (${node.profileId}${node.model ? ` / ${node.model}` : ""})` : "";
  lines.push(`## ${node.kind}${actor}`);
  lines.push("");

  if (node.kind === "assistant_message") {
    const reasoningText = node.payload["reasoning"];
    if (typeof reasoningText === "string" && reasoningText.trim().length > 0) {
      lines.push("<details><summary>Thinking</summary>");
      lines.push("");
      lines.push(reasoningText.trim());
      lines.push("");
      lines.push("</details>");
      lines.push("");
    }
    const textValue = node.payload["text"];
    if (typeof textValue === "string") {
      lines.push(textValue);
    }
    const usage = node.payload["usage"] as
      | { inputTokens?: number; outputTokens?: number; cachedTokens?: number }
      | undefined;
    if (usage && typeof usage.inputTokens === "number") {
      const cached =
        typeof usage.cachedTokens === "number" && usage.cachedTokens > 0
          ? ` (${usage.cachedTokens} cached)`
          : "";
      lines.push("");
      lines.push(`_Tokens: ${usage.inputTokens}in/${usage.outputTokens ?? 0}out${cached}_`);
    }
  } else if (node.kind === "tool_call") {
    const toolName = String(node.payload["toolName"] ?? "tool");
    const args = node.payload["arguments"];
    lines.push(`Tool: \`${toolName}\``);
    if (args && typeof args === "object") {
      lines.push("");
      lines.push("```json");
      lines.push(JSON.stringify(args, null, 2));
      lines.push("```");
    }
  } else if (node.kind === "tool_result") {
    const status = String(node.payload["status"] ?? "ok");
    const summary = typeof node.payload["summary"] === "string" ? node.payload["summary"] : "";
    const exitCode =
      typeof node.payload["exitCode"] === "number" ? ` (exit ${node.payload["exitCode"]})` : "";
    lines.push(`Status: \`${status}\`${exitCode}${summary ? ` ${summary}` : ""}`);
  } else if (node.kind === "file_diff") {
    const filePath = String(node.payload["filePath"] ?? "unknown");
    const patch = typeof node.payload["patch"] === "string" ? node.payload["patch"] : "";
    lines.push(`File: \`${filePath}\``);
    if (patch.length > 0) {
      lines.push("");
      lines.push("```diff");
      lines.push(patch);
      lines.push("```");
    }
  } else if (node.kind === "approval") {
    const action = String(node.payload["action"] ?? "unknown");
    const decidedBy = String(node.payload["decidedBy"] ?? "unknown");
    const note = typeof node.payload["note"] === "string" ? ` ${node.payload["note"]}` : "";
    lines.push(`Decision: \`${action}\` by \`${decidedBy}\`${note}`);
  } else if (node.kind === "handoff_checkpoint") {
    const sourceProfile = String(node.payload["sourceProfileId"] ?? "unknown");
    const targetProfile = String(node.payload["targetProfileId"] ?? "unknown");
    const goal = typeof node.payload["goal"] === "string" ? node.payload["goal"] : "";
    const changedFiles = Array.isArray(node.payload["changedFiles"])
      ? (node.payload["changedFiles"] as string[])
      : [];
    const commandOutcomes = Array.isArray(node.payload["commandOutcomes"])
      ? (node.payload["commandOutcomes"] as Array<{ command?: string; status?: string; summary?: string }>)
      : [];
    const gitDiff = typeof node.payload["gitDiff"] === "string" ? node.payload["gitDiff"] : "";
    lines.push(`Handoff: \`${sourceProfile}\` -> \`${targetProfile}\``);
    if (goal) {
      lines.push(`Goal: ${goal}`);
    }
    if (changedFiles.length > 0) {
      lines.push(`Changed files: ${changedFiles.map((file) => `\`${file}\``).join(", ")}`);
    }
    if (commandOutcomes.length > 0) {
      lines.push("Commands:");
      for (const outcome of commandOutcomes) {
        lines.push(`- [${outcome.status ?? "pass"}] \`${outcome.command ?? "tool"}\``);
      }
    }
    if (gitDiff.trim().length > 0) {
      lines.push("");
      lines.push("```diff");
      lines.push(gitDiff.trimEnd());
      lines.push("```");
    }
  } else {
    const textValue = node.payload["text"];
    if (typeof textValue === "string") {
      lines.push(textValue);
    } else {
      lines.push("```json");
      lines.push(JSON.stringify(node.payload, null, 2));
      lines.push("```");
    }
  }
  lines.push("");
}

export function exportMarkdown(
  reader: ThreadExportReader,
  threadId: string,
  branchId?: string,
): string {
  const thread = reader.getThread(threadId);
  if (!thread) {
    throw new Error(`Thread not found: ${threadId}`);
  }
  const targetBranchId = branchId ?? thread.activeBranchId;
  const nodes = reader.getBranchNodes(threadId, targetBranchId);
  const lines: string[] = [
    `# ${thread.title}`,
    "",
    `- Thread: \`${thread.id}\``,
    `- Branch: \`${targetBranchId}\``,
    `- Workspace: \`${thread.workingDirectory}\` (${thread.workspaceMode})`,
    "",
  ];
  for (const node of nodes) {
    appendNodeMarkdown(lines, node);
  }
  return lines.join("\n");
}
