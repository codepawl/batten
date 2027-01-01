import { join } from "node:path";
import {
  captureTurnSnapshot,
  collectLiveDiff,
  extractAndStripTurnDecisions,
  filterPromptSuggestion,
  hasTurnReceiptContent,
  TurnReceiptCollector,
} from "@batten/core";
import type { ExecutionMode, ReasoningEffort, ThreadEvent } from "@batten/protocol";
import { isFileMutationTool } from "../helpers/project-fs";
import type { DaemonContext, RouteReply } from "../types";
import { runTurnMultiModelPostStep } from "./multi-model-crosscheck";
import { createTurnAccumulatorState, persistTurnEvent } from "./turn-persistence";
import { runTurnPostHooks } from "./turn-post-hooks";
import { prepareTurnExecution } from "./turn-prepare";

export interface StartTurnRequestBody {
  profileId: string;
  prompt: string;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  mode?: ExecutionMode;
  systemPromptAppend?: string;
  additionalDirectories?: string[];
  timeoutMs?: number;
  vendorOptions?: Record<string, unknown>;
  branchId?: string;
  retryFromUserNodeId?: string;
  hiddenUserPrompt?: boolean;
  mentionedThreadIds?: string[];
  smartMode?: boolean;
  backupProfileId?: string | null;
  backupModel?: string | null;
  crossCheck?: boolean;
  checkerProfileId?: string | null;
  checkerModel?: string | null;
}

