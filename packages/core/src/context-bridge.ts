import {
  ContextBridgePacketSchema,
  type CommandOutcome,
  type ContextBridgePacket,
  type SessionNode,
} from "@batten/protocol";
import type { BranchRecord, SqliteSessionStore } from "./sqlite-session-store";
import { detectGitRepoRoot } from "./workspace-manager";

export interface GitDiffSnapshot {
  isGitRepo: boolean;
  gitDiff: string;
  changedFiles: string[];
  truncated: boolean;
}

export interface BuildBridgeInput {
  store: SqliteSessionStore;
  threadId: string;
  sourceBranchId: string;
  sourceNodeId: string;
  sourceProfileId: string;
  targetProfileId: string;
  workingDirectory: string;
  goal?: string;
  extraCommandOutcomes?: CommandOutcome[];
  openNotes?: string[];
  includeGitDiff?: boolean;
  maxDiffBytes?: number;
}

export interface ForkWithBridgeInput {
  store: SqliteSessionStore;
  threadId: string;
  fromNodeId: string;
  label: string;
  sourceBranchId: string;
  sourceProfileId: string;
  targetProfileId: string;
  workingDirectory: string;
  goal?: string;
  extraCommandOutcomes?: CommandOutcome[];
  openNotes?: string[];
  includeGitDiff?: boolean;
  switchToNewBranch?: boolean;
}

export interface ForkWithBridgeResult {
  branch: BranchRecord;
  checkpointNode: SessionNode;
  bridgePacket: ContextBridgePacket;
}

const decoder = new TextDecoder();
const encoder = new TextEncoder();
const DEFAULT_MAX_DIFF_BYTES = 65_536;

