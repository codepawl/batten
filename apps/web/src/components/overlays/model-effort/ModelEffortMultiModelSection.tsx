import { Show } from "solid-js";
import type { MultiModelDisplayState } from "../../../lib/multi-model-ui";
import { battenStore } from "../../../state/store";
import { CheckIcon, ChevronRightIcon, ShieldCheckIcon, SparkleIcon } from "../../Icons";
import { ProviderLogo } from "../../ProviderLogo";
import type { MultiModelFlyoutMode } from "./MultiModelHoverFlyout";

export function ModelEffortRoleTopRows(props: {
  pickTarget: "session" | "smart-primary" | "smart-backup" | "critic";
  showSmartOption: boolean;
  showCrossCheckOption?: boolean;
  activeFlyoutMode?: MultiModelFlyoutMode | null;
  autoCandidateLabel?: string;
  onSelectSmartMode?: () => void;
  onToggleCrossCheck?: () => void;
  onSelectAutoForRole?: () => void;
  onHoverFlyout?: (mode: MultiModelFlyoutMode) => void;
  onLeaveFlyout?: () => void;
}) {
  const isAutoSelected = () =>
    (props.pickTarget === "smart-backup" && !battenStore.state.settings.escalationProfileId) ||
    (props.pickTarget === "critic" && !battenStore.state.settings.criticProfileId);

  const showGroup = () =>
    (props.showSmartOption && Boolean(props.onSelectSmartMode)) ||
    (Boolean(props.showCrossCheckOption) && Boolean(props.onToggleCrossCheck));

  return (
    <>
      <Show
        when={
          (props.pickTarget === "smart-backup" || props.pickTarget === "critic") &&
          props.onSelectAutoForRole
        }
      >
        <button
          type="button"
          data-role-auto="true"
          onClick={() => props.onSelectAutoForRole?.()}
          class={`w-full px-2 py-1.5 rounded-control flex items-center justify-between gap-2 text-left transition-colors ${
            isAutoSelected() ? "bg-surface-hover text-fg font-medium" : "text-fg hover:bg-surface-2"
          }`}
        >
          <span class="flex items-center gap-2 min-w-0">
            <SparkleIcon class="w-3.5 h-3.5 text-muted shrink-0" />
            <span class="text-[12.5px] truncate">
              {props.autoCandidateLabel?.startsWith("Auto (")
                ? props.autoCandidateLabel
                : "Auto (cross-vendor)"}
            </span>
          </span>
          <Show when={isAutoSelected()}>
            <CheckIcon class="w-3.5 h-3.5 text-fg shrink-0" />
          </Show>
        </button>
      </Show>
      <Show when={showGroup()}>
        <div data-model-multi-group="true" class="flex flex-col gap-0.5 pb-1">
          <div class="px-2 py-1 flex items-center gap-2">
            <SparkleIcon class="w-3.5 h-3.5 text-muted shrink-0" />
            <span class="text-[11.5px] font-medium text-muted">Multi-model</span>
          </div>
          <Show when={props.showSmartOption && props.onSelectSmartMode}>
            <button
              type="button"
              data-multi-mode="smart"
              onClick={() => props.onSelectSmartMode?.()}
              onMouseEnter={() => props.onHoverFlyout?.("smart")}
              onFocus={() => props.onHoverFlyout?.("smart")}
              onMouseLeave={() => props.onLeaveFlyout?.()}
              class={`w-full pl-[30px] pr-2.5 py-1.5 rounded-control flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                battenStore.state.settings.smartModeEnabled || props.activeFlyoutMode === "smart"
                  ? "bg-surface-hover text-fg"
                  : "text-fg hover:bg-surface-2"
              }`}
            >
              <span class="flex flex-col min-w-0">
                <span
                  class={`text-[12.5px] truncate ${
                    battenStore.state.settings.smartModeEnabled ? "font-medium" : ""
                  }`}
                >
                  Smart
                </span>
                <span class="text-[10.5px] text-muted truncate">
                  Fast first, stronger backup
                </span>
              </span>
              <span class="flex items-center gap-1 shrink-0">
                <Show when={battenStore.state.settings.smartModeEnabled}>
                  <CheckIcon class="w-3.5 h-3.5 text-fg shrink-0" />
                </Show>
                <ChevronRightIcon class="w-3.5 h-3.5 text-muted shrink-0" />
              </span>
            </button>
          </Show>
          <Show when={props.showCrossCheckOption && props.onToggleCrossCheck}>
            <button
              type="button"
              data-multi-mode="crosscheck"
              onClick={() => props.onToggleCrossCheck?.()}
              onMouseEnter={() => props.onHoverFlyout?.("crosscheck")}
              onFocus={() => props.onHoverFlyout?.("crosscheck")}
              onMouseLeave={() => props.onLeaveFlyout?.()}
              class={`w-full pl-[30px] pr-2.5 py-1.5 rounded-control flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                battenStore.state.settings.crossCheckEnabled ||
                props.activeFlyoutMode === "crosscheck"
                  ? "bg-surface-hover text-fg"
                  : "text-fg hover:bg-surface-2"
              }`}
            >
              <span class="flex flex-col min-w-0">
                <span
                  class={`text-[12.5px] truncate ${
                    battenStore.state.settings.crossCheckEnabled ? "font-medium" : ""
                  }`}
                >
                  Cross-Check
                </span>
                <span class="text-[10.5px] text-muted truncate">
                  Independent edit reviewer
                </span>
              </span>
              <span class="flex items-center gap-1 shrink-0">
                <Show when={battenStore.state.settings.crossCheckEnabled}>
                  <span class="px-1.5 py-0.5 rounded-pill bg-surface-2 text-[11px] font-medium text-ok leading-none">
                    On
                  </span>
                </Show>
                <ChevronRightIcon class="w-3.5 h-3.5 text-muted shrink-0" />
              </span>
            </button>
          </Show>
        </div>
      </Show>
    </>
  );
}

