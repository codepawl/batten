import { produce } from "solid-js/store";
import { fetchThreadNodes } from "../lib/api";
import type { SessionNode, UsageWindow } from "../lib/types";
import { playAgentDoneSound } from "./dom-preferences";
import type {
  BattenState,
  ShowToastFn,
  StoreSetState,
  SystemNotificationPayload,
} from "./types";

export interface WsStreamEventsDeps {
  state: BattenState;
  setState: StoreSetState;
  localSubmittingThreadIds: Set<string>;
  showToast: ShowToastFn;
  refreshThreads: () => Promise<void>;
  refreshDiff: (threadId: string) => Promise<void>;
  refreshTraces: (threadId?: string) => Promise<void>;
  refreshUsage: (window?: UsageWindow, refresh?: boolean) => Promise<void>;
  syncDerivedWidgetAndQuestionState: (
    threadId: string,
    branchId: string | null | undefined,
    nodes: readonly SessionNode[],
    options?: { markExistingAsSeen?: boolean },
  ) => void;
  extractLatestReports: (nodes: SessionNode[], preserveExisting?: boolean) => void;
  drainQueuedPromptsForThread: (threadId: string) => Promise<void>;
  dispatchSystemNotification: (payload: SystemNotificationPayload) => Promise<boolean>;
}

