import {
  formatModelDisplayName,
  formatProviderDisplayName,
  resolveBackupModel,
  resolveCrossCheckModel,
  type AppSettings,
  type RuntimeProfile,
} from "@batten/protocol";

export interface MultiModelSlotDisplay {
  profile: RuntimeProfile | null;
  profileId: string | null;
  model: string;
  label: string;
  isAuto: boolean;
  sameVendorWarning?: boolean;
}

export interface MultiModelDisplayState {
  smartEnabled: boolean;
  crossCheckEnabled: boolean;
  primary: MultiModelSlotDisplay;
  backup: MultiModelSlotDisplay;
  checker: MultiModelSlotDisplay;
  composerTooltip: string;
}

function formatTargetLabel(profile: RuntimeProfile, model: string): string {
  return model ? formatModelDisplayName(model) : formatProviderDisplayName(profile);
}

export function resolveMultiModelDisplay(input: {
  settings: Pick<
    AppSettings,
    | "smartModeEnabled"
    | "smartPrimaryProfileId"
    | "smartPrimaryModel"
    | "escalationProfileId"
    | "escalationModel"
    | "crossCheckEnabled"
    | "criticProfileId"
    | "criticModel"
  >;
  selectedProfileId: string;
  selectedModel: string;
  readyProfiles: RuntimeProfile[];
}): MultiModelDisplayState {
  const { settings, selectedProfileId, selectedModel, readyProfiles } = input;
  const primaryProfileId = settings.smartPrimaryProfileId || selectedProfileId;
  const primaryProfile =
    readyProfiles.find((entry) => entry.id === primaryProfileId) ??
    readyProfiles.find((entry) => entry.id === selectedProfileId) ??
    null;
  const primaryModel =
    (settings.smartModeEnabled && settings.smartPrimaryModel
      ? settings.smartPrimaryModel
      : selectedModel) ||
    primaryProfile?.defaultModel ||
    "";
  const primaryLabel = primaryProfile
    ? formatTargetLabel(primaryProfile, primaryModel)
    : primaryModel
      ? formatModelDisplayName(primaryModel)
      : "Select AI";

  const backupResolved = resolveBackupModel({
    primaryProfileId: primaryProfile?.id ?? selectedProfileId,
    primaryModel,
    configuredProfileId: settings.escalationProfileId,
    configuredModel: settings.escalationModel,
    readyProfiles,
  });
  const backup: MultiModelSlotDisplay = backupResolved
    ? {
        profile: backupResolved.profile,
        profileId: backupResolved.profile.id,
        model: backupResolved.model,
        label: backupResolved.autoPicked
          ? `Auto (${formatTargetLabel(backupResolved.profile, backupResolved.model)})`
          : formatTargetLabel(backupResolved.profile, backupResolved.model),
        isAuto: backupResolved.autoPicked,
      }
    : {
        profile: null,
        profileId: null,
        model: "",
        label: "None ready",
        isAuto: true,
      };

  const checkerResolved = resolveCrossCheckModel({
    builderProfileId: primaryProfile?.id ?? selectedProfileId,
    builderModel: primaryModel,
    configuredProfileId: settings.criticProfileId,
    configuredModel: settings.criticModel,
    readyProfiles,
  });
  const checker: MultiModelSlotDisplay = checkerResolved
    ? {
        profile: checkerResolved.profile,
        profileId: checkerResolved.profile.id,
        model: checkerResolved.model,
        label: checkerResolved.autoPicked
          ? `Auto (${formatTargetLabel(checkerResolved.profile, checkerResolved.model)})`
          : formatTargetLabel(checkerResolved.profile, checkerResolved.model),
        isAuto: checkerResolved.autoPicked,
        sameVendorWarning: checkerResolved.sameVendorWarning,
      }
    : {
        profile: null,
        profileId: null,
        model: "",
        label: "None ready",
        isAuto: true,
      };

  const tooltipParts: string[] = [];
  if (settings.smartModeEnabled) {
    tooltipParts.push(`Smart: ${primaryLabel} -> ${backup.label}`);
  } else {
    tooltipParts.push(primaryLabel);
  }
  if (settings.crossCheckEnabled) {
    tooltipParts.push(`Cross-Check: ${checker.label}`);
  }

  return {
    smartEnabled: settings.smartModeEnabled,
    crossCheckEnabled: settings.crossCheckEnabled,
    primary: {
      profile: primaryProfile,
      profileId: primaryProfile?.id ?? null,
      model: primaryModel,
      label: primaryLabel,
      isAuto: false,
    },
    backup,
    checker,
    composerTooltip: tooltipParts.join(" | "),
  };
}
