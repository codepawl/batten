import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { basenameOfPath, battenStore } from "../state/store";
import { CloseIcon, ExternalIcon, TerminalIcon } from "./Icons";

export function TerminalDrawer() {
  const [commandInput, setCommandInput] = createSignal("");
  let scrollRef: HTMLDivElement | undefined;

  const activeThread = createMemo(() =>
    battenStore.state.threads.find((entry) => entry.id === battenStore.state.activeThreadId) ?? null,
  );

  const labelText = createMemo(() => {
    const thread = activeThread();
    if (!thread) {
      return "Terminal";
    }
    const base = basenameOfPath(thread.workingDirectory);
    return thread.workspaceMode === "auto-worktree" ? `Terminal (${base})` : `Terminal (${base})`;
  });

  createEffect(() => {
    const lineCount = battenStore.state.terminalLines.length;
    if (lineCount > 0 && scrollRef) {
      scrollRef.scrollTop = scrollRef.scrollHeight;
    }
  });

  const handleSubmit = async (event: SubmitEvent) => {
    event.preventDefault();
    const command = commandInput().trim();
    if (!command) {
      return;
    }
    setCommandInput("");
    await battenStore.runTerminal(command);
  };

  return (
    <Show when={battenStore.state.terminalOpen}>
      <section class="mx-6 mb-3 rounded-card bg-dark-surface text-dark-fg p-3 flex flex-col gap-2 shrink-0">
        <div class="flex items-center justify-between pb-1.5">
          <span class="flex items-center gap-2 font-mono text-[12px] font-medium text-dark-fg">
            <TerminalIcon class="w-3.5 h-3.5 text-dark-muted shrink-0" />
            <span>{labelText()}</span>
          </span>
          <div class="flex items-center gap-1.5">
            <Show when={battenStore.state.activeTerminalExecId}>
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
          class="font-mono text-[11.5px] leading-relaxed max-h-[140px] overflow-y-auto flex flex-col whitespace-pre-wrap break-all"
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
        </div>

        <form onSubmit={(event) => void handleSubmit(event)} class="flex items-center gap-2 pt-1.5 rounded-control bg-white/5 px-2.5 py-1.5">
          <span class="font-mono text-[11.5px] text-dark-muted">$</span>
          <input
            type="text"
            value={commandInput()}
            disabled={!activeThread()}
            onInput={(event) => setCommandInput(event.currentTarget.value)}
            placeholder={activeThread() ? "Run command (e.g. bun test)" : "Select a thread first"}
            class="flex-1 bg-transparent font-mono text-[11.5px] text-dark-fg placeholder:text-dark-muted focus:outline-none disabled:opacity-50"
          />
        </form>
      </section>
    </Show>
  );
}
