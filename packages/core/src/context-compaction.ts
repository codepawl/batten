import type { SessionNode } from "@batten/protocol";
import { estimateTokenCount } from "./batten-context";

export interface CompactionPlan {
  olderNodes: SessionNode[];
  recentNodes: SessionNode[];
  tokensBefore: number;
  keptTokens: number;
  shouldCompact: boolean;
}

export interface CompactionCheckpointPayload {
  summary: string;
  goal: string;
  decisions: string[];
  editedFiles: string[];
  verificationState: string;
  openIssues: string[];
  tokensBefore: number;
  tokensAfter: number;
  compactedNodeCount: number;
  modelUsed: string | null;
  createdAt: string;
}

export const DEFAULT_KEEP_RECENT_TOKENS = 15_000;
export const DEFAULT_COMPACT_THRESHOLD_RATIO = 0.75;

function nodeTextForEstimate(node: SessionNode): string {
  const payload = node.payload;
  const parts: string[] = [];
  for (const key of ["text", "summary", "output", "command", "patch", "goal", "reason"]) {
    const value = payload[key];
    if (typeof value === "string" && value.length > 0) {
      parts.push(value);
    }
  }
  return parts.join("\n");
}

export function estimateNodesTokens(nodes: readonly SessionNode[]): number {
  let total = 0;
  for (const node of nodes) {
    total += estimateTokenCount(nodeTextForEstimate(node)) + 8;
  }
  return total;
}

export function shouldTriggerBackgroundCompaction(
  usedTokens: number,
  contextWindow: number,
  thresholdRatio = DEFAULT_COMPACT_THRESHOLD_RATIO,
): boolean {
  if (contextWindow <= 0 || usedTokens <= 0) {
    return false;
  }
  const boundedRatio = Math.max(0.4, Math.min(0.95, thresholdRatio));
  return usedTokens / contextWindow >= boundedRatio;
}

export function planContextCompaction(
  nodes: readonly SessionNode[],
  options?: { keepRecentTokens?: number; minOlderNodes?: number },
): CompactionPlan {
  const keepRecentTokens = Math.max(1_000, options?.keepRecentTokens ?? DEFAULT_KEEP_RECENT_TOKENS);
  const minOlderNodes = Math.max(2, options?.minOlderNodes ?? 4);
  const tokensBefore = estimateNodesTokens(nodes);

  // Start after the latest existing compaction checkpoint if one exists.
  let startIndex = 0;
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    if (nodes[index]?.kind === "compaction_checkpoint") {
      startIndex = index + 1;
      break;
    }
  }

  const candidateNodes = nodes.slice(startIndex);
  let keptTokens = 0;
  let splitIndex = candidateNodes.length;
  for (let index = candidateNodes.length - 1; index >= 0; index -= 1) {
    const nodeTokens = estimateTokenCount(nodeTextForEstimate(candidateNodes[index]!)) + 8;
    if (keptTokens > 0 && keptTokens + nodeTokens > keepRecentTokens) {
      break;
    }
    keptTokens += nodeTokens;
    splitIndex = index;
  }

  const olderNodes = candidateNodes.slice(0, splitIndex);
  const recentNodes = candidateNodes.slice(splitIndex);

  return {
    olderNodes,
    recentNodes,
    tokensBefore,
    keptTokens,
    shouldCompact: olderNodes.length >= minOlderNodes,
  };
}

export function buildCompactionSummaryPrompt(olderNodes: readonly SessionNode[]): string {
  const transcriptLines: string[] = [];
  for (const node of olderNodes) {
    if (node.kind === "user_message") {
      const text = String(node.payload["text"] ?? "").trim().slice(0, 600);
      if (text) {
        transcriptLines.push(`USER: ${text}`);
      }
    } else if (node.kind === "assistant_message") {
      const text = String(node.payload["text"] ?? "").trim().slice(0, 800);
      if (text) {
        transcriptLines.push(`ASSISTANT: ${text}`);
      }
    } else if (node.kind === "file_diff") {
      const filePath = String(node.payload["filePath"] ?? "");
      if (filePath) {
        transcriptLines.push(`DIFF: ${filePath} (+${node.payload["additions"] ?? 0}/-${node.payload["deletions"] ?? 0})`);
      }
    } else if (node.kind === "system_note" && node.payload["subtype"] === "verify_report") {
      const report = node.payload["report"] as { passed?: boolean; results?: unknown[] } | undefined;
      transcriptLines.push(`VERIFY: ${report?.passed ? "PASS" : "FAIL"} (${report?.results?.length ?? 0} checks)`);
    }
  }
  return [
    "Summarize the conversation history below into a compact checkpoint for resuming work accurately.",
    "Include exact sections: Goal, Key Decisions, Edited Files, Verification State, Open Issues.",
    "Keep it factual and concise (under 250 words). Do not invent facts.",
    "",
    transcriptLines.join("\n").slice(0, 24_000),
  ].join("\n");
}

export function buildDeterministicCompactionCheckpoint(
  olderNodes: readonly SessionNode[],
  options?: { tokensBefore?: number; modelUsed?: string | null },
): CompactionCheckpointPayload {
  let goal = "Continue the active task.";
  const decisions: string[] = [];
  const editedFilesSet = new Set<string>();
  let verificationState = "Unverified";
  const openIssues: string[] = [];

  for (const node of olderNodes) {
    if (node.kind === "user_message") {
      const text = String(node.payload["text"] ?? "").replace(/\s+/g, " ").trim();
      if (text && goal === "Continue the active task.") {
        goal = text.slice(0, 220);
      }
    } else if (node.kind === "assistant_message") {
      const text = String(node.payload["text"] ?? "").replace(/\s+/g, " ").trim();
      if (text && decisions.length < 5) {
        decisions.push(text.slice(0, 180));
      }
      if (node.payload["status"] === "error" && typeof node.payload["errorMessage"] === "string") {
        openIssues.push(node.payload["errorMessage"].slice(0, 180));
      }
    } else if (node.kind === "file_diff") {
      const filePath = String(node.payload["filePath"] ?? "").trim();
      if (filePath) {
        editedFilesSet.add(filePath);
      }
    } else if (node.kind === "system_note" && node.payload["subtype"] === "verify_report") {
      const report = node.payload["report"] as { passed?: boolean; results?: Array<{ passed?: boolean }> } | undefined;
      if (report && Array.isArray(report.results) && report.results.length > 0) {
        const passed = report.results.filter((entry) => entry.passed).length;
        verificationState = `${passed}/${report.results.length} checks passed`;
      }
    }
  }

  const editedFiles = Array.from(editedFilesSet).slice(0, 25);
  const summaryLines = [
    `Goal: ${goal}`,
    `Key Decisions:\n${decisions.length > 0 ? decisions.map((line) => `- ${line}`).join("\n") : "- None recorded"}`,
    `Edited Files: ${editedFiles.length > 0 ? editedFiles.join(", ") : "None"}`,
    `Verification State: ${verificationState}`,
    `Open Issues: ${openIssues.length > 0 ? openIssues.join(" | ") : "None recorded"}`,
  ];
  const summary = summaryLines.join("\n\n");
  const tokensBefore = options?.tokensBefore ?? estimateNodesTokens(olderNodes);
  const tokensAfter = estimateTokenCount(summary);

  return {
    summary,
    goal,
    decisions,
    editedFiles,
    verificationState,
    openIssues,
    tokensBefore,
    tokensAfter,
    compactedNodeCount: olderNodes.length,
    modelUsed: options?.modelUsed ?? null,
    createdAt: new Date().toISOString(),
  };
}
