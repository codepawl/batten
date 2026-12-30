import { buildContextBridgePacket, formatBridgePrompt } from "@batten/core";
import type {
  CrossSessionOperationInput,
  CrossSessionOperationResult,
  DaemonContext,
} from "../types";

export async function runCrossSessionOperation(
  ctx: DaemonContext,
  input: CrossSessionOperationInput,
): Promise<CrossSessionOperationResult> {
  const { state, services, ops } = ctx;
  const targetThread = services.store.getThread(input.targetThreadId);
  if (!targetThread) {
    return { ok: false, content: `Target session '${input.targetThreadId}' not found.` };
  }

  if (input.action === "status") {
    const live = ops.getThreadLiveStatus(targetThread.id);
    const pending = Array.from(state.pendingApprovals.values())
      .filter((entry) => entry.request.threadId === targetThread.id)
      .map(
        (entry) =>
          `${entry.request.approvalId}: ${entry.request.toolName} (${entry.request.reason})`,
      );
    const tasks = services.store.listThreadTasks(targetThread.id);
    const lines = [
      `Session: ${targetThread.title} (${targetThread.id})`,
      `state: ${live.state}`,
      `workingDirectory: ${targetThread.workingDirectory}`,
      `branchId: ${targetThread.activeBranchId}`,
      `runningTasks: ${live.runningTaskCount}`,
      `pendingApprovals: ${live.pendingApprovalCount}`,
      `trackedTasks: ${tasks.length}`,
      `activeGoal: ${live.activeGoalStatus ?? "none"}`,
      `updatedAt: ${targetThread.updatedAt}`,
    ];
    if (pending.length > 0) {
      lines.push("approvalDetails:", ...pending.map((item) => `- ${item}`));
    }
    return {
      ok: true,
      targetTitle: targetThread.title,
      content: lines.join("\n"),
      data: { live, pendingApprovalCount: pending.length, taskCount: tasks.length },
    };
  }

  if (input.action === "cancel") {
    const cancelledCount = await ops.cancelThreadTurnsInternal(targetThread.id, "user_stopped");
    return {
      ok: true,
      targetTitle: targetThread.title,
      content:
        cancelledCount > 0
          ? `Cancelled active turn in session '${targetThread.title}' (${targetThread.id}).`
          : `Session '${targetThread.title}' had no active turn running.`,
      data: { cancelledCount },
    };
  }

  if (input.action === "fork") {
    const targetNodes = services.store.getBranchNodes(
      targetThread.id,
      targetThread.activeBranchId,
    );
    const lastNode = targetNodes[targetNodes.length - 1];
    if (!lastNode) {
      return {
        ok: false,
        targetTitle: targetThread.title,
        content: `Session '${targetThread.title}' has no turns to fork yet.`,
      };
    }
    const branch = services.store.forkBranch({
      threadId: targetThread.id,
      fromNodeId: lastNode.id,
      label: input.label?.trim() || `Fork from ${input.sourceThreadId ?? "session"}`,
    });
    ops.broadcast({
      type: "thread_updated",
      thread: services.store.getThread(targetThread.id) ?? targetThread,
    });
    return {
      ok: true,
      targetTitle: targetThread.title,
      content: `Forked session '${targetThread.title}' into branch '${branch.label}' (${branch.id}).`,
      data: { branch },
    };
  }

  if (input.action === "sync_context") {
    const targetNodes = services.store.getBranchNodes(
      targetThread.id,
      targetThread.activeBranchId,
    );
    const lastNode = targetNodes[targetNodes.length - 1];
    if (!lastNode) {
      return {
        ok: true,
        targetTitle: targetThread.title,
        content: `Session '${targetThread.title}' has no messages yet.`,
      };
    }
    const sourceThread = input.sourceThreadId
      ? services.store.getThread(input.sourceThreadId)
      : null;
    const packet = buildContextBridgePacket({
      store: services.store,
      threadId: targetThread.id,
      sourceBranchId: targetThread.activeBranchId,
      sourceNodeId: lastNode.id,
      sourceProfileId: lastNode.profileId ?? targetThread.lastProfileId ?? "unknown",
      targetProfileId: sourceThread?.lastProfileId ?? targetThread.lastProfileId ?? "unknown",
      workingDirectory: targetThread.workingDirectory,
      includeGitDiff: false,
    });
    return {
      ok: true,
      targetTitle: targetThread.title,
      content: formatBridgePrompt(packet),
      data: { packet },
    };
  }

  if (!input.sourceThreadId) {
    return {
      ok: false,
      targetTitle: targetThread.title,
      content: "Missing sourceThreadId for copy_tasks.",
    };
  }
  const sourceThread = services.store.getThread(input.sourceThreadId);
  if (!sourceThread) {
    return {
      ok: false,
      targetTitle: targetThread.title,
      content: `Source session '${input.sourceThreadId}' not found.`,
    };
  }
  const fromThread = input.direction === "push" ? sourceThread : targetThread;
  const toThread = input.direction === "push" ? targetThread : sourceThread;
  const fromTasks = services.store.listThreadTasks(fromThread.id);
  const existingTitles = new Set(
    services.store.listThreadTasks(toThread.id).map((task) => task.title.trim().toLowerCase()),
  );
  let copiedCount = 0;
  for (const task of fromTasks) {
    const key = task.title.trim().toLowerCase();
    if (existingTitles.has(key)) {
      continue;
    }
    services.store.createThreadTask({
      threadId: toThread.id,
      title: task.title,
      verifyCommand: task.verifyCommand,
    });
    existingTitles.add(key);
    copiedCount += 1;
  }
  const updatedTasks = services.store.listThreadTasks(toThread.id);
  ops.broadcast({ type: "tasks_updated", threadId: toThread.id, tasks: updatedTasks });
  return {
    ok: true,
    targetTitle: targetThread.title,
    content: `Copied ${copiedCount} task(s) from '${fromThread.title}' to '${toThread.title}'.`,
    data: { copiedCount, totalTasks: updatedTasks.length },
  };
}
