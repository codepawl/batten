import { resolve } from "node:path";
import {
  buildImmutableTier0Prompt,
  canSuggestPrompt,
  detectTamperedTestFiles,
  estimateNodesTokens,
  filterPromptSuggestion,
  planContextCompaction,
  PROMPT_SUGGESTION_INSTRUCTION,
  runLifecycleHooks,
  runVerifyGate,
  shouldTriggerBackgroundCompaction,
  type TurnReceiptCollector,
} from "@batten/core";
import type { RuntimeInstance } from "@batten/protocol";
import { runCompactionCheckpoint } from "../../compaction-runner";
import type { DaemonContext } from "../types";

export interface TurnPostHooksInput {
  ctx: DaemonContext;
  threadId: string;
  branchId: string;
  workingDirectory: string;
  profileId: string;
  model: string | undefined;
  prompt: string;
  hiddenUserPrompt: boolean;
  previousHadAttachments: boolean;
  instance: RuntimeInstance;
  finalStatus: "completed" | "cancelled" | "failed";
  activeTurnId: string | null;
  receivedNativePromptSuggestion: boolean;
  mutatedFilesInTurn: boolean;
  touchedPathsInTurn: Set<string>;
  encounteredErrorInTurn: boolean;
  firstErrorSummary: string;
  recalledEntryIds: string[];
  lastAssistantNodeId: string | null;
  lastAssistantPayload: Record<string, unknown> | null;
  receiptCollector: TurnReceiptCollector;
  alreadyVerified?: boolean;
}

