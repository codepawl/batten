import { playAgentSound } from "../lib/agent-sounds";
import { isFileTabId, NEW_TAB_ID } from "../lib/inspector-tabs";
import {
  resolveProjectDisplayDirectory,
  type AppSettings,
  type ThemePreference,
} from "../lib/types";

export const DEFAULT_SETTINGS: AppSettings = {
  experienceProfile: "builder",
  onboardingCompleted: false,
  sandboxMode: "auto",
  autoVerifyAfterEdit: true,
  defaultMode: "auto",
  defaultProfileId: null,
  defaultModel: null,
  defaultEffort: "medium",
  defaultWorkingDirectory: null,
  theme: "system",
  notifications: true,
  sendShortcut: "enter",
  followUpBehavior: "queue",
  fontSize: "default",
  chatWidth: "compact",
  uiZoom: 1,
  agentSound: false,
  agentSoundPreset: "chime",
  agentSoundCustomDataUrl: null,
  autoJudgeEnabled: true,
  autoJudgeModelId: null,
  autoJudgeBackend: "auto",
  autoJudgeApiModel: null,
  autoApprovalStrictness: "balanced",
  autoJudgeCacheEnabled: true,
  defaultShell: "auto",
  useNativeGuard: true,
  guardBinaryPath: null,
  toolPathOverrides: {},
  customEnvVars: {},
  disabledMcpServers: [],
  keybindings: {},
  disabledGuardRules: [],
  readRepoAgentsMd: false,
  contextBudgetTokens: 16_000,
  defaultStrategy: "direct",
  smartModeEnabled: false,
  smartPrimaryProfileId: null,
  smartPrimaryModel: null,
  escalationProfileId: null,
  escalationModel: null,
  crossCheckEnabled: false,
  criticProfileId: null,
  criticModel: null,
  exploreProfileId: null,
  exploreModel: null,
  webSearchProvider: "auto",
  searxngUrl: null,
  autoCompactEnabled: true,
  compactThresholdRatio: 0.75,
  compactionModel: null,
  preventSleepWhileRunning: true,
  confirmMoveThreadBetweenProjects: true,
  remoteAccessEnabled: false,
  backgroundCronWhenClosed: false,
  maxConcurrentBackgroundTasks: 4,
  backgroundModelProfileId: null,
  backgroundModel: null,
  promptSuggestionsEnabled: true,
  trackDesignDecisions: true,
};

let themeSwitchFrameOne: number | null = null;
let themeSwitchFrameTwo: number | null = null;

export function suppressTransitionsDuringThemeSwitch(): void {
  if (typeof document === "undefined" || document.hidden) {
    return;
  }
  const root = document.documentElement;
  if (themeSwitchFrameOne !== null) {
    cancelAnimationFrame(themeSwitchFrameOne);
    themeSwitchFrameOne = null;
  }
  if (themeSwitchFrameTwo !== null) {
    cancelAnimationFrame(themeSwitchFrameTwo);
    themeSwitchFrameTwo = null;
  }
  root.classList.add("batten-theme-switching");
  const clearFrames = () => {
    if (themeSwitchFrameOne !== null) {
      cancelAnimationFrame(themeSwitchFrameOne);
      themeSwitchFrameOne = null;
    }
    if (themeSwitchFrameTwo !== null) {
      cancelAnimationFrame(themeSwitchFrameTwo);
      themeSwitchFrameTwo = null;
    }
    root.classList.remove("batten-theme-switching");
  };
  const onVisibilityChange = () => {
    if (document.hidden) {
      clearFrames();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
  };
  document.addEventListener("visibilitychange", onVisibilityChange, { once: true });
  themeSwitchFrameOne = requestAnimationFrame(() => {
    themeSwitchFrameOne = null;
    themeSwitchFrameTwo = requestAnimationFrame(() => {
      themeSwitchFrameTwo = null;
      root.classList.remove("batten-theme-switching");
      document.removeEventListener("visibilitychange", onVisibilityChange);
    });
  });
}

export function applyThemePreference(theme: ThemePreference): void {
  suppressTransitionsDuringThemeSwitch();
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (theme === "system") {
    try {
      localStorage.removeItem("batten-theme");
    } catch {
      // Ignore storage errors.
    }
    delete document.documentElement.dataset.theme;
    if (meta) {
      meta.setAttribute("content", "light dark");
    }
    void document.documentElement.offsetHeight;
    return;
  }
  try {
    localStorage.setItem("batten-theme", theme);
  } catch {
    // Ignore storage errors.
  }
  document.documentElement.dataset.theme = theme;
  if (meta) {
    meta.setAttribute("content", theme);
  }
  void document.documentElement.offsetHeight;
}

export function applyFontSizePreference(fontSize: AppSettings["fontSize"]): void {
  if (typeof document === "undefined") {
    return;
  }
  if (!fontSize || fontSize === "default") {
    delete document.documentElement.dataset.fontSize;
    return;
  }
  document.documentElement.dataset.fontSize = fontSize;
}

export function applyChatWidthPreference(chatWidth: AppSettings["chatWidth"]): void {
  if (typeof document === "undefined") {
    return;
  }
  if (!chatWidth || chatWidth === "compact") {
    delete document.documentElement.dataset.chatWidth;
    return;
  }
  document.documentElement.dataset.chatWidth = chatWidth;
}

export function playAgentDoneSound(
  preset: AppSettings["agentSoundPreset"],
  customDataUrl: AppSettings["agentSoundCustomDataUrl"],
): void {
  playAgentSound(preset ?? "chime", customDataUrl ?? null);
}

export function basenameOfPath(rawPath: string): string {
  const cleaned = rawPath.replace(/[\\/]+$/, "");
  const segments = cleaned.split(/[\\/]/);
  return segments[segments.length - 1] || rawPath || "project";
}

export function normalizePathForCompare(rawPath: string): string {
  let normalized = rawPath.replace(/\\/g, "/");
  if (/^[a-zA-Z]:\//.test(normalized)) {
    normalized = normalized.toLowerCase();
  }
  if (normalized.length > 1 && !/^[a-z]:\/$/.test(normalized)) {
    normalized = normalized.replace(/\/+$/, "");
  }
  return normalized;
}

export function normalizeDirectoryKey(directory: string): string {
  return resolveProjectDisplayDirectory(directory)
    .trim()
    .replaceAll("\\", "/")
    .replace(/\/+$/, "")
    .toLowerCase();
}

const PINNED_INSPECTOR_TABS_KEY = "batten.inspectorPinnedTabs";

export function readStoredPinnedInspectorTabs(): string[] {
  if (typeof localStorage === "undefined") {
    return [];
  }
  try {
    const raw = localStorage.getItem(PINNED_INSPECTOR_TABS_KEY);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter(
      (entry): entry is string =>
        typeof entry === "string" && entry.length > 0 && !isFileTabId(entry) && entry !== NEW_TAB_ID,
    );
  } catch {
    return [];
  }
}

export function writeStoredPinnedInspectorTabs(pinnedIds: string[]): void {
  if (typeof localStorage === "undefined") {
    return;
  }
  try {
    const coreOnly = pinnedIds.filter((id) => !isFileTabId(id) && id !== NEW_TAB_ID);
    localStorage.setItem(PINNED_INSPECTOR_TABS_KEY, JSON.stringify(coreOnly));
  } catch {
    // Ignore storage quota errors.
  }
}
