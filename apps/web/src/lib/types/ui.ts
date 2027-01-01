import type { ReasoningEffort } from "@batten/protocol";

export interface TerminalLine {
  id: number;
  execId: string;
  stream: "cmd" | "stdout" | "stderr" | "system";
  text: string;
}

export interface StreamingToolCall {
  callId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  status: "running" | "ok" | "error" | "blocked";
  summary: string;
  outputTail: string;
  exitCode?: number | null;
}

export interface WebSearchSource {
  title: string;
  url: string;
  domain: string;
}

export interface SubagentRunRecord {
  subagentId: string;
  role: string;
  model: string | null;
  effort: string | null;
  status: "started" | "completed" | "failed";
  text: string;
  durationMs: number | null;
  createdAt: string;
}

export interface StreamingTurnState {
  threadId: string;
  branchId: string;
  turnId: string;
  profileId: string;
  model: string;
  effort?: ReasoningEffort;
  promptText?: string;
  startedAtMs: number;
  text: string;
  reasoning: string;
  tools: StreamingToolCall[];
  subagents: SubagentRunRecord[];
  compactedCount: number;
}

export type ActiveView = "new-thread" | "thread" | "settings";

export type SettingsTab =
  | "providers"
  | "usage"
  | "mcp"
  | "permissions"
  | "environments"
  | "memory"
  | "project"
  | "general"
  | "appearance"
  | "notifications"
  | "shortcuts"
  | "storage";

export type InspectorTab =
  | "diff"
  | "audit"
  | "trace"
  | "subagents"
  | "tasks"
  | "widget"
  | "new-tab"
  | "file"
  | "artifact"
  | "background"
  | "terminal";

export interface ArtifactView {
  id: string;
  title: string;
  markdown: string;
}

export type ConnectionState = "connected" | "reconnecting" | "disconnected";

export interface ContextMenuState {
  kind: "thread" | "project" | "message" | "file" | "inspector-tab";
  x: number;
  y: number;
  anchorRect?: { top: number; bottom: number; left: number; right: number };
  threadId?: string;
  projectKey?: string;
  projectDirectory?: string;
  projectLabel?: string;
  isGeneral?: boolean;
  messageNodeId?: string;
  messageText?: string;
  turnUserNodeId?: string;
  filePath?: string;
  fileLine?: number | null;
  fileLineEnd?: number | null;
  fileLabel?: string;
  inspectorTabId?: string;
  inspectorTabKind?: InspectorTab;
  inspectorTabLabel?: string;
  inspectorTabPinned?: boolean;
  inspectorTabFilePath?: string;
  inspectorTabCanCloseOthers?: boolean;
  inspectorTabCanCloseRight?: boolean;
  inspectorTabCanMoveLeft?: boolean;
  inspectorTabCanMoveRight?: boolean;
  inspectorTabEmptyStrip?: boolean;
}

export interface ComposerAttachment {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  isImage: boolean;
  previewUrl: string | null;
  stagedPath: string | null;
  staging: boolean;
  error: string | null;
}

export interface QuotedReplyState {
  id?: string;
  nodeId: string;
  preview: string;
  rawText: string;
  sourceLabel?: string;
  filePath?: string;
  lineStart?: number;
  lineEnd?: number;
}

export interface TurnReceiptMemoryItem {
  id: string;
  title: string;
  kind: "episode" | "rule" | "anti_pattern";
  status: "candidate" | "active" | "archived";
  helpfulCount: number;
  harmfulCount: number;
}

export interface TurnDecisionItem {
  topic: string;
  chosen: string;
  alternative: string;
  file?: string;
}

export interface TurnReceiptCrossCheckView {
  checkerModel: string;
  checkerProfileId: string;
  verdict: "clean" | "bug" | "error";
  summary: string;
  findingsCount: number;
  highFindingsCount: number;
  autoFixed: boolean;
  findings?: Array<{
    file?: string | null;
    line?: number | null;
    severity: "high" | "medium" | "low";
    summary: string;
  }>;
}

export interface TurnReceiptView {
  filesRead: string[];
  filesEdited: Array<{ path: string; additions: number; deletions: number }>;
  commandsRun: Array<{ command: string; exitCode: number | null; durationMs: number; passed: boolean }>;
  verifyStatus: "passed" | "failed" | "unverified";
  verifySummary: string | null;
  unverifiedEditsWarning: boolean;
  totalActions: number;
  recordedAt: string;
  recalledMemory?: TurnReceiptMemoryItem[];
  frozenMemoryActive?: boolean;
  learnedCount?: number;
  decisions?: TurnDecisionItem[];
  escalation?: { fromModel: string; toModel: string; reason: string };
  crossCheck?: TurnReceiptCrossCheckView;
}

export interface GoalLedgerRound {
  round: number;
  escalated: boolean;
  editedFiles: string[];
  tamperedTests: string[];
  verifyPassed: boolean;
  passedCount: number;
  failedCount: number;
  failureSignature: string | null;
  rolledBack: boolean;
  skeptic: {
    verdict: "APPROVE" | "REJECT";
    brokenInvariant?: string;
    counterexample?: string;
    siblingGaps: string[];
    styleNotes: string[];
  } | null;
  workerSummary: string;
}

export interface GoalLedgerState {
  goal: string;
  status:
    | "running"
    | "paused"
    | "verified"
    | "failed"
    | "stagnated"
    | "test_tampering"
    | "contradiction_abort"
    | "budget_exceeded"
    | "timeout";
  maxRounds: number;
  maxDurationMinutes?: number | null;
  maxBudgetUsd?: number | null;
  spentUsd?: number;
  replayFork?: boolean;
  roundsRun: number;
  rollbackCount: number;
  tamperedTestFiles: string[];
  siblingGaps: string[];
  rounds: GoalLedgerRound[];
  reason: string;
  updatedAt: string;
}

export type ReviewCommentScope = "line" | "block" | "selection";

export interface DiffCommentItem {
  id: string;
  filePath: string;
  lineNumber: number;
  lineEnd?: number;
  scope?: ReviewCommentScope;
  blockLabel?: string;
  selectedText?: string;
  codeLine: string;
  comment: string;
  source?: "diff" | "file" | "artifact";
}

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ConfirmModalState {
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: "danger" | "default";
  checkboxLabel?: string;
  checkboxDefaultChecked?: boolean;
  onConfirm: (options?: { checkboxChecked: boolean }) => Promise<void> | void;
}

export function resolveProjectDisplayDirectory(workingDirectory: string): string {
  const trimmed = workingDirectory.trim();
  if (!trimmed) {
    return "";
  }
  const withoutTrailing = trimmed.replace(/[\\/]+$/, "");
  const match = /^(.+?)[\\/]\.worktrees[\\/]batten-[^\\/]+(?:[\\/].*)?$/i.exec(withoutTrailing);
  if (match && match[1]) {
    return match[1];
  }
  return trimmed;
}