export async function handleStartTurn(
  ctx: DaemonContext,
  threadId: string,
  body: StartTurnRequestBody,
  waitForCompletion: boolean,
  reply: RouteReply,
): Promise<Response> {
  const { config, state, services, ops } = ctx;
  const thread = services.store.getThread(threadId);
  if (!thread) {
    return reply({ error: "thread_not_found" }, 404);
  }

  const prepared = await prepareTurnExecution(
    ctx,
    threadId,
    thread.workingDirectory,
    thread.activeBranchId,
    body,
    reply,
  );
  if (!prepared.ok) {
    return prepared.response;
  }

  const {
    branchId,
    turnScopeKey,
    instance,
    userNodeId,
    pendingBridgePacket,
    initialHistory,
    builtSystemPromptAppend,
    effectiveMode,
    mergedDirectories,
    turnStartedAt,
    initialCheckpointId,
    recalledEntryIds,
    recalledEntries,
    frozenMemoryActive,
    previousHadAttachments,
    multiModelPlan,
  } = prepared.data;
  const effectiveVendorOptions =
    multiModelPlan.smartMode && multiModelPlan.backupTarget
      ? { ...(body.vendorOptions ?? {}), enableAdvisor: true }
      : body.vendorOptions;
  let verifyHandledInTurn = false;

  const collectedEvents: ThreadEvent[] = [];
  const acc = createTurnAccumulatorState();
  let currentTextSegment = "";
  let hasStepsInTurn = false;
  const touchedPathsInTurn = new Set<string>();
  let encounteredErrorInTurn = false;
  let firstErrorSummary = "";
  let emittedFileDiffInTurn = false;
  let activeTurnId: string | null = null;
  let lastAssistantNodeId: string | null = null;
  let lastAssistantPayload: Record<string, unknown> | null = null;
  const receiptCollector = new TurnReceiptCollector();
  if (recalledEntries.length > 0 || frozenMemoryActive) {
    receiptCollector.recordMemoryContext({
      recalled: recalledEntries.map((entry) => ({
        id: entry.id,
        title: entry.title,
        kind: entry.kind,
        status: entry.status,
        helpfulCount: entry.helpfulCount,
        harmfulCount: entry.harmfulCount,
      })),
      frozenMemoryActive,
    });
  }
  let receivedNativePromptSuggestion = false;
  const activeSubagents = new Map<
    string,
    { role: string; model?: string; effort?: string; startedAtMs: number; text: string }
  >();

  const flushNarrativeStep = (turnId: string): void => {
    const segment = currentTextSegment.trim();
    if (segment.length === 0) {
      return;
    }
    currentTextSegment = "";
    hasStepsInTurn = true;
    services.store.appendNode({
      threadId,
      branchId,
      kind: "system_note",
      profileId: body.profileId,
      model: body.model ?? null,
      searchText: segment.slice(0, 240),
      payload: {
        subtype: "assistant_step",
        turnId,
        text: segment,
      },
    });
  };

  const turnPromise = instance
    .startTurn(
      {
        threadId,
        branchId,
        prompt: body.prompt,
        model: body.model,
        reasoningEffort: body.reasoningEffort,
        mode: effectiveMode,
        initialHistory,
        systemPromptOverride: undefined,
        systemPromptAppend: builtSystemPromptAppend,
        additionalDirectories: mergedDirectories.length > 0 ? mergedDirectories : undefined,
        timeoutMs: body.timeoutMs,
        vendorOptions: effectiveVendorOptions,
        workingDirectory: thread.workingDirectory,
        bridgePacket: pendingBridgePacket,
      },
      (event) => {
        collectedEvents.push(event);
        if (!activeTurnId && "turnId" in event && typeof event.turnId === "string") {
          activeTurnId = event.turnId;
        }
        if (event.type === "tool_started") {
          flushNarrativeStep(event.turnId);
          hasStepsInTurn = true;
        }
        persistTurnEvent(event, {
          store: services.store,
          receiptCollector,
          state: acc,
          threadId,
          branchId,
          profileId: body.profileId,
          model: body.model,
          maxToolOutputChars: config.maxToolOutputChars,
          blobDirectory: join(config.dataDirectory, "tmp", "blobs"),
          onTextDelta: (textEvent) => {
            currentTextSegment += textEvent.delta;
          },
          onToolStarted: (toolEvent) => {
            if (isFileMutationTool(toolEvent.toolName)) {
              acc.mutatedFilesInTurn = true;
              const pathArg =
                typeof toolEvent.arguments?.["path"] === "string"
                  ? toolEvent.arguments["path"]
                  : typeof toolEvent.arguments?.["filePath"] === "string"
                    ? toolEvent.arguments["filePath"]
                    : "";
              if (pathArg.trim().length > 0) {
                touchedPathsInTurn.add(pathArg.trim());
              }
            }
          },
          onToolFinished: (finishEvent) => {
            if (finishEvent.status !== "ok") {
              encounteredErrorInTurn = true;
              if (!firstErrorSummary && finishEvent.summary.trim().length > 0) {
                firstErrorSummary = finishEvent.summary.trim().slice(0, 120);
              }
            }
            if (finishEvent.widget) {
              const widgetNode = services.store.appendNode({
                threadId,
                branchId,
                kind: "system_note",
                profileId: body.profileId,
                model: body.model ?? null,
                searchText: finishEvent.widget.title,
                payload: {
                  subtype: "chat_widget",
                  turnId: finishEvent.turnId,
                  callId: finishEvent.callId,
                  widget: finishEvent.widget,
                },
              });
              ops.broadcast({
                type: "node_appended",
                threadId,
                branchId,
                node: widgetNode,
              });
            }
            if (finishEvent.suggestedCapabilities && finishEvent.suggestedCapabilities.length > 0) {
              const existingNodes = services.store.getBranchNodes(threadId, branchId);
              const alreadySuggested = new Set<string>();
              for (const existingNode of existingNodes) {
                if (
                  existingNode.kind === "system_note" &&
                  existingNode.payload["subtype"] === "capability_suggestion" &&
                  Array.isArray(existingNode.payload["capabilities"])
                ) {
                  for (const capabilityId of existingNode.payload["capabilities"]) {
                    if (typeof capabilityId === "string") {
                      alreadySuggested.add(capabilityId);
                    }
                  }
                }
              }
              const freshCapabilities = Array.from(
                new Set(finishEvent.suggestedCapabilities.filter((id) => !alreadySuggested.has(id))),
              );
              if (freshCapabilities.length > 0) {
                const suggestionNode = services.store.appendNode({
                  threadId,
                  branchId,
                  kind: "system_note",
                  profileId: body.profileId,
                  model: body.model ?? null,
                  searchText: `capability suggestion ${freshCapabilities.join(" ")}`,
                  payload: {
                    subtype: "capability_suggestion",
                    turnId: finishEvent.turnId,
                    capabilities: freshCapabilities,
                    reason: finishEvent.summary,
                  },
                });
                ops.broadcast({
                  type: "node_appended",
                  threadId,
                  branchId,
                  node: suggestionNode,
                });
              }
            }
          },
          onFileDiff: () => {
            emittedFileDiffInTurn = true;
          },
        });
        if (event.type === "context_compacted") {
          flushNarrativeStep(event.turnId);
          hasStepsInTurn = true;
          services.store.appendNode({
            threadId,
            branchId,
            kind: "system_note",
            profileId: body.profileId,
            model: body.model ?? null,
            searchText: "Context automatically compacted",
            payload: {
              subtype: "context_compacted",
              turnId: event.turnId,
              summary: event.summary ?? "Context automatically compacted",
              tokensBefore: event.tokensBefore,
              tokensAfter: event.tokensAfter,
            },
          });
        } else if (event.type === "subagent_event") {
          if (event.status === "started") {
            flushNarrativeStep(event.turnId);
            hasStepsInTurn = true;
            activeSubagents.set(event.subagentId, {
              role: event.role,
              model: event.model,
              effort: event.effort,
              startedAtMs: Date.now(),
              text: "",
            });
          } else if (event.status === "delta") {
            const existing = activeSubagents.get(event.subagentId);
            if (existing && event.textDelta) {
              existing.text = (existing.text + event.textDelta).slice(-config.maxToolOutputChars);
            }
          } else {
            const existing = activeSubagents.get(event.subagentId);
            activeSubagents.delete(event.subagentId);
            const finalText = event.finalText ?? existing?.text ?? "";
            const durationMs =
              event.durationMs ?? (existing ? Math.max(0, Date.now() - existing.startedAtMs) : 0);
            services.store.appendNode({
              threadId,
              branchId,
              kind: "system_note",
              profileId: body.profileId,
              model: event.model ?? existing?.model ?? body.model ?? null,
              searchText: `${event.role} ${event.status}`,
              payload: {
                subtype: "subagent_run",
                turnId: event.turnId,
                subagentId: event.subagentId,
                role: event.role,
                model: event.model ?? existing?.model ?? null,
                effort: event.effort ?? existing?.effort ?? null,
                status: event.status,
                text: finalText,
                durationMs,
              },
            });
          }
        } else if (event.type === "approval_requested") {
          state.pendingApprovals.set(event.request.approvalId, {
            request: event.request,
            instance,
          });
        } else if (event.type === "approval_resolved") {
          state.pendingApprovals.delete(event.decision.approvalId);
          services.store.appendNode({
            threadId,
            branchId,
            kind: "approval",
            profileId: body.profileId,
            model: body.model ?? null,
            searchText: event.decision.action,
            payload: {
              approvalId: event.decision.approvalId,
              action: event.decision.action,
              decidedBy: event.decision.decidedBy,
              note: event.decision.note,
            },
          });
        } else if (event.type === "prompt_suggestion") {
          receivedNativePromptSuggestion = true;
          const filtered = filterPromptSuggestion(event.suggestion, {
            previousPrompt: body.prompt,
            previousHadAttachments,
          });
          const record = filtered ? { branchId, turnId: event.turnId, text: filtered } : null;
          services.promptSuggestionCoordinator.set(threadId, record);
          ops.broadcast({
            type: "prompt_suggestion_updated",
            threadId,
            branchId,
            turnId: event.turnId,
            suggestion: filtered,
          });
        }
        ops.broadcast(event);
      },
    )
    .then(async () => {
      services.traceBus.emit({
        kind: "driver_turn",
        threadId,
        branchId,
        durationMs: Number((performance.now() - turnStartedAt).toFixed(3)),
        outcome: acc.finalStatus,
        detail: `${body.profileId}${body.model ? `/${body.model}` : ""}`,
        error: acc.finalErrorMessage,
      });
      if (acc.mutatedFilesInTurn && !emittedFileDiffInTurn) {
        try {
          const synthesized = collectLiveDiff(thread.workingDirectory);
          for (const diffFile of synthesized.files.slice(0, 12)) {
            services.store.appendNode({
              threadId,
              branchId,
              kind: "file_diff",
              profileId: body.profileId,
              model: body.model ?? null,
              searchText: diffFile.filePath,
              payload: {
                filePath: diffFile.filePath,
                patch: diffFile.patch,
                additions: diffFile.additions,
                deletions: diffFile.deletions,
                synthesized: true,
              },
            });
          }
        } catch {
          // Non-fatal diff synthesis failure.
        }
      }
      if (acc.assistantText.length > 0 || acc.reasoningText.length > 0 || acc.finalErrorMessage) {
        const turnDurationMs = Math.max(0, Math.round(performance.now() - turnStartedAt));
        const rawFinalText = hasStepsInTurn ? currentTextSegment.trim() : acc.assistantText;
        const previewReceipt = receiptCollector.finalize();
        const extractedFinal = extractAndStripTurnDecisions(rawFinalText, {
          editedFiles: previewReceipt.filesEdited.map((entry) => entry.path),
          allowUnanchored: effectiveMode === "plan" || acc.mutatedFilesInTurn,
        });
        const cleanedFullText = hasStepsInTurn
          ? extractAndStripTurnDecisions(acc.assistantText, { allowUnanchored: false }).cleanText
          : extractedFinal.cleanText;
        if (
          state.currentSettings.trackDesignDecisions !== false &&
          extractedFinal.decisions.length > 0
        ) {
          receiptCollector.recordDecisions(extractedFinal.decisions);
        }
        const finalText = extractedFinal.cleanText;
        const payload: Record<string, unknown> = {
          text: finalText,
          status: acc.finalStatus,
          durationMs: turnDurationMs,
        };
        if (hasStepsInTurn) payload["fullText"] = cleanedFullText;
        if (acc.reasoningText.length > 0) payload["reasoning"] = acc.reasoningText;
        if (acc.finalUsage) payload["usage"] = acc.finalUsage;
        if (acc.finalErrorMessage) payload["errorMessage"] = acc.finalErrorMessage;
        const finalizedReceipt = receiptCollector.finalize();
        const hasReceiptPayload = hasTurnReceiptContent(finalizedReceipt);
        if (hasReceiptPayload) payload["receipt"] = finalizedReceipt;
        const assistantNode = services.store.appendNode({
          threadId,
          branchId,
          kind: "assistant_message",
          profileId: body.profileId,
          model: body.model ?? null,
          searchText: cleanedFullText,
          payload,
        });
        lastAssistantNodeId = assistantNode.id;
        lastAssistantPayload = payload;
        if (hasReceiptPayload) {
          ops.broadcast({
            type: "turn_receipt",
            threadId,
            branchId,
            nodeId: assistantNode.id,
            receipt: finalizedReceipt,
          });
        }
      } else if (acc.finalStatus === "cancelled") {
        const cancelReason = state.redirectCancelThreads.has(threadId)
          ? "redirect"
          : "user_stopped";
        state.redirectCancelThreads.delete(threadId);
        services.store.reconcileInterruptedTurns(cancelReason, threadId);
      }
      const safeSnapshotDir = threadId.replace(/[^a-zA-Z0-9_-]/g, "_") || "thread";
      const postSnapshot = captureTurnSnapshot(
        thread.workingDirectory,
        threadId,
        join(config.dataDirectory, "tmp", "snapshots", safeSnapshotDir),
      );
      services.store.completeTurnCheckpoint(initialCheckpointId, {
        assistantNodeId: lastAssistantNodeId,
        postSnapshotRef: postSnapshot?.ref ?? null,
      });

      const postStep = await runTurnMultiModelPostStep(ctx, {
        threadId,
        branchId,
        workingDirectory: thread.workingDirectory,
        profileId: body.profileId,
        model: body.model,
        prompt: body.prompt,
        reasoningEffort: body.reasoningEffort,
        instance,
        mutatedFilesInTurn: acc.mutatedFilesInTurn,
        finalStatus: acc.finalStatus,
        finalErrorMessage: acc.finalErrorMessage,
        firstErrorSummary,
        multiModelPlan,
        receiptCollector,
        lastAssistantNodeId,
        lastAssistantPayload,
      });
      verifyHandledInTurn = postStep.verifyHandledInTurn;
      lastAssistantNodeId = postStep.lastAssistantNodeId;
      lastAssistantPayload = postStep.lastAssistantPayload;
      acc.finalStatus = postStep.finalStatus;
      if (postStep.escalatedText) {
        acc.assistantText = postStep.escalatedText;
      }
    })
    .finally(() => {
      state.instanceLastActiveAt.set(`${threadId}:${branchId}:${body.profileId}`, Date.now());
      state.activeTurns.delete(turnScopeKey);
      state.activeCrossSessionMeta.delete(turnScopeKey);
      ops.clearPendingApprovalsForScope(threadId, branchId);
      ops.drainPendingWakeups(threadId, branchId);
      runTurnPostHooks({
        ctx,
        threadId,
        branchId,
        workingDirectory: thread.workingDirectory,
        profileId: body.profileId,
        model: body.model,
        prompt: body.prompt,
        hiddenUserPrompt: Boolean(body.hiddenUserPrompt),
        previousHadAttachments,
        instance,
        finalStatus: acc.finalStatus,
        activeTurnId,
        receivedNativePromptSuggestion,
        mutatedFilesInTurn: acc.mutatedFilesInTurn,
        touchedPathsInTurn,
        encounteredErrorInTurn,
        firstErrorSummary,
        recalledEntryIds,
        lastAssistantNodeId,
        lastAssistantPayload,
        receiptCollector,
        alreadyVerified: verifyHandledInTurn,
      });
    });

  if (waitForCompletion) {
    try {
      await turnPromise;
      return reply({
        ok: true,
        userNodeId,
        assistantText: acc.assistantText,
        status: acc.finalStatus,
        usage: acc.finalUsage,
        eventsCount: collectedEvents.length,
      });
    } catch (turnError) {
      return reply({ error: turnError instanceof Error ? turnError.message : String(turnError) }, 500);
    }
  }

  void turnPromise.catch((turnError) => {
    const message = turnError instanceof Error ? turnError.message : String(turnError);
    services.traceBus.emit({
      kind: "daemon_error",
      threadId,
      branchId,
      durationMs: Number((performance.now() - turnStartedAt).toFixed(3)),
      outcome: "error",
      error: message,
    });
    ops.broadcast({
      type: "daemon_error",
      threadId,
      message,
    });
  });

  return reply({ ok: true, status: "started", userNodeId }, 202);
}
