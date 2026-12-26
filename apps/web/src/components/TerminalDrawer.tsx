import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { issueWsTicket } from "../lib/api";
import { resolveProjectDisplayDirectory } from "../lib/types";
import { basenameOfPath, battenStore } from "../state/store";
import { CloseIcon, ExternalIcon, TerminalIcon } from "./Icons";

function stripAnsiCodes(input: string): string {
  // Strip CSI/OSC ANSI escape sequences for crisp monochrome rendering in fallback/pipe mode.
  return input.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g, "");
}

export function TerminalDrawer() {
  const [commandInput, setCommandInput] = createSignal("");
  const [interactiveMode, setInteractiveMode] = createSignal(false);
  const [ptyLines, setPtyLines] = createSignal<string[]>([]);
  const [ptyId, setPtyId] = createSignal<string | null>(null);
  const [drawerHeight, setDrawerHeight] = createSignal(180);
  let scrollRef: HTMLDivElement | undefined;
  let ptySocket: WebSocket | null = null;

  const activeThread = createMemo(() =>
    battenStore.state.threads.find((entry) => entry.id === battenStore.state.activeThreadId) ?? null,
  );

  const labelText = createMemo(() => {
    const thread = activeThread();
    if (!thread) {
      return interactiveMode() ? "Interactive shell" : "Terminal";
    }
    const base = basenameOfPath(resolveProjectDisplayDirectory(thread.workingDirectory));
    return interactiveMode() ? `Shell (${base})` : `Terminal (${base})`;
  });

  const closePtySocket = () => {
    if (ptySocket && ptyId()) {
      try {
        ptySocket.send(JSON.stringify({ type: "terminal_pty_close", ptyId: ptyId() }));
      } catch {
        // Ignore closed socket.
      }
    }
    ptySocket?.close();
    ptySocket = null;
    setPtyId(null);
  };

  const openPtySession = async () => {
    closePtySocket();
    setPtyLines(["Connecting interactive shell..."]);
    try {
      const ticket = await issueWsTicket();
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const socket = new WebSocket(`${protocol}//${window.location.host}/ws?ticket=${ticket}`);
      ptySocket = socket;
      socket.onopen = () => {
        socket.send(
          JSON.stringify({
            type: "terminal_pty_open",
            threadId: activeThread()?.id ?? "general",
            cols: 100,
            rows: 24,
          }),
        );
      };
      socket.onmessage = (messageEvent) => {
        try {
          const payload = JSON.parse(String(messageEvent.data)) as Record<string, unknown>;
          if (payload["type"] === "terminal_pty_opened") {
            setPtyId(String(payload["ptyId"] ?? ""));
            setPtyLines([`Connected (${String(payload["shell"] ?? "shell")})`]);
          } else if (
            payload["type"] === "terminal_pty_data" &&
            String(payload["ptyId"] ?? "") === ptyId()
          ) {
            const clean = stripAnsiCodes(String(payload["chunk"] ?? ""));
            if (clean) {
              setPtyLines((previous) => [...previous.slice(-800), clean]);
            }
          } else if (
            payload["type"] === "terminal_pty_exit" &&
            String(payload["ptyId"] ?? "") === ptyId()
          ) {
            setPtyLines((previous) => [
              ...previous,
              `Shell exited (code ${String(payload["exitCode"] ?? "?")})`,
            ]);
            setPtyId(null);
          }
        } catch {
          // Ignore malformed WS frames.
        }
      };
      socket.onclose = () => {
        if (ptySocket === socket) {
          ptySocket = null;
          setPtyId(null);
        }
      };
    } catch {
      setPtyLines(["Failed to open interactive shell."]);
    }
  };

  createEffect(() => {
    const open = battenStore.state.terminalOpen;
    const isInteractive = interactiveMode();
    if (open && isInteractive && !ptySocket) {
      void openPtySession();
    } else if ((!open || !isInteractive) && ptySocket) {
      closePtySocket();
    }
  });

  onCleanup(() => {
    closePtySocket();
  });

  createEffect(() => {
    void battenStore.state.terminalLines.length;
    void ptyLines().length;
    if (scrollRef) {
      scrollRef.scrollTop = scrollRef.scrollHeight;
    }
  });

  const handleSubmit = async (event: SubmitEvent) => {
    event.preventDefault();
    const command = commandInput();
    if (!command.trim() && !interactiveMode()) {
      return;
    }
    setCommandInput("");
    if (interactiveMode() && ptySocket && ptyId()) {
      setPtyLines((previous) => [...previous.slice(-800), `$ ${command}\n`]);
      ptySocket.send(
        JSON.stringify({ type: "terminal_pty_input", ptyId: ptyId(), data: `${command}\n` }),
      );
      return;
    }
    await battenStore.runTerminal(command.trim());
  };

  const handleSendInterrupt = () => {
    if (ptySocket && ptyId()) {
      ptySocket.send(JSON.stringify({ type: "terminal_pty_interrupt", ptyId: ptyId() }));
    }
  };

  const handleResizeStart = (event: PointerEvent) => {
    const startY = event.clientY;
    const startHeight = drawerHeight();
    const onMove = (moveEvent: PointerEvent) => {
      const next = Math.max(100, Math.min(460, startHeight + (startY - moveEvent.clientY)));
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
      <section class="mx-6 mb-3 rounded-card bg-dark-surface text-dark-fg p-3 flex flex-col gap-2 shrink-0 relative">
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
            class="w-10 h-1 rounded-pill bg-dark-line group-hover:bg-dark-muted transition-colors"
          />
        </div>
        <div class="flex items-center justify-between pb-1.5 gap-2">
          <span class="flex items-center gap-2 font-mono text-[12px] font-medium text-dark-fg min-w-0 truncate">
            <TerminalIcon class="w-3.5 h-3.5 text-dark-muted shrink-0" />
            <span class="truncate">{labelText()}</span>
          </span>
          <div class="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setInteractiveMode((previous) => !previous)}
              class={`rounded-pill border px-2.5 py-0.5 text-[11px] transition-colors ${
                interactiveMode()
                  ? "border-dark-fg/40 bg-white/10 text-dark-fg"
                  : "border-dark-line text-dark-muted hover:text-dark-fg"
              }`}
            >
              {interactiveMode() ? "Interactive" : "Runner"}
            </button>
            <Show when={interactiveMode() && ptyId()}>
              <button
                type="button"
                onClick={handleSendInterrupt}
                class="rounded-pill border border-dark-line px-2 py-0.5 text-[11px] text-dark-muted hover:text-dark-fg transition-colors"
              >
                Ctrl+C
              </button>
            </Show>
            <Show when={!interactiveMode() && battenStore.state.activeTerminalExecId}>
              <button
                type="button"
                onClick={() => void battenStore.killTerminal()}
                class="rounded-pill border border-dark-line px-2.5 py-0.5 text-[11px] text-dark-muted hover:text-dark-fg transition-colors"
              >
                Stop
              </button>
            </Show>
            <button
              type="button"
              onClick={() => {
                if (interactiveMode()) {
                  setPtyLines([]);
                } else {
                  battenStore.setState("terminalLines", []);
                }
              }}
              class="rounded-pill border border-dark-line px-2 py-0.5 text-[11px] text-dark-muted hover:text-dark-fg transition-colors"
            >
              Clear
            </button>
            <button
              type="button"
              onClick={() => void battenStore.triggerOpenExternal("terminal")}
              class="rounded-pill border border-dark-line px-2.5 py-0.5 text-[11px] text-dark-muted hover:text-dark-fg flex items-center gap-1 transition-colors"
            >
              <span>External</span>
              <ExternalIcon class="w-3 h-3 shrink-0" />
            </button>
            <button
              type="button"
              aria-label="Close terminal"
              onClick={() => battenStore.setState("terminalOpen", false)}
              class="w-6 h-6 rounded-control text-dark-muted hover:text-dark-fg flex items-center justify-center transition-colors"
            >
              <CloseIcon class="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div
          ref={scrollRef}
          style={{ "max-height": `${drawerHeight()}px`, "min-height": "84px" }}
          class="font-mono text-[11.5px] leading-[1.45] py-1.5 px-1 overflow-y-auto flex flex-col whitespace-pre-wrap break-all select-text"
        >
          <Show
            when={!interactiveMode()}
            fallback={
              <Show
                when={ptyLines().length > 0}
                fallback={<span class="text-dark-muted">Interactive shell ready.</span>}
              >
                <For each={ptyLines()}>
                  {(chunk) => <span class="text-dark-fg">{chunk}</span>}
                </For>
              </Show>
            }
          >
            <Show
              when={battenStore.state.terminalLines.length > 0}
              fallback={
                <span class="text-dark-muted">
                  {activeThread() ? "Ready. Run a command below." : "Open a thread to run commands."}
                </span>
              }
            >
              <For each={battenStore.state.terminalLines}>
                {(line) => (
                  <span
                    class={
                      line.stream === "cmd"
                        ? "text-dark-muted"
                        : line.stream === "stderr"
                          ? "text-bad"
                          : line.stream === "system"
                            ? "text-dark-ok"
                            : "text-dark-fg"
                    }
                  >
                    {line.text}
                  </span>
                )}
              </For>
            </Show>
          </Show>
        </div>

        <form onSubmit={(event) => void handleSubmit(event)} class="flex items-center gap-2 pt-1.5 rounded-control bg-white/5 px-2.5 py-1.5">
          <span class="font-mono text-[11.5px] text-dark-muted">$</span>
          <input
            type="text"
            value={commandInput()}
            disabled={!interactiveMode() && !activeThread()}
            onInput={(event) => setCommandInput(event.currentTarget.value)}
            placeholder={
              interactiveMode()
                ? "Send input to interactive shell..."
                : activeThread()
                  ? "Run command (e.g. bun test)"
                  : "Select a thread first"
            }
            class="flex-1 bg-transparent font-mono text-[11.5px] text-dark-fg placeholder:text-dark-muted focus:outline-none disabled:opacity-50"
          />
        </form>
      </section>
    </Show>
  );
}
