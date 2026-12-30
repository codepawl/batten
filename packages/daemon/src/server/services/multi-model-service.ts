import type { TurnReceiptCollector } from "@batten/core";
import {
  resolveBackupModel,
  resolveCrossCheckModel,
  type BackupModelResolution,
  type CrossCheckModelResolution,
  type ReasoningEffort,
} from "@batten/protocol";
import { buildInitialHistoryFromBranchNodes } from "../helpers/turn-prompt";
import type { DaemonContext } from "../types";
import type { StartTurnRequestBody } from "./turn-runner";

export interface TurnMultiModelPlan {
  smartMode: boolean;
  backupTarget: BackupModelResolution | null;
  crossCheck: boolean;
  checkerTarget: CrossCheckModelResolution | null;
}

export function resolveTurnMultiModelPlan(
  ctx: DaemonContext,
  input: {
    profileId: string;
    model?: string;
    body: StartTurnRequestBody;
  },
): TurnMultiModelPlan {
  const { state, ops } = ctx;
  const settings = state.currentSettings;
  const readyProfiles = ops
    .loadProviderSnapshot()
    .statuses.filter((status) => status.ready)
    .map((status) => status.profile);
  const currentProfile = readyProfiles.find((entry) => entry.id === input.profileId);
  const currentModel = input.model?.trim() || currentProfile?.defaultModel || "";

  const smartMode =
    input.body.smartMode !== undefined ? input.body.smartMode : settings.smartModeEnabled;
  const crossCheck =
    input.body.crossCheck !== undefined ? input.body.crossCheck : settings.crossCheckEnabled;

  const backupTarget = smartMode
    ? resolveBackupModel({
        primaryProfileId: input.profileId,
        primaryModel: currentModel,
        configuredProfileId:
          input.body.backupProfileId !== undefined
            ? input.body.backupProfileId
            : settings.escalationProfileId,
        configuredModel:
          input.body.backupModel !== undefined
            ? input.body.backupModel
            : settings.escalationModel,
        readyProfiles,
      })
    : null;

  const checkerTarget = crossCheck
    ? resolveCrossCheckModel({
        builderProfileId: input.profileId,
        builderModel: currentModel,
        configuredProfileId:
          input.body.checkerProfileId !== undefined
            ? input.body.checkerProfileId
            : settings.criticProfileId,
        configuredModel:
          input.body.checkerModel !== undefined
            ? input.body.checkerModel
            : settings.criticModel,
        readyProfiles,
      })
    : null;

  return { smartMode, backupTarget, crossCheck, checkerTarget };
}

export async function runAdvisorConsultation(
  ctx: DaemonContext,
  input: {
    threadId: string;
    branchId: string;
    workingDirectory: string;
    currentProfileId: string;
    currentModel: string;
    question: string;
    context?: string;
    files?: string[];
  },
  signal: AbortSignal,
): Promise<{ ok: boolean; advisorModel?: string; content: string }> {
  const { state, services, ops } = ctx;
  const readyProfiles = ops
    .loadProviderSnapshot()
    .statuses.filter((status) => status.ready)
    .map((status) => status.profile);
  const backup = resolveBackupModel({
    primaryProfileId: input.currentProfileId,
    primaryModel: input.currentModel,
    configuredProfileId: state.currentSettings.escalationProfileId,
    configuredModel: state.currentSettings.escalationModel,
    readyProfiles,
  });
  if (!backup) {
    return {
      ok: false,
      content: "No backup advisor model is configured or ready.",
    };
  }
  const instance = await services.driverRegistry.createInstance(backup.profile, {
    workingDirectory: input.workingDirectory,
  });
  const onAbort = () => {
    void instance.cancel().catch(() => {});
  };
  signal.addEventListener("abort", onAbort, { once: true });
  let replyText = "";
  try {
    const promptParts = [
      "You are a read-only senior advisor consulted by another coding model that is stuck.",
      "Give concise, concrete debugging guidance and name exact files or lines to inspect next. Do NOT edit files.",
      `Question: ${input.question}`,
    ];
    if (input.context) {
      promptParts.push(`Attempted context:\n${input.context.slice(0, 2000)}`);
    }
    if (input.files && input.files.length > 0) {
      promptParts.push(`Relevant files: ${input.files.join(", ")}`);
    }
    await instance.startTurn(
      {
        threadId: `advisor-${input.threadId}`,
        branchId: "advice",
        prompt: promptParts.join("\n\n"),
        model: backup.model || undefined,
        mode: "plan",
        readOnly: true,
        focus: true,
        timeoutMs: 45_000,
        workingDirectory: input.workingDirectory,
      },
      (event) => {
        if (event.type === "text_delta") {
          replyText += event.delta;
        } else if (event.type === "approval_requested") {
          void instance.resolveApproval({
            approvalId: event.request.approvalId,
            action: "deny_and_continue",
            decidedBy: "guard",
            decidedAt: new Date().toISOString(),
          });
        }
      },
    );
    const trimmed = replyText.trim();
    return {
      ok: trimmed.length > 0,
      advisorModel: backup.model || backup.profile.id,
      content: trimmed || "Advisor returned no guidance.",
    };
  } catch (advisorError) {
    return {
      ok: false,
      advisorModel: backup.model || backup.profile.id,
      content: advisorError instanceof Error ? advisorError.message : String(advisorError),
    };
  } finally {
    signal.removeEventListener("abort", onAbort);
    await instance.dispose().catch(() => {});
  }
}

