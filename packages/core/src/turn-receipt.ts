import type { TurnDecisionItem } from "./turn-decisions";

export type { TurnDecisionItem } from "./turn-decisions";

export interface TurnReceiptFileEdit {
  path: string;
  additions: number;
  deletions: number;
}

export interface TurnReceiptCommand {
  command: string;
  exitCode: number | null;
  durationMs: number;
  passed: boolean;
}

export type TurnReceiptVerifyStatus = "passed" | "failed" | "unverified";

export interface TurnReceiptMemoryItem {
  id: string;
  title: string;
  kind: "episode" | "rule" | "anti_pattern";
  status: "candidate" | "active" | "archived";
  helpfulCount: number;
  harmfulCount: number;
}

export interface TurnReceiptEscalation {
  fromModel: string;
  toModel: string;
  reason: string;
}

export interface TurnReceiptCrossCheckFinding {
  file?: string | null;
  line?: number | null;
  severity: "high" | "medium" | "low";
  summary: string;
}

export interface TurnReceiptCrossCheck {
  checkerModel: string;
  checkerProfileId: string;
  verdict: "clean" | "bug" | "error";
  summary: string;
  findingsCount: number;
  highFindingsCount: number;
  autoFixed: boolean;
  findings?: TurnReceiptCrossCheckFinding[];
}

export interface TurnReceipt {
  filesRead: string[];
  filesEdited: TurnReceiptFileEdit[];
  commandsRun: TurnReceiptCommand[];
  verifyStatus: TurnReceiptVerifyStatus;
  verifySummary: string | null;
  unverifiedEditsWarning: boolean;
  totalActions: number;
  recordedAt: string;
  recalledMemory?: TurnReceiptMemoryItem[];
  frozenMemoryActive?: boolean;
  learnedCount?: number;
  decisions?: TurnDecisionItem[];
  escalation?: TurnReceiptEscalation;
  crossCheck?: TurnReceiptCrossCheck;
}

const READ_TOOLS = new Set([
  "read",
  "read_file",
  "view_file",
  "open_file",
  "cat",
  "file_read",
]);

const EDIT_TOOLS = new Set([
  "edit",
  "write",
  "edit_file",
  "write_file",
  "patch",
  "apply_patch",
  "multi_edit",
  "str_replace",
  "str_replace_editor",
]);

const SHELL_TOOLS = new Set([
  "bash",
  "shell",
  "exec",
  "run_command",
  "terminal",
  "execute_command",
]);

const VERIFY_COMMAND_PATTERN =
  /\b(?:test|pytest|vitest|jest|cargo\s+(?:test|check|clippy)|go\s+(?:test|vet)|bun\s+test|npm\s+(?:run\s+)?test|typecheck|tsc\b|eslint|ruff\s+check|lint|build|verify)\b/i;

function normalizeToolName(name: string): string {
  return name.trim().toLowerCase();
}