export function runTurnPostHooks(input: TurnPostHooksInput): void {
  const {
    ctx,
    threadId,
    branchId,
    workingDirectory,
    profileId,
    model,
    prompt,
    hiddenUserPrompt,
    previousHadAttachments,
    instance,
    finalStatus,
    activeTurnId,
    receivedNativePromptSuggestion,
    mutatedFilesInTurn,
    touchedPathsInTurn,
    encounteredErrorInTurn,
    firstErrorSummary,
    recalledEntryIds,
    lastAssistantNodeId,
    lastAssistantPayload,
    receiptCollector,
    alreadyVerified,
  } = input;
  const { config, state, services, ops } = ctx;

  if (
    !receivedNativePromptSuggestion &&
    typeof instance.samplePromptSuggestion === "function" &&
    canSuggestPrompt({
      enabled: state.currentSettings.promptSuggestionsEnabled,
      finalStatus,
      promptText: prompt,
      isHiddenPrompt: hiddenUserPrompt,
    })
  ) {
    services.promptSuggestionCoordinator.run(
      threadId,
      branchId,
      activeTurnId ?? null,
      async (signal) => {
        const raw = await instance.samplePromptSuggestion!({
          instruction: PROMPT_SUGGESTION_INSTRUCTION,
          signal,
        });
        if (!raw) {
          return null;
        }
        return filterPromptSuggestion(raw, {
          previousPrompt: prompt,
          previousHadAttachments,
        });
      },
      (record) => {
        ops.broadcast({
          type: "prompt_suggestion_updated",
          threadId,
          branchId,
          turnId: record?.turnId ?? activeTurnId ?? null,
          suggestion: record?.text ?? null,
        });
      },
    );
  }

  void runLifecycleHooks(
    workingDirectory,
    "turn_end",
    { threadId, branchId, status: finalStatus, mutatedFilesInTurn },
    { dataDirectory: config.dataDirectory, env: ops.resolveEffectiveEnv() },
  ).catch(() => {});

  if (finalStatus === "completed") {
    state.completedTurnsSinceDream += 1;
    if (state.completedTurnsSinceDream >= 10) {
      state.completedTurnsSinceDream = 0;
      void Promise.resolve()
        .then(() => services.learningEngine.runAutoDreamConsolidation())
        .catch(() => {});
    }
  }

  if (
    finalStatus === "completed" &&
    state.currentSettings.autoCompactEnabled &&
    instance.profile.driver === "native-llm" &&
    !state.activeCompactions.has(threadId)
  ) {
    const contextWindow = 128_000;
    const currentNodes = services.store.getBranchNodes(threadId, branchId);
    const usedTokens = estimateNodesTokens(currentNodes);
    if (
      shouldTriggerBackgroundCompaction(
        usedTokens,
        contextWindow,
        state.currentSettings.compactThresholdRatio,
      )
    ) {
      state.activeCompactions.add(threadId);
      void (async () => {
        try {
          const plan = planContextCompaction(currentNodes);
          if (plan.shouldCompact) {
            const readyProfiles = ops
              .loadProviderSnapshot()
              .statuses.filter((status) => status.ready)
              .map((status) => status.profile);
            const checkpoint = await runCompactionCheckpoint({
              olderNodes: plan.olderNodes,
              tokensBefore: plan.tokensBefore,
              compactionModel: state.currentSettings.compactionModel,
              readyProfiles,
              env: ops.resolveEffectiveEnv(),
              fallbackProfileId: profileId,
              activeProfileId: profileId,
              activeModel: model ?? instance.profile.defaultModel,
              systemPrompt: buildImmutableTier0Prompt(),
            });
            const compactedNode = services.store.appendNode({
              threadId,
              branchId,
              kind: "compaction_checkpoint",
              profileId,
              model: checkpoint.modelUsed ?? null,
              searchText: checkpoint.goal,
              payload: {
                ...(checkpoint as unknown as Record<string, unknown>),
                background: true,
              },
            });
            ops.broadcast({
              type: "context_compacted",
              threadId,
              branchId,
              nodeId: compactedNode.id,
              summary: checkpoint.summary,
              tokensBefore: checkpoint.tokensBefore,
              tokensAfter: checkpoint.tokensAfter,
            });
          }
        } finally {
          state.activeCompactions.delete(threadId);
        }
      })();
    }
  }

  if (
    !alreadyVerified &&
    finalStatus === "completed" &&
    mutatedFilesInTurn &&
    state.currentSettings.autoVerifyAfterEdit
  ) {
    void (async () => {
      try {
        const verifyReport = await runVerifyGate({
          workingDirectory,
          traceBus: services.traceBus,
          threadId,
          branchId,
          autoDetect: true,
        });
        if (verifyReport.results.length > 0) {
          const passedCount = verifyReport.results.filter((entry) => entry.passed).length;
          receiptCollector.recordVerifyGate(
            verifyReport.passed,
            passedCount,
            verifyReport.results.length,
          );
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
          services.store.appendNode({
            threadId,
            branchId,
            kind: "system_note",
            profileId: null,
            model: null,
            searchText: verifyReport.passed ? "checks passed" : "checks failed",
            payload: {
              subtype: "verify_report",
              turnId: activeTurnId,
              report: verifyReport,
            },
          });
          ops.broadcast({
            type: "verify_completed",
            threadId,
            branchId,
            report: verifyReport,
          });
          const tamperedTests = detectTamperedTestFiles(Array.from(touchedPathsInTurn));
          const cleanPass = verifyReport.passed && tamperedTests.length === 0;
          if (recalledEntryIds.length > 0) {
            services.learningEngine.recordOutcomeFeedback(
              recalledEntryIds,
              cleanPass,
              cleanPass
                ? "Verified turn checks passed"
                : tamperedTests.length > 0
                  ? "Test tampering detected"
                  : "Verified turn checks failed",
            );
          }
          if (cleanPass && encounteredErrorInTurn && firstErrorSummary) {
            const lessonResult = services.learningEngine.recordVerifiedLesson({
              projectKey: resolve(workingDirectory),
              threadId,
              kind: "episode",
              failureSignature: firstErrorSummary.toLowerCase().slice(0, 80),
              title: `Resolved: ${firstErrorSummary}`,
              content: `Turn resolved '${firstErrorSummary}' and passed ${passedCount}/${verifyReport.results.length} automated checks.`,
              provenance: "verified_run",
              verifyPassed: true,
              tamperedTests: false,
            });
            if (lessonResult.ok && lastAssistantNodeId && lastAssistantPayload) {
              receiptCollector.recordLessonCaptured(1);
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
        }
      } catch (verifyError) {
        services.traceBus.emit({
          kind: "daemon_error",
          threadId,
          branchId,
          outcome: "error",
          error: verifyError instanceof Error ? verifyError.message : String(verifyError),
        });
      }
    })();
  }
}
