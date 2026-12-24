import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import {
  fetchContextBudget,
  fetchProjectConfig,
  updateProjectConfig,
} from "../lib/api";
import type { ContextBudgetReport, ProjectConfig } from "../lib/types";
import { basenameOfPath, battenStore } from "../state/store";

export function ProjectSettingsPanel() {
  const activeThreadDirectory = createMemo(() => {
    const thread = battenStore.state.threads.find(
      (entry) => entry.id === battenStore.state.activeThreadId,
    );
    return thread && !battenStore.isScratchDirectory(thread.workingDirectory)
      ? thread.workingDirectory
      : "";
  });

  const projectOptions = createMemo(() => {
    const seen = new Map<string, string>();
    const activeDir = activeThreadDirectory();
    if (activeDir) {
      seen.set(activeDir, basenameOfPath(activeDir));
    }
    for (const project of battenStore.state.knownProjects) {
      if (!seen.has(project.path)) {
        seen.set(project.path, project.name || basenameOfPath(project.path));
      }
    }
    return [
      ...Array.from(seen.entries()).map(([directory, label]) => ({ directory, label })),
      { directory: "general", label: "General" },
    ];
  });

  const [selectedDirectory, setSelectedDirectory] = createSignal(
    battenStore.state.settingsProjectDirectory || activeThreadDirectory() || "general",
  );
  const [config, setConfig] = createSignal<ProjectConfig | null>(null);
  const [instructions, setInstructions] = createSignal("");
  const [readRepoAgentsMd, setReadRepoAgentsMd] = createSignal(false);
  const [budget, setBudget] = createSignal<ContextBudgetReport | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [saving, setSaving] = createSignal(false);

  const loadForDirectory = async (directory: string) => {
    setLoading(true);
    try {
      const [configRes, budgetRes] = await Promise.all([
        fetchProjectConfig(directory),
        fetchContextBudget(directory === "general" ? undefined : directory),
      ]);
      setConfig(configRes.config);
      setInstructions(configRes.config.instructions);
      setReadRepoAgentsMd(configRes.config.readRepoAgentsMd);
      setBudget(budgetRes.report);
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : "Failed to load project config");
    } finally {
      setLoading(false);
    }
  };

  createEffect(() => {
    const externalDir = battenStore.state.settingsProjectDirectory;
    if (externalDir && externalDir !== selectedDirectory()) {
      setSelectedDirectory(externalDir);
    }
  });

  createEffect(() => {
    void loadForDirectory(selectedDirectory());
  });

  const handleSave = async () => {
    setSaving(true);
    try {
      const { config: updated } = await updateProjectConfig({
        directory: selectedDirectory(),
        instructions: instructions(),
        readRepoAgentsMd: readRepoAgentsMd(),
      });
      setConfig(updated);
      const { report } = await fetchContextBudget(
        selectedDirectory() === "general" ? undefined : selectedDirectory(),
      );
      setBudget(report);
      battenStore.showToast("Saved project settings");
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : "Failed to save project config");
    } finally {
      setSaving(false);
    }
  };

  const budgetUsagePercent = createMemo(() => {
    const report = budget();
    if (!report || report.budgetTokens <= 0) {
      return 0;
    }
    return Math.min(100, Math.round((report.totalTokens / report.budgetTokens) * 100));
  });

  return (
    <div class="flex flex-col gap-5 max-w-[720px]">
      <div class="flex flex-col gap-1">
        <h2 class="text-[20px] font-semibold tracking-[-0.02em] text-fg">Project & Context Budget</h2>
        <p class="text-[13px] text-muted">
          Configure per-project instructions, opt-in AGENTS.md loading, and inspect fixed prefix token usage.
        </p>
      </div>

      <div class="flex items-center justify-between gap-3">
        <label for="project-settings-picker" class="text-[12.5px] font-medium text-fg">
          Target project
        </label>
        <select
          id="project-settings-picker"
          value={selectedDirectory()}
          onChange={(event) => {
            const next = event.currentTarget.value;
            setSelectedDirectory(next);
            battenStore.setState("settingsProjectDirectory", next);
          }}
          class="h-8 rounded-control border border-line bg-surface px-2.5 text-[12.5px] text-fg outline-none focus:border-fg/40"
        >
          <For each={projectOptions()}>
            {(option) => <option value={option.directory}>{option.label}</option>}
          </For>
        </select>
      </div>

      <section class="rounded-card border border-line bg-surface p-4 flex flex-col gap-3">
        <div class="flex items-center justify-between gap-2">
          <div class="flex flex-col gap-0.5">
            <span class="text-[13.5px] font-medium text-fg">Context budget breakdown</span>
            <span class="text-[12px] text-muted">
              Immutable Tier-0 prefix stays cached across turns.
            </span>
          </div>
          <Show when={budget()}>
            {(report) => (
              <span
                class={`font-mono text-[12px] tabular-nums ${
                  report().overBudget ? "text-bad font-medium" : "text-muted"
                }`}
              >
                {report().totalTokens.toLocaleString()} / {report().budgetTokens.toLocaleString()} tok
              </span>
            )}
          </Show>
        </div>

        <Show
          when={!loading() && budget()}
          fallback={
            <div class="flex flex-col gap-2" aria-busy="true">
              <div class="h-2.5 rounded-pill batten-skeleton-bar" />
              <div class="h-3 w-48 rounded-[4px] batten-skeleton-bar" />
            </div>
          }
        >
          {(report) => (
            <>
              <div class="h-2.5 w-full rounded-pill bg-surface-2 overflow-hidden">
                <div
                  class={`h-full rounded-pill transition-[width] ${
                    report().overBudget ? "bg-bad" : "bg-action"
                  }`}
                  style={{ width: `${Math.max(2, budgetUsagePercent())}%` }}
                />
              </div>
              <div class="flex flex-col gap-1.5 pt-1">
                <For each={report().sections}>
                  {(section) => (
                    <div class="flex items-center justify-between gap-3 text-[12.5px]">
                      <span class="text-fg/90 truncate">{section.label}</span>
                      <span class={`font-mono text-[12px] tabular-nums shrink-0 ${section.overCap ? "text-warn" : "text-muted"}`}>
                        {section.tokens.toLocaleString()} tok
                      </span>
                    </div>
                  )}
                </For>
              </div>
              <div class="flex items-center justify-between gap-2 pt-2 text-[11.5px] font-mono text-subtle">
                <span>Prefix hash: {report().prefixHash}</span>
                <span class={report().prefixStable ? "text-ok" : "text-warn"}>
                  {report().prefixStable ? "Cache stable" : "Prefix changed"}
                </span>
              </div>
            </>
          )}
        </Show>
      </section>

      <section class="rounded-card border border-line bg-surface p-4 flex flex-col gap-3">
        <div class="flex items-center justify-between gap-4">
          <div class="flex flex-col gap-0.5">
            <span class="text-[13.5px] font-medium text-fg">Read repo AGENTS.md (opt-in)</span>
            <span class="text-[12px] text-muted">
              Disabled by default to prevent unnecessary token bloat. Capped at 2,000 tokens.
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={readRepoAgentsMd()}
            onClick={() => setReadRepoAgentsMd((previous) => !previous)}
            class={`w-10 h-6 rounded-pill p-0.5 transition-colors shrink-0 ${
              readRepoAgentsMd() ? "bg-action" : "bg-line border border-fg/15"
            }`}
          >
            <span
              class={`block w-5 h-5 rounded-full bg-surface shadow-viewport transition-transform ${
                readRepoAgentsMd() ? "translate-x-4" : "translate-x-0"
              }`}
            />
          </button>
        </div>

        <div class="flex flex-col gap-1.5 pt-1">
          <label for="project-custom-instructions" class="text-[13px] font-medium text-fg">
            Project instructions
          </label>
          <textarea
            id="project-custom-instructions"
            rows={5}
            value={instructions()}
            onInput={(event) => setInstructions(event.currentTarget.value)}
            placeholder="Concise operational rules for this workspace (e.g. build/test commands, conventions)..."
            class="w-full rounded-control border border-line bg-surface-2/40 p-2.5 text-[12.5px] text-fg placeholder:text-subtle outline-none focus:border-fg/40 resize-y"
          />
        </div>

        <div class="flex items-center justify-between gap-2">
          <span class="text-[11.5px] text-subtle">
            {config()?.updatedAt && config()!.updatedAt !== new Date(0).toISOString()
              ? `Last saved ${new Date(config()!.updatedAt).toLocaleString()}`
              : "Using defaults"}
          </span>
          <button
            type="button"
            disabled={saving()}
            onClick={() => void handleSave()}
            class="rounded-pill bg-action text-action-fg px-4 py-1.5 text-[12.5px] font-medium hover:opacity-90 disabled:opacity-50 transition-opacity"
          >
            {saving() ? "Saving..." : "Save project settings"}
          </button>
        </div>
      </section>
    </div>
  );
}
