import type { DaemonConfig, DaemonMutableState } from "../types";

export const BATCHABLE_EVENT_TYPES = new Set([
  "text_delta",
  "reasoning_delta",
  "tool_output",
]);

export function createBroadcaster(config: DaemonConfig, state: DaemonMutableState) {
  const sendRaw = (payload: unknown): void => {
    const serialized = JSON.stringify(payload);
    for (const socket of state.connectedSockets) {
      socket.send(serialized);
    }
  };

  const flushDeltaBatch = (): void => {
    if (state.batchTimer) {
      clearTimeout(state.batchTimer);
      state.batchTimer = null;
    }
    if (state.pendingDeltaEvents.length === 0) {
      return;
    }
    const batch = state.pendingDeltaEvents;
    state.pendingDeltaEvents = [];
    if (batch.length === 1) {
      sendRaw(batch[0]);
    } else {
      sendRaw({ type: "event_batch", events: batch });
    }
  };

  const broadcast = (event: unknown): void => {
    const eventType =
      event && typeof event === "object"
        ? String((event as { type?: unknown }).type ?? "")
        : "";
    if (config.wsBatchMs > 0 && BATCHABLE_EVENT_TYPES.has(eventType)) {
      state.pendingDeltaEvents.push(event);
      if (!state.batchTimer) {
        state.batchTimer = setTimeout(flushDeltaBatch, config.wsBatchMs);
      }
      return;
    }
    flushDeltaBatch();
    sendRaw(event);
  };

  return { sendRaw, flushDeltaBatch, broadcast };
}
