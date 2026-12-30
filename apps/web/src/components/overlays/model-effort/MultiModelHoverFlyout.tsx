import { createSignal, For, Show } from "solid-js";
import { Portal } from "solid-js/web";
import type { MultiModelDisplayState } from "../../../lib/multi-model-ui";
import { battenStore } from "../../../state/store";
import { CheckIcon, ShieldCheckIcon, SparkleIcon } from "../../Icons";
import { ProviderLogo } from "../../ProviderLogo";
import type { ModelChoice } from "./ModelEffortModelsPanel";

export type MultiModelFlyoutMode = "smart" | "crosscheck";

export function MultiModelHoverFlyout(props: {
  mode: MultiModelFlyoutMode;
  side: "right" | "left";
  position: { top: number; left: number };
  flyoutRef?: (el: HTMLDivElement) => void;
  display: MultiModelDisplayState;
  modelChoices: ModelChoice[];
  onSelectPrimary: (choice: ModelChoice) => void;
  onSelectBackup: (choice: ModelChoice | null) => void;
  onSelectChecker: (choice: ModelChoice | null) => void;
  onToggleSmart: () => void;
  onToggleCrossCheck: () => void;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
}) {
  const [smartSlot, setSmartSlot] = createSignal<"primary" | "backup">("primary");

  const isPrimarySelected = (choice: ModelChoice) =>
    props.display.primary.profileId === choice.profileId &&
    props.display.primary.model === choice.model;

  const isBackupAuto = () => !battenStore.state.settings.escalationProfileId;
  const isBackupSelected = (choice: ModelChoice) =>
    !isBackupAuto() &&
    battenStore.state.settings.escalationProfileId === choice.profileId &&
    (battenStore.state.settings.escalationModel || choice.profile.defaultModel || "") ===
      choice.model;

  const isCheckerAuto = () => !battenStore.state.settings.criticProfileId;
  const isCheckerSelected = (choice: ModelChoice) =>
    !isCheckerAuto() &&
    battenStore.state.settings.criticProfileId === choice.profileId &&
    (battenStore.state.settings.criticModel || choice.profile.defaultModel || "") ===
      choice.model;

  const showAutoRow = () =>
    props.mode === "crosscheck" || (props.mode === "smart" && smartSlot() === "backup");

  const isAutoChecked = () =>
    props.mode === "crosscheck" ? isCheckerAuto() : isBackupAuto();

  const isChoiceChecked = (choice: ModelChoice) => {
    if (props.mode === "crosscheck") {
      return isCheckerSelected(choice);
    }
    return smartSlot() === "primary" ? isPrimarySelected(choice) : isBackupSelected(choice);
  };

  const handleSelectChoice = (choice: ModelChoice) => {
    if (props.mode === "crosscheck") {
      props.onSelectChecker(choice);
      return;
    }
    if (smartSlot() === "primary") {
      props.onSelectPrimary(choice);
    } else {
      props.onSelectBackup(choice);
    }
  };

  const handleSelectAuto = () => {
    if (props.mode === "crosscheck") {
      props.onSelectChecker(null);
    } else {
      props.onSelectBackup(null);
    }
  };

  const isEnabled = () =>
    props.mode === "smart" ? props.display.smartEnabled : props.display.crossCheckEnabled;

  return (
    <Portal>
      <div
        ref={(el) => props.flyoutRef?.(el)}
        data-multi-model-flyout={props.mode}
        data-flyout-side={props.side}
        onMouseEnter={() => props.onPointerEnter()}
        onMouseLeave={() => props.onPointerLeave()}
        style={{
          top: `${props.position.top}px`,
          left: `${props.position.left}px`,
        }}
        class={`fixed z-50 w-[284px] max-w-[calc(100vw-16px)] max-h-[360px] flex flex-col ${
          props.side === "right" ? "pl-2" : "pr-2"
        }`}
      >
      <div class="rounded-plate bg-surface border border-glass-border ring-1 ring-glass-ring shadow-glass flex flex-col overflow-hidden min-h-0">
        <div class="px-2.5 py-2 bg-surface-2/40 flex items-center justify-between gap-2 shrink-0">
          <span class="flex items-center gap-1.5 text-[12px] font-medium text-fg min-w-0">
            <Show
              when={props.mode === "smart"}
              fallback={<ShieldCheckIcon class="w-3.5 h-3.5 text-muted shrink-0" />}
            >
              <SparkleIcon class="w-3.5 h-3.5 text-muted shrink-0" />
            </Show>
            <span class="truncate">
              {props.mode === "smart" ? "Smart" : "Cross-Check"}
            </span>
          </span>
          <button
            type="button"
            role="switch"
            aria-label={props.mode === "smart" ? "Toggle Smart" : "Toggle Cross-Check"}
            aria-checked={isEnabled()}
            data-flyout-smart-toggle={props.mode === "smart" ? "true" : undefined}
            data-flyout-crosscheck-toggle={props.mode === "crosscheck" ? "true" : undefined}
            onClick={() => {
              if (props.mode === "smart") {
                props.onToggleSmart();
              } else {
                props.onToggleCrossCheck();
              }
            }}
            class={`h-5 px-2 rounded-pill text-[10.5px] font-medium transition-colors shrink-0 cursor-pointer ${
              isEnabled()
                ? "bg-action text-action-fg"
                : "bg-surface text-muted hover:text-fg"
            }`}
          >
            {isEnabled() ? "On" : "Off"}
          </button>
        </div>

        <Show when={props.mode === "smart"}>
          <div class="p-1.5 pb-0.5 grid grid-cols-2 gap-1 shrink-0">
            <button
              type="button"
              data-flyout-slot="primary"
              onClick={() => setSmartSlot("primary")}
              class={`px-2 py-1.5 rounded-control flex flex-col items-start text-left transition-colors cursor-pointer min-w-0 ${
                smartSlot() === "primary"
                  ? "bg-surface-hover text-fg ring-1 ring-fg/15"
                  : "text-muted hover:bg-surface-2 hover:text-fg"
              }`}
            >
              <span class="text-[10.5px] font-medium text-muted">
                Primary
              </span>
              <span class="text-[11.5px] font-medium text-fg truncate w-full">
                {props.display.primary.label}
              </span>
            </button>
            <button
              type="button"
              data-flyout-slot="backup"
              onClick={() => setSmartSlot("backup")}
              class={`px-2 py-1.5 rounded-control flex flex-col items-start text-left transition-colors cursor-pointer min-w-0 ${
                smartSlot() === "backup"
                  ? "bg-surface-hover text-fg ring-1 ring-fg/15"
                  : "text-muted hover:bg-surface-2 hover:text-fg"
              }`}
            >
              <span class="text-[10.5px] font-medium text-muted">
                Backup
              </span>
              <span class="text-[11.5px] font-medium text-fg truncate w-full">
                {props.display.backup.label}
              </span>
            </button>
          </div>
        </Show>

        <Show when={props.mode === "crosscheck" && props.display.checker.sameVendorWarning}>
          <div class="px-2.5 pt-1.5 text-[10.5px] text-warn flex items-center gap-1 shrink-0">
            <SparkleIcon class="w-3 h-3 shrink-0" />
            <span>Same vendor family as builder</span>
          </div>
        </Show>

        <div class="flex-1 min-h-0 overflow-y-auto p-1.5 flex flex-col gap-0.5">
          <Show when={showAutoRow()}>
            <button
              type="button"
              data-flyout-auto="true"
              onClick={handleSelectAuto}
              class={`w-full px-2 py-1.5 rounded-control flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                isAutoChecked()
                  ? "bg-surface-hover text-fg font-medium"
                  : "text-fg hover:bg-surface-2"
              }`}
            >
              <span class="flex items-center gap-2 min-w-0">
                <SparkleIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                <span class="text-[12px] truncate">Auto (cross-vendor)</span>
              </span>
              <Show when={isAutoChecked()}>
                <CheckIcon class="w-3.5 h-3.5 text-fg shrink-0" />
              </Show>
            </button>
          </Show>
          <For each={props.modelChoices}>
            {(choice) => {
              const checked = () => isChoiceChecked(choice);
              return (
                <button
                  type="button"
                  data-flyout-model={`${choice.profileId}:${choice.model}`}
                  onClick={() => handleSelectChoice(choice)}
                  class={`w-full px-2 py-1.5 rounded-control flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                    checked()
                      ? "bg-surface-hover text-fg"
                      : "text-fg hover:bg-surface-2"
                  }`}
                >
                  <span class="flex items-center gap-2 min-w-0">
                    <ProviderLogo
                      profile={choice.profile}
                      class="w-3.5 h-3.5 text-muted shrink-0"
                    />
                    <span class="flex flex-col min-w-0">
                      <span
                        class={`text-[12px] truncate ${checked() ? "font-medium" : ""}`}
                      >
                        {choice.modelName}
                      </span>
                      <span class="text-[10px] text-muted truncate">
                        {choice.providerName}
                      </span>
                    </span>
                  </span>
                  <span class="w-3.5 h-3.5 flex items-center justify-center shrink-0">
                    <Show when={checked()}>
                      <CheckIcon class="w-3.5 h-3.5 text-fg shrink-0" />
                    </Show>
                  </span>
                </button>
              );
            }}
          </For>
        </div>
      </div>
    </div>
    </Portal>
  );
}
