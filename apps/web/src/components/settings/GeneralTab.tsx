import {
  DETERMINISTIC_COMPACTION_MODEL,
  formatModelDisplayName,
  formatProviderDisplayName,
} from "@batten/protocol";
import { createMemo, createSignal, For, Show } from "solid-js";
import {
  EXPERIENCE_PROFILE_ORDER,
  getExperienceProfileMeta,
  isAdvancedGeneralSettingVisible,
} from "../../lib/experience-profile";
import type { ReasoningEffort } from "../../lib/types";
import { battenStore } from "../../state/store";
import { CloseIcon, EditIcon, ExternalIcon } from "../Icons";
import { SelectControl } from "../SelectControl";
import { RemoteAccessSection } from "./RemoteAccessSection";
import {
  EFFORT_CHOICES,
  formatCompactPath,
  SettingsRow,
  SettingsSection,
  SwitchPill,
} from "./SettingsPrimitives";

export function GeneralTab() {
  const [showAdvancedGeneral, setShowAdvancedGeneral] = createSignal(false);
  const [manualFolderOpen, setManualFolderOpen] = createSignal(false);
  const [manualFolderDraft, setManualFolderDraft] = createSignal("");
  const [pickingDefaultFolder, setPickingDefaultFolder] = createSignal(false);
  let manualFolderInputRef: HTMLInputElement | undefined;

  const currentDefaultFolder = () =>
    battenStore.state.settings.defaultWorkingDirectory ?? "";

  const collectReadyNativeModels = () => {
    const entries: Array<{ profileId: string; providerLabel: string; model: string }> = [];
    for (const status of battenStore.state.providers?.statuses ?? []) {
      if (!status.ready || status.profile.driver !== "native-llm") {
        continue;
      }
      const profile = status.profile;
      const providerLabel = formatProviderDisplayName(profile);
      const candidates = Array.from(
        new Set([...(profile.defaultModel ? [profile.defaultModel] : []), ...profile.models]),
      ).filter((model) => model.trim().length > 0);
      for (const model of candidates) {
        entries.push({ profileId: profile.id, providerLabel, model });
      }
    }
    return entries;
  };

  const backgroundModelOptions = createMemo(() => {
    const options: Array<{ value: string; label: string }> = [
      { value: "", label: "Follow thread model (default)" },
    ];
    const seen = new Set<string>([""]);
    for (const { profileId, providerLabel, model } of collectReadyNativeModels()) {
      const value = `${profileId}::${model}`;
      if (seen.has(value)) {
        continue;
      }
      seen.add(value);
      options.push({
        value,
        label: `${formatModelDisplayName(model)} (${providerLabel})`,
      });
    }
    const savedProfile = (battenStore.state.settings.backgroundModelProfileId ?? "").trim();
    const savedModel = (battenStore.state.settings.backgroundModel ?? "").trim();
    if (savedProfile && savedModel) {
      const savedValue = `${savedProfile}::${savedModel}`;
      if (!seen.has(savedValue)) {
        options.push({ value: savedValue, label: `Saved: ${savedModel} (${savedProfile})` });
      }
    }
    return options;
  });

  const selectedBackgroundModelValue = createMemo(() => {
    const profileId = (battenStore.state.settings.backgroundModelProfileId ?? "").trim();
    const model = (battenStore.state.settings.backgroundModel ?? "").trim();
    return profileId && model ? `${profileId}::${model}` : "";
  });

  const compactionModelOptions = createMemo(() => {
    const options: Array<{ value: string; label: string }> = [
      { value: "", label: "Active session model (Auto)" },
      { value: DETERMINISTIC_COMPACTION_MODEL, label: "Fast deterministic (no LLM)" },
    ];
    const seen = new Set<string>(["", DETERMINISTIC_COMPACTION_MODEL]);
    for (const { profileId, providerLabel, model } of collectReadyNativeModels()) {
      const value = `${profileId}:${model}`;
      if (seen.has(value)) {
        continue;
      }
      seen.add(value);
      options.push({
        value,
        label: `${formatModelDisplayName(model)} (${providerLabel})`,
      });
    }
    const savedValue = (battenStore.state.settings.compactionModel ?? "").trim();
    if (savedValue && !seen.has(savedValue)) {
      options.push({ value: savedValue, label: `Saved: ${savedValue}` });
    }
    return options;
  });

  const saveCompactionModel = async (rawValue: string, showToastEvenIfUnchanged = false) => {
    const trimmed = rawValue.trim();
    const current = battenStore.state.settings.compactionModel ?? "";
    if (!showToastEvenIfUnchanged && trimmed === current) {
      return;
    }
    await battenStore.updateSettings({ compactionModel: trimmed || null });
    battenStore.showToast("Saved compaction model");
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

  return (
    <>
      <div class="flex flex-col gap-1">
        <h1 class="text-[22px] font-medium tracking-tight text-fg">General</h1>
        <p class="text-[13px] text-muted">
          Choose your experience level, automated checks, and workspace preferences.
        </p>
      </div>

      <SettingsSection id="settings-experience" title="Experience level">
        <div class="p-3.5 flex flex-col gap-3">
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <For each={EXPERIENCE_PROFILE_ORDER}>
              {(profileId) => {
                const meta = getExperienceProfileMeta(profileId);
                const isActive = () =>
                  battenStore.state.settings.experienceProfile === profileId;
                return (
                  <button
                    type="button"
                    aria-pressed={isActive()}
                    onClick={() => {
                      if (!isActive()) {
                        void battenStore.applyExperienceProfile(profileId, {
                          applyDefaults: true,
                        });
                      }
                    }}
                    class={`rounded-card border p-3 text-left flex flex-col gap-1.5 transition-colors ${
                      isActive()
                        ? "border-fg bg-surface-2"
                        : "border-line bg-surface hover:bg-surface-hover"
                    }`}
                  >
                    <div class="flex items-center justify-between gap-2">
                      <span class="text-[13px] font-medium text-fg">{meta.label}</span>
                      <Show when={isActive()}>
                        <span class="text-[11px] font-medium text-muted">Active</span>
                      </Show>
                    </div>
                    <span class="text-[11.5px] text-muted leading-snug">{meta.tagline}</span>
                  </button>
                );
              }}
            </For>
          </div>
        </div>
      </SettingsSection>

      <SettingsSection
        id="settings-automation"
        title="Automation"
        action={
          <Show when={battenStore.state.settings.experienceProfile === "guided"}>
            <button
              type="button"
              onClick={() => setShowAdvancedGeneral((previous) => !previous)}
              class="h-7 rounded-pill bg-surface-2 hover:bg-surface-hover px-3 text-[11.5px] font-medium text-fg transition-colors shrink-0"
            >
              {showAdvancedGeneral() ? "Hide advanced" : "Advanced"}
            </button>
          </Show>
        }
      >
        <SettingsRow
          title="Auto-run checks after edit"
          description="Runs project test and lint commands defined in .batten/verify.toml (or auto-detected checks) automatically when a turn modifies files."
        >
          <SwitchPill
            checked={battenStore.state.settings.autoVerifyAfterEdit}
            label="Auto-run checks after edit"
            onToggle={() =>
              void battenStore.updateSettings({
                autoVerifyAfterEdit: !battenStore.state.settings.autoVerifyAfterEdit,
              })
            }
          />
        </SettingsRow>
        <SettingsRow
          title="Auto-compact long sessions"
          description="Builds a background summary checkpoint once a conversation reaches 75% of the model context window."
        >
          <SwitchPill
            checked={battenStore.state.settings.autoCompactEnabled}
            label="Auto-compact long sessions"
            onToggle={() =>
              void battenStore.updateSettings({
                autoCompactEnabled: !battenStore.state.settings.autoCompactEnabled,
              })
            }
          />
        </SettingsRow>
        <Show
          when={
            battenStore.state.settings.autoCompactEnabled &&
            isAdvancedGeneralSettingVisible(
              battenStore.state.settings.experienceProfile,
              showAdvancedGeneral(),
            )
          }
        >
          <SettingsRow
            title="Compaction model"
            description="Defaults to the active chat model for direct API/local chats, delegates to Codex/Claude/ACP harnesses automatically, or lets you pin a model or deterministic mode."
          >
            <SelectControl
              ariaLabel="Compaction model"
              align="end"
              class="w-[240px]"
              value={battenStore.state.settings.compactionModel ?? ""}
              options={compactionModelOptions()}
              onChange={(value) => {
                void saveCompactionModel(value, true);
              }}
            />
          </SettingsRow>
        </Show>
        <SettingsRow
          title="Prevent sleep while turns run"
          description="Keeps your desktop awake while an active agent turn is executing."
        >
          <SwitchPill
            checked={battenStore.state.settings.preventSleepWhileRunning}
            label="Prevent sleep while turns run"
            onToggle={() =>
              void battenStore.updateSettings({
                preventSleepWhileRunning: !battenStore.state.settings.preventSleepWhileRunning,
              })
            }
          />
        </SettingsRow>
        <SettingsRow
          title="Log unasked design decisions"
          description="Records up to 4 taste or design choices the agent made without being asked inside the turn receipt, with one-click Switch and Save preference actions."
        >
          <SwitchPill
            checked={battenStore.state.settings.trackDesignDecisions}
            label="Log unasked design decisions"
            onToggle={() =>
              void battenStore.updateSettings({
                trackDesignDecisions: !battenStore.state.settings.trackDesignDecisions,
              })
            }
          />
        </SettingsRow>
        <Show
          when={isAdvancedGeneralSettingVisible(
            battenStore.state.settings.experienceProfile,
            showAdvancedGeneral(),
          )}
        >
          <SettingsRow
            title="Keep schedules running when window is closed"
            description="Off by default so background crons pause when you close batten. Turn on to keep standing schedules running in the tray."
          >
            <SwitchPill
              checked={battenStore.state.settings.backgroundCronWhenClosed}
              label="Keep schedules running when window is closed"
              onToggle={() =>
                void battenStore.updateSettings({
                  backgroundCronWhenClosed: !battenStore.state.settings.backgroundCronWhenClosed,
                })
              }
            />
          </SettingsRow>
          <SettingsRow
            title="Max concurrent background tasks"
            description="Tasks above this limit wait in a FIFO queue and start automatically as slots free up. Also editable in settings.json."
          >
            <input
              type="number"
              min={1}
              max={32}
              aria-label="Max concurrent background tasks"
              value={battenStore.state.settings.maxConcurrentBackgroundTasks}
              onChange={(event) => {
                const parsed = Math.trunc(Number(event.currentTarget.value));
                if (Number.isFinite(parsed)) {
                  const clamped = Math.max(1, Math.min(32, parsed));
                  void battenStore.updateSettings({
                    maxConcurrentBackgroundTasks: clamped,
                  });
                }
              }}
              class="w-20 h-8 rounded-control border border-line bg-surface px-2.5 text-[16px] sm:text-[12.5px] font-mono tabular-nums text-fg text-right focus:outline-none focus:border-accent"
            />
          </SettingsRow>
          <SettingsRow
            title="Background / utility model"
            description="Optional cheaper model used for isolated background schedules. Defaults to the thread's active model."
          >
            <SelectControl
              ariaLabel="Background / utility model"
              value={selectedBackgroundModelValue()}
              options={backgroundModelOptions()}
              onChange={(nextValue) => {
                const trimmed = nextValue.trim();
                if (!trimmed) {
                  void battenStore.updateSettings({
                    backgroundModelProfileId: null,
                    backgroundModel: null,
                  });
                  return;
                }
                const separatorIndex = trimmed.indexOf("::");
                if (separatorIndex <= 0) {
                  return;
                }
                const profileId = trimmed.slice(0, separatorIndex);
                const model = trimmed.slice(separatorIndex + 2);
                void battenStore.updateSettings({
                  backgroundModelProfileId: profileId || null,
                  backgroundModel: model || null,
                });
              }}
            />
          </SettingsRow>
        </Show>
        <SettingsRow
          title="Suggest next prompt"
          description="Predict a short follow-up prompt in the empty composer after each completed turn using your session's warm cache."
        >
          <SwitchPill
            checked={battenStore.state.settings.promptSuggestionsEnabled}
            label="Suggest next prompt"
            onToggle={() =>
              void battenStore.updateSettings({
                promptSuggestionsEnabled:
                  !battenStore.state.settings.promptSuggestionsEnabled,
              })
            }
          />
        </SettingsRow>
        <SettingsRow
          title="Confirm moving sessions between projects"
          description="Ask before moving a session with messages to a different project folder."
        >
          <SwitchPill
            checked={battenStore.state.settings.confirmMoveThreadBetweenProjects}
            label="Confirm moving sessions between projects"
            onToggle={() =>
              void battenStore.updateSettings({
                confirmMoveThreadBetweenProjects:
                  !battenStore.state.settings.confirmMoveThreadBetweenProjects,
              })
            }
          />
        </SettingsRow>
      </SettingsSection>

      <RemoteAccessSection />

      <SettingsSection title="Workspace">
        <SettingsRow
          title="Folder for general chats"
          description="Optional default folder for new chats outside a project. Leave empty to use the built-in General workspace."
        >
          <Show when={currentDefaultFolder()}>
            <span
              class="hidden sm:inline font-mono text-[12px] text-muted max-w-[210px] truncate select-text"
              title={currentDefaultFolder()}
            >
              {formatCompactPath(currentDefaultFolder())}
            </span>
          </Show>
          <button
            type="button"
            aria-label="Choose default workspace folder"
            aria-busy={pickingDefaultFolder()}
            disabled={pickingDefaultFolder()}
            onClick={() => void handlePickDefaultFolder()}
            class="h-8 rounded-pill bg-surface border border-line hover:bg-surface-2 px-3 text-[12.5px] font-medium text-fg transition-colors disabled:opacity-60"
          >
            {currentDefaultFolder() ? "Change" : "Choose"}
          </button>
          <Show when={currentDefaultFolder()}>
            <button
              type="button"
              aria-label="Open default folder"
              title="Open in Explorer"
              onClick={() => void battenStore.triggerOpenFolderPath(currentDefaultFolder())}
              class="w-7 h-7 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
            >
              <ExternalIcon class="w-3.5 h-3.5" />
            </button>
          </Show>
          <button
            type="button"
            aria-label={manualFolderOpen() ? "Close path editor" : "Edit path"}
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
            class={`w-7 h-7 rounded-control flex items-center justify-center transition-colors ${
              manualFolderOpen()
                ? "bg-surface-hover text-fg"
                : "text-muted hover:text-fg hover:bg-surface-2"
            }`}
          >
            <EditIcon class="w-3.5 h-3.5 shrink-0" />
          </button>
          <Show when={currentDefaultFolder()}>
            <button
              type="button"
              aria-label="Clear default folder"
              title="Clear default folder"
              onClick={() => void battenStore.setDefaultWorkspaceFolder(null)}
              class="w-7 h-7 rounded-control text-muted hover:text-bad hover:bg-bad/5 flex items-center justify-center transition-colors"
            >
              <CloseIcon class="w-3.5 h-3.5" />
            </button>
          </Show>
        </SettingsRow>
        <Show when={manualFolderOpen()}>
          <div class="flex items-center gap-2 pb-2">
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
              class="flex-1 min-w-0 h-8 rounded-control border border-line bg-surface px-3 font-mono text-[12.5px] text-fg focus:outline-none focus:border-fg"
            />
            <button
              type="button"
              onClick={() => void handleSaveManualFolder()}
              class="h-8 rounded-pill bg-action text-action-fg px-4 text-[12.5px] font-medium hover:opacity-90 transition-opacity shrink-0"
            >
              Save
            </button>
          </div>
        </Show>
        <SettingsRow
          title="Default reasoning effort"
          description="Balance speed and thinking depth for new turns."
        >
          <SelectControl
            ariaLabel="Default reasoning effort"
            value={battenStore.state.settings.defaultEffort}
            onChange={(value) =>
              void battenStore.updateSettings({ defaultEffort: value as ReasoningEffort })
            }
            options={EFFORT_CHOICES}
          />
        </SettingsRow>
        <SettingsRow
          title="Send shortcut"
          description="Choose whether Enter sends immediately or inserts a newline."
        >
          <SelectControl
            ariaLabel="Send shortcut"
            value={battenStore.state.settings.sendShortcut}
            onChange={(value) =>
              void battenStore.updateSettings({
                sendShortcut: value as "enter" | "ctrl_enter",
              })
            }
            options={[
              { value: "enter", label: "Enter to send" },
              { value: "ctrl_enter", label: "Ctrl+Enter to send" },
            ]}
          />
        </SettingsRow>
        <SettingsRow
          title="Follow-up while running"
          description="Queue waits for the current reply. Interrupt stops it and sends right away."
        >
          <SelectControl
            ariaLabel="Follow-up while running"
            value={battenStore.state.settings.followUpBehavior ?? "queue"}
            onChange={(value) =>
              void battenStore.updateSettings({
                followUpBehavior: value as "queue" | "interrupt",
              })
            }
            options={[
              { value: "queue", label: "Queue" },
              { value: "interrupt", label: "Interrupt" },
            ]}
          />
        </SettingsRow>
        <SettingsRow
          title="Report an issue"
          description="Open the public batten issue tracker on GitHub."
        >
          <a
            href="https://github.com/codepawl/batten/issues/new"
            target="_blank"
            rel="noreferrer"
            class="h-8 rounded-pill bg-surface border border-line hover:bg-surface-2 px-3.5 text-[12.5px] font-medium text-fg inline-flex items-center gap-1.5 transition-colors"
          >
            <span>Report issue</span>
            <ExternalIcon class="w-3.5 h-3.5" />
          </a>
        </SettingsRow>
      </SettingsSection>
    </>
  );
}
