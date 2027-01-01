import {
  clampEffortToSupported,
  formatEffortDisplayLabel,
  resolveModelSupportedEfforts,
  type RuntimeProfile,
} from "@batten/protocol";
import { Show } from "solid-js";
import { resolveLowQuotaIndicator } from "../../lib/quota-indicator";
import { battenStore } from "../../state/store";
import { ArrowUpIcon, ChevronDownIcon, GaugeIcon, SparkleIcon } from "../Icons";
import { ProviderLogo } from "../ProviderLogo";
import { QuickAddMenu } from "./QuickAddMenu";

export function ComposerToolbar(props: {
  placement: "top" | "bottom";
  popoverPlacementClass: () => string;
  activeProfile: () => RuntimeProfile | null;
  activeModelLabel: () => string;
  mcpServerCount: () => number;
  isStreaming: () => boolean;
  hasDraftOrAttachments: () => boolean;
  onModelButtonRef: (el: HTMLButtonElement | undefined) => void;
  onBeforeOpenPopover: () => void;
  onAttachFiles: () => void;
  onPickFolder: () => void;
  onInsertTrigger: (symbol: "@" | "/") => void;
  onSubmit: () => void;
}) {
  const supportedEffortLabel = () => {
    const profile = props.activeProfile();
    if (!profile) {
      return null;
    }
    const supported = resolveModelSupportedEfforts(profile, battenStore.state.selectedModel);
    if (supported.length <= 1) {
      return null;
    }
    const resolved = clampEffortToSupported(battenStore.state.selectedEffort, supported);
    return resolved ? formatEffortDisplayLabel(resolved) : null;
  };

  return (
    <div class="flex items-center justify-between gap-2 min-w-0">
      <QuickAddMenu
        placement={props.placement}
        popoverPlacementClass={props.popoverPlacementClass}
        mcpServerCount={props.mcpServerCount}
        onBeforeOpen={props.onBeforeOpenPopover}
        onAttachFiles={props.onAttachFiles}
        onPickFolder={props.onPickFolder}
        onInsertTrigger={props.onInsertTrigger}
      />

      <div class="flex items-center gap-1.5 sm:gap-2 min-w-0">
        <button
          ref={props.onModelButtonRef}
          type="button"
          aria-label="Model and effort"
          title="Choose AI model, reasoning effort, permissions, and usage"
          aria-expanded={battenStore.state.modelPopoverOpen}
          data-revealed={battenStore.state.modelPopoverOpen ? "true" : "false"}
          onClick={() => {
            const next = !battenStore.state.modelPopoverOpen;
            props.onBeforeOpenPopover();
            battenStore.closeAllPopovers(next ? "model" : undefined);
            battenStore.setState("modelPopoverOpen", next);
          }}
          class="h-7 rounded-pill px-2 sm:px-2.5 text-[12px] leading-none text-muted hover:text-fg hover:bg-surface-2 inline-flex items-center gap-1.5 transition-colors min-w-0"
        >
          <Show
            when={battenStore.state.settings.smartModeEnabled}
            fallback={
              <Show when={props.activeProfile()}>
                {(profile) => (
                  <ProviderLogo profile={profile()} class="w-3.5 h-3.5 text-fg shrink-0" />
                )}
              </Show>
            }
          >
            <SparkleIcon class="w-3.5 h-3.5 text-fg shrink-0" />
          </Show>
          <span class="font-medium text-fg truncate max-w-[140px] sm:max-w-none">
            {battenStore.state.settings.smartModeEnabled ? "Smart" : props.activeModelLabel()}
          </span>
          <Show when={!battenStore.state.settings.smartModeEnabled && supportedEffortLabel()}>
            {(label) => <span class="shrink-0">{label()}</span>}
          </Show>
          <Show when={battenStore.state.settings.crossCheckEnabled}>
            <span
              data-crosscheck-pill="true"
              class="px-1.5 py-0.5 rounded-pill bg-surface-2 text-[11px] font-medium text-ok shrink-0 leading-none"
            >
              + Check
            </span>
          </Show>
          <Show
            when={resolveLowQuotaIndicator(
              battenStore.state.usageReport,
              battenStore.state.selectedProfileId,
              battenStore.state.selectedModel,
            )}
          >
            {(quota) => (
              <span
                title={quota().tooltip}
                aria-label={quota().tooltip}
                data-quota-level={quota().level}
                class={`inline-flex items-center shrink-0 ${
                  quota().level === "critical" ? "text-bad" : "text-warn"
                }`}
              >
                <GaugeIcon class="w-3.5 h-3.5" />
              </span>
            )}
          </Show>
          <ChevronDownIcon
            class={`w-3.5 h-3.5 text-subtle shrink-0 transition-transform duration-150 ${
              battenStore.state.modelPopoverOpen ? "rotate-180 text-fg" : ""
            }`}
          />
        </button>

        <div class="flex items-center gap-1.5 shrink-0">
          <Show when={props.isStreaming() && props.hasDraftOrAttachments()}>
            <button
              type="button"
              aria-label="Stop streaming"
              title="Stop generating"
              onClick={() => void battenStore.stopActiveTurn()}
              class="w-7 h-7 rounded-pill bg-surface-2 hover:bg-surface-hover text-fg flex items-center justify-center transition-colors"
            >
              <span class="w-2.5 h-2.5 bg-fg rounded-[2px]" />
            </button>
          </Show>
          <Show
            when={props.isStreaming() && !props.hasDraftOrAttachments()}
            fallback={
              <button
                type="button"
                aria-label={
                  props.isStreaming()
                    ? battenStore.state.settings.followUpBehavior === "interrupt"
                      ? "Interrupt"
                      : "Queue"
                    : "Send message"
                }
                title={
                  props.isStreaming()
                    ? battenStore.state.settings.followUpBehavior === "interrupt"
                      ? "Interrupt"
                      : "Queue"
                    : "Send message"
                }
                onClick={props.onSubmit}
                class="w-7 h-7 rounded-pill bg-action text-action-fg flex items-center justify-center hover:opacity-90 transition-opacity"
              >
                <ArrowUpIcon class="w-3.5 h-3.5" />
              </button>
            }
          >
            <button
              type="button"
              aria-label="Stop streaming"
              title="Stop generating"
              onClick={() => void battenStore.stopActiveTurn()}
              class="w-7 h-7 rounded-pill bg-action text-action-fg flex items-center justify-center hover:opacity-90 transition-opacity"
            >
              <span class="w-2.5 h-2.5 bg-action-fg rounded-[2px]" />
            </button>
          </Show>
        </div>
      </div>
    </div>
  );
}
