import {
  ApiError,
  createAuthSession,
  extractAndExchangeHashToken,
  fetchApprovals,
  fetchHealth,
  fetchMetrics,
  fetchProviders,
  fetchSettings,
  fetchThreads,
  formatApiErrorMessage,
  inspectProject,
} from "../lib/api";
import { releaseMarkdownWorkerCache } from "../lib/markdown-client";
import { applyUiZoomPreference } from "../lib/ui-zoom";
import type {
  ActiveView,
  AppSettings,
  ProviderCatalogResponse,
  SettingsTab,
  UsageWindow,
} from "../lib/types";
import {
  applyChatWidthPreference,
  applyFontSizePreference,
  applyThemePreference,
} from "./dom-preferences";
import {
  VALID_SETTINGS_TABS,
  type BattenState,
  type ShowToastFn,
  type StoreSetState,
} from "./types";

export interface BootstrapDeps {
  state: BattenState;
  setState: StoreSetState;
  showToast: ShowToastFn;
  pickDefaultProvider: (catalog: ProviderCatalogResponse, settings: AppSettings) => void;
  refreshActivity: () => Promise<void>;
  refreshProjects: () => Promise<void>;
  refreshSkills: (directory?: string) => Promise<void>;
  refreshMcp: () => Promise<void>;
  refreshWebSearchStatus: () => Promise<void>;
  refreshUsage: (window?: UsageWindow, refresh?: boolean) => Promise<void>;
  startSocket: () => void;
  openThread: (
    threadId: string,
    options?: { skipHistory?: boolean; branchId?: string },
  ) => Promise<void>;
  openSettings: (tab?: SettingsTab) => void;
  syncUrlForState: (
    view: ActiveView,
    threadId: string | null,
    settingsTab: SettingsTab,
  ) => void;
}

export function createBootstrapSlice(deps: BootstrapDeps) {
  const {
    state,
    setState,
    showToast,
    pickDefaultProvider,
    refreshActivity,
    refreshProjects,
    refreshSkills,
    refreshMcp,
    refreshWebSearchStatus,
    refreshUsage,
    startSocket,
    openThread,
    openSettings,
    syncUrlForState,
  } = deps;

  const refreshMetrics = async (): Promise<void> => {
    try {
      const metrics = await fetchMetrics();
      setState("metrics", metrics);
    } catch {
      // Ignore transient error.
    }
  };

  const refreshConnectionStatus = async (): Promise<void> => {
    try {
      const [health, metrics] = await Promise.all([fetchHealth(), fetchMetrics()]);
      setState("health", health);
      setState("metrics", metrics);
      setState("connectionState", "connected");
      showToast("Connection refreshed");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to refresh connection");
    }
  };

  const bootstrap = async (): Promise<void> => {
    setState("booting", true);
    const hadHashToken =
      typeof window !== "undefined" && window.location.hash.includes("token=");
    const tokenExchanged = await extractAndExchangeHashToken();
    try {
      const health = await fetchHealth();
      setState("health", health);
      if (health.authRequired === true) {
        setState("authRequired", true);
        if (hadHashToken && !tokenExchanged) {
          setState("authError", formatApiErrorMessage("invalid_token"));
        }
        return;
      }

      const [settingsRes, providersRes, threadsRes, approvalsRes] = await Promise.all([
        fetchSettings(),
        fetchProviders(),
        fetchThreads(),
        fetchApprovals(),
      ]);
      setState("authRequired", false);
      setState("authError", null);
      if (health.buildId && !state.initialBuildId) {
        setState("initialBuildId", health.buildId);
      }
      setState("settings", settingsRes.settings);
      applyThemePreference(settingsRes.settings.theme);
      applyFontSizePreference(settingsRes.settings.fontSize);
      applyChatWidthPreference(settingsRes.settings.chatWidth);
      applyUiZoomPreference(settingsRes.settings.uiZoom);
      setState("providers", providersRes);
      pickDefaultProvider(providersRes, settingsRes.settings);
      void refreshActivity();
      setState("threads", threadsRes.threads);
      setState("branchesByThread", threadsRes.branchesByThread);
      setState("pendingApprovals", approvalsRes.approvals);
      if (!state.newThreadDirectory) {
        const preferred = settingsRes.settings.defaultWorkingDirectory ?? "";
        if (preferred) {
          setState("newThreadDirectory", preferred);
        }
      }
      if (state.newThreadDirectory.trim()) {
        void inspectProject(state.newThreadDirectory.trim())
          .then((info) => {
            if (state.newThreadDirectory.trim()) {
              setState("newThreadProjectInfo", info);
            }
          })
          .catch(() => {});
      }
      void refreshProjects();
      void refreshSkills(state.newThreadDirectory.trim() || undefined);
      void refreshMcp();
      void refreshWebSearchStatus();
      void refreshMetrics();
      void refreshUsage();
      startSocket();

      if (typeof window !== "undefined") {
        const params = new URLSearchParams(window.location.search);
        const requestedThreadId = params.get("thread");
        const requestedSettingsTab = params.get("settings");
        if (
          requestedThreadId &&
          threadsRes.threads.some((entry) => entry.id === requestedThreadId)
        ) {
          await openThread(requestedThreadId, { skipHistory: true });
        } else if (requestedSettingsTab && VALID_SETTINGS_TABS.has(requestedSettingsTab)) {
          openSettings(requestedSettingsTab as SettingsTab);
        } else if (requestedThreadId || requestedSettingsTab) {
          syncUrlForState(state.view, state.activeThreadId, state.settingsTab);
        }
      }
      if (!settingsRes.settings.onboardingCompleted && threadsRes.threads.length === 0) {
        setState("quickStartModalOpen", true);
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setState("authRequired", true);
        if (hadHashToken && !tokenExchanged) {
          setState("authError", formatApiErrorMessage("invalid_token"));
        }
      } else {
        setState("authError", error instanceof Error ? error.message : "Failed to connect to daemon");
      }
    } finally {
      setState("booting", false);
    }
  };

  const unlockWithToken = async (token: string): Promise<void> => {
    setState("authError", null);
    try {
      await createAuthSession(token.trim());
      await bootstrap();
    } catch (error) {
      setState(
        "authError",
        error instanceof Error ? error.message : formatApiErrorMessage("invalid_token"),
      );
    }
  };

  const releaseTransientMemory = (): void => {
    releaseMarkdownWorkerCache();
    if (document.hidden) {
      setState("traces", []);
      setState("liveDiff", null);
    }
  };

  return {
    refreshMetrics,
    refreshConnectionStatus,
    bootstrap,
    unlockWithToken,
    releaseTransientMemory,
  };
}
