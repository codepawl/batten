import { randomUUID } from "node:crypto";
import {
  buildAllowTaskKey,
  buildAlwaysAllowKeys,
  type AutoApprovalEngine,
} from "@batten/core";
import type {
  ApprovalDecision,
  ApprovalRequest,
  ExecutionMode,
  ThreadEvent,
} from "@batten/protocol";

export interface PendingApprovalWaiter {
  request: ApprovalRequest;
  resolve: (decision: ApprovalDecision) => void;
}

export interface EvaluateAndAwaitApprovalInput {
  approvalEngine: AutoApprovalEngine;
  pendingApprovals: Map<string, PendingApprovalWaiter>;
  threadId: string;
  branchId: string;
  turnId: string;
  callId: string;
  toolName: string;
  toolKind?: string;
  mcpToolName?: string;
  command: string;
  targetPaths: string[];
  workingDirectory: string;
  mode: ExecutionMode;
  readOnly?: boolean;
  additionalDirectories: string[];
  onEvent: (event: ThreadEvent) => void;
  emitBlockedEvent?: boolean;
}

export type ApprovalResolutionOutcome =
  | { status: "allow" }
  | { status: "deny_and_continue"; reason: string }
  | { status: "resolved"; decision: ApprovalDecision; reason: string };

export function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

export async function evaluateAndAwaitApproval(
  input: EvaluateAndAwaitApprovalInput,
): Promise<ApprovalResolutionOutcome> {
  const evaluation = await input.approvalEngine.evaluate({
    threadId: input.threadId,
    branchId: input.branchId,
    toolName: input.toolName,
    toolKind: input.toolKind,
    mcpToolName: input.mcpToolName,
    command: input.command,
    targetPaths: input.targetPaths,
    workingDirectory: input.workingDirectory,
    mode: input.mode,
    readOnly: input.readOnly,
    additionalDirectories: input.additionalDirectories,
  });

  if (evaluation.outcome === "allow") {
    return { status: "allow" };
  }

  if (evaluation.outcome === "deny_and_continue") {
    if (input.emitBlockedEvent !== false) {
      input.onEvent({
        type: "tool_finished",
        threadId: input.threadId,
        branchId: input.branchId,
        turnId: input.turnId,
        callId: input.callId,
        status: "blocked",
        summary: evaluation.reason,
        timestamp: new Date().toISOString(),
      });
    }
    return { status: "deny_and_continue", reason: evaluation.reason };
  }

  const approvalRequest: ApprovalRequest = {
    approvalId: `approval-${randomUUID()}`,
    threadId: input.threadId,
    branchId: input.branchId,
    toolName: input.toolName,
    command: input.command.length > 0 ? input.command : undefined,
    targetPaths: input.targetPaths,
    risk: evaluation.risk,
    reason: evaluation.reason,
    requestedAt: new Date().toISOString(),
  };

  const decisionPromise = new Promise<ApprovalDecision>((resolve) => {
    input.pendingApprovals.set(approvalRequest.approvalId, {
      request: approvalRequest,
      resolve,
    });
  });

  input.onEvent({
    type: "approval_requested",
    threadId: input.threadId,
    branchId: input.branchId,
    request: approvalRequest,
    timestamp: approvalRequest.requestedAt,
  });

  const decision = await decisionPromise;

  input.onEvent({
    type: "approval_resolved",
    threadId: input.threadId,
    branchId: input.branchId,
    decision,
    timestamp: decision.decidedAt,
  });

  if (decision.action === "always_allow" || decision.action === "allow_task") {
    const approvalInput = {
      threadId: input.threadId,
      branchId: input.branchId,
      toolName: input.toolName,
      command: input.command,
      targetPaths: input.targetPaths,
      workingDirectory: input.workingDirectory,
    };
    if (decision.action === "always_allow") {
      input.approvalEngine.allowAlwaysRules(
        buildAlwaysAllowKeys(approvalInput, evaluation.rule),
      );
    } else {
      input.approvalEngine.allowTaskRule(
        input.threadId,
        input.branchId,
        buildAllowTaskKey(approvalInput, evaluation.rule),
      );
    }
  }

  return { status: "resolved", decision, reason: evaluation.reason };
}

export function cancelPendingApprovals(
  pendingApprovals: Map<string, PendingApprovalWaiter>,
  note?: string,
): void {
  const decidedAt = new Date().toISOString();
  for (const [approvalId, waiter] of pendingApprovals) {
    waiter.resolve({
      approvalId,
      action: "deny_stop",
      decidedBy: "guard",
      decidedAt,
      ...(note !== undefined ? { note } : {}),
    });
  }
  pendingApprovals.clear();
}