export function captureGitDiffSnapshot(
  workingDirectory: string,
  maxBytes = DEFAULT_MAX_DIFF_BYTES,
): GitDiffSnapshot {
  const repoRoot = detectGitRepoRoot(workingDirectory);
  if (!repoRoot) {
    return {
      isGitRepo: false,
      gitDiff: "",
      changedFiles: [],
      truncated: false,
    };
  }

  const statusResult = Bun.spawnSync(["git", "-C", repoRoot, "status", "--porcelain"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const changedFiles = decoder
    .decode(statusResult.stdout)
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.length >= 4)
    .map((line) => line.slice(3).trim())
    .filter((entry) => entry.length > 0);

  let diffResult = Bun.spawnSync(["git", "-C", repoRoot, "diff", "--diff-algorithm=histogram", "HEAD"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (diffResult.exitCode !== 0) {
    diffResult = Bun.spawnSync(["git", "-C", repoRoot, "diff", "--diff-algorithm=histogram"], {
      stdout: "pipe",
      stderr: "pipe",
    });
  }

  const rawDiff = decoder.decode(diffResult.stdout);
  const encoded = encoder.encode(rawDiff);
  if (encoded.byteLength > maxBytes) {
    const sliced = decoder.decode(encoded.slice(0, maxBytes));
    return {
      isGitRepo: true,
      gitDiff: `${sliced}\n... [truncated]`,
      changedFiles,
      truncated: true,
    };
  }

  return {
    isGitRepo: true,
    gitDiff: rawDiff,
    changedFiles,
    truncated: false,
  };
}

function collectNodesUpTo(nodes: SessionNode[], targetNodeId: string): SessionNode[] {
  const targetIndex = nodes.findIndex((node) => node.id === targetNodeId);
  if (targetIndex < 0) {
    return nodes;
  }
  return nodes.slice(0, targetIndex + 1);
}

function extractCommandOutcomes(nodes: SessionNode[]): CommandOutcome[] {
  const outcomes: CommandOutcome[] = [];
  for (const node of nodes) {
    if (node.kind !== "tool_result") {
      continue;
    }
    const statusRaw = String(node.payload["status"] ?? "");
    const status: "pass" | "fail" = statusRaw === "ok" ? "pass" : "fail";
    const commandLabel = String(
      node.payload["command"] ?? node.payload["toolName"] ?? node.payload["callId"] ?? "tool",
    );
    const summaryText = typeof node.payload["summary"] === "string" ? node.payload["summary"] : "";
    outcomes.push({
      command: commandLabel.slice(0, 180),
      status,
      summary: summaryText.slice(0, 240),
    });
  }
  if (outcomes.length <= 8) {
    return outcomes;
  }
  return outcomes.slice(outcomes.length - 8);
}

function extractRecentTurns(
  nodes: SessionNode[],
  maxEntries = 8,
  maxTotalChars = 3_200,
): Array<{ role: "user" | "assistant"; text: string }> {
  const entries: Array<{ role: "user" | "assistant"; text: string }> = [];
  for (const node of nodes) {
    if (node.kind === "user_message") {
      if (Boolean(node.payload["hidden"])) {
        continue;
      }
      const text = typeof node.payload["text"] === "string" ? node.payload["text"].trim() : "";
      if (text.length > 0) {
        entries.push({ role: "user", text: text.slice(0, 500) });
      }
      continue;
    }
    if (node.kind === "assistant_message") {
      if (node.payload["status"] === "error") {
        continue;
      }
      const text = typeof node.payload["text"] === "string" ? node.payload["text"].trim() : "";
      if (text.length > 0) {
        entries.push({ role: "assistant", text: text.slice(0, 500) });
      }
    }
  }
  const bounded = entries.slice(-maxEntries);
  let totalChars = bounded.reduce((sum, entry) => sum + entry.text.length, 0);
  while (bounded.length > 1 && totalChars > maxTotalChars) {
    const removed = bounded.shift();
    totalChars -= removed?.text.length ?? 0;
  }
  return bounded;
}

export function buildContextBridgePacket(input: BuildBridgeInput): ContextBridgePacket {
  const thread = input.store.getThread(input.threadId);
  if (!thread) {
    throw new Error(`Thread '${input.threadId}' not found`);
  }

  const branchNodes = input.store.getBranchNodes(input.threadId, input.sourceBranchId);
  const scopedNodes = collectNodesUpTo(branchNodes, input.sourceNodeId);

  const firstUserNode = scopedNodes.find((node) => node.kind === "user_message");
  const derivedGoal =
    input.goal?.trim() ||
    (typeof firstUserNode?.payload["text"] === "string"
      ? firstUserNode.payload["text"].trim()
      : "") ||
    thread.title;

  const lastAssistantNode = [...scopedNodes]
    .reverse()
    .find((node) => node.kind === "assistant_message");
  const openNotes: string[] = [];
  if (typeof lastAssistantNode?.payload["text"] === "string") {
    const trimmed = lastAssistantNode.payload["text"].trim();
    if (trimmed.length > 0) {
      openNotes.push(trimmed.slice(0, 500));
    }
  }
  if (input.openNotes) {
    for (const note of input.openNotes) {
      if (note.trim().length > 0) {
        openNotes.push(note.trim());
      }
    }
  }

  const commandOutcomes = [
    ...extractCommandOutcomes(scopedNodes),
    ...(input.extraCommandOutcomes ?? []),
  ];

  const diffSnapshot =
    input.includeGitDiff === false
      ? { isGitRepo: false, gitDiff: "", changedFiles: [], truncated: false }
      : captureGitDiffSnapshot(input.workingDirectory, input.maxDiffBytes);

  return ContextBridgePacketSchema.parse({
    sourceThreadId: input.threadId,
    sourceBranchId: input.sourceBranchId,
    sourceNodeId: input.sourceNodeId,
    sourceProfileId: input.sourceProfileId,
    targetProfileId: input.targetProfileId,
    goal: derivedGoal,
    gitDiff: diffSnapshot.gitDiff,
    changedFiles: diffSnapshot.changedFiles,
    commandOutcomes,
    openNotes,
    recentTurns: extractRecentTurns(scopedNodes),
    createdAt: new Date().toISOString(),
  });
}

export function formatBridgePrompt(
  packet: ContextBridgePacket,
  options?: { compactWithHistory?: boolean },
): string {
  const lines: string[] = [
    "[Batten Context Bridge]",
    `Handoff: ${packet.sourceProfileId} -> ${packet.targetProfileId}`,
  ];

  if (options?.compactWithHistory) {
    if (packet.changedFiles.length > 0) {
      lines.push(`Changed files: ${packet.changedFiles.join(", ")}`);
    }
    if (packet.gitDiff.trim().length > 0) {
      lines.push("Current live git diff:", "```diff", packet.gitDiff.trimEnd(), "```");
    }
    lines.push("[/Batten Context Bridge]");
    return lines.join("\n");
  }

  lines.push(`Goal: ${packet.goal}`);

  if (packet.recentTurns.length > 0) {
    lines.push("Recent conversation:");
    for (const turn of packet.recentTurns) {
      const label = turn.role === "user" ? "User" : "Assistant";
      lines.push(`- ${label}: ${turn.text}`);
    }
  }

  if (packet.changedFiles.length > 0) {
    lines.push(`Changed files: ${packet.changedFiles.join(", ")}`);
  }

  if (packet.commandOutcomes.length > 0) {
    lines.push("Recent command outcomes:");
    for (const item of packet.commandOutcomes) {
      const summarySuffix = item.summary ? ` (${item.summary})` : "";
      lines.push(`- [${item.status}] ${item.command}${summarySuffix}`);
    }
  }

  if (packet.openNotes.length > 0) {
    lines.push("Context notes:");
    for (const note of packet.openNotes) {
      lines.push(`- ${note}`);
    }
  }

  if (packet.gitDiff.trim().length > 0) {
    lines.push("Current live git diff:", "```diff", packet.gitDiff.trimEnd(), "```");
  }

  lines.push("[/Batten Context Bridge]");
  return lines.join("\n");
}

export function forkThreadWithBridge(input: ForkWithBridgeInput): ForkWithBridgeResult {
  const branch = input.store.forkBranch({
    threadId: input.threadId,
    fromNodeId: input.fromNodeId,
    label: input.label,
  });

  const bridgePacket = buildContextBridgePacket({
    store: input.store,
    threadId: input.threadId,
    sourceBranchId: input.sourceBranchId,
    sourceNodeId: input.fromNodeId,
    sourceProfileId: input.sourceProfileId,
    targetProfileId: input.targetProfileId,
    workingDirectory: input.workingDirectory,
    goal: input.goal,
    extraCommandOutcomes: input.extraCommandOutcomes,
    openNotes: input.openNotes,
    includeGitDiff: input.includeGitDiff,
  });

  const checkpointNode = input.store.appendNode({
    threadId: input.threadId,
    branchId: branch.id,
    parentId: input.fromNodeId,
    kind: "handoff_checkpoint",
    profileId: input.targetProfileId,
    searchText: bridgePacket.goal,
    payload: bridgePacket as unknown as Record<string, unknown>,
  });

  if (input.switchToNewBranch) {
    input.store.switchBranch(input.threadId, branch.id);
  }

  return {
    branch,
    checkpointNode,
    bridgePacket,
  };
}
