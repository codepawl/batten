import { formatModelDisplayName, formatProviderDisplayName, type ShortcutActionId } from "@batten/protocol";
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { syncMcp, testProvider } from "../lib/api";
import { attachDialogBackdropDismiss } from "../lib/dismiss";
import {
  captureKeyboardEvent,
  formatBindingForDisplay,
  normalizeShortcutCombo,
  resolveShortcut,
  SHORTCUT_DEFINITIONS,
} from "../lib/shortcuts";
import type { ReasoningEffort, RuntimeProfile, ThemePreference } from "../lib/types";
import { basenameOfPath, battenStore } from "../state/store";
import {
  CheckIcon,
  CloseIcon,
  CopyIcon,
  EditIcon,
  ExternalIcon,
  FolderIcon,
  MonitorIcon,
  MoonIcon,
  PlusIcon,
  RetryIcon,
  SunIcon,
  TrashIcon,
} from "./Icons";
import { ProviderLogo, type ProviderBrand } from "./ProviderLogo";

type TemplateChoice = "antigravity" | "codex" | "claude" | "local";

const TEMPLATE_PRESETS: Record<
  TemplateChoice,
  {
    label: string;
    brand: ProviderBrand;
    defaultId: string;
    defaultName: string;
    defaultDriver: RuntimeProfile["driver"];
    defaultTarget: string;
    defaultModel: string;
  }
> = {
  antigravity: {
    label: "Antigravity",
    brand: "antigravity",
    defaultId: "agy-custom",
    defaultName: "Antigravity",
    defaultDriver: "acp",
    defaultTarget: "agy acp --stdio",
    defaultModel: "gemini-helium",
  },
  codex: {
    label: "Codex",
    brand: "openai",
    defaultId: "codex-custom",
    defaultName: "Codex",
    defaultDriver: "codex-rpc",
    defaultTarget: "codex app-server --listen stdio://",
    defaultModel: "gpt-6.3-astra",
  },
  claude: {
    label: "Claude Code",
    brand: "claude",
    defaultId: "claude-custom",
    defaultName: "Claude Code",
    defaultDriver: "stream-cli",
    defaultTarget: "claude -p --output-format stream-json",
    defaultModel: "claude-sonnet-5-5",
  },
  local: {
    label: "Ollama / OpenAI",
    brand: "ollama",
    defaultId: "local-custom",
    defaultName: "Ollama (Local)",
    defaultDriver: "native-llm",
    defaultTarget: "http://127.0.0.1:11434/v1",
    defaultModel: "qwen3",
  },
};

const EFFORT_CHOICES: Array<{ value: ReasoningEffort; label: string }> = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "max", label: "Max" },
];

function SwitchPill(props: {
  checked: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={props.checked}
      aria-label={props.label}
      onClick={props.onToggle}
      class={`w-10 h-6 rounded-pill p-0.5 flex items-center transition-colors shrink-0 ${
        props.checked ? "bg-action justify-end" : "bg-line justify-start"
      }`}
    >
      <span class="w-5 h-5 rounded-pill bg-surface shadow-viewport" />
    </button>
  );
}

function summarizeTargetDrift(target: {
  inSync: boolean;
  missing: string[];
  extra: string[];
  mismatched: string[];
}): string {
  if (target.inSync) {
    return "In sync";
  }
  const parts: string[] = [];
  if (target.missing.length > 0) {
    parts.push(`${target.missing.length} missing`);
  }
  if (target.mismatched.length > 0) {
    parts.push(`${target.mismatched.length} modified`);
  }
  if (target.extra.length > 0) {
    parts.push(`${target.extra.length} extra`);
  }
  return parts.length > 0 ? parts.join(", ") : "Drift detected";
}

function formatNotificationHint(): string {
  if (typeof Notification === "undefined") {
    return "Browser notifications are unavailable in this environment.";
  }
  if (Notification.permission === "granted") {
    return "Allowed in browser.";
  }
  if (Notification.permission === "denied") {
    return "Blocked in browser settings.";
  }
  return "Browser will ask permission when enabled.";
}