export function ModelEffortMultiModelSection(props: {
  display: MultiModelDisplayState;
  onPickRole: (role: "smart-primary" | "smart-backup" | "critic") => void;
}) {
  const toggleCrossCheck = () => {
    void battenStore.updateSettings({
      crossCheckEnabled: !props.display.crossCheckEnabled,
    });
  };

  return (
    <Show when={props.display.smartEnabled || props.display.crossCheckEnabled}>
      <div class="flex flex-col gap-1.5">
        <Show when={props.display.smartEnabled}>
          <div class="rounded-control bg-surface-2/55 p-1.5 flex flex-col gap-1">
            <button
              type="button"
              data-smart-slot="primary"
              onClick={() => props.onPickRole("smart-primary")}
              class="w-full px-1.5 py-1 rounded-control hover:bg-surface-2 flex items-center justify-between gap-2 text-[11.5px] transition-colors"
            >
              <span class="text-muted shrink-0">Primary</span>
              <span class="flex items-center gap-1.5 min-w-0 text-fg font-medium">
                <Show when={props.display.primary.profile}>
                  {(profile) => (
                    <ProviderLogo profile={profile()} class="w-3 h-3 text-muted shrink-0" />
                  )}
                </Show>
                <span class="truncate">{props.display.primary.label}</span>
                <ChevronRightIcon class="w-3 h-3 text-muted shrink-0" />
              </span>
            </button>
            <button
              type="button"
              data-smart-slot="backup"
              onClick={() => props.onPickRole("smart-backup")}
              class="w-full px-1.5 py-1 rounded-control hover:bg-surface-2 flex items-center justify-between gap-2 text-[11.5px] transition-colors"
            >
              <span class="text-muted shrink-0">Backup</span>
              <span class="flex items-center gap-1.5 min-w-0 text-fg font-medium">
                <Show when={props.display.backup.profile}>
                  {(profile) => (
                    <ProviderLogo profile={profile()} class="w-3 h-3 text-muted shrink-0" />
                  )}
                </Show>
                <span class="truncate">{props.display.backup.label}</span>
                <ChevronRightIcon class="w-3 h-3 text-muted shrink-0" />
              </span>
            </button>
          </div>
        </Show>

        <Show when={props.display.crossCheckEnabled}>
          <div class="rounded-control bg-surface-2/55 p-1.5 flex flex-col gap-1">
            <div class="flex items-center justify-between gap-2 px-1.5 py-0.5">
              <span class="flex items-center gap-1.5 text-[11.5px] font-medium text-fg min-w-0">
                <ShieldCheckIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                <span>Cross-Check</span>
              </span>
              <button
                type="button"
                role="switch"
                aria-label="Toggle Cross-Check"
                aria-checked={props.display.crossCheckEnabled}
                data-crosscheck-toggle="true"
                onClick={toggleCrossCheck}
                class="h-5 px-2 rounded-pill text-[10.5px] font-medium transition-colors shrink-0 bg-action text-action-fg cursor-pointer"
              >
                On
              </button>
            </div>
            <button
              type="button"
              data-crosscheck-slot="checker"
              onClick={() => props.onPickRole("critic")}
              class="w-full px-1.5 py-1 rounded-control hover:bg-surface-2 flex items-center justify-between gap-2 text-[11.5px] transition-colors"
            >
              <span class="text-muted shrink-0">Checker</span>
              <span class="flex items-center gap-1.5 min-w-0 text-fg font-medium">
                <Show when={props.display.checker.profile}>
                  {(profile) => (
                    <ProviderLogo profile={profile()} class="w-3 h-3 text-muted shrink-0" />
                  )}
                </Show>
                <span class="truncate">{props.display.checker.label}</span>
                <ChevronRightIcon class="w-3 h-3 text-muted shrink-0" />
              </span>
            </button>
            <Show when={props.display.checker.sameVendorWarning}>
              <span class="px-1.5 text-[10.5px] text-warn flex items-center gap-1">
                <SparkleIcon class="w-3 h-3 shrink-0" />
                Same vendor family as builder
              </span>
            </Show>
          </div>
        </Show>
      </div>
    </Show>
  );
}
