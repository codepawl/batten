import { formatModelDisplayName } from "@batten/protocol";
import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js";
import { attachDismissHandlers } from "../lib/dismiss";
import type { WorkspaceMode } from "../lib/types";
import { basenameOfPath, battenStore } from "../state/store";
import {
  ArrowUpIcon,
  ChevronDownIcon,
  FolderIcon,
  PlugIcon,
  PlusIcon,
} from "./Icons";
import { ModelEffortPopover, QuickAddMcpPopover } from "./Overlays";
import { TerminalDrawer } from "./TerminalDrawer";

const MODE_LABELS: Record<WorkspaceMode, string> = {
  direct: "Direct",
  "auto-worktree": "Worktree",
  "undo-snapshot": "Snapshot",
};

const EFFORT_LABELS: Record<string, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "High",
  max: "Max",
  ultra: "Max",
  persistent: "Max",
};

export function NewThreadView() {
  const [projectPickerOpen, setProjectPickerOpen] = createSignal(false);
  let projectButtonRef: HTMLButtonElement | undefined;
  let projectMenuRef: HTMLDivElement | undefined;
  let quickAddButtonRef: HTMLButtonElement | undefined;
  let modelButtonRef: HTMLButtonElement | undefined;

  createEffect(() => {
    if (!projectPickerOpen()) {
      return;
    }
    const cleanup = attachDismissHandlers(
      () => [projectButtonRef, projectMenuRef],
      () => setProjectPickerOpen(false),
    );
    onCleanup(cleanup);
  });

  const readyCount = createMemo(
    () => (battenStore.state.providers?.statuses ?? []).filter((entry) => entry.ready).length,
  );

  const activeModelLabel = createMemo(() => {
    const model = battenStore.state.selectedModel;
    if (model) {
      return formatModelDisplayName(model);
    }
    return "Select AI";
  });

  const projectLabel = createMemo(() => {
    if (battenStore.state.newThreadDirectory.trim()) {
      return basenameOfPath(battenStore.state.newThreadDirectory);
    }
    return "Choose folder";
  });

  return (
    <main class="flex-1 bg-surface rounded-viewport border border-line relative flex flex-col shadow-viewport overflow-hidden min-w-0">
      <div class="flex-1 w-full flex flex-col items-center justify-center pb-24 px-4 sm:px-8 min-h-0">
      <div class="w-full max-w-[640px] flex flex-col items-center gap-5 min-w-0">
        <h1 class="text-[24px] sm:text-[28px] font-medium tracking-tight text-fg text-balance text-center">
          What are we working on?
        </h1>

        <div class="w-full rounded-composer border border-line bg-surface px-4 pt-3.5 pb-2.5 shadow-viewport flex flex-col gap-2 relative">
          <textarea
            rows={2}
            value={battenStore.state.composerDraft}
            onInput={(event) => battenStore.setState("composerDraft", event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void battenStore.submitPrompt();
              }
            }}
            placeholder="Message batten...  (/checks, /review, @file)"
            class="w-full resize-none bg-transparent text-[13.5px] text-fg placeholder:text-subtle focus:outline-none min-h-6"
          />

          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-1.5 sm:gap-2 min-w-0">
              <button
                ref={quickAddButtonRef}
                type="button"
                aria-label="Add context"
                aria-expanded={battenStore.state.quickAddOpen}
                onClick={() => {
                  const next = !battenStore.state.quickAddOpen;
                  setProjectPickerOpen(false);
                  battenStore.closeAllPopovers(next ? "quickAdd" : undefined);
                  battenStore.setState("quickAddOpen", next);
                }}
                class="w-7 h-7 rounded-pill bg-surface-2 hover:bg-surface-hover text-fg flex items-center justify-center transition-colors"
              >
                <PlusIcon class="w-4 h-4" />
              </button>

              <div class="relative">
                <button
                  ref={projectButtonRef}
                  type="button"
                  aria-label="Select project and worktree"
                  aria-expanded={projectPickerOpen()}
                  onClick={() => {
                    const next = !projectPickerOpen();
                    battenStore.closeAllPopovers();
                    setProjectPickerOpen(next);
                  }}
                  class="rounded-pill px-2.5 py-1 text-[12px] text-muted hover:text-fg hover:bg-surface-2 flex items-center gap-1.5 transition-colors"
                >
                  <FolderIcon class="w-3.5 h-3.5 text-muted" />
                  <span class="font-medium text-fg">{projectLabel()}</span>
                  <span class="text-line">/</span>
                  <span>{MODE_LABELS[battenStore.state.newThreadWorkspaceMode]}</span>
                  <ChevronDownIcon class="w-3 h-3" />
                </button>
                <Show when={projectPickerOpen()}>
                  <div
                    ref={projectMenuRef}
                    class="absolute left-0 top-9 z-40 w-80 rounded-card bg-surface/95 backdrop-blur-[14px] border border-glass-border ring-1 ring-glass-ring shadow-glass p-3 flex flex-col gap-2.5"
                  >
                    <div class="flex flex-col gap-1">
                      <label class="text-[11.5px] font-medium text-subtle">Workspace folder</label>
                      <input
                        type="text"
                        value={battenStore.state.newThreadDirectory}
                        onInput={(event) => battenStore.setState("newThreadDirectory", event.currentTarget.value)}
                        placeholder="Path to project directory"
                        class="h-8 rounded-control border border-line bg-surface px-2.5 font-mono text-[12px] text-fg focus:outline-none focus:border-fg"
                      />
                    </div>
                    <div class="flex flex-col gap-1">
                      <span class="text-[11.5px] font-medium text-subtle">Workspace mode</span>
                      <div class="grid grid-cols-3 gap-1">
                        {(["direct", "auto-worktree", "undo-snapshot"] as WorkspaceMode[]).map((mode) => (
                          <button
                            type="button"
                            onClick={() => {
                              battenStore.setState("newThreadWorkspaceMode", mode);
                              setProjectPickerOpen(false);
                            }}
                            class={`rounded-control px-2 py-1 text-[12px] transition-colors ${
                              battenStore.state.newThreadWorkspaceMode === mode
                                ? "bg-action text-action-fg font-medium"
                                : "bg-surface-2 text-fg hover:bg-surface-hover"
                            }`}
                          >
                            {MODE_LABELS[mode]}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </Show>
              </div>
            </div>

            <div class="flex items-center gap-2">
              <button
                ref={modelButtonRef}
                type="button"
                aria-expanded={battenStore.state.modelPopoverOpen}
                onClick={() => {
                  const next = !battenStore.state.modelPopoverOpen;
                  setProjectPickerOpen(false);
                  battenStore.closeAllPopovers(next ? "model" : undefined);
                  battenStore.setState("modelPopoverOpen", next);
                }}
                class="rounded-pill px-2.5 py-1 text-[12px] text-muted hover:text-fg hover:bg-surface-2 flex items-center gap-1.5 transition-colors"
              >
                <span class="font-medium text-fg">{activeModelLabel()}</span>
                <span>{EFFORT_LABELS[battenStore.state.selectedEffort] ?? "Medium"}</span>
                <ChevronDownIcon class="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                aria-label="Send message"
                onClick={() => void battenStore.submitPrompt()}
                class="w-7 h-7 rounded-pill bg-action text-action-fg flex items-center justify-center hover:opacity-90 transition-opacity"
              >
                <ArrowUpIcon class="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
          <Show when={battenStore.state.quickAddOpen}>
            <QuickAddMcpPopover anchorEl={() => quickAddButtonRef} placement="bottom" />
          </Show>
          <Show when={battenStore.state.modelPopoverOpen}>
            <ModelEffortPopover anchorEl={() => modelButtonRef} placement="bottom" />
          </Show>
        </div>

        <Show when={battenStore.state.providers && readyCount() === 0}>
          <div class="w-full rounded-card border border-dashed border-line bg-surface px-4 py-3 flex items-center justify-between gap-3">
            <div class="flex items-center gap-3 min-w-0">
              <PlugIcon class="w-4 h-4 text-muted shrink-0" />
              <div class="flex flex-col gap-0.5 min-w-0">
                <span class="text-[13px] font-medium text-fg">No AI connected yet</span>
                <span class="text-[12px] text-muted">
                  Connect Antigravity, Codex, Claude Code, or Ollama to start.
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => battenStore.openSettings("providers")}
              class="rounded-pill bg-surface-2 hover:bg-surface-hover px-3 py-1.5 text-[12px] font-medium text-fg transition-colors shrink-0"
            >
              Open Settings
            </button>
          </div>
        </Show>
      </div>
      </div>
      <TerminalDrawer />
    </main>
  );
}
