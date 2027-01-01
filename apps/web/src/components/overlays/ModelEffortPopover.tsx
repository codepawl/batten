import {
  clampEffortToSupported,
  formatEffortDisplayLabel,
  formatModelDisplayName,
  formatProviderDisplayName,
  resolveModelSupportedEfforts,
} from "@batten/protocol";
import { createEffect, createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import { attachDismissHandlers } from "../../lib/dismiss";
import { resolveMultiModelDisplay } from "../../lib/multi-model-ui";
import {
  resolveLowQuotaIndicator,
  resolveProviderQuotaSummary,
} from "../../lib/quota-indicator";
import type { ReasoningEffort } from "../../lib/types";
import { battenStore } from "../../state/store";
import { ChevronRightIcon, GaugeIcon, ShieldIcon, SparkleIcon } from "../Icons";
import { ProviderLogo } from "../ProviderLogo";
import { EffortDitherSlider } from "./model-effort/EffortDitherSlider";
import {
  ModelEffortModelsPanel,
  type ModelChoice,
  type ModelPickTarget,
} from "./model-effort/ModelEffortModelsPanel";
import { ModelEffortMultiModelSection } from "./model-effort/ModelEffortMultiModelSection";
import {
  MultiModelHoverFlyout,
  type MultiModelFlyoutMode,
} from "./model-effort/MultiModelHoverFlyout";
import { ModelEffortPermissionsPanel } from "./model-effort/ModelEffortPermissionsPanel";
import {
  ModelEffortUsagePanel,
  type ProviderQuotaSummary,
} from "./model-effort/ModelEffortUsagePanel";
import { formatShortProviderLabel, PERMISSION_OPTIONS, readCssZoom } from "./shared";

export function ModelEffortPopover(props: {
  anchorEl?: () => HTMLElement | undefined;
  placement?: "top" | "bottom";
}) {
  let popoverRef: HTMLDivElement | undefined;
  let flyoutRef: HTMLDivElement | undefined;
  const [panel, setPanel] = createSignal<"main" | "models" | "permissions" | "usage">("main");
  const [pickTarget, setPickTarget] = createSignal<ModelPickTarget>("session");
  const [usageReturnPanel, setUsageReturnPanel] = createSignal<"main" | "models">("main");
  const [usageFocusProfileId, setUsageFocusProfileId] = createSignal<string>("all");
  const [maxPopoverHeight, setMaxPopoverHeight] = createSignal<number>(420);
  const [hoverFlyoutMode, setHoverFlyoutMode] = createSignal<MultiModelFlyoutMode | null>(null);
  const [flyoutSide, setFlyoutSide] = createSignal<"right" | "left">("right");
  const [flyoutPosition, setFlyoutPosition] = createSignal<{ top: number; left: number }>({
    top: 12,
    left: 12,
  });
  let flyoutCloseTimer: ReturnType<typeof setTimeout> | null = null;

  const cancelFlyoutClose = () => {
    if (flyoutCloseTimer !== null) {
      clearTimeout(flyoutCloseTimer);
      flyoutCloseTimer = null;
    }
  };

  const computeFlyoutPlacement = () => {
    if (!popoverRef) {
      return;
    }
    const rect = popoverRef.getBoundingClientRect();
    const totalWidth = 284;
    const fitsRight = window.innerWidth - rect.right >= totalWidth + 4;
    const side: "right" | "left" = fitsRight ? "right" : "left";
    const left = fitsRight
      ? Math.round(rect.right)
      : Math.max(8, Math.round(rect.left - totalWidth));
    const top = Math.max(12, Math.min(Math.round(rect.top), window.innerHeight - 372));
    setFlyoutSide(side);
    setFlyoutPosition({ top, left });
  };

  const openFlyout = (mode: MultiModelFlyoutMode) => {
    cancelFlyoutClose();
    computeFlyoutPlacement();
    setHoverFlyoutMode(mode);
  };

  const scheduleFlyoutClose = () => {
    cancelFlyoutClose();
    flyoutCloseTimer = setTimeout(() => {
      setHoverFlyoutMode(null);
      flyoutCloseTimer = null;
    }, 140);
  };

  const updateMaxPopoverHeight = () => {
    const anchorRect = props.anchorEl?.()?.getBoundingClientRect();
    if (!anchorRect) {
      return;
    }
    const zoom = readCssZoom();
    const boundaryRect = popoverRef?.closest("main")?.getBoundingClientRect();
    if (props.placement === "bottom") {
      const popoverTop = popoverRef?.getBoundingClientRect().top ?? anchorRect.bottom + 19 * zoom;
      const bottomLimit =
        Math.min(boundaryRect?.bottom ?? window.innerHeight, window.innerHeight) - 16 * zoom;
      const availableCssHeight = (bottomLimit - popoverTop) / zoom;
      setMaxPopoverHeight(Math.max(180, Math.min(480, Math.floor(availableCssHeight))));
    } else {
      const popoverBottom = popoverRef?.getBoundingClientRect().bottom ?? anchorRect.top - 19 * zoom;
      const topLimit = Math.max(boundaryRect?.top ?? 44 * zoom, 44 * zoom) + 16 * zoom;
      const availableCssHeight = (popoverBottom - topLimit) / zoom;
      setMaxPopoverHeight(Math.max(180, Math.min(480, Math.floor(availableCssHeight))));
    }
  };

  onMount(() => {
    const handleResize = () => {
      updateMaxPopoverHeight();
      if (hoverFlyoutMode()) {
        computeFlyoutPlacement();
      }
    };
    queueMicrotask(updateMaxPopoverHeight);
    window.addEventListener("resize", handleResize);
    const cleanup = attachDismissHandlers(
      () => [popoverRef, flyoutRef, props.anchorEl?.()],
      () => battenStore.setState("modelPopoverOpen", false),
    );
    onCleanup(() => {
      cancelFlyoutClose();
      window.removeEventListener("resize", handleResize);
      cleanup();
    });
  });

  createEffect(() => {
    const activePanel = panel();
    if (activePanel !== "models") {
      cancelFlyoutClose();
      setHoverFlyoutMode(null);
    }
    queueMicrotask(updateMaxPopoverHeight);
  });

  const activeProfile = createMemo(
    () =>
      (battenStore.state.providers?.profiles ?? []).find(
        (entry) => entry.id === battenStore.state.selectedProfileId,
      ) ?? null,
  );

  const readyStatuses = createMemo(() =>
    (battenStore.state.providers?.statuses ?? []).filter((entry) => entry.ready),
  );

  const providerFilterOptions = createMemo(() =>
    readyStatuses().map((status) => ({
      id: status.profile.id,
      name: formatShortProviderLabel(formatProviderDisplayName(status.profile)),
      profile: status.profile,
    })),
  );

  const modelChoices = createMemo<ModelChoice[]>(() => {
    const rows: ModelChoice[] = [];
    for (const status of readyStatuses()) {
      const profile = status.profile;
      const candidateModels =
        profile.models.length > 0
          ? [...profile.models]
          : profile.defaultModel
            ? [profile.defaultModel]
            : [""];
      if (profile.defaultModel && !candidateModels.includes(profile.defaultModel)) {
        candidateModels.unshift(profile.defaultModel);
      }
      const uniqueModels = Array.from(new Set(candidateModels));
      const providerName = formatProviderDisplayName(profile);
      for (const model of uniqueModels) {
        rows.push({
          key: `${profile.id}:${model}`,
          profile,
          profileId: profile.id,
          providerName,
          model,
          modelName: model ? formatModelDisplayName(model) : providerName,
          supportedEfforts: resolveModelSupportedEfforts(profile, model),
        });
      }
    }
    return rows;
  });

  const activeSupportedEfforts = createMemo(() => {
    const profile = activeProfile();
    if (!profile) {
      return [];
    }
    return resolveModelSupportedEfforts(profile, battenStore.state.selectedModel);
  });

  const effortOptions = activeSupportedEfforts;
  const hasEffortSlider = createMemo(() => effortOptions().length >= 2);

  const activeModelLabel = createMemo(() => {
    const model = battenStore.state.selectedModel;
    return model ? formatModelDisplayName(model) : "Select AI";
  });

  const activeEffortValue = createMemo<ReasoningEffort | null>(() =>
    clampEffortToSupported(battenStore.state.selectedEffort, effortOptions()),
  );

  const activeEffortIndex = createMemo(() => {
    const options = effortOptions();
    const resolved = activeEffortValue();
    if (!resolved || options.length === 0) {
      return 0;
    }
    const foundIndex = options.indexOf(resolved);
    return foundIndex >= 0 ? foundIndex : 0;
  });

  const activeEffortLabel = createMemo(() => {
    const resolved = activeEffortValue();
    return resolved ? formatEffortDisplayLabel(resolved) : "";
  });

  const activePermissionLabel = createMemo(
    () =>
      PERMISSION_OPTIONS.find((option) => option.mode === battenStore.state.selectedMode)?.label ??
      "Auto",
  );

  const multiModelDisplay = createMemo(() =>
    resolveMultiModelDisplay({
      settings: battenStore.state.settings,
      selectedProfileId: battenStore.state.selectedProfileId,
      selectedModel: battenStore.state.selectedModel,
      readyProfiles: readyStatuses().map((entry) => entry.profile),
    }),
  );

  const openModelsPicker = (target: ModelPickTarget) => {
    setPickTarget(target);
    setPanel("models");
  };

  const handleSelectModel = (choice: {
    profileId: string;
    model: string;
    supportedEfforts: ReasoningEffort[];
  }) => {
    const target = pickTarget();
    const clampedEffort = clampEffortToSupported(
      battenStore.state.selectedEffort,
      choice.supportedEfforts,
    );
    if (target === "smart-primary") {
      battenStore.selectSessionModel(choice.profileId, choice.model, clampedEffort ?? undefined);
      void battenStore.updateSettings({
        smartPrimaryProfileId: choice.profileId,
        smartPrimaryModel: choice.model || null,
      });
    } else if (target === "smart-backup") {
      void battenStore.updateSettings({
        escalationProfileId: choice.profileId,
        escalationModel: choice.model || null,
      });
    } else if (target === "critic") {
      void battenStore.updateSettings({
        criticProfileId: choice.profileId,
        criticModel: choice.model || null,
      });
    } else {
      battenStore.selectSessionModel(choice.profileId, choice.model, clampedEffort ?? undefined);
      if (battenStore.state.settings.smartModeEnabled) {
        void battenStore.updateSettings({ smartModeEnabled: false });
      }
    }
    setPickTarget("session");
    setPanel("main");
  };

  const handleSelectSmartMode = () => {
    const nextEnabled = !battenStore.state.settings.smartModeEnabled;
    void battenStore.updateSettings({
      smartModeEnabled: nextEnabled,
      ...(nextEnabled
        ? {
            smartPrimaryProfileId:
              battenStore.state.settings.smartPrimaryProfileId ||
              battenStore.state.selectedProfileId ||
              null,
            smartPrimaryModel:
              battenStore.state.settings.smartPrimaryModel ||
              battenStore.state.selectedModel ||
              null,
          }
        : {}),
    });
  };

  const handleToggleCrossCheck = () => {
    void battenStore.updateSettings({
      crossCheckEnabled: !battenStore.state.settings.crossCheckEnabled,
    });
  };

  const handleFlyoutSelectPrimary = (choice: ModelChoice) => {
    const clampedEffort = clampEffortToSupported(
      battenStore.state.selectedEffort,
      choice.supportedEfforts,
    );
    battenStore.selectSessionModel(choice.profileId, choice.model, clampedEffort ?? undefined);
    void battenStore.updateSettings({
      smartModeEnabled: true,
      smartPrimaryProfileId: choice.profileId,
      smartPrimaryModel: choice.model || null,
    });
  };

  const handleFlyoutSelectBackup = (choice: ModelChoice | null) => {
    void battenStore.updateSettings({
      smartModeEnabled: true,
      escalationProfileId: choice ? choice.profileId : null,
      escalationModel: choice ? choice.model || null : null,
    });
  };

  const handleFlyoutSelectChecker = (choice: ModelChoice | null) => {
    void battenStore.updateSettings({
      crossCheckEnabled: true,
      criticProfileId: choice ? choice.profileId : null,
      criticModel: choice ? choice.model || null : null,
    });
  };

  const handleSelectAutoForRole = () => {
    const target = pickTarget();
    if (target === "smart-backup") {
      void battenStore.updateSettings({
        escalationProfileId: null,
        escalationModel: null,
      });
    } else if (target === "critic") {
      void battenStore.updateSettings({
        criticProfileId: null,
        criticModel: null,
      });
    }
    setPickTarget("session");
    setPanel("main");
  };

  const openUsagePanel = (returnTo: "main" | "models", focusProfileId = "all") => {
    setUsageReturnPanel(returnTo);
    setUsageFocusProfileId(focusProfileId);
    setPanel("usage");
    if (!battenStore.state.usageReport) {
      void battenStore.refreshUsage();
    }
  };

  const activeQuotaIndicator = createMemo(() =>
    resolveLowQuotaIndicator(
      battenStore.state.usageReport,
      battenStore.state.selectedProfileId,
      battenStore.state.selectedModel,
    ),
  );

  const activeUsageSummary = createMemo(() =>
    resolveProviderQuotaSummary(
      battenStore.state.usageReport,
      battenStore.state.selectedProfileId,
    ),
  );

  const usageSummaries = createMemo<ProviderQuotaSummary[]>(() => {
    const report = battenStore.state.usageReport;
    if (!report) {
      return [];
    }
    const orderedIds = new Set<string>();
    for (const quota of report.quotas ?? []) {
      orderedIds.add(quota.profileId);
    }
    for (const provider of report.providers) {
      if (provider.turns > 0) {
        orderedIds.add(provider.profileId);
      }
    }
    const summaries = Array.from(orderedIds)
      .map((profileId) => resolveProviderQuotaSummary(report, profileId))
      .filter((entry): entry is ProviderQuotaSummary => entry !== null);
    summaries.sort((left, right) => {
      const leftAvail = left.status === "available" ? 0 : 1;
      const rightAvail = right.status === "available" ? 0 : 1;
      if (leftAvail !== rightAvail) {
        return leftAvail - rightAvail;
      }
      return left.displayName.localeCompare(right.displayName);
    });
    return summaries;
  });

  const usageButtonTooltip = createMemo(() => {
    const low = activeQuotaIndicator();
    if (low) {
      return `Usage: ${low.tooltip}`;
    }
    const summary = activeUsageSummary();
    if (summary?.status === "available" && summary.lowestPercent !== null) {
      return `Usage: ${summary.lowestPercent}% left (${summary.displayName})`;
    }
    return "View usage";
  });

  return (
    <div
      ref={popoverRef}
      data-popover="model-effort"
      style={{
        "max-height": `${Math.min(panel() === "usage" ? 440 : maxPopoverHeight(), maxPopoverHeight())}px`,
      }}
      class={`absolute right-0 z-40 rounded-plate bg-surface border border-glass-border ring-1 ring-glass-ring shadow-glass max-w-[calc(100vw-32px)] flex flex-col overflow-visible transition-[width] ${
        panel() === "usage" ? "w-[336px]" : "w-[324px]"
      } ${props.placement === "bottom" ? "top-[calc(100%+8px)]" : "bottom-[calc(100%+8px)]"}`}
    >
      <div class="rounded-plate overflow-hidden flex flex-col flex-1 min-h-0">
      <Show when={panel() === "main"}>
        <div class="p-2.5 flex flex-col gap-2.5">
          <button
            type="button"
            aria-label="Select model"
            onClick={() => openModelsPicker("session")}
            class="batten-reveal-host w-full min-w-0 h-7 rounded-control px-1 flex items-center justify-between gap-2 text-[12px] leading-none whitespace-nowrap transition-opacity hover:opacity-75"
          >
            <span class="flex items-center gap-1.5 min-w-0">
              <Show
                when={multiModelDisplay().smartEnabled}
                fallback={
                  <Show when={activeProfile()}>
                    {(profile) => (
                      <ProviderLogo profile={profile()} class="w-3.5 h-3.5 text-fg shrink-0" />
                    )}
                  </Show>
                }
              >
                <SparkleIcon class="w-3.5 h-3.5 text-fg shrink-0" />
              </Show>
              <span class="batten-truncate-baseline leading-[1.35]">
                <span class="font-medium text-fg">
                  {multiModelDisplay().smartEnabled ? "Smart" : activeModelLabel()}
                </span>
                <Show when={!multiModelDisplay().smartEnabled && hasEffortSlider() && activeEffortLabel()}>
                  <span class="text-muted font-normal"> {activeEffortLabel()}</span>
                </Show>
              </span>
            </span>
            <ChevronRightIcon class="w-3.5 h-3.5 text-muted shrink-0" />
          </button>

          <ModelEffortMultiModelSection
            display={multiModelDisplay()}
            onPickRole={(role) => openModelsPicker(role)}
          />

          <Show when={hasEffortSlider()}>
            <EffortDitherSlider
              effortOptions={effortOptions()}
              activeEffortIndex={activeEffortIndex()}
              activeEffortLabel={activeEffortLabel()}
            />
          </Show>

          <div class="flex items-center justify-between gap-1.5">
            <button
              type="button"
              aria-label="Select permissions"
              title={`Permissions: ${activePermissionLabel()}`}
              onClick={() => setPanel("permissions")}
              class={`flex-1 h-7 rounded-pill px-2.5 flex items-center justify-center gap-1.5 text-[11.5px] leading-none font-medium transition-colors ${
                battenStore.state.selectedMode === "accept-edits"
                  ? "bg-warn/10 text-warn hover:bg-warn/15"
                  : battenStore.state.selectedMode === "plan"
                    ? "bg-surface-2 text-info hover:bg-surface-hover"
                    : "bg-surface-2/70 text-muted hover:text-fg hover:bg-surface-2"
              }`}
            >
              <ShieldIcon class="w-3.5 h-3.5 shrink-0" />
              <span class="batten-truncate-baseline leading-[1.35]">
                Permissions <span class="text-subtle font-normal">({activePermissionLabel()})</span>
              </span>
            </button>

            <button
              type="button"
              aria-label="View usage"
              title={usageButtonTooltip()}
              data-quota-level={activeQuotaIndicator()?.level ?? "ok"}
              onClick={() =>
                openUsagePanel("main", battenStore.state.selectedProfileId || "all")
              }
              class={`h-7 rounded-pill px-2.5 flex items-center justify-center gap-1.5 text-[11.5px] leading-none font-medium shrink-0 transition-colors bg-surface-2/70 hover:bg-surface-2 ${
                activeQuotaIndicator()?.level === "critical"
                  ? "text-bad"
                  : activeQuotaIndicator()?.level === "warn"
                    ? "text-warn"
                    : "text-muted hover:text-fg"
              }`}
            >
              <GaugeIcon class="w-3.5 h-3.5 shrink-0" />
              <span>Usage</span>
            </button>
          </div>
        </div>
      </Show>

      <Show when={panel() === "models"}>
        <ModelEffortModelsPanel
          modelChoices={modelChoices()}
          providerFilterOptions={providerFilterOptions()}
          pickTarget={pickTarget()}
          activeFlyoutMode={hoverFlyoutMode()}
          autoCandidateLabel={
            pickTarget() === "smart-backup"
              ? multiModelDisplay().backup.label
              : pickTarget() === "critic"
                ? multiModelDisplay().checker.label
                : undefined
          }
          onBack={() => {
            setPickTarget("session");
            setPanel("main");
          }}
          onSelectModel={handleSelectModel}
          onSelectSmartMode={handleSelectSmartMode}
          onToggleCrossCheck={handleToggleCrossCheck}
          onSelectAutoForRole={handleSelectAutoForRole}
          onHoverFlyout={openFlyout}
          onLeaveFlyout={scheduleFlyoutClose}
          onOpenUsage={(focusProfileId) => openUsagePanel("models", focusProfileId)}
          onLayoutChange={updateMaxPopoverHeight}
        />
      </Show>

      <Show when={panel() === "usage"}>
        <ModelEffortUsagePanel
          usageSummaries={usageSummaries()}
          usageFocusProfileId={usageFocusProfileId()}
          onChangeFocusProfileId={setUsageFocusProfileId}
          onBack={() => setPanel(usageReturnPanel())}
        />
      </Show>

      <Show when={panel() === "permissions"}>
        <ModelEffortPermissionsPanel onBack={() => setPanel("main")} />
      </Show>
      </div>

      <Show when={panel() === "models" && hoverFlyoutMode()}>
        {(mode) => (
          <MultiModelHoverFlyout
            mode={mode()}
            side={flyoutSide()}
            position={flyoutPosition()}
            flyoutRef={(el) => {
              flyoutRef = el;
            }}
            display={multiModelDisplay()}
            modelChoices={modelChoices()}
            onSelectPrimary={handleFlyoutSelectPrimary}
            onSelectBackup={handleFlyoutSelectBackup}
            onSelectChecker={handleFlyoutSelectChecker}
            onToggleSmart={handleSelectSmartMode}
            onToggleCrossCheck={handleToggleCrossCheck}
            onPointerEnter={cancelFlyoutClose}
            onPointerLeave={scheduleFlyoutClose}
          />
        )}
      </Show>
    </div>
  );
}
