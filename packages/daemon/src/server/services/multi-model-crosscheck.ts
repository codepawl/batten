import {
  collectLiveDiff,
  invalidateLiveDiffCache,
  runCrossVendorCritic,
  runVerifyGate,
  type TurnReceiptCollector,
} from "@batten/core";
import type {
  CrossCheckModelResolution,
  ReasoningEffort,
  RuntimeInstance,
} from "@batten/protocol";
import type { DaemonContext } from "../types";
import {
  runTurnSmartEscalation,
  type TurnMultiModelPlan,
} from "./multi-model-service";

export async function runTurnCrossCheckPass(
  ctx: DaemonContext,
  params: {
    threadId: string;
    branchId: string;
    workingDirectory: string;
    goal: string;
    builderInstance: RuntimeInstance;
    builderModel?: string;
    checkerTarget: CrossCheckModelResolution;
    verifyOutput?: string;
    receiptCollector: TurnReceiptCollector;
    lastAssistantNodeId: string | null;
    lastAssistantPayload: Record<string, unknown> | null;
  },
): Promise<{ ran: boolean; autoFixed: boolean }> {
  const { services, ops } = ctx;
  const {
    threadId,
    branchId,
    workingDirectory,
    goal,
    builderInstance,
    builderModel,
    checkerTarget,
    verifyOutput,
    receiptCollector,
    lastAssistantNodeId,
    lastAssistantPayload,
  } = params;

  invalidateLiveDiffCache(workingDirectory);
  const liveDiff = collectLiveDiff(workingDirectory);
  const diffText = liveDiff.files.map((entry) => entry.patch).join("\n").trim();
  if (!diffText) {
    return { ran: false, autoFixed: false };
  }

  const review = await runCrossVendorCritic({
    workingDirectory,
    goal,
    profileId: checkerTarget.profile.id,
    model: checkerTarget.model || checkerTarget.profile.defaultModel,
    effort: "low",
    diffOverride: diffText.slice(0, 24_000),
    verifyOutput,
    traceBus: services.traceBus,
    threadId,
    branchId,
    adapter: {
      runReview: async (prompt, options) => {
        const checkerInstance = await services.driverRegistry.createInstance(
          checkerTarget.profile,
          { workingDirectory },
        );
        let text = "";
        try {
          await checkerInstance.startTurn(
            {
              threadId: `crosscheck-${threadId}`,
              branchId: "review",
              prompt,
              model: options.model || undefined,
              reasoningEffort: options.effort,
              mode: "plan",
              readOnly: true,
              focus: true,
              timeoutMs: options.timeoutMs,
              workingDirectory,
            },
            (event) => {
              if (event.type === "text_delta") {
                text += event.delta;
              } else if (event.type === "approval_requested") {
                void checkerInstance.resolveApproval({
                  approvalId: event.request.approvalId,
                  action: "deny_and_continue",
                  decidedBy: "guard",
                  decidedAt: new Date().toISOString(),
                });
              }
            },
          );
          return text;
        } finally {
          await checkerInstance.dispose().catch(() => {});
        }
      },
    },
  });

  ops.broadcast({
    type: "critic_completed",
    threadId,
    branchId,
    review,
  });

  const highFindings = review.findings.filter((entry) => entry.severity === "high");
  let autoFixed = false;
  if (review.verdict === "bug" && highFindings.length > 0) {
    const findingsText = highFindings
      .map((entry) => `- ${entry.file ?? "file"}${entry.line ? `:${entry.line}` : ""}: ${entry.summary}`)
      .join("\n");
    let fixStatus: "completed" | "failed" | "cancelled" = "completed";
    await builderInstance.startTurn(
      {
        threadId,
        branchId,
        prompt: `[Cross-Check high-severity findings]\n${findingsText}\n\nFix only these verified defects cleanly and concisely.`,
        model: builderModel,
        mode: "auto",
        workingDirectory,
      },
      (event) => {
        if (event.type === "turn_completed") {
          fixStatus = event.status;
        }
        ops.broadcast(event);
      },
    );
    autoFixed = fixStatus === "completed";
  }

  if (review.verdict !== "skipped") {
    receiptCollector.recordCrossCheck({
      checkerModel: review.model,
      checkerProfileId: checkerTarget.profile.id,
      verdict: review.verdict,
      summary: review.summary,
      findingsCount: review.findings.length,
      highFindingsCount: highFindings.length,
      autoFixed,
      findings: review.findings.slice(0, 8),
    });
    if (lastAssistantNodeId && lastAssistantPayload) {
      const updatedReceipt = receiptCollector.finalize();
      services.store.updateNodePayload?.(lastAssistantNodeId, {
        ...lastAssistantPayload,
        receipt: updatedReceipt,
      });
      ops.broadcast({
        type: "turn_receipt",
        threadId,
        branchId,
        nodeId: lastAssistantNodeId,
        receipt: updatedReceipt,
      });
    }
  }
  return { ran: true, autoFixed };
}

