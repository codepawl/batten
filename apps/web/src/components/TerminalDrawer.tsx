import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js";
import { issueWsTicket } from "../lib/api";
import { resolveProjectDisplayDirectory } from "../lib/types";
import { basenameOfPath, battenStore } from "../state/store";
import { CloseIcon, ExternalIcon, TerminalIcon } from "./Icons";
import { type XtermController, XtermView } from "./XtermView";

type PtyStatus = "idle" | "connecting" | "connected" | "exited" | "error";

export function TerminalDrawer() {
  const [drawerHeight, setDrawerHeight] = createSignal(240);
  const [ptyId, setPtyId] = createSignal<string | null>(null);
  const [ptyStatus, setPtyStatus] = createSignal<PtyStatus>("idle");
  const [statusMessage, setStatusMessage] = createSignal<string | null>(null);
  const [ptyThreadId, setPtyThreadId] = createSignal<string | null>(null);

  let ptySocket: WebSocket | null = null;
  let xtermApi: XtermController | null = null;
  let pendingChunks: string[] = [];
  let hasReceivedPtyData = false;
  let pendingFlushTimer: number | null = null;
  let disposed = false;

  const activeThread = createMemo(() =>
    battenStore.state.threads.find((entry) => entry.id === battenStore.state.activeThreadId) ?? null,
  );

  const desiredThreadId = createMemo(() => activeThread()?.id ?? "general");

  const labelText = createMemo(() => {
    const thread = activeThread();
    if (!thread) {
      return "Terminal";
    }
    const base = basenameOfPath(resolveProjectDisplayDirectory(thread.workingDirectory));
    return `Terminal (${base})`;
  });

  const clearPendingFlushTimer = () => {
    if (pendingFlushTimer !== null) {
      window.clearTimeout(pendingFlushTimer);
      pendingFlushTimer = null;
    }
  };

  const writeOrBuffer = (chunk: string) => {
    if (!chunk) {
      return;
    }
    if (xtermApi) {
      xtermApi.write(chunk);
    } else {
      pendingChunks.push(chunk);
      if (pendingChunks.length > 200) {
        pendingChunks.splice(0, pendingChunks.length - 200);
      }
    }
  };

  const flushPendingCommandNow = () => {
    const pending = battenStore.state.pendingTerminalCommand;
    const currentPtyId = ptyId();
    if (!pending || !ptySocket || ptySocket.readyState !== WebSocket.OPEN || !currentPtyId) {
      return;
    }
    clearPendingFlushTimer();
    battenStore.consumePendingTerminalCommand(pending.id);
    const payload = pending.stageOnly ? pending.command : `${pending.command}\r`;
    ptySocket.send(
      JSON.stringify({ type: "terminal_pty_input", ptyId: currentPtyId, data: payload }),
    );
    xtermApi?.focus();
  };

  const schedulePendingCommandFlush = () => {
    if (!battenStore.state.pendingTerminalCommand || !ptyId()) {
      return;
    }
    if (hasReceivedPtyData) {
      clearPendingFlushTimer();
      pendingFlushTimer = window.setTimeout(() => {
        pendingFlushTimer = null;
        flushPendingCommandNow();
      }, 60);
      return;
    }
    if (pendingFlushTimer === null) {
      // Fallback in case the shell produces no initial banner within 400ms.
      pendingFlushTimer = window.setTimeout(() => {
        pendingFlushTimer = null;
        flushPendingCommandNow();
      }, 400);
    }
  };

  const closePtySocket = () => {
    clearPendingFlushTimer();
    const activeId = ptyId();
    if (ptySocket && activeId && ptySocket.readyState === WebSocket.OPEN) {
      try {
        ptySocket.send(JSON.stringify({ type: "terminal_pty_close", ptyId: activeId }));
      } catch {
        // Ignore already-closed socket.
      }
    }
    try {
      ptySocket?.close();
    } catch {
      // Ignore close error.
    }
    ptySocket = null;
    hasReceivedPtyData = false;
    setPtyId(null);
    setPtyThreadId(null);
    setPtyStatus("idle");
  };

  const openPtySession = async (targetThreadId: string) => {
    closePtySocket();
    pendingChunks = [];
    hasReceivedPtyData = false;
    setPtyStatus("connecting");
    setStatusMessage(null);
    setPtyThreadId(targetThreadId);
    try {
      const ticket = await issueWsTicket();
      if (disposed || !battenStore.state.terminalOpen || desiredThreadId() !== targetThreadId) {
        return;
      }
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const socket = new WebSocket(`${protocol}//${window.location.host}/ws?ticket=${ticket}`);
      ptySocket = socket;

      socket.onopen = () => {
        if (ptySocket !== socket) {
          return;
        }
        const dims = xtermApi?.getDimensions() ?? { cols: 100, rows: 24 };
        socket.send(
          JSON.stringify({
            type: "terminal_pty_open",
            threadId: targetThreadId,
            cols: dims.cols,
            rows: dims.rows,
          }),
        );
      };

      socket.onmessage = (messageEvent) => {
        if (ptySocket !== socket) {
          return;
        }
        try {
          const payload = JSON.parse(String(messageEvent.data)) as Record<string, unknown>;
          const frameType = String(payload["type"] ?? "");
          if (frameType === "terminal_pty_opened") {
            const openedId = String(payload["ptyId"] ?? "");
            setPtyId(openedId);
            setPtyStatus("connected");
            setStatusMessage(null);
            const dims = xtermApi?.fit();
            if (dims && socket.readyState === WebSocket.OPEN) {
              socket.send(
                JSON.stringify({
                  type: "terminal_pty_resize",
                  ptyId: openedId,
                  cols: dims.cols,
                  rows: dims.rows,
                }),
              );
            }
            schedulePendingCommandFlush();
          } else if (
            frameType === "terminal_pty_data" &&
            String(payload["ptyId"] ?? "") === ptyId()
          ) {
            const chunk = String(payload["chunk"] ?? "");
            if (chunk) {
              const firstChunk = !hasReceivedPtyData;
              hasReceivedPtyData = true;
              writeOrBuffer(chunk);
              if (firstChunk && battenStore.state.pendingTerminalCommand) {
                schedulePendingCommandFlush();
              }
            }
          } else if (
            frameType === "terminal_pty_exit" &&
            String(payload["ptyId"] ?? "") === ptyId()
          ) {
            const exitCode = payload["exitCode"];
            writeOrBuffer(`\r\n\x1b[2m[Process exited with code ${String(exitCode ?? "?")}]\x1b[0m\r\n`);
            setPtyId(null);
            setPtyStatus("exited");
            setStatusMessage(`Exited (${String(exitCode ?? "?")})`);
          } else if (frameType === "terminal_pty_error") {
            const message = String(payload["error"] ?? "Failed to open terminal");
            setPtyStatus("error");
            setStatusMessage(message);
            writeOrBuffer(`\r\n\x1b[31m${message}\x1b[0m\r\n`);
          }
        } catch {
          // Ignore malformed WS frames.
        }
      };

      socket.onclose = () => {
        if (ptySocket === socket) {
          ptySocket = null;
          setPtyId(null);
          if (ptyStatus() === "connected" || ptyStatus() === "connecting") {
            setPtyStatus("exited");
            setStatusMessage("Disconnected");
          }
        }
      };
    } catch {
      if (!disposed) {
        setPtyStatus("error");
        setStatusMessage("Failed to connect");
      }
    }
  };

  createEffect(() => {
    const open = battenStore.state.terminalOpen;
    const threadId = desiredThreadId();
    if (open) {
      if (!ptySocket || (ptyThreadId() !== null && ptyThreadId() !== threadId)) {
        xtermApi?.clear();
        void openPtySession(threadId);
      }
    } else if (ptySocket) {
      closePtySocket();
      xtermApi = null;
      pendingChunks = [];
    }
  });

  createEffect(() => {
    const pending = battenStore.state.pendingTerminalCommand;
    if (!pending || !battenStore.state.terminalOpen) {
      return;
    }
    if (ptyStatus() === "connected" && ptyId() && ptyThreadId() === desiredThreadId()) {
      schedulePendingCommandFlush();
    } else if (ptyStatus() === "exited" || ptyStatus() === "error") {
      void openPtySession(desiredThreadId());
    }
  });

  onCleanup(() => {
    disposed = true;
    closePtySocket();
    xtermApi = null;
    pendingChunks = [];
  });

  const handleTerminalData = (data: string) => {
    const activeId = ptyId();
    if (ptySocket && activeId && ptySocket.readyState === WebSocket.OPEN) {
      ptySocket.send(JSON.stringify({ type: "terminal_pty_input", ptyId: activeId, data }));
    }
  };

  const handleTerminalResize = (cols: number, rows: number) => {
    const activeId = ptyId();
    if (ptySocket && activeId && ptySocket.readyState === WebSocket.OPEN) {
      ptySocket.send(
        JSON.stringify({ type: "terminal_pty_resize", ptyId: activeId, cols, rows }),
      );
    }
  };

  const handleTerminalReady = (api: XtermController) => {
    xtermApi = api;
    if (pendingChunks.length > 0) {
      for (const chunk of pendingChunks) {
        api.write(chunk);
      }
      pendingChunks = [];
    }
    const dims = api.getDimensions();
    handleTerminalResize(dims.cols, dims.rows);
    api.focus();
  };

  const handleSendInterrupt = () => {
    const activeId = ptyId();
    if (ptySocket && activeId && ptySocket.readyState === WebSocket.OPEN) {
      ptySocket.send(JSON.stringify({ type: "terminal_pty_interrupt", ptyId: activeId }));
      xtermApi?.focus();
    }
  };

  const handleRestart = () => {
    xtermApi?.clear();
    void openPtySession(desiredThreadId());
  };

  const handleResizeStart = (event: PointerEvent) => {
    const startY = event.clientY;
    const startHeight = drawerHeight();
    const onMove = (moveEvent: PointerEvent) => {
      const next = Math.max(140, Math.min(560, startHeight + (startY - moveEvent.clientY)));
      setDrawerHeight(next);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  return (
    <Show when={battenStore.state.terminalOpen}>
      <section class="mx-6 mb-3 rounded-card border border-line bg-surface text-fg px-3 pt-2.5 pb-2 flex flex-col gap-1.5 shrink-0 relative">
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize terminal height"
          title="Drag to resize terminal height"
          onPointerDown={handleResizeStart}
          class="group absolute inset-x-4 -top-1.5 h-3 cursor-row-resize flex items-center justify-center touch-none"
        >
          <span
            aria-hidden="true"
            class="w-10 h-1 rounded-pill bg-line group-hover:bg-muted transition-colors"
          />
        </div>
        <div class="flex items-center justify-between pb-1 gap-2">
          <div class="flex items-center gap-1.5 text-[12px] font-medium text-fg min-w-0">
            <TerminalIcon class="w-3.5 h-3.5 text-muted shrink-0" />
            <span class="truncate">{labelText()}</span>
            <Show when={ptyStatus() === "connecting"}>
              <span class="text-[11px] font-normal text-muted shrink-0">Connecting...</span>
            </Show>
            <Show when={statusMessage()}>
              <span class="text-[11px] font-normal text-muted shrink-0 truncate">
                {statusMessage()}
              </span>
            </Show>
          </div>
          <div class="flex items-center gap-1 shrink-0">
            <Show when={ptyStatus() === "exited" || ptyStatus() === "error"}>
              <button
                type="button"
                onClick={handleRestart}
                class="rounded-pill border border-line px-2 py-0.5 text-[11px] text-fg hover:bg-surface-hover transition-colors"
              >
                Restart
              </button>
            </Show>
            <Show when={ptyId()}>
              <button
                type="button"
                onClick={handleSendInterrupt}
                class="rounded-pill border border-line px-2 py-0.5 text-[11px] text-muted hover:text-fg hover:bg-surface-hover transition-colors whitespace-nowrap"
                title="Send Ctrl+C"
              >
                Ctrl+C
              </button>
            </Show>
            <button
              type="button"
              onClick={() => xtermApi?.clear()}
              class="rounded-pill border border-line px-2 py-0.5 text-[11px] text-muted hover:text-fg hover:bg-surface-hover transition-colors whitespace-nowrap"
            >
              Clear
            </button>
            <button
              type="button"
              aria-label="Open external terminal"
              title="Open external terminal"
              onClick={() => void battenStore.triggerOpenExternal("terminal")}
              class="w-6 h-6 rounded-control text-muted hover:text-fg hover:bg-surface-hover flex items-center justify-center transition-colors"
            >
              <ExternalIcon class="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              aria-label="Close terminal"
              title="Close terminal"
              onClick={() => battenStore.setState("terminalOpen", false)}
              class="w-6 h-6 rounded-control text-muted hover:text-fg hover:bg-surface-hover flex items-center justify-center transition-colors"
            >
              <CloseIcon class="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div
          style={{ height: `${drawerHeight()}px`, "min-height": "120px" }}
          class="flex flex-col w-full min-h-0"
          onClick={() => xtermApi?.focus()}
        >
          <XtermView
            onData={handleTerminalData}
            onResize={handleTerminalResize}
            onReady={handleTerminalReady}
          />
        </div>
      </section>
    </Show>
  );
}
