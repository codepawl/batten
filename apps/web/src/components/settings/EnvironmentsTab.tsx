import type { DefaultShell } from "@batten/protocol";
import { createMemo, createSignal, For, onMount, Show } from "solid-js";
import { fetchEnvironments } from "../../lib/api";
import type { EnvironmentReport } from "../../lib/types";
import { battenStore } from "../../state/store";
import { EditIcon, RetryIcon } from "../Icons";
import { SelectControl } from "../SelectControl";
import {
  SAFE_ENV_KEY_REGEX,
  SettingsRow,
  SettingsSection,
  SwitchPill,
} from "./SettingsPrimitives";

export function EnvironmentsTab() {
  const [environmentReport, setEnvironmentReport] = createSignal<EnvironmentReport | null>(null);
  const [environmentsLoading, setEnvironmentsLoading] = createSignal(false);
  const [editingToolName, setEditingToolName] = createSignal<string | null>(null);
  const [toolOverrideDraft, setToolOverrideDraft] = createSignal("");
  const [editingGuardPath, setEditingGuardPath] = createSignal(false);
  const [guardPathDraft, setGuardPathDraft] = createSignal("");
  const [newEnvKey, setNewEnvKey] = createSignal("");
  const [newEnvValue, setNewEnvValue] = createSignal("");

  const refreshEnvironments = async () => {
    setEnvironmentsLoading(true);
    try {
      const report = await fetchEnvironments();
      setEnvironmentReport(report);
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : "Failed to load environments");
    } finally {
      setEnvironmentsLoading(false);
    }
  };

  onMount(() => {
    void refreshEnvironments();
  });

  const handleSaveToolOverride = async (toolName: string) => {
    const trimmed = toolOverrideDraft().trim();
    const nextOverrides = { ...battenStore.state.settings.toolPathOverrides };
    if (trimmed.length > 0) {
      nextOverrides[toolName] = trimmed;
    } else {
      delete nextOverrides[toolName];
    }
    await battenStore.updateSettings({ toolPathOverrides: nextOverrides });
    setEditingToolName(null);
    setToolOverrideDraft("");
    await refreshEnvironments();
    battenStore.showToast(trimmed ? `Updated ${toolName} path` : `Reset ${toolName} to auto-detect`);
  };

  const handleSaveGuardPath = async () => {
    const trimmed = guardPathDraft().trim();
    await battenStore.updateSettings({ guardBinaryPath: trimmed.length > 0 ? trimmed : null });
    setEditingGuardPath(false);
    setGuardPathDraft("");
    await refreshEnvironments();
    battenStore.showToast(trimmed ? "Updated guard binary path" : "Reset guard path to default");
  };

  const envKeyValidationError = createMemo(() => {
    const key = newEnvKey().trim();
    if (!key) {
      return null;
    }
    return SAFE_ENV_KEY_REGEX.test(key)
      ? null
      : "Use a valid env key (start with a letter or _, then letters, numbers, or _).";
  });

  const canAddEnvVar = createMemo(() => SAFE_ENV_KEY_REGEX.test(newEnvKey().trim()));

  const handleAddEnvVar = async () => {
    const key = newEnvKey().trim();
    if (!SAFE_ENV_KEY_REGEX.test(key)) {
      battenStore.showToast("Use a valid env key (letters, numbers, underscore)");
      return;
    }
    const nextVars = {
      ...battenStore.state.settings.customEnvVars,
      [key]: newEnvValue(),
    };
    await battenStore.updateSettings({ customEnvVars: nextVars });
    setNewEnvKey("");
    setNewEnvValue("");
    await refreshEnvironments();
    battenStore.showToast(`Saved ${key}`);
  };

  const handleRemoveEnvVar = async (key: string) => {
    const nextVars = { ...battenStore.state.settings.customEnvVars };
    delete nextVars[key];
    await battenStore.updateSettings({ customEnvVars: nextVars });
    await refreshEnvironments();
    battenStore.showToast(`Removed ${key}`);
  };

  return (
    <>
      <div class="flex flex-wrap items-center justify-between gap-4">
        <div class="flex flex-col gap-1">
          <h1 class="text-[22px] font-medium tracking-tight text-fg">Environments</h1>
          <p class="text-[13px] text-muted">
            Customize your default shell, guard binary, CLI tool paths, and environment variables.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refreshEnvironments()}
          class="rounded-pill bg-surface-2 hover:bg-surface-hover text-fg px-3.5 py-2 text-[13px] font-medium flex items-center gap-1.5 transition-colors"
        >
          <RetryIcon class="w-3.5 h-3.5" />
          <span>Refresh</span>
        </button>
      </div>
      <Show
        when={!environmentsLoading() && environmentReport()}
        fallback={
          <div class="flex flex-col gap-2" aria-busy="true">
            <div class="h-14 rounded-card batten-skeleton-bar" />
            <div class="h-14 rounded-card batten-skeleton-bar" />
          </div>
        }
      >
        {(report) => (
          <div class="flex flex-col gap-6">
            <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] font-mono text-muted">
              <span>{report().platform} / {report().arch}</span>
              <span>{report().activeProvidersCount} enabled providers</span>
            </div>

            <SettingsSection title="Execution runtime">
              <SettingsRow
                title="Default shell"
                description={`Active executable: ${report().shell}`}
              >
                <SelectControl
                  ariaLabel="Default shell"
                  value={battenStore.state.settings.defaultShell}
                  onChange={(value) => {
                    void battenStore
                      .updateSettings({ defaultShell: value as DefaultShell })
                      .then(() => refreshEnvironments());
                  }}
                  options={(report().availableShells ?? []).map((option) => ({
                    value: option.id,
                    label: option.available ? option.label : `${option.label} (missing)`,
                  }))}
                />
              </SettingsRow>
              <SettingsRow
                title="batten-exec guard"
                description={
                  report().guardBinaryOverride
                    ? `Custom path: ${report().guardBinaryOverride}`
                    : (report().guardBinaryPath || "Native Rust command isolation and policy guard.")
                }
              >
                <span
                  class={`text-[12px] font-medium mr-1 ${
                    !battenStore.state.settings.useNativeGuard
                      ? "text-muted"
                      : report().guardAvailable
                        ? "text-ok"
                        : "text-bad"
                  }`}
                >
                  {!battenStore.state.settings.useNativeGuard
                    ? "Disabled"
                    : report().guardAvailable
                      ? "Available"
                      : "Missing"}
                </span>
                <button
                  type="button"
                  aria-label="Edit guard binary path"
                  onClick={() => {
                    const next = !editingGuardPath();
                    setEditingGuardPath(next);
                    if (next) {
                      setGuardPathDraft(report().guardBinaryOverride ?? "");
                    }
                  }}
                  class="h-6 px-2.5 rounded-pill text-[11.5px] font-medium text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
                >
                  Path
                </button>
                <SwitchPill
                  checked={battenStore.state.settings.useNativeGuard}
                  label="Enable batten-exec guard"
                  onToggle={() => {
                    void battenStore
                      .updateSettings({
                        useNativeGuard: !battenStore.state.settings.useNativeGuard,
                      })
                      .then(() => refreshEnvironments());
                  }}
                />
              </SettingsRow>
              <Show when={editingGuardPath()}>
                <div class="flex items-center gap-2 pb-2">
                  <input
                    type="text"
                    value={guardPathDraft()}
                    placeholder="Leave empty for bundled guard binary"
                    onInput={(event) => setGuardPathDraft(event.currentTarget.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void handleSaveGuardPath();
                      }
                    }}
                    class="flex-1 min-w-0 h-8 rounded-control border border-line bg-surface px-3 font-mono text-[12px] text-fg focus:outline-none focus:border-fg"
                  />
                  <button
                    type="button"
                    onClick={() => void handleSaveGuardPath()}
                    class="h-8 rounded-pill bg-action text-action-fg px-3.5 text-[12px] font-medium hover:opacity-90 transition-opacity"
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setGuardPathDraft("");
                      void handleSaveGuardPath();
                    }}
                    class="h-8 rounded-pill bg-surface-2 hover:bg-surface-hover px-3 text-[12px] font-medium text-fg transition-colors"
                  >
                    Reset
                  </button>
                </div>
              </Show>
            </SettingsSection>

            <SettingsSection
              title="Language servers (Auto-LSP)"
              subtitle="Lazy-started automatically for instant post-edit diagnostics and code navigation."
            >
              <For each={report().lspServers ?? []}>
                {(server) => (
                  <SettingsRow
                    title={server.label}
                    description={
                      server.available
                        ? `${server.executablePath ?? "Detected"} (${server.extensions.join(", ")})`
                        : `Install: ${server.installHint}`
                    }
                  >
                    <span
                      class={`text-[12px] font-medium whitespace-nowrap ${
                        server.running || server.available ? "text-ok" : "text-muted"
                      }`}
                    >
                      {server.running
                        ? `Running (${server.avgLatencyMs} ms)`
                        : server.available
                          ? "Available"
                          : "Not installed"}
                    </span>
                  </SettingsRow>
                )}
              </For>
            </SettingsSection>

            <SettingsSection
              title="CLI tool paths"
              subtitle="Override detected binary locations when multiple versions are installed."
            >
              <For each={report().tools}>
                {(tool) => {
                  const isEditing = () => editingToolName() === tool.name;
                  return (
                    <div class="flex flex-col">
                      <SettingsRow
                        title={tool.name}
                        description={tool.path || "Not found in PATH"}
                      >
                        <span
                          class={`text-[12px] font-medium ${
                            tool.available ? "text-ok" : "text-bad"
                          }`}
                        >
                          {tool.overridePath
                            ? tool.available
                              ? "Custom"
                              : "Missing"
                            : tool.available
                              ? "Ready"
                              : "Missing"}
                        </span>
                        <button
                          type="button"
                          aria-label={`Override path for ${tool.name}`}
                          onClick={() => {
                            if (isEditing()) {
                              setEditingToolName(null);
                              setToolOverrideDraft("");
                            } else {
                              setEditingToolName(tool.name);
                              setToolOverrideDraft(tool.overridePath ?? tool.detectedPath ?? "");
                            }
                          }}
                          class="w-7 h-7 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
                        >
                          <EditIcon class="w-3.5 h-3.5" />
                        </button>
                      </SettingsRow>
                      <Show when={isEditing()}>
                        <div class="flex items-center gap-2 pb-2">
                          <input
                            type="text"
                            value={toolOverrideDraft()}
                            placeholder={`Path to ${tool.name} executable`}
                            onInput={(event) => setToolOverrideDraft(event.currentTarget.value)}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") {
                                event.preventDefault();
                                void handleSaveToolOverride(tool.name);
                              }
                            }}
                            class="flex-1 min-w-0 h-8 rounded-control border border-line bg-surface px-3 font-mono text-[12px] text-fg focus:outline-none focus:border-fg"
                          />
                          <button
                            type="button"
                            onClick={() => void handleSaveToolOverride(tool.name)}
                            class="h-8 rounded-pill bg-action text-action-fg px-3.5 text-[12px] font-medium hover:opacity-90 transition-opacity"
                          >
                            Save
                          </button>
                          <Show when={tool.overridePath}>
                            <button
                              type="button"
                              onClick={() => {
                                setToolOverrideDraft("");
                                void handleSaveToolOverride(tool.name);
                              }}
                              class="h-8 rounded-pill bg-surface-2 hover:bg-surface-hover px-3 text-[12px] font-medium text-fg transition-colors"
                            >
                              Reset
                            </button>
                          </Show>
                        </div>
                      </Show>
                    </div>
                  );
                }}
              </For>
            </SettingsSection>

            <SettingsSection
              title="Environment variables"
              subtitle="Passed to shell commands and local terminal runs."
            >
              <Show when={Object.keys(battenStore.state.settings.customEnvVars ?? {}).length > 0}>
                <div class="flex flex-col gap-1 pb-2">
                  <For each={Object.entries(battenStore.state.settings.customEnvVars ?? {})}>
                    {([key, value]) => (
                      <SettingsRow title={key} description={value}>
                        <button
                          type="button"
                          aria-label={`Remove ${key}`}
                          onClick={() => void handleRemoveEnvVar(key)}
                          class="h-7 rounded-pill bg-surface-2 hover:bg-bad/10 hover:text-bad px-3 text-[12px] font-medium text-muted transition-colors"
                        >
                          Remove
                        </button>
                      </SettingsRow>
                    )}
                  </For>
                </div>
              </Show>
              <div class="flex flex-col gap-1 pt-1">
                <div class="flex flex-wrap sm:flex-nowrap items-center gap-2">
                  <input
                    type="text"
                    aria-label="Environment variable name"
                    aria-invalid={Boolean(envKeyValidationError())}
                    value={newEnvKey()}
                    placeholder="KEY"
                    onInput={(event) => setNewEnvKey(event.currentTarget.value)}
                    class="w-36 h-8 rounded-control border border-line bg-surface px-3 font-mono text-[12px] text-fg focus:outline-none focus:border-fg"
                  />
                  <input
                    type="text"
                    aria-label="Environment variable value"
                    value={newEnvValue()}
                    placeholder="value"
                    onInput={(event) => setNewEnvValue(event.currentTarget.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && canAddEnvVar()) {
                        event.preventDefault();
                        void handleAddEnvVar();
                      }
                    }}
                    class="flex-1 min-w-[140px] h-8 rounded-control border border-line bg-surface px-3 font-mono text-[12px] text-fg focus:outline-none focus:border-fg"
                  />
                  <button
                    type="button"
                    disabled={!canAddEnvVar()}
                    onClick={() => void handleAddEnvVar()}
                    class="h-8 rounded-pill bg-action text-action-fg px-3.5 text-[12px] font-medium hover:opacity-90 disabled:opacity-45 transition-opacity shrink-0"
                  >
                    Add
                  </button>
                </div>
                <Show when={envKeyValidationError()}>
                  {(message) => <p class="text-[11.5px] text-bad">{message()}</p>}
                </Show>
              </div>
            </SettingsSection>
          </div>
        )}
      </Show>
    </>
  );
}