export async function runTurnMultiModelPostStep(
  ctx: DaemonContext,
  params: {
    threadId: string;
    branchId: string;
    workingDirectory: string;
    profileId: string;
    model?: string;
    prompt: string;
    reasoningEffort?: ReasoningEffort;
    instance: RuntimeInstance;
    mutatedFilesInTurn: boolean;
    finalStatus: "completed" | "failed" | "cancelled";
    finalErrorMessage?: string;
    firstErrorSummary: string;
    multiModelPlan: TurnMultiModelPlan;
    receiptCollector: TurnReceiptCollector;
    lastAssistantNodeId: string | null;
    lastAssistantPayload: Record<string, unknown> | null;
  },
): Promise<{
  verifyHandledInTurn: boolean;
  lastAssistantNodeId: string | null;
  lastAssistantPayload: Record<string, unknown> | null;
  finalStatus: "completed" | "failed" | "cancelled";
  escalatedText?: string;
}> {
  const { services, ops } = ctx;
  const {
    threadId,
    branchId,
    workingDirectory,
    profileId,
    model,
    prompt,
    reasoningEffort,
    instance,
    mutatedFilesInTurn,
    firstErrorSummary,
    multiModelPlan,
    receiptCollector,
  } = params;
  let { lastAssistantNodeId, lastAssistantPayload, finalStatus } = params;
  let verifyHandledInTurn = false;
  let verifyOutputText = "";
  let verifyFailed = false;

  const needsInlineVerify =
    mutatedFilesInTurn &&
    finalStatus === "completed" &&
    (multiModelPlan.smartMode || multiModelPlan.crossCheck);
  if (needsInlineVerify) {
    const verifyReport = await runVerifyGate({
      workingDirectory,
      traceBus: services.traceBus,
      threadId,
      branchId,
      autoDetect: true,
    }).catch(() => null);
    if (verifyReport && verifyReport.results.length > 0) {
      verifyHandledInTurn = true;
      const passedCount = verifyReport.results.filter((entry) => entry.passed).length;
      verifyFailed = !verifyReport.passed;
      verifyOutputText = verifyReport.results
        .map((entry) => `${entry.name}: ${entry.passed ? "PASS" : "FAIL"}\n${entry.outputTail}`)
        .join("\n---\n");
      receiptCollector.recordVerifyGate(
        verifyReport.passed,
        passedCount,
        verifyReport.results.length,
      );
      if (lastAssistantNodeId && lastAssistantPayload) {
        const updatedReceipt = receiptCollector.finalize();
        lastAssistantPayload = { ...lastAssistantPayload, receipt: updatedReceipt };
        services.store.updateNodePayload?.(lastAssistantNodeId, lastAssistantPayload);
        ops.broadcast({
          type: "turn_receipt",
          threadId,
          branchId,
          nodeId: lastAssistantNodeId,
          receipt: updatedReceipt,
        });
      }
      ops.broadcast({ type: "verify_completed", threadId, branchId, report: verifyReport });
    }
  }

  let escalatedText: string | undefined;
  if (
    multiModelPlan.smartMode &&
    multiModelPlan.backupTarget &&
    (finalStatus === "failed" || verifyFailed)
  ) {
    const esc = await runTurnSmartEscalation(ctx, {
      threadId,
      branchId,
      workingDirectory,
      fromProfileId: profileId,
      fromModel: model?.trim() || instance.profile.defaultModel,
      backupTarget: multiModelPlan.backupTarget,
      reason: verifyFailed ? "verify_failed" : "turn_failed",
      originalPrompt: prompt,
      failureDetail: verifyOutputText || params.finalErrorMessage || firstErrorSummary,
      reasoningEffort,
      receiptCollector,
      lastAssistantNodeId,
      lastAssistantPayload,
    });
    if (esc.escalated) {
      lastAssistantNodeId = esc.newAssistantNodeId;
      lastAssistantPayload = esc.newAssistantPayload;
      finalStatus = esc.finalStatus;
      if (esc.assistantText) {
        escalatedText = esc.assistantText;
      }
    }
  }

  if (
    multiModelPlan.crossCheck &&
    multiModelPlan.checkerTarget &&
    mutatedFilesInTurn &&
    finalStatus === "completed"
  ) {
    await runTurnCrossCheckPass(ctx, {
      threadId,
      branchId,
      workingDirectory,
      goal: prompt,
      builderInstance: instance,
      builderModel: model,
      checkerTarget: multiModelPlan.checkerTarget,
      verifyOutput: verifyOutputText,
      receiptCollector,
      lastAssistantNodeId,
      lastAssistantPayload,
    });
  }

  return {
    verifyHandledInTurn,
    lastAssistantNodeId,
    lastAssistantPayload,
    finalStatus,
    escalatedText,
  };
}