function extractPathArgument(args: Record<string, unknown>): string | null {
  for (const key of ["path", "Path", "filePath", "FilePath", "file_path", "file", "targetFile", "target_file"]) {
    const value = args[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }
  return null;
}

function extractCommandArgument(args: Record<string, unknown>): string | null {
  for (const key of ["command", "Command", "CommandLine", "command_line", "cmd", "script"]) {
    const value = args[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim().slice(0, 240);
    }
  }
  return null;
}

interface PendingToolCall {
  toolName: string;
  normalized: string;
  args: Record<string, unknown>;
  startedAtMs: number;
  seq: number;
}

export class TurnReceiptCollector {
  private readonly filesReadSet = new Set<string>();
  private readonly filesEditedMap = new Map<string, TurnReceiptFileEdit>();
  private readonly commandsRun: TurnReceiptCommand[] = [];
  private readonly pendingCalls = new Map<string, PendingToolCall>();
  private eventSeq = 0;
  private lastEditSeq = 0;
  private lastVerifyPassSeq = 0;
  private lastVerifyFailSeq = 0;
  private verifyGateStatus: TurnReceiptVerifyStatus | null = null;
  private verifyGateSummary: string | null = null;
  private recalledMemory: TurnReceiptMemoryItem[] = [];
  private frozenMemoryActive = false;
  private learnedCount = 0;
  private decisions: TurnDecisionItem[] = [];
  private escalation: TurnReceiptEscalation | null = null;
  private crossCheck: TurnReceiptCrossCheck | null = null;

  recordDecisions(items: TurnDecisionItem[]): void {
    this.decisions = items.map((item) => ({ ...item }));
  }

  recordEscalation(info: TurnReceiptEscalation): void {
    this.escalation = { ...info };
  }

  recordCrossCheck(info: TurnReceiptCrossCheck): void {
    this.crossCheck = {
      ...info,
      ...(info.findings ? { findings: info.findings.map((entry) => ({ ...entry })) } : {}),
    };
  }

  recordMemoryContext(input: {
    recalled: TurnReceiptMemoryItem[];
    frozenMemoryActive?: boolean;
  }): void {
    this.recalledMemory = input.recalled.map((item) => ({ ...item }));
    if (typeof input.frozenMemoryActive === "boolean") {
      this.frozenMemoryActive = input.frozenMemoryActive;
    }
  }

  recordLessonCaptured(count = 1): void {
    if (count > 0) {
      this.learnedCount += Math.floor(count);
    }
  }

  recordToolStarted(
    callId: string,
    toolName: string,
    args: Record<string, unknown>,
    nowMs = Date.now(),
  ): void {
    this.eventSeq += 1;
    const normalized = normalizeToolName(toolName);
    this.pendingCalls.set(callId, {
      toolName,
      normalized,
      args,
      startedAtMs: nowMs,
      seq: this.eventSeq,
    });
  }

  recordToolFinished(
    callId: string,
    status: "ok" | "error" | "cancelled",
    exitCode: number | null | undefined,
    nowMs = Date.now(),
  ): void {
    this.eventSeq += 1;
    const pending = this.pendingCalls.get(callId);
    if (!pending) {
      return;
    }
    this.pendingCalls.delete(callId);
    const durationMs = Math.max(0, Math.round(nowMs - pending.startedAtMs));

    if (READ_TOOLS.has(pending.normalized)) {
      const targetPath = extractPathArgument(pending.args);
      if (targetPath && status === "ok") {
        this.filesReadSet.add(targetPath);
      }
      return;
    }

    if (EDIT_TOOLS.has(pending.normalized)) {
      if (status === "ok") {
        this.lastEditSeq = this.eventSeq;
        const targetPath = extractPathArgument(pending.args);
        if (targetPath && !this.filesEditedMap.has(targetPath)) {
          this.filesEditedMap.set(targetPath, {
            path: targetPath,
            additions: 0,
            deletions: 0,
          });
        }
      }
      return;
    }

    if (SHELL_TOOLS.has(pending.normalized)) {
      const command = extractCommandArgument(pending.args);
      if (!command) {
        return;
      }
      const resolvedExitCode = typeof exitCode === "number" ? exitCode : status === "ok" ? 0 : null;
      const passed = status === "ok" && (resolvedExitCode === null || resolvedExitCode === 0);
      this.commandsRun.push({
        command,
        exitCode: resolvedExitCode,
        durationMs,
        passed,
      });
      if (VERIFY_COMMAND_PATTERN.test(command)) {
        if (passed) {
          this.lastVerifyPassSeq = this.eventSeq;
        } else {
          this.lastVerifyFailSeq = this.eventSeq;
        }
      }
    }
  }

  recordFileDiff(filePath: string, additions: number, deletions: number): void {
    this.eventSeq += 1;
    this.lastEditSeq = this.eventSeq;
    const trimmed = filePath.trim();
    if (!trimmed) {
      return;
    }
    const existing = this.filesEditedMap.get(trimmed);
    if (existing) {
      existing.additions = Math.max(existing.additions, additions);
      existing.deletions = Math.max(existing.deletions, deletions);
    } else {
      this.filesEditedMap.set(trimmed, {
        path: trimmed,
        additions: Math.max(0, additions),
        deletions: Math.max(0, deletions),
      });
    }
  }

  recordVerifyGate(passed: boolean, passedCount: number, totalCount: number): void {
    this.eventSeq += 1;
    if (totalCount <= 0) {
      return;
    }
    this.verifyGateStatus = passed ? "passed" : "failed";
    this.verifyGateSummary = `${passedCount}/${totalCount} checks passed`;
    if (passed) {
      this.lastVerifyPassSeq = this.eventSeq;
    } else {
      this.lastVerifyFailSeq = this.eventSeq;
    }
  }

  finalize(recordedAt = new Date().toISOString()): TurnReceipt {
    const filesRead = Array.from(this.filesReadSet);
    const filesEdited = Array.from(this.filesEditedMap.values());
    const hasEdits = filesEdited.length > 0;

    let verifyStatus: TurnReceiptVerifyStatus = "unverified";
    if (this.verifyGateStatus === "passed" && this.lastVerifyPassSeq >= this.lastEditSeq) {
      verifyStatus = "passed";
    } else if (this.verifyGateStatus === "failed" && this.lastVerifyFailSeq >= this.lastEditSeq) {
      verifyStatus = "failed";
    } else if (this.lastVerifyPassSeq > 0 && this.lastVerifyPassSeq >= this.lastEditSeq && this.lastVerifyPassSeq >= this.lastVerifyFailSeq) {
      verifyStatus = "passed";
    } else if (this.lastVerifyFailSeq > 0 && this.lastVerifyFailSeq >= this.lastEditSeq) {
      verifyStatus = "failed";
    }

    const unverifiedEditsWarning = hasEdits && verifyStatus !== "passed";
    const totalActions = filesRead.length + filesEdited.length + this.commandsRun.length;

    return {
      filesRead,
      filesEdited,
      commandsRun: [...this.commandsRun],
      verifyStatus,
      verifySummary: this.verifyGateSummary,
      unverifiedEditsWarning,
      totalActions,
      recordedAt,
      ...(this.recalledMemory.length > 0 ? { recalledMemory: this.recalledMemory.map((item) => ({ ...item })) } : {}),
      ...(this.frozenMemoryActive ? { frozenMemoryActive: true } : {}),
      ...(this.learnedCount > 0 ? { learnedCount: this.learnedCount } : {}),
      ...(this.decisions.length > 0 ? { decisions: this.decisions.map((item) => ({ ...item })) } : {}),
      ...(this.escalation ? { escalation: { ...this.escalation } } : {}),
      ...(this.crossCheck
        ? {
            crossCheck: {
              ...this.crossCheck,
              ...(this.crossCheck.findings
                ? { findings: this.crossCheck.findings.map((entry) => ({ ...entry })) }
                : {}),
            },
          }
        : {}),
    };
  }
}

export function hasTurnReceiptContent(receipt: TurnReceipt): boolean {
  return Boolean(
    receipt.totalActions > 0 ||
      (receipt.recalledMemory && receipt.recalledMemory.length > 0) ||
      (receipt.learnedCount && receipt.learnedCount > 0) ||
      (receipt.decisions && receipt.decisions.length > 0) ||
      receipt.escalation ||
      receipt.crossCheck,
  );
}

export function formatTurnReceiptSummary(receipt: TurnReceipt): string {
  const parts: string[] = [];
  if (receipt.filesRead.length > 0) {
    parts.push(`${receipt.filesRead.length} read`);
  }
  if (receipt.filesEdited.length > 0) {
    parts.push(`${receipt.filesEdited.length} edited`);
  }
  if (receipt.commandsRun.length > 0) {
    const lastCommand = receipt.commandsRun[receipt.commandsRun.length - 1];
    const exitLabel =
      lastCommand && lastCommand.exitCode !== null ? ` (exit ${lastCommand.exitCode})` : "";
    parts.push(
      `${receipt.commandsRun.length} ${receipt.commandsRun.length === 1 ? "cmd" : "cmds"}${exitLabel}`,
    );
  }
  if (receipt.verifyStatus === "passed") {
    parts.push(receipt.verifySummary ?? "Verified");
  } else if (receipt.verifyStatus === "failed") {
    parts.push(receipt.verifySummary ?? "Checks failed");
  } else if (receipt.unverifiedEditsWarning) {
    parts.push("Unverified");
  }
  return parts.join(", ");
}
