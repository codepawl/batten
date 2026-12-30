import type { ExperienceProfile, FollowUpBehavior, ShortcutActionId } from "@batten/protocol";
import {
  addAlwaysAllowRule as addAlwaysAllowRuleApi,
  answerNativeQuestion,
  ApiError,
  compactStorage as compactStorageApi,
  deleteProvider,
  patchSettings,
  updateAlwaysAllowRule as updateAlwaysAllowRuleApi,
} from "../lib/api";
import { getExperienceProfileMeta } from "../lib/experience-profile";
import {
  clampStoredPanelWidth,
  LEFT_PANEL,
  persistPanelWidth,
  readStoredPanelWidth,
  reconcileBothPanelWidths,
  RIGHT_PANEL,
} from "../lib/panel-resize";
import {
  applyUiZoomPreference,
  clampUiZoom,
  formatUiZoomPercent,
  stepUiZoom,
} from "../lib/ui-zoom";
import type {
  AppSettings,
  ApprovalDecisionAction,
  PermissionRulesReport,
} from "../lib/types";
import {
  applyChatWidthPreference,
  applyFontSizePreference,
  applyThemePreference,
} from "./dom-preferences";
import type {
  BattenState,
  DesktopNotificationResponse,
  ShowToastFn,
  StoreSetState,
  SystemNotificationPayload,
} from "./types";

export interface SettingsActionsDeps {
  state: BattenState;
  setState: StoreSetState;
  showToast: ShowToastFn;
  openThread: (
    threadId: string,
    options?: { skipHistory?: boolean; branchId?: string },
  ) => Promise<void>;
  decideApproval: (approvalId: string, action: ApprovalDecisionAction) => Promise<void>;
  submitPrompt: (
    explicitText?: string,
    options?: {
      retryFromUserNodeId?: string;
      midTurnBehavior?: FollowUpBehavior;
      hiddenUserPrompt?: boolean;
    },
  ) => Promise<void>;
  refreshProviders: () => Promise<void>;
  openTerminalTab: () => void;
}

