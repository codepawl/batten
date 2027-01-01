import { join, resolve } from "node:path";
import {
  buildContextBridgePacket,
  buildReferencedSessionsPromptBlock,
  captureTurnSnapshot,
  collectRepoInventoryFallback,
  extractSessionMentions,
  type LearningEntry,
} from "@batten/core";
import {
  ContextBridgePacketSchema,
  type AuditInventory,
  type ContextBridgePacket,
  type ExecutionMode,
  type RuntimeInstance,
} from "@batten/protocol";
import {
  buildInitialHistoryFromBranchNodes,
  buildTurnSystemPromptAppend,
  formatCompactRepoDossier,
} from "../helpers/turn-prompt";
import type { DaemonContext, RouteReply } from "../types";
import { resolveTurnMultiModelPlan, type TurnMultiModelPlan } from "./multi-model-service";
import type { StartTurnRequestBody } from "./turn-runner";

export interface PreparedTurnContext {
  branchId: string;
  turnScopeKey: string;
  instance: RuntimeInstance;
  userNodeId: string;
  pendingBridgePacket: ContextBridgePacket | undefined;
  initialHistory: ReturnType<typeof buildInitialHistoryFromBranchNodes> | undefined;
  builtSystemPromptAppend: string;
  effectiveMode: ExecutionMode | undefined;
  mergedDirectories: string[];
  turnStartedAt: number;
  initialCheckpointId: string;
  recalledEntryIds: string[];
  recalledEntries: LearningEntry[];
  frozenMemoryActive: boolean;
  previousHadAttachments: boolean;
  multiModelPlan: TurnMultiModelPlan;
}