export function createWsStreamEventsHandler(deps: WsStreamEventsDeps) {
  const {
    state,
    setState,
    localSubmittingThreadIds,
    showToast,
    refreshThreads,
    refreshDiff,
    refreshTraces,
    refreshUsage,
    syncDerivedWidgetAndQuestionState,
    extractLatestReports,
    drainQueuedPromptsForThread,
    dispatchSystemNotification,
  } = deps;

  return (eventType: string, eventThreadId: string | null, event: Record<string, unknown>): void => {
    if (eventThreadId) {
      if (eventType === "turn_started") {
        setState(
          produce((draft) => {
            draft.runningThreadIds[eventThreadId] = true;
            delete draft.threadStatusById[eventThreadId];
          }),
        );
      } else if (eventType === "turn_completed") {
        const eventTurnId = typeof event["turnId"] === "string" ? event["turnId"] : "";
        const activeStream = state.streamingTurn;
        const isStaleCompletion =
          activeStream !== null &&
          activeStream.threadId === eventThreadId &&
          ((activeStream.turnId === "pending" && localSubmittingThreadIds.has(eventThreadId)) ||
            (eventTurnId.length > 0 &&
              activeStream.turnId.length > 0 &&
              activeStream.turnId !== "pending" &&
              activeStream.turnId !== eventTurnId));
        if (isStaleCompletion) {
          return;
        }
        const completionStatus = String(event["status"] ?? "completed");
        if (state.streamingTurn?.threadId === eventThreadId) {
          setState("streamingTurn", null);
        }
        setState(
          produce((draft) => {
            delete draft.runningThreadIds[eventThreadId];
            if (completionStatus === "failed") {
              draft.threadStatusById[eventThreadId] = "error";
            } else if (
              completionStatus === "completed" &&
              (eventThreadId !== state.activeThreadId ||
                (typeof document !== "undefined" && document.hidden))
            ) {
              draft.threadStatusById[eventThreadId] = "done";
            }
          }),
        );
        if (eventThreadId !== state.activeThreadId) {
          void refreshThreads();
        }
      } else if (eventType === "daemon_error") {
        if (state.streamingTurn?.threadId === eventThreadId) {
          setState("streamingTurn", null);
        }
        setState(
          produce((draft) => {
            delete draft.runningThreadIds[eventThreadId];
            draft.threadStatusById[eventThreadId] = "error";
          }),
        );
      }
    }

    if (eventThreadId !== state.activeThreadId) {
      return;
    }

    if (eventType === "turn_started") {
      setState(
        produce((draft) => {
          if (eventThreadId) {
            draft.promptSuggestionsByThread[eventThreadId] = null;
          }
        }),
      );
      setState("streamingTurn", {
        threadId: eventThreadId as string,
        branchId: String(event["branchId"] ?? ""),
        turnId: String(event["turnId"] ?? ""),
        profileId: String(event["profileId"] ?? ""),
        model: String(event["model"] ?? ""),
        startedAtMs: Date.now(),
        text: "",
        reasoning: "",
        tools: [],
        subagents: [],
        compactedCount: 0,
      });
      return;
    }

    if (eventType === "context_compacted" && state.streamingTurn) {
      setState("streamingTurn", "compactedCount", (previous) => previous + 1);
      return;
    }

    if (eventType === "subagent_event" && state.streamingTurn) {
      const subagentId = String(event["subagentId"] ?? "");
      const status = String(event["status"] ?? "started") as
        | "started"
        | "delta"
        | "completed"
        | "failed";
      setState(
        produce((draft) => {
          if (!draft.streamingTurn || !subagentId) {
            return;
          }
          const existing = draft.streamingTurn.subagents.find(
            (entry) => entry.subagentId === subagentId,
          );
          if (status === "started") {
            if (!existing) {
              draft.streamingTurn.subagents.push({
                subagentId,
                role: String(event["role"] ?? "Subagent"),
                model: typeof event["model"] === "string" ? event["model"] : null,
                effort: typeof event["effort"] === "string" ? event["effort"] : null,
                status: "started",
                text: "",
                durationMs: null,
                createdAt: new Date().toISOString(),
              });
            }
          } else if (status === "delta") {
            if (existing && typeof event["textDelta"] === "string") {
              existing.text = (existing.text + event["textDelta"]).slice(-16_384);
            }
          } else {
            const finalText =
              typeof event["finalText"] === "string" ? event["finalText"] : (existing?.text ?? "");
            const durationMs =
              typeof event["durationMs"] === "number" ? event["durationMs"] : null;
            if (existing) {
              existing.status = status === "failed" ? "failed" : "completed";
              existing.text = finalText;
              existing.durationMs = durationMs;
            } else {
              draft.streamingTurn.subagents.push({
                subagentId,
                role: String(event["role"] ?? "Subagent"),
                model: typeof event["model"] === "string" ? event["model"] : null,
                effort: typeof event["effort"] === "string" ? event["effort"] : null,
                status: status === "failed" ? "failed" : "completed",
                text: finalText,
                durationMs,
                createdAt: new Date().toISOString(),
              });
            }
          }
        }),
      );
      return;
    }

    if (eventType === "text_delta" && state.streamingTurn) {
      const delta = String(event["delta"] ?? "");
      setState("streamingTurn", "text", (previous) => previous + delta);
      return;
    }

    if (eventType === "reasoning_delta" && state.streamingTurn) {
      const delta = String(event["delta"] ?? "");
      setState("streamingTurn", "reasoning", (previous) => previous + delta);
      return;
    }

    if (eventType === "tool_started" && state.streamingTurn) {
      const callId = String(event["callId"] ?? "");
      setState(
        produce((draft) => {
          if (!draft.streamingTurn) {
            return;
          }
          draft.streamingTurn.tools.push({
            callId,
            toolName: String(event["toolName"] ?? "tool"),
            arguments: (event["arguments"] as Record<string, unknown>) ?? {},
            status: "running",
            summary: "",
            outputTail: "",
            exitCode: null,
          });
        }),
      );
      return;
    }

    if (eventType === "tool_output" && state.streamingTurn) {
      const callId = String(event["callId"] ?? "");
      const chunk = String(event["chunk"] ?? "");
      setState(
        produce((draft) => {
          const tool = draft.streamingTurn?.tools.find((entry) => entry.callId === callId);
          if (tool) {
            tool.outputTail = (tool.outputTail + chunk).slice(-1200);
          }
        }),
      );
      return;
    }

    if (eventType === "tool_finished" && state.streamingTurn) {
      const callId = String(event["callId"] ?? "");
      setState(
        produce((draft) => {
          const tool = draft.streamingTurn?.tools.find((entry) => entry.callId === callId);
          if (tool) {
            tool.status = (event["status"] as "ok" | "error" | "blocked") ?? "ok";
            tool.summary = String(event["summary"] ?? "");
            tool.exitCode = typeof event["exitCode"] === "number" ? event["exitCode"] : null;
            const rawOutput = event["output"];
            if (typeof rawOutput === "string" && rawOutput.length > 0 && tool.outputTail.length === 0) {
              tool.outputTail = rawOutput.slice(-1200);
            }
          }
        }),
      );
      return;
    }

    if (eventType === "file_diff" && eventThreadId) {
      void refreshDiff(eventThreadId);
      return;
    }

    if (eventType === "turn_completed" && eventThreadId) {
      setState("streamingTurn", null);
      if (state.settings.agentSound) {
        playAgentDoneSound(
          state.settings.agentSoundPreset,
          state.settings.agentSoundCustomDataUrl,
        );
      }
      if (typeof document !== "undefined" && document.hidden) {
        const threadTitle =
          state.threads.find((entry) => entry.id === eventThreadId)?.title ?? "Thread";
        void dispatchSystemNotification({
          id: `done-${eventThreadId}-${Date.now()}`,
          title: "Finished",
          body: threadTitle,
          kind: "turn_completed",
          threadId: eventThreadId,
          hasReply: true,
          replyPlaceholder: "Send a follow-up...",
        });
      }
      void (async () => {
        const nodeResponse = await fetchThreadNodes(eventThreadId, state.activeBranchId ?? undefined);
        if (state.activeThreadId === eventThreadId) {
          setState("nodes", nodeResponse.nodes);
          syncDerivedWidgetAndQuestionState(
            eventThreadId,
            state.activeBranchId,
            nodeResponse.nodes,
          );
          extractLatestReports(nodeResponse.nodes, true);
        }
        await Promise.all([
          refreshDiff(eventThreadId),
          refreshTraces(eventThreadId),
          refreshThreads(),
        ]);
        if (state.view === "settings" && state.settingsTab === "usage") {
          void refreshUsage();
        }
        if (
          !state.interruptingThreadIds[eventThreadId] &&
          !localSubmittingThreadIds.has(eventThreadId)
        ) {
          await drainQueuedPromptsForThread(eventThreadId);
        }
      })();
      return;
    }

    if (eventType === "daemon_error") {
      setState("streamingTurn", null);
      showToast(String(event["message"] ?? "Daemon error"));
    }
  };
}