export async function runTurnSmartEscalation(
  ctx: DaemonContext,
  params: {
    threadId: string;
    branchId: string;
    workingDirectory: string;
    fromProfileId: string;
    fromModel: string;
    backupTarget: BackupModelResolution;
    reason: string;
    originalPrompt: string;
    failureDetail: string;
    reasoningEffort?: ReasoningEffort;
    receiptCollector: TurnReceiptCollector;
    lastAssistantNodeId: string | null;
    lastAssistantPayload: Record<string, unknown> | null;
  },
): Promise<{
  escalated: boolean;
  newAssistantNodeId: string | null;
  newAssistantPayload: Record<string, unknown> | null;
  finalStatus: "completed" | "failed" | "cancelled";
  assistantText: string;
}> {
  const { services, ops } = ctx;
  const {
    threadId,
    branchId,
    workingDirectory,
    fromModel,
    backupTarget,
    reason,
    originalPrompt,
    failureDetail,
    reasoningEffort,
    receiptCollector,
  } = params;

  await ops.invalidateBranchInstances(threadId, branchId, { clearHibernated: true });
  const backupInstance = await ops.getOrCreateInstance(
    threadId,
    branchId,
    backupTarget.profile.id,
    workingDirectory,
  );
  const historyNodes = services.store.getBranchNodes(threadId, branchId);
  const initialHistory =
    backupInstance.profile.driver === "native-llm"
      ? buildInitialHistoryFromBranchNodes(historyNodes)
      : undefined;

  const recoveryPrompt = [
    `[Smart Mode Escalation: ${fromModel} -> ${backupTarget.model || backupTarget.profile.id}]`,
    `Reason: ${reason}`,
    `Original request: ${originalPrompt}`,
    failureDetail ? `Failure details:\n${failureDetail.slice(0, 4000)}` : "",
    "Diagnose the root cause and fix it cleanly. Verify your fix before replying.",
  ]
    .filter(Boolean)
    .join("\n\n");

  let escalatedText = "";
  let escalatedStatus: "completed" | "failed" | "cancelled" = "completed";
  let escalatedError: string | undefined;
  const startedAt = performance.now();

  await backupInstance.startTurn(
    {
      threadId,
      branchId,
      prompt: recoveryPrompt,
      model: backupTarget.model || undefined,
      reasoningEffort,
      mode: "auto",
      initialHistory,
      workingDirectory,
    },
    (event) => {
      if (event.type === "text_delta") {
        escalatedText += event.delta;
      } else if (event.type === "turn_completed") {
        escalatedStatus = event.status;
        escalatedError = event.errorMessage;
      }
      ops.broadcast(event);
    },
  );

  // Pin escalated model one-way on the thread so subsequent turns keep warm KV cache.
  const updatedThread = services.store.recordThreadModelSelection(threadId, {
    profileId: backupTarget.profile.id,
    model: backupTarget.model || null,
    effort: reasoningEffort ?? null,
  });
  if (updatedThread) {
    ops.broadcast({ type: "thread_updated", thread: updatedThread });
  }

  receiptCollector.recordEscalation({
    fromModel,
    toModel: backupTarget.model || backupTarget.profile.id,
    reason,
  });
  const receipt = receiptCollector.finalize();
  const payload: Record<string, unknown> = {
    text: escalatedText.trim() || (escalatedError ?? "Escalated turn completed."),
    status: escalatedStatus,
    durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
    receipt,
    ...(escalatedError ? { errorMessage: escalatedError } : {}),
  };
  const node = services.store.appendNode({
    threadId,
    branchId,
    kind: "assistant_message",
    profileId: backupTarget.profile.id,
    model: backupTarget.model || null,
    searchText: String(payload["text"]),
    payload,
  });
  ops.broadcast({
    type: "turn_receipt",
    threadId,
    branchId,
    nodeId: node.id,
    receipt,
  });
  return {
    escalated: true,
    newAssistantNodeId: node.id,
    newAssistantPayload: payload,
    finalStatus: escalatedStatus,
    assistantText: escalatedText,
  };
}