export function SettingsView() {
  const [templateChoice, setTemplateChoice] = createSignal<TemplateChoice>("local");
  const [providerModalOpen, setProviderModalOpen] = createSignal(false);
  const [editingProviderId, setEditingProviderId] = createSignal<string | null>(null);
  const [editingProviderName, setEditingProviderName] = createSignal<string>("");
  const [formName, setFormName] = createSignal(TEMPLATE_PRESETS.local.defaultName);
  const [formModel, setFormModel] = createSignal(TEMPLATE_PRESETS.local.defaultModel);
  const [formTarget, setFormTarget] = createSignal(TEMPLATE_PRESETS.local.defaultTarget);
  const [validationError, setValidationError] = createSignal<string | null>(null);
  const [testResult, setTestResult] = createSignal<{ ok: boolean; message: string } | null>(null);
  const [testing, setTesting] = createSignal(false);
  const [syncingMcp, setSyncingMcp] = createSignal(false);
  const [manualFolderOpen, setManualFolderOpen] = createSignal(false);
  const [manualFolderDraft, setManualFolderDraft] = createSignal("");
  const [pickingDefaultFolder, setPickingDefaultFolder] = createSignal(false);
  const [recordingActionId, setRecordingActionId] = createSignal<ShortcutActionId | null>(null);

  let scrollContainerRef: HTMLElement | undefined;
  let providerDialogRef: HTMLDialogElement | undefined;
  let providerNameInputRef: HTMLInputElement | undefined;
  let manualFolderInputRef: HTMLInputElement | undefined;

  const resetProviderForm = (choice: TemplateChoice = "local") => {
    const preset = TEMPLATE_PRESETS[choice];
    setEditingProviderId(null);
    setEditingProviderName("");
    setTemplateChoice(choice);
    setFormName(preset.defaultName);
    setFormModel(preset.defaultModel);
    setFormTarget(preset.defaultTarget);
    setValidationError(null);
    setTestResult(null);
  };

  const openAddProviderModal = () => {
    resetProviderForm("local");
    setProviderModalOpen(true);
  };

  const closeProviderModal = () => {
    setProviderModalOpen(false);
    setValidationError(null);
    setTestResult(null);
  };

  const selectTemplate = (choice: TemplateChoice) => {
    resetProviderForm(choice);
  };

  const resolveUniqueProviderId = (displayName: string, fallbackId: string): string => {
    const baseSlug =
      displayName
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-_]+/g, "-")
        .replace(/^-+|-+$/g, "") || fallbackId;
    const existingIds = new Set(
      (battenStore.state.providers?.profiles ?? []).map((profile) => profile.id),
    );
    if (!existingIds.has(baseSlug)) {
      return baseSlug;
    }
    let counter = 2;
    while (existingIds.has(`${baseSlug}-${counter}`)) {
      counter += 1;
    }
    return `${baseSlug}-${counter}`;
  };

  const validateProviderForm = (): string | null => {
    const preset = TEMPLATE_PRESETS[templateChoice()];
    const cleanName = formName().trim();
    const cleanTarget = formTarget().trim();
    if (!cleanName) {
      return "Enter a provider name.";
    }
    if (!cleanTarget) {
      return preset.defaultDriver === "native-llm"
        ? "Enter an API base URL."
        : "Enter a CLI command.";
    }
    if (preset.defaultDriver === "native-llm") {
      try {
        const parsed = new URL(cleanTarget);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          return "URL must start with http:// or https://.";
        }
      } catch {
        return "Enter a valid http:// or https:// URL.";
      }
    }
    return null;
  };

  const canSubmitProviderForm = createMemo(
    () => formName().trim().length > 0 && formTarget().trim().length > 0,
  );

  const buildProfilePayload = () => {
    const preset = TEMPLATE_PRESETS[templateChoice()];
    const cleanName = formName().trim();
    const cleanId =
      editingProviderId() ?? resolveUniqueProviderId(cleanName, preset.defaultId);
    return preset.defaultDriver === "native-llm"
      ? {
          id: cleanId,
          label: cleanName,
          displayName: cleanName,
          driver: preset.defaultDriver,
          baseUrl: formTarget().trim(),
          apiFormat: "openai" as const,
          defaultModel: formModel().trim(),
        }
      : {
          id: cleanId,
          label: cleanName,
          displayName: cleanName,
          driver: preset.defaultDriver,
          command: formTarget().trim().split(/\s+/).filter(Boolean),
          defaultModel: formModel().trim(),
        };
  };

  const handleTest = async () => {
    const errorMessage = validateProviderForm();
    if (errorMessage) {
      setValidationError(errorMessage);
      return;
    }
    setValidationError(null);
    setTesting(true);
    setTestResult(null);
    try {
      const response = await testProvider(buildProfilePayload());
      setTestResult({ ok: response.ok, message: response.message });
    } catch (error) {
      setTestResult({
        ok: false,
        message: error instanceof Error ? error.message : "Test failed",
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    const errorMessage = validateProviderForm();
    if (errorMessage) {
      setValidationError(errorMessage);
      return;
    }
    setValidationError(null);
    const saved = await battenStore.handleSaveProvider(buildProfilePayload());
    if (saved) {
      setEditingProviderId(null);
      setEditingProviderName("");
      setTestResult(null);
      setProviderModalOpen(false);
    }
  };

  const editExistingProvider = (profile: RuntimeProfile) => {
    const readableName = formatProviderDisplayName(profile);
    setEditingProviderId(profile.id);
    setEditingProviderName(readableName);
    setFormName(readableName);
    setFormModel(profile.defaultModel);
    if (profile.driver === "native-llm") {
      setTemplateChoice("local");
      setFormTarget(profile.baseUrl ?? "http://127.0.0.1:11434/v1");
    } else if (profile.driver === "codex-rpc") {
      setTemplateChoice("codex");
      setFormTarget((profile.command ?? []).join(" "));
    } else if (profile.driver === "stream-cli") {
      setTemplateChoice("claude");
      setFormTarget((profile.command ?? []).join(" "));
    } else {
      setTemplateChoice("antigravity");
      setFormTarget((profile.command ?? []).join(" "));
    }
    setValidationError(null);
    setTestResult(null);
    setProviderModalOpen(true);
  };

  const handlePickDefaultFolder = async () => {
    if (pickingDefaultFolder()) {
      return;
    }
    setPickingDefaultFolder(true);
    try {
      const outcome = await battenStore.pickDefaultWorkspaceFolder();
      if (outcome === "remote_fallback") {
        setManualFolderDraft(
          battenStore.state.settings.defaultWorkingDirectory ??
            battenStore.state.newThreadDirectory,
        );
        setManualFolderOpen(true);
        queueMicrotask(() => {
          manualFolderInputRef?.focus();
        });
      }
    } finally {
      setPickingDefaultFolder(false);
    }
  };

  const handleSaveManualFolder = async () => {
    const trimmed = manualFolderDraft().trim();
    await battenStore.setDefaultWorkspaceFolder(trimmed.length > 0 ? trimmed : null);
    setManualFolderOpen(false);
  };

  const handleSyncMcp = async () => {
    setSyncingMcp(true);
    try {
      await syncMcp(false);
      battenStore.showToast("MCP targets synced");
      await battenStore.refreshMcp();
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : "MCP sync failed");
    } finally {
      setSyncingMcp(false);
    }
  };

  const statuses = createMemo(() => battenStore.state.providers?.statuses ?? []);
  const activeThreads = createMemo(() =>
    battenStore.state.threads.filter((thread) => !thread.archived),
  );
  const archivedThreads = createMemo(() =>
    battenStore.state.threads.filter((thread) => thread.archived),
  );
  const currentDefaultFolder = () =>
    battenStore.state.settings.defaultWorkingDirectory ?? "";

  const hasCustomShortcuts = createMemo(
    () => Object.keys(battenStore.state.settings.keybindings).length > 0,
  );

  createEffect(() => {
    if (!providerDialogRef) {
      return;
    }
    if (providerModalOpen()) {
      if (!providerDialogRef.open) {
        providerDialogRef.showModal();
      }
      queueMicrotask(() => {
        providerNameInputRef?.focus();
      });
    } else if (providerDialogRef.open) {
      providerDialogRef.close();
    }
  });

  createEffect(() => {
    if (!providerDialogRef || !providerModalOpen()) {
      return;
    }
    const cleanup = attachDialogBackdropDismiss(providerDialogRef, closeProviderModal);
    onCleanup(cleanup);
  });

  createEffect(() => {
    void battenStore.state.settingsTab;
    setRecordingActionId(null);
    if (scrollContainerRef) {
      scrollContainerRef.scrollTop = 0;
    }
  });

  createEffect(() => {
    const activeId = recordingActionId();
    battenStore.setState("recordingShortcut", Boolean(activeId));
    if (!activeId) {
      return;
    }
    const handleKeyCapture = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const captured = captureKeyboardEvent(event);
      if (captured.kind === "ignore") {
        return;
      }
      if (captured.kind === "cancel") {
        setRecordingActionId(null);
        return;
      }
      if (captured.kind === "invalid") {
        battenStore.showToast(captured.reason);
        return;
      }
      const existingBindings = battenStore.state.settings.keybindings;
      const conflict = SHORTCUT_DEFINITIONS.find(
        (entry) =>
          entry.id !== activeId &&
          normalizeShortcutCombo(resolveShortcut(entry.id, existingBindings)) === captured.combo,
      );
      if (conflict) {
        battenStore.showToast(`Already used by ${conflict.label}`);
        return;
      }
      const definition = SHORTCUT_DEFINITIONS.find((entry) => entry.id === activeId);
      const overrideValue =
        definition && captured.combo === definition.defaultCombo ? null : captured.combo;
      setRecordingActionId(null);
      void battenStore.updateKeybinding(activeId, overrideValue).then(() => {
        battenStore.showToast(
          definition ? `Updated ${definition.label} shortcut` : "Shortcut updated",
        );
      });
    };
    const handleBlur = () => setRecordingActionId(null);
    window.addEventListener("keydown", handleKeyCapture, true);
    window.addEventListener("blur", handleBlur);
    onCleanup(() => {
      battenStore.setState("recordingShortcut", false);
      window.removeEventListener("keydown", handleKeyCapture, true);
      window.removeEventListener("blur", handleBlur);
    });
  });

  return (
    <main ref={scrollContainerRef} class="flex-1 bg-surface rounded-viewport border border-line overflow-y-auto shadow-viewport min-w-0">
      <div class="max-w-[680px] mx-auto px-5 sm:px-8 py-6 flex flex-col gap-6">
        <Show when={battenStore.state.settingsTab === "providers"}>
          <div class="flex flex-wrap items-center justify-between gap-4">
            <div class="flex flex-col gap-1">
              <h1 class="text-[22px] font-medium tracking-tight text-fg">Providers</h1>
              <p class="text-[13px] text-muted">
                Connect AI coding assistants and choose defaults for new threads.
              </p>
            </div>
            <button
              type="button"
              onClick={() => openAddProviderModal()}
              class="rounded-pill bg-action text-action-fg px-4 py-2 text-[13px] font-medium flex items-center gap-1.5 hover:opacity-90 transition-opacity shrink-0"
            >
              <PlusIcon class="w-3.5 h-3.5" />
              <span>Add provider</span>
            </button>
          </div>

          <section class="flex flex-col gap-2">
            <h2 class="text-[13px] font-medium text-muted">Connected</h2>
            <div class="flex flex-col gap-1">
              <For each={statuses()}>
                {(entry) => {
                  const isDefault = () =>
                    battenStore.state.settings.defaultProfileId === entry.profile.id;
                  return (
                    <div class="py-3 px-3 rounded-card bg-surface-2/50 flex flex-wrap items-center justify-between gap-3">
                      <div class="flex items-center gap-3 min-w-0 flex-1">
                        <div class="w-6 h-6 flex items-center justify-center shrink-0">
                          <ProviderLogo
                            profile={entry.profile}
                            class="w-[18px] h-[18px] text-fg shrink-0"
                          />
                        </div>
                        <div class="flex flex-col gap-0.5 min-w-0">
                          <span class="text-[13.5px] font-medium text-fg truncate">
                            {formatProviderDisplayName(entry.profile)}
                          </span>
                          <span class="text-[12.5px] text-muted truncate">
                            Default: {formatModelDisplayName(entry.profile.defaultModel)}
                          </span>
                        </div>
                      </div>
                      <div class="flex items-center gap-2.5 shrink-0">
                        <Show
                          when={isDefault()}
                          fallback={
                            <Show when={entry.ready}>
                              <button
                                type="button"
                                onClick={() => {
                                  battenStore.setState("selectedProfileId", entry.profile.id);
                                  battenStore.setState("selectedModel", entry.profile.defaultModel);
                                  void battenStore.updateSettings({
                                    defaultProfileId: entry.profile.id,
                                    defaultModel: entry.profile.defaultModel || null,
                                  });
                                  battenStore.showToast(
                                    `Default set to ${formatProviderDisplayName(entry.profile)}`,
                                  );
                                }}
                                class="text-[12px] text-muted hover:text-fg transition-colors"
                              >
                                Set default
                              </button>
                            </Show>
                          }
                        >
                          <span class="text-[12px] font-medium text-fg">Default</span>
                        </Show>
                        <Show
                          when={entry.ready}
                          fallback={
                            <span class="text-[12px] text-subtle">
                              {entry.missingEnvKey ? `Needs ${entry.missingEnvKey}` : "Not installed"}
                            </span>
                          }
                        >
                          <span class="flex items-center gap-1.5 text-[12px] font-medium text-ok">
                            <CheckIcon class="w-3.5 h-3.5" />
                            <span>Ready</span>
                          </span>
                        </Show>
                        <button
                          type="button"
                          aria-label={`Edit ${entry.profile.label}`}
                          onClick={() => editExistingProvider(entry.profile)}
                          class="w-7 h-7 rounded-control text-muted hover:text-fg hover:bg-surface-hover flex items-center justify-center transition-colors"
                        >
                          <EditIcon class="w-3.5 h-3.5" />
                        </button>
                        <Show when={entry.source === "user"}>
                          <button
                            type="button"
                            aria-label={`Remove ${entry.profile.label}`}
                            onClick={() => void battenStore.handleDeleteProvider(entry.profile.id)}
                            class="w-7 h-7 rounded-control text-muted hover:text-bad hover:bg-bad/5 flex items-center justify-center transition-colors"
                          >
                            <TrashIcon class="w-3.5 h-3.5" />
                          </button>
                        </Show>
                      </div>
                    </div>
                  );
                }}
              </For>
            </div>
          </section>
        </Show>

        <Show when={battenStore.state.settingsTab === "mcp"}>
          <div class="flex flex-wrap items-center justify-between gap-4">
            <div class="flex flex-col gap-1">
              <h1 class="text-[22px] font-medium tracking-tight text-fg">MCP &amp; Tools</h1>
              <p class="text-[13px] text-muted">
                Keep tool configs aligned across connected AI clients.
              </p>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => void battenStore.refreshMcp()}
                class="rounded-pill bg-surface-2 hover:bg-surface-hover text-fg px-3.5 py-2 text-[13px] font-medium flex items-center gap-1.5 transition-colors"
              >
                <RetryIcon class="w-3.5 h-3.5" />
                <span>Refresh</span>
              </button>
              <button
                type="button"
                disabled={
                  syncingMcp() ||
                  !battenStore.state.mcpDrift ||
                  battenStore.state.mcpDrift.targets.length === 0
                }
                onClick={() => void handleSyncMcp()}
                class="rounded-pill bg-action text-action-fg disabled:opacity-50 px-4 py-2 text-[13px] font-medium hover:opacity-90 transition-opacity"
              >
                {syncingMcp() ? "Syncing..." : "Sync all"}
              </button>
            </div>
          </div>
          <Show
            when={battenStore.state.mcpDrift}
            fallback={
              <div class="rounded-card border border-dashed border-line p-4 text-[13px] text-subtle">
                No MCP config found yet.
              </div>
            }
          >
            {(report) => (
              <div class="flex flex-col gap-2">
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard
                      ?.writeText(report().canonicalPath)
                      .then(() => battenStore.showToast("Copied config path"));
                  }}
                  class="self-start flex items-center gap-1.5 text-[12.5px] text-muted hover:text-fg font-mono transition-colors text-left break-all"
                  title="Copy path"
                >
                  <span>{report().canonicalPath}</span>
                  <CopyIcon class="w-3.5 h-3.5 shrink-0" />
                </button>
                <Show
                  when={report().targets.length > 0}
                  fallback={
                    <div class="rounded-card border border-dashed border-line p-4 text-[13px] text-subtle">
                      No MCP client targets configured yet.
                    </div>
                  }
                >
                  <For each={report().targets}>
                    {(target) => (
                      <div class="p-3 rounded-card bg-surface-2/50 flex items-center justify-between gap-3 text-[13px]">
                        <span class="font-medium text-fg truncate">{target.id}</span>
                        <span class={`shrink-0 text-[12.5px] ${target.inSync ? "text-ok" : "text-warn"}`}>
                          {summarizeTargetDrift(target)}
                        </span>
                      </div>
                    )}
                  </For>
                </Show>
              </div>
            )}
          </Show>
        </Show>

        <Show when={battenStore.state.settingsTab === "general"}>
          <div class="flex flex-col gap-1">
            <h1 class="text-[22px] font-medium tracking-tight text-fg">General</h1>
            <p class="text-[13px] text-muted">Default workspace folder and reasoning effort for new threads.</p>
          </div>

          <section class="flex flex-col gap-2.5">
            <div class="flex flex-col gap-0.5">
              <span class="text-[13px] font-medium text-fg">Default workspace folder</span>
              <span class="text-[12px] text-muted">Used automatically when you open a new thread.</span>
            </div>
            <div class="flex items-center gap-1.5">
              <button
                type="button"
                aria-label="Choose default workspace folder"
                aria-busy={pickingDefaultFolder()}
                disabled={pickingDefaultFolder()}
                onClick={() => void handlePickDefaultFolder()}
                class="flex-1 min-w-0 h-10 rounded-control border border-line bg-surface hover:bg-surface-2 px-3 flex items-center gap-2.5 text-left transition-colors disabled:opacity-60"
              >
                <FolderIcon class="w-4 h-4 text-muted shrink-0" />
                <span
                  class={`font-mono text-[12.5px] truncate ${
                    currentDefaultFolder() ? "text-fg" : "text-subtle"
                  }`}
                >
                  {currentDefaultFolder() || "Click to choose default folder..."}
                </span>
              </button>
              <Show when={currentDefaultFolder()}>
                <button
                  type="button"
                  aria-label="Open default folder"
                  title="Open in Explorer"
                  onClick={() => void battenStore.triggerOpenFolderPath(currentDefaultFolder())}
                  class="w-9 h-9 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors shrink-0"
                >
                  <ExternalIcon class="w-4 h-4" />
                </button>
              </Show>
              <button
                type="button"
                aria-label="Edit default folder path"
                title={manualFolderOpen() ? "Close path editor" : "Edit path manually"}
                onClick={() => {
                  const nextOpen = !manualFolderOpen();
                  setManualFolderOpen(nextOpen);
                  if (nextOpen) {
                    setManualFolderDraft(currentDefaultFolder());
                    queueMicrotask(() => {
                      manualFolderInputRef?.focus();
                    });
                  }
                }}
                class={`w-9 h-9 rounded-control flex items-center justify-center transition-colors shrink-0 ${
                  manualFolderOpen()
                    ? "bg-surface-hover text-fg"
                    : "text-muted hover:text-fg hover:bg-surface-2"
                }`}
              >
                <EditIcon class="w-4 h-4" />
              </button>
              <Show when={currentDefaultFolder()}>
                <button
                  type="button"
                  aria-label="Clear default folder"
                  title="Clear default folder"
                  onClick={() => void battenStore.setDefaultWorkspaceFolder(null)}
                  class="w-9 h-9 rounded-control text-muted hover:text-bad hover:bg-bad/5 flex items-center justify-center transition-colors shrink-0"
                >
                  <CloseIcon class="w-4 h-4" />
                </button>
              </Show>
            </div>
            <Show when={manualFolderOpen()}>
              <div class="flex items-center gap-2 pt-1">
                <input
                  ref={manualFolderInputRef}
                  type="text"
                  value={manualFolderDraft()}
                  onInput={(event) => setManualFolderDraft(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      void handleSaveManualFolder();
                    }
                  }}
                  placeholder="Path to default project"
                  class="flex-1 min-w-0 h-9 rounded-control border border-line bg-surface px-3 font-mono text-[12.5px] text-fg focus:outline-none focus:border-fg"
                />
                <button
                  type="button"
                  onClick={() => void handleSaveManualFolder()}
                  class="h-9 rounded-pill bg-action text-action-fg px-4 text-[12.5px] font-medium hover:opacity-90 transition-opacity shrink-0"
                >
                  Save
                </button>
              </div>
            </Show>
          </section>

          <section class="flex flex-col gap-2">
            <span class="text-[13px] font-medium text-fg">Default reasoning effort</span>
            <div class="grid grid-cols-4 gap-2">
              <For each={EFFORT_CHOICES}>
                {(choice) => {
                  const isActive = () => battenStore.state.settings.defaultEffort === choice.value;
                  return (
                    <button
                      type="button"
                      onClick={() => void battenStore.updateSettings({ defaultEffort: choice.value })}
                      class={`h-9 rounded-pill text-[12.5px] font-medium transition-colors ${
                        isActive()
                          ? "bg-action text-action-fg"
                          : "bg-surface-2 hover:bg-surface-hover text-fg"
                      }`}
                    >
                      {choice.label}
                    </button>
                  );
                }}
              </For>
            </div>
          </section>
        </Show>

        <Show when={battenStore.state.settingsTab === "appearance"}>
          <div class="flex flex-col gap-1">
            <h1 class="text-[22px] font-medium tracking-tight text-fg">Appearance</h1>
            <p class="text-[13px] text-muted">Follow your system theme or pin Light or Dark.</p>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            {(
              [
                { value: "system", label: "System" },
                { value: "light", label: "Light" },
                { value: "dark", label: "Dark" },
              ] as Array<{ value: ThemePreference; label: string }>
            ).map((option) => {
              const isActive = () => battenStore.state.settings.theme === option.value;
              return (
                <button
                  type="button"
                  onClick={() => void battenStore.updateSettings({ theme: option.value })}
                  class={`rounded-card py-3.5 px-4 text-[13px] font-medium border flex items-center justify-between gap-2 transition-colors ${
                    isActive()
                      ? "bg-action text-action-fg border-transparent"
                      : "bg-surface border-line text-fg hover:bg-surface-2"
                  }`}
                >
                  <span class="flex items-center gap-2">
                    <Show when={option.value === "system"}>
                      <MonitorIcon class="w-4 h-4 shrink-0" />
                    </Show>
                    <Show when={option.value === "light"}>
                      <SunIcon class="w-4 h-4 shrink-0" />
                    </Show>
                    <Show when={option.value === "dark"}>
                      <MoonIcon class="w-4 h-4 shrink-0" />
                    </Show>
                    <span>{option.label}</span>
                  </span>
                  <Show when={isActive()}>
                    <CheckIcon class="w-4 h-4 shrink-0" />
                  </Show>
                </button>
              );
            })}
          </div>
        </Show>

        <Show when={battenStore.state.settingsTab === "checks"}>
          <div class="flex flex-col gap-1">
            <h1 class="text-[22px] font-medium tracking-tight text-fg">Checks</h1>
            <p class="text-[13px] text-muted">
              Automated tests read from <span class="font-mono text-fg">.batten/verify.toml</span> in each workspace.
            </p>
          </div>
          <div class="py-3.5 px-3 rounded-card bg-surface-2/50 flex items-center justify-between gap-4">
            <div class="flex flex-col gap-0.5">
              <span class="text-[13.5px] font-medium text-fg">Auto-run checks after edit</span>
              <span class="text-[12.5px] text-muted">Runs automatically when a turn modifies files</span>
            </div>
            <SwitchPill
              checked={battenStore.state.settings.autoVerifyAfterEdit}
              label="Auto-run checks after edit"
              onToggle={() =>
                void battenStore.updateSettings({
                  autoVerifyAfterEdit: !battenStore.state.settings.autoVerifyAfterEdit,
                })
              }
            />
          </div>
        </Show>

        <Show when={battenStore.state.settingsTab === "approvals"}>
          <div class="flex flex-col gap-1">
            <h1 class="text-[22px] font-medium tracking-tight text-fg">Approvals</h1>
            <p class="text-[13px] text-muted">Choose the default permission level for new threads.</p>
          </div>
          <div class="flex flex-col gap-2">
            {[
              { id: "plan", label: "Plan (read-only)", desc: "Inspect files without making edits" },
              { id: "ask", label: "Ask for approval", desc: "Pause before edits and shell commands" },
              { id: "auto", label: "Approve for me", desc: "Run safe reversible actions automatically" },
              { id: "accept-edits", label: "Full access", desc: "Accept edits automatically with safety guards" },
            ].map((option) => (
              <button
                type="button"
                onClick={() =>
                  void battenStore.updateSettings({
                    defaultMode: option.id as typeof battenStore.state.settings.defaultMode,
                  })
                }
                class={`p-3 rounded-card text-left flex items-center justify-between transition-colors ${
                  battenStore.state.settings.defaultMode === option.id
                    ? "bg-surface-hover"
                    : "bg-surface-2/40 hover:bg-surface-2"
                }`}
              >
                <div class="flex flex-col gap-0.5">
                  <span class="text-[13.5px] font-medium text-fg">{option.label}</span>
                  <span class="text-[12.5px] text-muted">{option.desc}</span>
                </div>
                <Show when={battenStore.state.settings.defaultMode === option.id}>
                  <CheckIcon class="w-4 h-4 text-fg shrink-0" />
                </Show>
              </button>
            ))}
          </div>
        </Show>

        <Show when={battenStore.state.settingsTab === "notifications"}>
          <div class="flex flex-col gap-1">
            <h1 class="text-[22px] font-medium tracking-tight text-fg">Notifications</h1>
            <p class="text-[13px] text-muted">Alerts when a turn needs approval or finishes in the background.</p>
          </div>
          <div class="py-3.5 px-3 rounded-card bg-surface-2/50 flex items-center justify-between gap-4">
            <div class="flex flex-col gap-0.5">
              <span class="text-[13.5px] font-medium text-fg">Enable notifications</span>
              <span class="text-[12px] text-muted">{formatNotificationHint()}</span>
            </div>
            <SwitchPill
              checked={battenStore.state.settings.notifications}
              label="Enable notifications"
              onToggle={() => void battenStore.toggleNotifications()}
            />
          </div>
        </Show>

        <Show when={battenStore.state.settingsTab === "shortcuts"}>
          <div class="flex flex-wrap items-center justify-between gap-4">
            <div class="flex flex-col gap-1">
              <h1 class="text-[22px] font-medium tracking-tight text-fg">Keyboard shortcuts</h1>
              <p class="text-[13px] text-muted">
                Click any shortcut to rebind. Press Escape to cancel.
              </p>
            </div>
            <Show when={hasCustomShortcuts()}>
              <button
                type="button"
                onClick={() => {
                  setRecordingActionId(null);
                  void battenStore.resetAllKeybindings();
                }}
                class="rounded-pill bg-surface-2 hover:bg-surface-hover px-3.5 py-2 text-[12.5px] font-medium text-fg transition-colors shrink-0"
              >
                Reset all
              </button>
            </Show>
          </div>
          <div class="flex flex-col gap-1.5">
            <For each={SHORTCUT_DEFINITIONS}>
              {(item) => {
                const isRecording = () => recordingActionId() === item.id;
                const isCustomized = () =>
                  Boolean(battenStore.state.settings.keybindings[item.id]);
                const displayText = () =>
                  isRecording()
                    ? "Press keys..."
                    : formatBindingForDisplay(
                        resolveShortcut(item.id, battenStore.state.settings.keybindings),
                      );
                return (
                  <div class="px-3 py-2.5 rounded-card bg-surface-2/50 flex items-center justify-between gap-3 text-[13px]">
                    <span class="text-fg">{item.label}</span>
                    <div class="flex items-center gap-2 shrink-0">
                      <Show when={isCustomized() && !isRecording()}>
                        <button
                          type="button"
                          onClick={() => {
                            void battenStore.updateKeybinding(item.id, null).then(() => {
                              battenStore.showToast(`Reset ${item.label} shortcut`);
                            });
                          }}
                          class="text-[12px] text-muted hover:text-fg transition-colors"
                        >
                          Reset
                        </button>
                      </Show>
                      <button
                        type="button"
                        aria-label={`Edit shortcut for ${item.label}`}
                        aria-pressed={isRecording()}
                        onClick={() =>
                          setRecordingActionId((previous) =>
                            previous === item.id ? null : item.id,
                          )
                        }
                        class={`h-7 min-w-[84px] px-2.5 rounded-control font-mono text-[11.5px] font-medium flex items-center justify-center transition-colors ${
                          isRecording()
                            ? "bg-action text-action-fg"
                            : "bg-surface border border-line text-fg hover:border-fg"
                        }`}
                      >
                        {displayText()}
                      </button>
                    </div>
                  </div>
                );
              }}
            </For>
          </div>
        </Show>

        <Show when={battenStore.state.settingsTab === "connections"}>
          <div class="flex flex-wrap items-center justify-between gap-4">
            <div class="flex flex-col gap-1">
              <h1 class="text-[22px] font-medium tracking-tight text-fg">Connections</h1>
              <p class="text-[13px] text-muted">Live status for the connected daemon.</p>
            </div>
            <button
              type="button"
              onClick={() => void battenStore.refreshConnectionStatus()}
              class="rounded-pill bg-surface-2 hover:bg-surface-hover text-fg px-3.5 py-2 text-[13px] font-medium flex items-center gap-1.5 transition-colors shrink-0"
            >
              <RetryIcon class="w-3.5 h-3.5" />
              <span>Refresh</span>
            </button>
          </div>
          <div class="flex flex-col gap-1.5 text-[13px]">
            <div class="px-3 py-2.5 rounded-card bg-surface-2/50 flex items-center justify-between gap-3">
              <span class="text-muted">Status</span>
              <span
                class={`font-medium ${
                  battenStore.state.connectionState === "connected" ? "text-ok" : "text-warn"
                }`}
              >
                {battenStore.state.connectionState === "connected" ? "Connected" : "Reconnecting"}
              </span>
            </div>
            <div class="px-3 py-2.5 rounded-card bg-surface-2/50 flex items-center justify-between gap-3">
              <span class="text-muted">Host</span>
              <span class="font-mono text-fg truncate">
                {typeof window !== "undefined" ? window.location.origin : "127.0.0.1"}
              </span>
            </div>
            <div class="px-3 py-2.5 rounded-card bg-surface-2/50 flex items-center justify-between gap-3">
              <span class="text-muted">Version</span>
              <span class="font-mono text-fg">{battenStore.state.health?.version ?? "unknown"}</span>
            </div>
            <div class="px-3 py-2.5 rounded-card bg-surface-2/50 flex items-center justify-between gap-3">
              <span class="text-muted">Safety guard</span>
              <span class="font-mono text-fg">
                {battenStore.state.health?.guardAvailable ? "Active" : "Unavailable"}
              </span>
            </div>
            <div class="px-3 py-2.5 rounded-card bg-surface-2/50 flex items-center justify-between gap-3">
              <span class="text-muted">Guard latency (p50 / p95)</span>
              <span class="font-mono text-fg">
                {battenStore.state.metrics
                  ? `${battenStore.state.metrics.guard.p50Ms}ms / ${battenStore.state.metrics.guard.p95Ms}ms`
                  : "0ms / 0ms"}
              </span>
            </div>
            <div class="px-3 py-2.5 rounded-card bg-surface-2/50 flex items-center justify-between gap-3">
              <span class="text-muted">Active / Hibernated sessions</span>
              <span class="font-mono text-fg">
                {battenStore.state.metrics?.activeInstances ?? 0} / {battenStore.state.metrics?.hibernatedSessions ?? 0}
              </span>
            </div>
          </div>
        </Show>

        <Show when={battenStore.state.settingsTab === "storage"}>
          <div class="flex flex-col gap-1">
            <h1 class="text-[22px] font-medium tracking-tight text-fg">Storage &amp; Export</h1>
            <p class="text-[13px] text-muted">
              Threads are stored locally in SQLite WAL with zstd compression for large payloads.
            </p>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[13px]">
            <div class="px-3 py-2.5 rounded-card bg-surface-2/50 flex items-center justify-between">
              <span class="text-muted">Active threads</span>
              <span class="font-mono text-fg">{activeThreads().length}</span>
            </div>
            <div class="px-3 py-2.5 rounded-card bg-surface-2/50 flex items-center justify-between">
              <span class="text-muted">Archived threads</span>
              <span class="font-mono text-fg">{archivedThreads().length}</span>
            </div>
          </div>

          <section class="flex flex-col gap-2">
            <h2 class="text-[13px] font-medium text-muted">Archived threads</h2>
            <Show
              when={archivedThreads().length > 0}
              fallback={
                <div class="rounded-card border border-dashed border-line p-4 text-[13px] text-subtle">
                  No archived threads.
                </div>
              }
            >
              <div class="flex flex-col gap-1.5">
                <For each={archivedThreads()}>
                  {(thread) => (
                    <div class="px-3 py-2.5 rounded-card bg-surface-2/50 flex items-center justify-between gap-3 text-[13px]">
                      <div class="flex flex-col gap-0.5 min-w-0">
                        <span class="font-medium text-fg truncate">{thread.title}</span>
                        <span class="font-mono text-[11.5px] text-muted truncate">
                          {basenameOfPath(thread.workingDirectory)}
                        </span>
                      </div>
                      <div class="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            void battenStore
                              .handleThreadPatch(thread.id, { archived: false })
                              .then(() => battenStore.showToast("Thread restored"))
                          }
                          class="rounded-pill bg-surface hover:bg-surface-hover px-3 py-1 text-[12px] font-medium text-fg transition-colors"
                        >
                          Restore
                        </button>
                        <button
                          type="button"
                          aria-label={`Delete ${thread.title}`}
                          onClick={() => void battenStore.handleThreadDelete(thread.id)}
                          class="w-7 h-7 rounded-control text-muted hover:text-bad hover:bg-bad/5 flex items-center justify-center transition-colors"
                        >
                          <TrashIcon class="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  )}
                </For>
              </div>
            </Show>
          </section>
        </Show>
      </div>

      <dialog
        ref={providerDialogRef}
        closedby="any"
        aria-labelledby="provider-modal-title"
        onClose={() => closeProviderModal()}
        class="m-auto w-[520px] max-w-[calc(100vw-32px)] rounded-plate bg-surface border border-line shadow-glass p-0 text-fg overflow-hidden"
      >
        <div class="p-5 flex flex-col gap-4">
          <div class="flex items-center justify-between gap-3">
            <h1 id="provider-modal-title" class="text-[16px] font-medium text-fg">
              {editingProviderId()
                ? `Edit ${editingProviderName() || "provider"}`
                : "Add provider"}
            </h1>
            <button
              type="button"
              aria-label="Close modal"
              onClick={() => closeProviderModal()}
              class="w-7 h-7 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
            >
              <CloseIcon class="w-4 h-4" />
            </button>
          </div>

          <div class="grid grid-cols-2 sm:flex sm:flex-nowrap sm:items-center gap-1.5">
            {(["antigravity", "codex", "claude", "local"] as TemplateChoice[]).map((choice) => (
              <button
                type="button"
                onClick={() => selectTemplate(choice)}
                class={`rounded-pill px-2.5 py-1.5 text-[12px] font-medium flex items-center justify-center sm:justify-start gap-1.5 whitespace-nowrap transition-colors ${
                  templateChoice() === choice
                    ? "bg-action text-action-fg"
                    : "bg-surface-2 hover:bg-surface-hover text-fg"
                }`}
              >
                <ProviderLogo brand={TEMPLATE_PRESETS[choice].brand} class="w-3.5 h-3.5 shrink-0" />
                <span>{TEMPLATE_PRESETS[choice].label}</span>
              </button>
            ))}
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div class="flex flex-col gap-1.5">
              <label for="provider-name-input" class="text-[12px] font-medium text-muted">
                Name
              </label>
              <input
                id="provider-name-input"
                ref={providerNameInputRef}
                type="text"
                value={formName()}
                onInput={(event) => {
                  setFormName(event.currentTarget.value);
                  setValidationError(null);
                }}
                class="h-9 rounded-control border border-line bg-surface px-3 text-[13px] text-fg focus:outline-none focus:border-fg focus-visible:ring-2 focus-visible:ring-fg"
              />
            </div>
            <div class="flex flex-col gap-1.5">
              <label for="provider-model-input" class="text-[12px] font-medium text-muted">
                Default model
              </label>
              <input
                id="provider-model-input"
                type="text"
                value={formModel()}
                onInput={(event) => setFormModel(event.currentTarget.value)}
                class="h-9 rounded-control border border-line bg-surface px-3 text-[13px] text-fg focus:outline-none focus:border-fg focus-visible:ring-2 focus-visible:ring-fg"
              />
            </div>
            <div class="sm:col-span-2 flex flex-col gap-1.5">
              <label for="provider-target-input" class="text-[12px] font-medium text-muted">
                {templateChoice() === "local" ? "API base URL" : "CLI command"}
              </label>
              <input
                id="provider-target-input"
                type="text"
                value={formTarget()}
                onInput={(event) => {
                  setFormTarget(event.currentTarget.value);
                  setValidationError(null);
                }}
                class="h-9 rounded-control border border-line bg-surface px-3 font-mono text-[12.5px] text-fg focus:outline-none focus:border-fg focus-visible:ring-2 focus-visible:ring-fg"
              />
            </div>
          </div>

          <Show when={validationError()}>
            {(message) => <div class="text-[12.5px] text-bad">{message()}</div>}
          </Show>

          <Show when={testResult()}>
            {(result) => (
              <div class={`text-[12.5px] ${result().ok ? "text-ok" : "text-bad"}`}>
                {result().message}
              </div>
            )}
          </Show>

          <div class="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => closeProviderModal()}
              class="rounded-pill bg-surface-2 hover:bg-surface-hover text-fg px-3.5 py-1.5 text-[12.5px] font-medium transition-colors"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={testing() || !canSubmitProviderForm()}
              onClick={() => void handleTest()}
              class="rounded-pill bg-surface-2 hover:bg-surface-hover disabled:opacity-50 text-fg px-3.5 py-1.5 text-[12.5px] font-medium transition-colors"
            >
              {testing() ? "Testing..." : "Test connection"}
            </button>
            <button
              type="button"
              disabled={!canSubmitProviderForm()}
              onClick={() => void handleSave()}
              class="rounded-pill bg-action text-action-fg disabled:opacity-50 px-4 py-1.5 text-[12.5px] font-medium hover:opacity-90 transition-opacity"
            >
              Save
            </button>
          </div>
        </div>
      </dialog>
    </main>
  );
}
