import { formatProviderDisplayName } from "@batten/protocol";
import { createMemo, Show } from "solid-js";
import { battenStore } from "../state/store";
import { PlugIcon } from "./Icons";
import { ProjectContextBar } from "./ProjectContextBar";
import { PromptComposer } from "./PromptComposer";

export function NewThreadView() {
  const readyStatuses = createMemo(() =>
    (battenStore.state.providers?.statuses ?? []).filter((entry) => entry.ready),
  );
  const readyCount = createMemo(() => readyStatuses().length);
  const activeLocalCliProvider = createMemo(() => {
    const selectedId = battenStore.state.selectedProfileId;
    const selected =
      readyStatuses().find((entry) => entry.profile.id === selectedId) ??
      readyStatuses()[0] ??
      null;
    if (!selected || selected.profile.driver === "native-llm") {
      return null;
    }
    return formatProviderDisplayName(selected.profile);
  });

  return (
    <main class="flex-1 bg-surface rounded-viewport border border-line relative flex flex-col shadow-viewport overflow-hidden min-w-0">
      <div class="flex-1 w-full flex flex-col items-center justify-center pb-24 px-4 sm:px-8 min-h-0">
        <div class="w-full max-w-[var(--batten-chat-width,680px)] flex flex-col items-center gap-5 min-w-0">
          <h1 class="text-[24px] sm:text-[28px] font-medium tracking-tight text-fg text-balance text-center">
            What are we working on?
          </h1>

          <div class="w-full rounded-[22px] border border-line bg-surface-2/65 p-1 shadow-viewport flex flex-col">
            <ProjectContextBar />
            <PromptComposer
              placement="bottom"
              autoFocus
              workingDirectory={() => battenStore.state.newThreadDirectory}
            />
          </div>

          <Show when={readyCount() > 0 && activeLocalCliProvider()}>
            {(providerName) => (
              <p class="text-[12px] text-muted text-center">
                Using locally detected CLI ({providerName()}).{" "}
                <button
                  type="button"
                  onClick={() => battenStore.openSettings("providers")}
                  class="inline-flex items-center min-h-[24px] px-0.5 text-fg hover:underline font-medium"
                >
                  Manage providers
                </button>
              </p>
            )}
          </Show>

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
    </main>
  );
}
