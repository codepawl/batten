import { formatModelDisplayName } from "@batten/protocol";
import { createEffect, createMemo, onMount, Show } from "solid-js";
import { battenStore } from "../state/store";
import {
  ArrowUpIcon,
  ChevronDownIcon,
  PlugIcon,
  PlusIcon,
} from "./Icons";
import { ModelEffortPopover, QuickAddMcpPopover } from "./Overlays";
import { ProjectContextBar } from "./ProjectContextBar";
import { ProviderLogo } from "./ProviderLogo";
import { TerminalDrawer } from "./TerminalDrawer";

const EFFORT_LABELS: Record<string, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Max",
  max: "Max",
  ultra: "Max",
  persistent: "Max",
};

export function NewThreadView() {
  let quickAddButtonRef: HTMLButtonElement | undefined;
  let modelButtonRef: HTMLButtonElement | undefined;
  let textareaRef: HTMLTextAreaElement | undefined;

  const autoResizeTextarea = () => {
    if (!textareaRef) {
      return;
    }
    textareaRef.style.height = "auto";
    textareaRef.style.height = `${Math.min(160, textareaRef.scrollHeight)}px`;
  };

  onMount(() => {
    queueMicrotask(() => {
      textareaRef?.focus();
    });
  });

  createEffect(() => {
    if (battenStore.state.composerDraft === "" && textareaRef) {
      textareaRef.style.height = "auto";
    }
  });

  const readyCount = createMemo(
    () => (battenStore.state.providers?.statuses ?? []).filter((entry) => entry.ready).length,
  );

  const activeProfile = createMemo(
    () =>
      (battenStore.state.providers?.profiles ?? []).find(
        (entry) => entry.id === battenStore.state.selectedProfileId,
      ) ?? null,
  );

  const activeModelLabel = createMemo(() => {
    const model = battenStore.state.selectedModel;
    if (model) {
      return formatModelDisplayName(model);
    }
    return "Select AI";
  });

  return (
    <main class="flex-1 bg-surface rounded-viewport border border-line relative flex flex-col shadow-viewport overflow-hidden min-w-0">
      <div class="flex-1 w-full flex flex-col items-center justify-center pb-24 px-4 sm:px-8 min-h-0">
      <div class="w-full max-w-[640px] flex flex-col items-center gap-5 min-w-0">
        <h1 class="text-[24px] sm:text-[28px] font-medium tracking-tight text-fg text-balance text-center">
          What are we working on?
        </h1>

        <div class="w-full rounded-[22px] border border-line bg-surface-2/65 p-1 shadow-viewport flex flex-col">
          <ProjectContextBar />
          <div class="w-full rounded-composer border border-line/70 bg-surface px-4 pt-3.5 pb-2.5 flex flex-col gap-2 relative">
            <textarea
              ref={textareaRef}
              rows={2}
              aria-label="Message prompt"
              value={battenStore.state.composerDraft}
              onInput={(event) => {
                battenStore.setState("composerDraft", event.currentTarget.value);
                autoResizeTextarea();
              }}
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
                    battenStore.closeAllPopovers(next ? "quickAdd" : undefined);
                    battenStore.setState("quickAddOpen", next);
                  }}
                  class="w-7 h-7 rounded-pill bg-surface-2 hover:bg-surface-hover text-fg flex items-center justify-center transition-colors"
                >
                  <PlusIcon class="w-4 h-4" />
                </button>
              </div>

              <div class="flex items-center gap-2">
                <button
                  ref={modelButtonRef}
                  type="button"
                  aria-label="Model and effort"
                  aria-expanded={battenStore.state.modelPopoverOpen}
                  onClick={() => {
                    const next = !battenStore.state.modelPopoverOpen;
                    battenStore.closeAllPopovers(next ? "model" : undefined);
                    battenStore.setState("modelPopoverOpen", next);
                  }}
                  class="rounded-pill px-2.5 py-1 text-[12px] text-muted hover:text-fg hover:bg-surface-2 flex items-center gap-1.5 transition-colors"
                >
                  <Show when={activeProfile()}>
                    {(profile) => (
                      <ProviderLogo profile={profile()} class="w-3.5 h-3.5 text-fg shrink-0" />
                    )}
                  </Show>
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