export function createSettingsActionsSlice(deps: SettingsActionsDeps) {
  const {
    state,
    setState,
    showToast,
    openThread,
    decideApproval,
    submitPrompt,
    refreshProviders,
    openTerminalTab,
  } = deps;

  let nextTerminalCommandId = 1;
  let preferredSidebarWidth = readStoredPanelWidth("left");
  let preferredInspectorWidth = readStoredPanelWidth("right");

  const updateSettings = async (patch: Partial<AppSettings>): Promise<void> => {
    try {
      const settingsResponse = await patchSettings(patch);
      setState("settings", settingsResponse.settings);
      if (patch.theme) {
        applyThemePreference(settingsResponse.settings.theme);
      }
      if (patch.fontSize) {
        applyFontSizePreference(settingsResponse.settings.fontSize);
      }
      if (patch.chatWidth) {
        applyChatWidthPreference(settingsResponse.settings.chatWidth);
      }
      if (patch.uiZoom !== undefined) {
        applyUiZoomPreference(settingsResponse.settings.uiZoom);
      }
      if (patch.defaultMode) {
        setState("selectedMode", settingsResponse.settings.defaultMode);
      }
      if (patch.defaultEffort) {
        setState("selectedEffort", settingsResponse.settings.defaultEffort);
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to save settings");
    }
  };

  const applyExperienceProfile = async (
    profile: ExperienceProfile,
    options?: { applyDefaults?: boolean; markOnboardingCompleted?: boolean; silent?: boolean },
  ): Promise<void> => {
    const meta = getExperienceProfileMeta(profile);
    const shouldApplyDefaults = options?.applyDefaults !== false;
    const patch: Partial<AppSettings> = {
      experienceProfile: profile,
      ...(options?.markOnboardingCompleted ? { onboardingCompleted: true } : {}),
      ...(shouldApplyDefaults ? meta.recommendedSettings : {}),
    };
    await updateSettings(patch);
    setState("showAllSettingsTabs", false);
    if (!options?.silent) {
      showToast(
        shouldApplyDefaults
          ? `Switched to ${meta.label} with recommended defaults`
          : `Switched to ${meta.label} mode`,
      );
    }
  };

  const adjustUiZoom = async (delta: 1 | -1 | 0): Promise<void> => {
    const nextZoom = delta === 0 ? 1 : stepUiZoom(state.settings.uiZoom ?? 1, delta);
    applyUiZoomPreference(nextZoom);
    await updateSettings({ uiZoom: nextZoom });
    showToast(`Zoom ${formatUiZoomPercent(clampUiZoom(nextZoom))}`);
  };

  const dispatchSystemNotification = async (
    payload: SystemNotificationPayload,
  ): Promise<boolean> => {
    if (!state.settings.notifications && payload.kind !== "test") {
      return false;
    }
    if (
      typeof window !== "undefined" &&
      typeof window.battenDesktop?.showNotification === "function"
    ) {
      return window.battenDesktop.showNotification(payload);
    }
    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
      const notification = new Notification(payload.title || "batten", { body: payload.body });
      notification.onclick = () => {
        window.focus();
        if (payload.threadId) {
          void openThread(payload.threadId);
        }
        notification.close();
      };
      return true;
    }
    return false;
  };

  const sendTestDesktopNotification = async (): Promise<boolean> => {
    return dispatchSystemNotification({
      id: `test-${Date.now()}`,
      title: "batten",
      body: "Notifications are working. Click to focus app.",
      kind: "test",
      threadId: state.activeThreadId ?? undefined,
      hasReply: false,
    });
  };

  const handleDesktopNotificationResponse = async (
    response: DesktopNotificationResponse,
  ): Promise<void> => {
    if (response.type === "click") {
      if (response.threadId) {
        await openThread(response.threadId);
      }
      return;
    }
    if (response.type === "action") {
      if (
        response.kind === "approval" &&
        response.approvalId &&
        (response.actionId === "allow_once" ||
          response.actionId === "always_allow" ||
          response.actionId === "deny_and_continue")
      ) {
        await decideApproval(response.approvalId, response.actionId);
        return;
      }
      if (
        response.kind === "question" &&
        response.questionId &&
        response.threadId &&
        response.actionText
      ) {
        if (state.pendingNativeQuestion?.questionId === response.questionId) {
          setState("pendingNativeQuestion", null);
        }
        await answerNativeQuestion(response.threadId, response.questionId, response.actionText);
      }
      return;
    }
    if (response.type === "reply") {
      const replyText = response.text?.trim() ?? "";
      if (!replyText) {
        return;
      }
      if (response.kind === "question" && response.questionId && response.threadId) {
        if (state.pendingNativeQuestion?.questionId === response.questionId) {
          setState("pendingNativeQuestion", null);
        }
        await answerNativeQuestion(response.threadId, response.questionId, replyText);
        return;
      }
      if (response.kind === "approval" && response.approvalId) {
        await decideApproval(response.approvalId, "deny_and_continue");
        if (response.threadId) {
          await openThread(response.threadId);
          await submitPrompt(replyText);
        }
        return;
      }
      if (response.kind === "turn_completed" && response.threadId) {
        await openThread(response.threadId);
        await submitPrompt(replyText);
      }
    }
  };

  const toggleNotifications = async (): Promise<void> => {
    const next = !state.settings.notifications;
    const isDesktop = typeof window !== "undefined" && Boolean(window.battenDesktop?.isDesktop);
    if (
      next &&
      !isDesktop &&
      typeof Notification !== "undefined" &&
      Notification.permission === "default"
    ) {
      try {
        await Notification.requestPermission();
      } catch {
        // Ignore browser permission prompt errors.
      }
    }
    await updateSettings({ notifications: next });
  };

  const toggleMcpServer = async (serverName: string): Promise<void> => {
    const current = state.settings.disabledMcpServers;
    const next = current.includes(serverName)
      ? current.filter((entry) => entry !== serverName)
      : [...current, serverName];
    await updateSettings({ disabledMcpServers: next });
  };

  const updateKeybinding = async (
    actionId: ShortcutActionId,
    combo: string | null,
  ): Promise<void> => {
    const nextBindings: Record<string, string> = { ...state.settings.keybindings };
    if (combo === null) {
      delete nextBindings[actionId];
    } else {
      nextBindings[actionId] = combo;
    }
    await updateSettings({ keybindings: nextBindings });
  };

  const resetAllKeybindings = async (): Promise<void> => {
    await updateSettings({ keybindings: {} });
    showToast("Shortcuts reset to defaults");
  };

  const runCommandInTerminal = (
    rawCommand: string,
    options?: { stageOnly?: boolean },
  ): void => {
    const command = rawCommand.replace(/\r?\n+$/g, "");
    if (!command.trim()) {
      return;
    }
    const id = nextTerminalCommandId++;
    openTerminalTab();
    setState("pendingTerminalCommand", {
      id,
      command,
      stageOnly: Boolean(options?.stageOnly),
      threadId: state.activeThreadId,
    });
  };

  const consumePendingTerminalCommand = (id: number): void => {
    if (state.pendingTerminalCommand?.id === id) {
      setState("pendingTerminalCommand", null);
    }
  };

  const addAlwaysAllowRule = async (
    key: string,
  ): Promise<PermissionRulesReport["alwaysAllowRules"] | null> => {
    try {
      const response = await addAlwaysAllowRuleApi(key);
      showToast("Added always-allow rule");
      return response.alwaysAllowRules;
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to add always-allow rule");
      return null;
    }
  };

  const updateAlwaysAllowRule = async (
    oldKey: string,
    newKey: string,
  ): Promise<PermissionRulesReport["alwaysAllowRules"] | null> => {
    try {
      const response = await updateAlwaysAllowRuleApi(oldKey, newKey);
      showToast("Updated always-allow rule");
      return response.alwaysAllowRules;
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to update always-allow rule");
      return null;
    }
  };

  const compactStorage = async (): Promise<{
    ok: boolean;
    databaseBytesBefore: number;
    databaseBytesAfter: number;
  } | null> => {
    try {
      const result = await compactStorageApi();
      showToast("Storage compacted");
      return result;
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to compact storage");
      return null;
    }
  };

  const exportAllData = async (): Promise<boolean> => {
    try {
      const response = await fetch("/api/storage/export", {
        credentials: "include",
      });
      if (!response.ok) {
        throw new ApiError(response.status, `export_failed_${response.status}`);
      }
      const payloadText = await response.text();
      const blob = new Blob([payloadText], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "batten-export.json";
      link.click();
      URL.revokeObjectURL(url);
      showToast("Exported all threads (JSON)");
      return true;
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to export data");
      return false;
    }
  };

  const handleToggleSidebar = (): void => {
    const next = !state.sidebarOpen;
    setState("sidebarOpen", next);
    setState("sidebarAutoCollapsed", false);
    setState("sidebarWillCollapse", false);
    try {
      localStorage.setItem("batten-sidebar", next ? "open" : "closed");
    } catch {
      // Ignore storage error.
    }
  };

  const setSidebarWidth = (width: number, persist = false): void => {
    const clamped = clampStoredPanelWidth("left", width);
    preferredSidebarWidth = clamped;
    setState("sidebarWidth", clamped);
    if (persist) {
      persistPanelWidth("left", clamped);
    }
  };

  const setInspectorWidth = (width: number, persist = false): void => {
    const clamped = clampStoredPanelWidth("right", width);
    preferredInspectorWidth = clamped;
    setState("inspectorWidth", clamped);
    if (persist) {
      persistPanelWidth("right", clamped);
    }
  };

  const reconcilePanelWidthsForViewport = (viewportWidth?: number): void => {
    const width = viewportWidth ?? (typeof window !== "undefined" ? window.innerWidth : 1440);
    const inspectorVisible =
      state.inspectorOpen && state.view === "thread" && Boolean(state.activeThreadId);
    const next = reconcileBothPanelWidths({
      viewportWidth: width,
      sidebarOpen: state.sidebarOpen,
      inspectorOpen: inspectorVisible,
      sidebarWidth: preferredSidebarWidth,
      inspectorWidth: preferredInspectorWidth,
    });
    if (next.sidebarWidth !== state.sidebarWidth) {
      setState("sidebarWidth", next.sidebarWidth);
    }
    if (next.inspectorWidth !== state.inspectorWidth) {
      setState("inspectorWidth", next.inspectorWidth);
    }
  };

  const resetSidebarWidth = (): void => {
    setState("sidebarWillCollapse", false);
    setSidebarWidth(LEFT_PANEL.defaultWidth, true);
  };

  const resetInspectorWidth = (): void => {
    setState("inspectorWillCollapse", false);
    setInspectorWidth(RIGHT_PANEL.defaultWidth, true);
  };

  const handleDeleteProvider = async (providerId: string): Promise<void> => {
    try {
      await deleteProvider(providerId);
      await refreshProviders();
      showToast("Provider removed");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to delete provider");
    }
  };

  return {
    updateSettings,
    applyExperienceProfile,
    adjustUiZoom,
    dispatchSystemNotification,
    sendTestDesktopNotification,
    handleDesktopNotificationResponse,
    toggleNotifications,
    toggleMcpServer,
    updateKeybinding,
    resetAllKeybindings,
    runCommandInTerminal,
    consumePendingTerminalCommand,
    addAlwaysAllowRule,
    updateAlwaysAllowRule,
    compactStorage,
    exportAllData,
    handleToggleSidebar,
    setSidebarWidth,
    setInspectorWidth,
    reconcilePanelWidthsForViewport,
    resetSidebarWidth,
    resetInspectorWidth,
    handleDeleteProvider,
  };
}
