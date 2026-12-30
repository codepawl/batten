import type { DaemonContext, WsConnectionData } from "../types";

export function createWebsocketHandlers(
  ctx: DaemonContext,
): Bun.WebSocketHandler<WsConnectionData> {
  const { config, state, services, ops } = ctx;

  return {
    open(socket) {
      state.connectedSockets.add(socket);
      socket.send(
        JSON.stringify({
          type: "daemon_hello",
          connectedAt: socket.data.connectedAt,
        }),
      );
      services.scheduler.setAppOpenState(true, state.currentSettings.backgroundCronWhenClosed);
    },
    message(socket, rawMessage) {
      const text =
        typeof rawMessage === "string"
          ? rawMessage
          : new TextDecoder().decode(rawMessage);
      if (text === "ping") {
        socket.send(JSON.stringify({ type: "pong" }));
        return;
      }
      if (!text.startsWith("{")) {
        return;
      }
      try {
        const frame = JSON.parse(text) as Record<string, unknown>;
        const frameType = String(frame["type"] ?? "");
        if (frameType === "terminal_pty_open") {
          const threadId = String(frame["threadId"] ?? "general");
          const thread = services.store.getThread(threadId);
          const cwd = thread?.workingDirectory ?? config.defaultScratchDirectory;
          try {
            let openedPtyId = "";
            const record = services.ptyManager.open(threadId, {
              cwd,
              cols: typeof frame["cols"] === "number" ? frame["cols"] : 100,
              rows: typeof frame["rows"] === "number" ? frame["rows"] : 28,
              env: ops.resolveEffectiveEnv(),
              onData: (chunk) => {
                if (!openedPtyId) {
                  return;
                }
                try {
                  socket.send(
                    JSON.stringify({
                      type: "terminal_pty_data",
                      threadId,
                      ptyId: openedPtyId,
                      chunk,
                    }),
                  );
                } catch {
                  // Socket closed while chunk was in flight.
                }
              },
              onExit: (exitCode) => {
                if (openedPtyId) {
                  ops.releaseSocketPty(socket, openedPtyId);
                }
                try {
                  socket.send(
                    JSON.stringify({
                      type: "terminal_pty_exit",
                      threadId,
                      ptyId: openedPtyId,
                      exitCode,
                    }),
                  );
                } catch {
                  // Socket already closed.
                }
              },
            });
            openedPtyId = record.ptyId;
            let owned = state.socketPtyIds.get(socket);
            if (!owned) {
              owned = new Set<string>();
              state.socketPtyIds.set(socket, owned);
            }
            owned.add(record.ptyId);
            socket.send(JSON.stringify({ type: "terminal_pty_opened", ...record }));
          } catch (error) {
            const message = error instanceof Error ? error.message : "Failed to open terminal";
            socket.send(JSON.stringify({ type: "terminal_pty_error", threadId, error: message }));
          }
        } else if (frameType === "terminal_pty_input") {
          const ptyId = String(frame["ptyId"] ?? "");
          if (state.socketPtyIds.get(socket)?.has(ptyId)) {
            services.ptyManager.write(ptyId, String(frame["data"] ?? ""));
          }
        } else if (frameType === "terminal_pty_interrupt") {
          const ptyId = String(frame["ptyId"] ?? "");
          if (state.socketPtyIds.get(socket)?.has(ptyId)) {
            services.ptyManager.sendInterrupt(ptyId);
          }
        } else if (frameType === "terminal_pty_resize") {
          const ptyId = String(frame["ptyId"] ?? "");
          if (state.socketPtyIds.get(socket)?.has(ptyId)) {
            services.ptyManager.resize(
              ptyId,
              Number(frame["cols"] ?? 100),
              Number(frame["rows"] ?? 28),
            );
          }
        } else if (frameType === "terminal_pty_close") {
          const ptyId = String(frame["ptyId"] ?? "");
          if (state.socketPtyIds.get(socket)?.has(ptyId)) {
            ops.releaseSocketPty(socket, ptyId);
            services.ptyManager.close(ptyId);
          }
        }
      } catch {
        // Ignore malformed client WS frame.
      }
    },
    close(socket) {
      const owned = state.socketPtyIds.get(socket);
      if (owned) {
        state.socketPtyIds.delete(socket);
        for (const ptyId of owned) {
          services.ptyManager.close(ptyId);
        }
      }
      state.connectedSockets.delete(socket);
      services.scheduler.setAppOpenState(
        state.connectedSockets.size > 0,
        state.currentSettings.backgroundCronWhenClosed,
      );
    },
  };
}
