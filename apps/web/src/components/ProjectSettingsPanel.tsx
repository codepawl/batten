import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import {
  fetchContextBudget,
  fetchProjectConfig,
  fetchProjectHooks,
  setProjectHooksTrustApi,
  updateProjectConfig,
  type ProjectHooksStatusResponse,
} from "../lib/api";
import type { ContextBudgetReport, ExecutionMode, ProjectConfig } from "../lib/types";
import { resolveProjectDisplayDirectory } from "../lib/types";
import { basenameOfPath, battenStore } from "../state/store";
import { SelectControl } from "./SelectControl";

const PROJECT_MODE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "__inherit__", label: "Inherit global default" },
  { value: "plan", label: "Plan (read-only)" },
  { value: "ask", label: "Ask for approval" },
  { value: "auto", label: "Approve for me" },
  { value: "accept-edits", label: "Full access" },
];

const CONTEXT_BUDGET_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "8000", label: "8,000 tokens" },
  { value: "16000", label: "16,000 tokens" },
  { value: "32000", label: "32,000 tokens" },
  { value: "64000", label: "64,000 tokens" },
];

export function ProjectSettingsPanel() {
  const activeThreadDirectory = createMemo(() => {
    const thread = battenStore.state.threads.find(
      (entry) => entry.id === battenStore.state.activeThreadId,
    );
    return thread && !battenStore.isScratchDirectory(thread.workingDirectory)
      ? resolveProjectDisplayDirectory(thread.workingDirectory)
      : "";
  });

  const projectOptions = createMemo(() => {
    const seen = new Map<string, string>();
    const activeDir = activeThreadDirectory();
    if (activeDir) {
      seen.set(activeDir, basenameOfPath(resolveProjectDisplayDirectory(activeDir)));
    }
    for (const project of battenStore.state.knownProjects) {
      const displayDir = resolveProjectDisplayDirectory(project.path);
      if (!seen.has(displayDir)) {
        const rawName = project.name?.trim();
        const safeName =
          rawName && !/^batten-thread-/i.test(rawName)
            ? rawName
            : basenameOfPath(displayDir);
        seen.set(displayDir, safeName);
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
  const [defaultMode, setDefaultMode] = createSignal<string>("__inherit__");
  const [budget, setBudget] = createSignal<ContextBudgetReport | null>(null);
  const [hooksStatus, setHooksStatus] = createSignal<ProjectHooksStatusResponse | null>(null);
  const [hooksUpdating, setHooksUpdating] = createSignal(false);
  const [loading, setLoading] = createSignal(false);
  const [saving, setSaving] = createSignal(false);

  const loadForDirectory = async (directory: string) => {
    setLoading(true);
    try {
      const [configRes, budgetRes, hooksRes] = await Promise.all([
        fetchProjectConfig(directory),
        fetchContextBudget(directory === "general" ? undefined : directory),
        directory === "general" ? Promise.resolve(null) : fetchProjectHooks(directory).catch(() => null),
      ]);
      setConfig(configRes.config);
      setInstructions(configRes.config.instructions);
      setReadRepoAgentsMd(configRes.config.readRepoAgentsMd);
      setDefaultMode(configRes.config.defaultMode ?? "__inherit__");
      setBudget(budgetRes.report);
      setHooksStatus(hooksRes);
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

  const instructionsDirty = createMemo(() => instructions() !== (config()?.instructions ?? ""));

  const persistProjectConfig = async (
    overrides?: Partial<{
      instructions: string;
      readRepoAgentsMd: boolean;
      defaultMode: string;
    }>,
    silent = false,
  ) => {
    const nextInstructions = overrides?.instructions ?? instructions();
    const nextReadAgents = overrides?.readRepoAgentsMd ?? readRepoAgentsMd();
    const nextDefaultMode = overrides?.defaultMode ?? defaultMode();
    setSaving(true);
    try {
      const { config: updated } = await updateProjectConfig({
        directory: selectedDirectory(),
        instructions: nextInstructions,
        readRepoAgentsMd: nextReadAgents,
        defaultMode:
          nextDefaultMode === "__inherit__" ? null : (nextDefaultMode as ExecutionMode),
      });
      setConfig(updated);
      const { report } = await fetchContextBudget(
        selectedDirectory() === "general" ? undefined : selectedDirectory(),
      );
      setBudget(report);
      if (!silent) {
        battenStore.showToast("Saved project settings");
      }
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
        <span class="text-[12.5px] font-medium text-fg">
          Target project
        </span>
        <SelectControl
          ariaLabel="Target project"
          value={selectedDirectory()}
          onChange={(next) => {
            setSelectedDirectory(next);
            battenStore.setState("settingsProjectDirectory", next);
          }}
          options={projectOptions().map((option) => ({
            value: option.directory,
            label: option.label,
          }))}
        />
      </div>

      <div class="flex items-center justify-between gap-3">
        <div class="flex flex-col gap-0.5">
          <span class="text-[12.5px] font-medium text-fg">Default permission mode</span>
          <span class="text-[12px] text-muted">
            Override the global permission mode for new turns in this project.
          </span>
        </div>
        <SelectControl
          ariaLabel="Project default permission mode"
          value={defaultMode()}
          onChange={(value) => {
            setDefaultMode(value);
            void persistProjectConfig({ defaultMode: value });
          }}
          options={PROJECT_MODE_OPTIONS}
        />
      </div>

      <div class="flex items-center justify-between gap-3">
        <div class="flex flex-col gap-0.5">
          <span class="text-[12.5px] font-medium text-fg">Context budget cap</span>
          <span class="text-[12px] text-muted">
            Token limit used to flag oversized instructions and rules.
          </span>
        </div>
        <SelectControl
          ariaLabel="Context budget cap"
          value={String(battenStore.state.settings.contextBudgetTokens)}
          onChange={(value) => {
            const parsed = Number(value);
            if (Number.isFinite(parsed) && parsed > 0) {
              void battenStore.updateSettings({ contextBudgetTokens: parsed }).then(() => {
                void loadForDirectory(selectedDirectory());
              });
            }
          }}
          options={(() => {
            const current = String(battenStore.state.settings.contextBudgetTokens);
            if (CONTEXT_BUDGET_OPTIONS.some((option) => option.value === current)) {
              return CONTEXT_BUDGET_OPTIONS;
            }
            return [
              ...CONTEXT_BUDGET_OPTIONS,
              { value: current, label: `${Number(current).toLocaleString()} tokens` },
            ];
          })()}
        />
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
              <div class="flex items-center justify-between gap-2 pt-2 text-[11.5px] font-mono text-muted">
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
            aria-label="Read repo AGENTS.md (opt-in)"
            aria-checked={readRepoAgentsMd()}
            onClick={() => {
              const next = !readRepoAgentsMd();
              setReadRepoAgentsMd(next);
              void persistProjectConfig({ readRepoAgentsMd: next });
            }}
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
          <div class="flex items-center justify-between gap-2">
            <label for="project-custom-instructions" class="text-[13px] font-medium text-fg">
              Project instructions
            </label>
            <Show when={instructionsDirty()}>
              <button
                type="button"
                disabled={saving()}
                onClick={() => void persistProjectConfig()}
                class="h-7 rounded-pill bg-action text-action-fg px-3 text-[12px] font-medium hover:opacity-90 disabled:opacity-50 transition-opacity shrink-0"
              >
                {saving() ? "Saving..." : "Save"}
              </button>
            </Show>
          </div>
          <textarea
            id="project-custom-instructions"
            rows={5}
            value={instructions()}
            onInput={(event) => setInstructions(event.currentTarget.value)}
            onBlur={() => {
              if (instructionsDirty() && !saving()) {
                void persistProjectConfig(undefined, true);
              }
            }}
            placeholder="Concise operational rules for this workspace (e.g. build/test commands, conventions)..."
            class="w-full rounded-control border border-line bg-surface-2/40 p-2.5 text-[12.5px] text-fg placeholder:text-subtle outline-none focus:border-fg/40 resize-y"
          />
        </div>
      </section>

      <Show when={selectedDirectory() !== "general"}>
        <section class="rounded-card border border-line bg-surface p-4 flex flex-col gap-3">
          <div class="flex items-start justify-between gap-3">
            <div class="flex flex-col gap-0.5 min-w-0">
              <span class="text-[13.5px] font-medium text-fg">Lifecycle hooks (.batten/hooks.toml)</span>
              <span class="text-[12px] text-muted">
                Declarative scripts for pre_tool, post_edit, turn_end, and goal_gate. Project hooks require one-time SHA-256 trust.
              </span>
            </div>
            <Show when={hooksStatus()?.projectExists}>
              <button
                type="button"
                disabled={hooksUpdating()}
                onClick={() => {
                  const dir = selectedDirectory();
                  const nextTrusted = !hooksStatus()?.projectTrusted;
                  setHooksUpdating(true);
                  void setProjectHooksTrustApi(dir, nextTrusted)
                    .then((updated) => {
                      setHooksStatus(updated);
                      battenStore.showToast(nextTrusted ? "Trusted project hooks" : "Revoked project hooks trust");
                    })
                    .catch(() => battenStore.showToast("Failed to update hook trust"))
                    .finally(() => setHooksUpdating(false));
                }}
                class={`rounded-pill px-3 py-1 text-[12px] font-medium shrink-0 transition-colors ${
                  hooksStatus()?.projectTrusted
                    ? "bg-surface-2 hover:bg-surface-hover text-bad"
                    : "bg-action text-action-fg hover:opacity-90"
                }`}
              >
                {hooksStatus()?.projectTrusted ? "Revoke trust" : "Trust hooks"}
              </button>
            </Show>
          </div>
          <Show
            when={hooksStatus()?.projectExists && (hooksStatus()?.projectHooks.length ?? 0) > 0}
            fallback={
              <span class="text-[12px] text-subtle">
                No <span class="font-mono text-fg">.batten/hooks.toml</span> found in this workspace.
              </span>
            }
          >
            <div class="flex flex-col gap-1.5">
              <div class="text-[11.5px] font-medium text-muted">
                Status: {hooksStatus()?.projectTrusted ? "Trusted" : "Untrusted (blocked until approved)"}
              </div>
              <For each={hooksStatus()?.projectHooks ?? []}>
                {(hook) => (
                  <div class="rounded-control bg-surface-2/50 px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11.5px] font-mono">
                    <span class="text-fg font-medium">{hook.name}</span>
                    <span class="text-muted">{hook.event}</span>
                  </div>
                )}
              </For>
            </div>
          </Show>
        </section>
      </Show>
    </div>
  );
}