export async function prepareTurnExecution(
  ctx: DaemonContext,
  threadId: string,
  workingDirectory: string,
  activeBranchId: string,
  body: StartTurnRequestBody,
  reply: RouteReply,
): Promise<{ ok: true; data: PreparedTurnContext } | { ok: false; response: Response }> {
  const { config, state, services, ops } = ctx;
  const branchId = body.branchId ?? activeBranchId;
  const turnScopeKey = `${threadId}:${branchId}`;
  if (state.activeTurns.has(turnScopeKey)) {
    return { ok: false, response: reply({ error: "turn_already_running" }, 409) };
  }
  state.wakeupTimestampsByScope.delete(turnScopeKey);
  state.redirectCancelThreads.delete(threadId);
  state.activeTurns.add(turnScopeKey);

  let existingBranchNodes = services.store.getBranchNodes(threadId, branchId);
  let reusedRetryUserNode: (typeof existingBranchNodes)[number] | undefined;
  if (body.retryFromUserNodeId) {
    try {
      const truncated = services.store.truncateBranchAfterNode(
        threadId,
        branchId,
        body.retryFromUserNodeId,
      );
      existingBranchNodes = truncated.nodes;
      reusedRetryUserNode = truncated.nodes.find((node) => node.id === body.retryFromUserNodeId);
      if (
        reusedRetryUserNode &&
        body.prompt.trim().length > 0 &&
        reusedRetryUserNode.payload["text"] !== body.prompt
      ) {
        const updatedUserNode = services.store.updateUserNodeText(
          threadId,
          branchId,
          reusedRetryUserNode.id,
          body.prompt,
        );
        if (updatedUserNode) {
          reusedRetryUserNode = updatedUserNode;
          existingBranchNodes = services.store.getBranchNodes(threadId, branchId);
        }
      }
      await ops.invalidateBranchInstances(threadId, branchId, { clearHibernated: true });
      ops.broadcast({
        type: "branch_truncated",
        threadId,
        branchId,
        nodes: existingBranchNodes,
      });
    } catch (truncateError) {
      state.activeTurns.delete(turnScopeKey);
      return {
        ok: false,
        response: reply(
          { error: truncateError instanceof Error ? truncateError.message : String(truncateError) },
          400,
        ),
      };
    }
  }

  const latestExistingNode = existingBranchNodes[existingBranchNodes.length - 1];
  let pendingBridgePacket: ContextBridgePacket | undefined;
  if (latestExistingNode?.kind === "handoff_checkpoint") {
    const parsedPacket = ContextBridgePacketSchema.safeParse(latestExistingNode.payload);
    if (parsedPacket.success) {
      pendingBridgePacket = parsedPacket.data;
    }
  } else if (existingBranchNodes.length > 0) {
    const lastProductiveNode = [...existingBranchNodes].reverse().find((node) => {
      if (!node.profileId || node.profileId.length === 0) {
        return false;
      }
      if (node.kind === "assistant_message") {
        return node.payload["status"] !== "error";
      }
      if (node.kind === "tool_result") {
        return node.payload["status"] === "ok";
      }
      return false;
    });
    if (
      lastProductiveNode &&
      lastProductiveNode.profileId &&
      lastProductiveNode.profileId !== body.profileId
    ) {
      const bridgePacket = buildContextBridgePacket({
        store: services.store,
        threadId,
        sourceBranchId: branchId,
        sourceNodeId: lastProductiveNode.id,
        sourceProfileId: lastProductiveNode.profileId,
        targetProfileId: body.profileId,
        workingDirectory,
        includeGitDiff: true,
      });
      const handoffNode = services.store.appendNode({
        threadId,
        branchId,
        kind: "handoff_checkpoint",
        profileId: body.profileId,
        searchText: bridgePacket.goal,
        payload: {
          ...(bridgePacket as unknown as Record<string, unknown>),
          automaticSwitch: true,
        },
      });
      pendingBridgePacket = bridgePacket;
      ops.broadcast({
        type: "handoff_created",
        threadId,
        branchId,
        node: handoffNode,
      });
    }
  }

  if (pendingBridgePacket) {
    await ops.invalidateBranchInstances(threadId, branchId, { clearHibernated: true });
  }

  let instance: RuntimeInstance;
  try {
    instance = await ops.getOrCreateInstance(threadId, branchId, body.profileId, workingDirectory);
  } catch (error) {
    state.activeTurns.delete(turnScopeKey);
    return {
      ok: false,
      response: reply({ error: error instanceof Error ? error.message : String(error) }, 400),
    };
  }

  let userNodeId: string;
  if (reusedRetryUserNode) {
    userNodeId = reusedRetryUserNode.id;
  } else {
    try {
      const userNode = services.store.appendNode({
        threadId,
        branchId,
        kind: "user_message",
        profileId: body.profileId,
        model: body.model ?? null,
        ...(body.hiddenUserPrompt ? { searchText: "" } : {}),
        payload: body.hiddenUserPrompt
          ? { text: body.prompt, hidden: true }
          : { text: body.prompt },
      });
      userNodeId = userNode.id;
    } catch (appendError) {
      state.activeTurns.delete(turnScopeKey);
      return {
        ok: false,
        response: reply(
          { error: appendError instanceof Error ? appendError.message : String(appendError) },
          400,
        ),
      };
    }
  }

  const updatedThreadModel = services.store.recordThreadModelSelection(threadId, {
    profileId: body.profileId,
    model: body.model ?? instance.profile.defaultModel ?? null,
    effort: body.reasoningEffort ?? null,
  });
  if (updatedThreadModel) {
    ops.broadcast({ type: "thread_updated", thread: updatedThreadModel });
  }

  const previousHadAttachments = /\[(?:image|attachment)\b|data:image\//i.test(body.prompt);
  services.promptSuggestionCoordinator.cancel(threadId);
  ops.broadcast({
    type: "prompt_suggestion_updated",
    threadId,
    branchId,
    turnId: null,
    suggestion: null,
  });

  const projectConfig = services.store.getProjectConfig(resolve(workingDirectory));
  const latestCompactionNode = [...existingBranchNodes]
    .reverse()
    .find((node) => node.kind === "compaction_checkpoint");
  const compactionSummary =
    latestCompactionNode && typeof latestCompactionNode.payload["summary"] === "string"
      ? `[Compacted context checkpoint]\n${latestCompactionNode.payload["summary"]}`
      : "";
  const mentionedIds = extractSessionMentions(body.prompt, body.mentionedThreadIds);
  const referencedSessionsBlock =
    mentionedIds.length > 0
      ? buildReferencedSessionsPromptBlock({
          store: services.store,
          currentThreadId: threadId,
          mentionedThreadIds: mentionedIds,
          getLiveStatus: ops.getThreadLiveStatus,
          cliBridgeCommand: ops.resolveCliBridgeCommand(),
          includeCliBridgeHint: instance.profile.driver !== "native-llm",
        })
      : "";
  state.activeCrossSessionMeta.set(turnScopeKey, {
    depth: 0,
    callChain: [threadId],
    mentionedThreadIds: new Set(mentionedIds),
  });
  const multiModelPlan = resolveTurnMultiModelPlan(ctx, {
    profileId: body.profileId,
    model: body.model?.trim() || instance.profile.defaultModel,
    body,
  });
  const advisorHint =
    multiModelPlan.smartMode && multiModelPlan.backupTarget && instance.profile.driver === "native-llm"
      ? `Smart mode active: you may call consult_advisor when stuck on a hard bug or edge case (${multiModelPlan.backupTarget.model || multiModelPlan.backupTarget.profile.id}).`
      : "";
  const combinedUserSystemPrompt = [
    projectConfig?.instructions?.trim() ?? "",
    compactionSummary,
    referencedSessionsBlock,
    advisorHint,
    body.systemPromptAppend?.trim() ?? "",
  ]
    .filter((entry) => entry.length > 0)
    .join("\n\n");

  const effectiveMode =
    body.mode ??
    projectConfig?.defaultMode ??
    (state.currentSettings.defaultMode !== "auto" ? state.currentSettings.defaultMode : undefined);
  const turnStartedAt = performance.now();
  const safeSnapshotDir = threadId.replace(/[^a-zA-Z0-9_-]/g, "_") || "thread";
  const preSnapshot = captureTurnSnapshot(
    workingDirectory,
    threadId,
    join(config.dataDirectory, "tmp", "snapshots", safeSnapshotDir),
  );
  const initialCheckpoint = services.store.createTurnCheckpoint({
    threadId,
    branchId,
    turnId: `pending-${userNodeId}`,
    userNodeId,
    preSnapshotRef: preSnapshot?.ref ?? null,
    promptText: body.prompt,
  });
  const historySourceNodes = reusedRetryUserNode
    ? existingBranchNodes.filter((entry) => entry.id !== reusedRetryUserNode.id)
    : existingBranchNodes;
  const initialHistory =
    instance.profile.driver === "native-llm"
      ? buildInitialHistoryFromBranchNodes(historySourceNodes)
      : undefined;
  const recalledLearning = services.learningEngine.recallForTurn({
    projectKey: resolve(workingDirectory),
    prompt: body.prompt,
  });
  const recalledEntryIds = recalledLearning.entries.map((entry) => entry.id);
  let frozenMemoryBlock: string | undefined;
  let frozenMemoryActive = false;
  if (instance.profile.driver === "native-llm") {
    const rawMemoryState = services.memoryStore.getState();
    frozenMemoryActive =
      rawMemoryState.memoryText.trim().length > 0 || rawMemoryState.userText.trim().length > 0;
  } else {
    let snapshot = state.frozenMemorySnapshots.get(turnScopeKey);
    if (!snapshot) {
      snapshot = services.memoryStore.captureFrozenSnapshot();
      state.frozenMemorySnapshots.set(turnScopeKey, snapshot);
    }
    if (snapshot.promptBlock.trim().length > 0) {
      frozenMemoryBlock = snapshot.promptBlock;
      frozenMemoryActive = true;
    }
  }
  let repoDossier: string | undefined;
  if (instance.profile.driver !== "native-llm" && existingBranchNodes.length === 0) {
    let inventory: AuditInventory | null = null;
    try {
      const nativeInv = await services.guardClient.inventory({
        root: workingDirectory,
        hotspotLoc: 400,
      });
      if (nativeInv.available && nativeInv.inventory) {
        inventory = nativeInv.inventory;
      }
    } catch {
      // Fall back to bounded TS inventory scan.
    }
    if (!inventory) {
      try {
        inventory = collectRepoInventoryFallback(workingDirectory, {
          hotspotLoc: 400,
          maxFiles: 2000,
        });
      } catch {
        inventory = null;
      }
    }
    if (inventory) {
      const formatted = formatCompactRepoDossier(inventory);
      if (formatted) {
        repoDossier = formatted;
      }
    }
  }
  const builtSystemPromptAppend = buildTurnSystemPromptAppend({
    profileId: body.profileId,
    driver: instance.profile.driver,
    prompt: body.prompt,
    workingDirectory,
    model: body.model?.trim() || instance.profile.defaultModel,
    profile: instance.profile,
    userSystemPromptAppend: combinedUserSystemPrompt || undefined,
    frozenMemoryBlock,
    learnedContext: recalledLearning.promptBlock || undefined,
    repoDossier,
    mode: body.mode,
    readRepoAgentsMd: Boolean(
      projectConfig?.readRepoAgentsMd || state.currentSettings.readRepoAgentsMd,
    ),
    experienceProfile: state.currentSettings.experienceProfile,
    trackDesignDecisions: state.currentSettings.trackDesignDecisions,
  });
  if (instance.profile.driver === "native-llm") {
    const stableHeaderEnd = builtSystemPromptAppend.indexOf("\nnote:");
    const stablePrefix =
      stableHeaderEnd > 0
        ? builtSystemPromptAppend.slice(0, stableHeaderEnd + 1)
        : builtSystemPromptAppend;
    services.cacheBoundaries.registerStablePrefix(stablePrefix);
  }
  const mergedDirectories = Array.from(
    new Set([
      ...(projectConfig?.additionalDirectories ?? []),
      ...(body.additionalDirectories ?? []),
    ]),
  );

  return {
    ok: true,
    data: {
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
      initialCheckpointId: initialCheckpoint.id,
      recalledEntryIds,
      recalledEntries: recalledLearning.entries,
      frozenMemoryActive,
      previousHadAttachments,
      multiModelPlan,
    },
  };
}
