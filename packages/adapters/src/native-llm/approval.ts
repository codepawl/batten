import { randomUUID } from "node:crypto";
import { buildAllowTaskKey, buildAlwaysAllowKeys } from "@batten/core";
import type {
  ApprovalDecision,
  ApprovalRequest,
  StartTurnInput,
  ThreadEvent,
} from "@batten/protocol";
import type { PendingApprovalWaiter } from "./types";

export function resolvePendingApprovalsAsCancelled(
  pendingApprovals: Map<string, PendingApprovalWaiter>,
  note: string,
): void {
  const decidedAt = new Date().toISOString();
  for (const [approvalId, waiter] of pendingApprovals) {
    waiter.resolve({
      approvalId,
      action: "deny_stop",
      decidedBy: "guard",
      decidedAt,
      note,
    });
  }
  pendingApprovals.clear();
}

export async function requestUserApproval(
  pendingApprovals: Map<string, PendingApprovalWaiter>,
  input: StartTurnInput,
  toolName: string,
  command: string | undefined,
  targetPaths: string[],
  reason: string,
  rule: string | null,
  onEvent: (event: ThreadEvent) => void,
  signal?: AbortSignal,
): Promise<ApprovalDecision> {
  const approvalId = `apr-${randomUUID()}`;
  const request: ApprovalRequest = {
    approvalId,
    threadId: input.threadId,
    branchId: input.branchId,
    toolName,
    command,
    targetPaths,
    risk: "one_way",
    reason,
    requestedAt: new Date().toISOString(),
  };
  const approvalInput = {
    threadId: input.threadId,
    branchId: input.branchId,
    toolName,
    command,
    targetPaths,
    workingDirectory: input.workingDirectory,
  };
  const taskKey = buildAllowTaskKey(approvalInput, rule);
  const alwaysAllowKeys = buildAlwaysAllowKeys(approvalInput, rule);

  if (signal?.aborted) {
    return {
      approvalId,
      action: "deny_stop",
      decidedBy: "guard",
      decidedAt: new Date().toISOString(),
      note: "Turn cancelled",
    };
  }

  let handleAbort: (() => void) | null = null;
  const decisionPromise = new Promise<ApprovalDecision>((resolveDecision) => {
    pendingApprovals.set(approvalId, {
      resolve: resolveDecision,
      taskKey,
      alwaysAllowKeys,
      threadId: input.threadId,
      branchId: input.branchId,
    });
    if (signal) {
      handleAbort = () => {
        const waiter = pendingApprovals.get(approvalId);
        if (!waiter) {
          return;
        }
        pendingApprovals.delete(approvalId);
        waiter.resolve({
          approvalId,
          action: "deny_stop",
          decidedBy: "guard",
          decidedAt: new Date().toISOString(),
          note: "Turn cancelled",
        });
      };
      signal.addEventListener("abort", handleAbort, { once: true });
    }
  });

  onEvent({
    type: "approval_requested",
    threadId: input.threadId,
    branchId: input.branchId,
    request,
    timestamp: new Date().toISOString(),
  });

  let decision: ApprovalDecision;
  try {
    decision = await decisionPromise;
  } finally {
    if (signal && handleAbort) {
      signal.removeEventListener("abort", handleAbort);
    }
  }
  onEvent({
    type: "approval_resolved",
    threadId: input.threadId,
    branchId: input.branchId,
    decision,
    timestamp: new Date().toISOString(),
  });
  return decision;
}
