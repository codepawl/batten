import {
  formatModelDisplayName,
  formatProviderDisplayName,
  type ExperienceProfile,
} from "@batten/protocol";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  lazy,
  onCleanup,
  onMount,
  Show,
  Suspense,
} from "solid-js";
import { attachDialogBackdropDismiss } from "../../lib/dismiss";
import {
  EXPERIENCE_PROFILE_ORDER,
  getExperienceProfileMeta,
} from "../../lib/experience-profile";
import { battenStore } from "../../state/store";
import { CheckIcon, CloseIcon, FolderIcon, SparkleIcon } from "../Icons";
import { ProviderLogo } from "../ProviderLogo";

const MemoryImportModal = lazy(() =>
  import("../memory/MemoryImportModal").then((mod) => ({ default: mod.MemoryImportModal })),
);

export function QuickStartModal() {
  let dialogRef: HTMLDialogElement | undefined;
  const [step, setStep] = createSignal<1 | 2 | 3>(1);
  const [selectedProfile, setSelectedProfile] = createSignal<ExperienceProfile>(
    battenStore.state.settings.experienceProfile,
  );
  const [finishing, setFinishing] = createSignal(false);
  const [importOpen, setImportOpen] = createSignal(false);

  const readyProviders = createMemo(() =>
    (battenStore.state.providers?.statuses ?? []).filter((entry) => entry.ready),
  );

  const closeModal = (markCompleted = false) => {
    battenStore.setState("quickStartModalOpen", false);
    if (markCompleted && !battenStore.state.settings.onboardingCompleted) {
      void battenStore.updateSettings({ onboardingCompleted: true });
    }
  };

  createEffect(() => {
    if (!dialogRef) {
      return;
    }
    const open = battenStore.state.quickStartModalOpen;
    if (open && !dialogRef.open) {
      setStep(1);
      setImportOpen(false);
      setSelectedProfile(battenStore.state.settings.experienceProfile);
      dialogRef.showModal();
    } else if (!open && dialogRef.open) {
      setImportOpen(false);
      dialogRef.close();
    }
  });

  onMount(() => {
    if (!dialogRef) {
      return;
    }
    const cleanup = attachDialogBackdropDismiss(dialogRef, () => closeModal(true));
    onCleanup(cleanup);
  });

  const handleFinish = async () => {
    setFinishing(true);
    try {
      await battenStore.applyExperienceProfile(selectedProfile(), {
        applyDefaults: true,
        markOnboardingCompleted: true,
      });
      closeModal(false);
    } finally {
      setFinishing(false);
    }
  };

  return (
    <>
      <dialog
      ref={dialogRef}
      closedby="any"
      aria-labelledby="quick-start-title"
      onClose={() => closeModal(true)}
      class="m-auto w-[min(580px,calc(100vw-32px))] rounded-plate border border-line bg-surface p-0 text-fg shadow-glass backdrop:bg-fg/20 backdrop:backdrop-blur-[2px]"
    >
      <div class="p-5 flex flex-col gap-4">
        <div class="flex items-start justify-between gap-3">
          <div class="flex items-center gap-2.5 min-w-0">
            <div class="w-8 h-8 rounded-control bg-surface-2 flex items-center justify-center shrink-0">
              <SparkleIcon class="w-4 h-4 text-fg" />
            </div>
            <div class="flex flex-col gap-0.5">
              <h2 id="quick-start-title" class="text-[15px] font-medium tracking-tight text-fg">
                Getting started
              </h2>
              <p class="text-[12px] text-muted">
                Step {step()} of 3: {step() === 1 ? "Choose your experience level" : step() === 2 ? "Check your AI providers" : "Pick your starting folder"}
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close Getting started setup"
            onClick={() => closeModal(true)}
            class="w-7 h-7 rounded-pill text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors shrink-0"
          >
            <CloseIcon class="w-3.5 h-3.5" />
          </button>
        </div>

        <Show when={step() === 1}>
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <For each={EXPERIENCE_PROFILE_ORDER}>
              {(profileId) => {
                const meta = getExperienceProfileMeta(profileId);
                const isSelected = () => selectedProfile() === profileId;
                return (
                  <button
                    type="button"
                    aria-pressed={isSelected()}
                    onClick={() => {
                      setSelectedProfile(profileId);
                      void battenStore.applyExperienceProfile(profileId, {
                        applyDefaults: true,
                        silent: true,
                      });
                    }}
                    class={`rounded-card border p-3.5 text-left flex flex-col gap-2 transition-colors ${
                      isSelected()
                        ? "border-fg bg-surface-2"
                        : "border-line bg-surface hover:bg-surface-hover"
                    }`}
                  >
                    <div class="flex items-center justify-between gap-2">
                      <span class="text-[13.5px] font-medium text-fg">{meta.label}</span>
                      <Show when={isSelected()}>
                        <CheckIcon class="w-3.5 h-3.5 text-fg shrink-0" />
                      </Show>
                    </div>
                    <p class="text-[11.5px] text-muted leading-snug">{meta.tagline}</p>
                    <ul class="flex flex-col gap-1 pt-0.5 text-[11px] text-subtle">
                      <For each={meta.highlights}>
                        {(line) => <li>{line}</li>}
                      </For>
                    </ul>
                  </button>
                );
              }}
            </For>
          </div>
        </Show>

        <Show when={step() === 2}>
          <div class="flex flex-col gap-2">
            <Show
              when={readyProviders().length > 0}
              fallback={
                <div class="rounded-card border border-dashed border-line bg-surface-2/50 p-4 flex flex-col gap-2">
                  <span class="text-[13px] font-medium text-fg">No AI provider ready yet</span>
                  <span class="text-[12px] text-muted">
                    Connect Antigravity, Codex, Claude Code, Ollama, or an API key in Settings.
                  </span>
                  <div>
                    <button
                      type="button"
                      onClick={() => {
                        closeModal(true);
                        battenStore.openSettings("providers");
                      }}
                      class="h-8 rounded-pill bg-action text-action-fg px-3.5 text-[12px] font-medium hover:opacity-90 transition-opacity"
                    >
                      Open Providers
                    </button>
                  </div>
                </div>
              }
            >
              <p class="text-[12px] text-muted">
                Select which ready provider should be your default for new threads.
              </p>
              <div class="flex flex-col gap-1.5">
                <For each={readyProviders()}>
                  {(entry) => {
                    const isDefault = () =>
                      (battenStore.state.settings.defaultProfileId ??
                        battenStore.resolvedDefaultProfileId()) === entry.profile.id;
                    return (
                      <button
                        type="button"
                        onClick={() =>
                          void battenStore.updateSettings({
                            defaultProfileId: entry.profile.id,
                            defaultModel: entry.profile.defaultModel || null,
                          })
                        }
                        class={`rounded-control border px-3 py-2.5 flex items-center justify-between gap-2 text-left transition-colors ${
                          isDefault()
                            ? "border-fg bg-surface-2"
                            : "border-line bg-surface hover:bg-surface-hover"
                        }`}
                      >
                        <div class="flex items-center gap-2.5 min-w-0">
                          <ProviderLogo profile={entry.profile} class="w-4 h-4 text-fg shrink-0" />
                          <div class="flex flex-col min-w-0">
                            <span class="text-[13px] font-medium text-fg truncate">
                              {formatProviderDisplayName(entry.profile)}
                            </span>
                            <span class="text-[11.5px] text-muted truncate">
                              {formatModelDisplayName(entry.profile.defaultModel || "default")}
                            </span>
                          </div>
                        </div>
                        <span class="text-[11.5px] text-subtle shrink-0">
                          {isDefault() ? "Default" : "Use"}
                        </span>
                      </button>
                    );
                  }}
                </For>
              </div>
            </Show>
          </div>
        </Show>

        <Show when={step() === 3}>
          <div class="rounded-card border border-line bg-surface-2/40 p-4 flex flex-col gap-3">
            <div class="flex flex-col gap-1">
              <span class="text-[13px] font-medium text-fg">Default project folder (optional)</span>
              <span class="text-[12px] text-muted">
                Choose a repository or working folder now, or start with a blank conversation and pick a folder later.
              </span>
            </div>
            <Show when={battenStore.state.settings.defaultWorkingDirectory}>
              {(directory) => (
                <div class="rounded-control border border-line bg-surface px-3 py-2 text-[12px] font-mono text-fg truncate">
                  {directory()}
                </div>
              )}
            </Show>
            <div class="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => void battenStore.pickDefaultWorkspaceFolder()}
                class="h-8 rounded-pill bg-surface-2 border border-line hover:bg-surface-hover px-3.5 text-[12px] font-medium text-fg transition-colors inline-flex items-center gap-1.5"
              >
                <FolderIcon class="w-3.5 h-3.5 text-muted" />
                <span>Pick folder</span>
              </button>
              <button
                type="button"
                onClick={() => setImportOpen(true)}
                class="h-8 rounded-pill px-3 text-[12px] text-muted hover:text-fg hover:bg-surface-hover transition-colors"
              >
                Import existing AI rules
              </button>
              <Show when={battenStore.state.settings.defaultWorkingDirectory}>
                <button
                  type="button"
                  onClick={() => void battenStore.setDefaultWorkspaceFolder(null)}
                  class="h-8 rounded-pill px-3 text-[12px] text-muted hover:text-fg hover:bg-surface-hover transition-colors"
                >
                  Clear
                </button>
              </Show>
            </div>
          </div>
        </Show>

        <div class="flex items-center justify-between gap-2 pt-1">
          <button
            type="button"
            onClick={() => closeModal(true)}
            class="h-8 rounded-pill px-3 text-[12px] text-muted hover:text-fg hover:bg-surface-2 transition-colors"
          >
            Skip
          </button>
          <div class="flex items-center gap-2">
            <Show when={step() > 1}>
              <button
                type="button"
                onClick={() => setStep((current) => (current === 3 ? 2 : 1))}
                class="h-8 rounded-pill bg-surface-2 hover:bg-surface-hover px-3.5 text-[12.5px] font-medium text-fg transition-colors"
              >
                Back
              </button>
            </Show>
            <Show
              when={step() < 3}
              fallback={
                <button
                  type="button"
                  disabled={finishing()}
                  onClick={() => void handleFinish()}
                  class="h-8 rounded-pill bg-action text-action-fg px-4 text-[12.5px] font-medium hover:opacity-90 transition-opacity disabled:opacity-60"
                >
                  {finishing() ? "Saving..." : "Start using batten"}
                </button>
              }
            >
              <button
                type="button"
                onClick={() => setStep((current) => (current === 1 ? 2 : 3))}
                class="h-8 rounded-pill bg-action text-action-fg px-4 text-[12.5px] font-medium hover:opacity-90 transition-opacity"
              >
                Next
              </button>
            </Show>
          </div>
        </div>
      </div>
      </dialog>
      <Show when={importOpen()}>
        <Suspense fallback={null}>
          <MemoryImportModal
            open={importOpen()}
            workingDirectory={battenStore.state.settings.defaultWorkingDirectory ?? undefined}
            onClose={() => setImportOpen(false)}
            onImported={() => setImportOpen(false)}
          />
        </Suspense>
      </Show>
    </>
  );
}
