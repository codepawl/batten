import {
  DETERMINISTIC_COMPACTION_MODEL,
  formatModelDisplayName,
  formatProviderDisplayName,
  isFastJudgeModelName,
  type AgentSoundPreset,
  type AutoApprovalStrictness,
  type AutoJudgeBackend,
  type DefaultShell,
  type SandboxMode,
  type ShortcutActionId,
  type WebSearchProvider,
} from "@batten/protocol";
import { createEffect, createMemo, createRoot, createSignal, For, type JSX, onCleanup, Show } from "solid-js";
import {
  EXPERIENCE_PROFILE_ORDER,
  getExperienceProfileMeta,
  isAdvancedGeneralSettingVisible,
} from "../lib/experience-profile";
import { parseAlwaysAllowRuleDisplay } from "../lib/always-allow-display";
import {
  ApiError,
  cancelSafetyJudgeDownload,
  clearSafetyJudgeCache,
  createPairingCode,
  deleteMcpServer,
  deleteSafetyJudgeModel,
  downloadSafetyJudgeModel,
  fetchEnvironments,
  fetchNetworkStatus,
  fetchPermissionRules,
  fetchSafetyJudgeStatus,
  fetchWebSearchStatus,
  importExternalMcp,
  patchMcpServer,
  reloadMcpServers,
  revokeAlwaysAllowRule,
  saveProvider,
  saveProviderSecret,
  setRemoteAccessEnabled,
  syncMcp,
  testProvider,
  testSafetyJudge,
  upsertMcpServer,
  type NetworkStatusResponse,
  type PairingCodeResponse,
  type WebSearchStatusResponse,
} from "../lib/api";
import { generateQrMatrix } from "../lib/qr-svg";
import {
  AGENT_SOUND_PRESETS,
  playAgentSound,
  validateCustomAudioFile,
} from "../lib/agent-sounds";
import {
  formatCompactMcpCommand,
  resolveMcpClientBrand,
  resolveMcpServerCategory,
} from "../lib/mcp-format";
import {
  clampUiZoom,
  formatUiZoomPercent,
  UI_ZOOM_MAX,
  UI_ZOOM_MIN,
  UI_ZOOM_PRESETS,
} from "../lib/ui-zoom";
import { attachDialogBackdropDismiss, attachDismissHandlers } from "../lib/dismiss";
import {
  DEFAULT_PROVIDER_FILTER_STATE,
  countActiveProviderFilters,
  filterAndSortProviders,
  type ProviderFilterState,
  type ProviderSortMode,
  type ProviderSourceFilter,
  type ProviderStatusFilter,
  type ProviderTypeFilter,
} from "../lib/provider-list";
import {
  captureKeyboardEvent,
  formatBindingForDisplay,
  normalizeShortcutCombo,
  resolveShortcut,
  SHORTCUT_DEFINITIONS,
  type ShortcutCategory,
} from "../lib/shortcuts";
import type {
  DaemonMetrics,
  EnvironmentReport,
  ExecutionMode,
  JudgeStatusReport,
  JudgeTestResult,
  McpProbeResult,
  McpUnifiedServerEntry,
  PermissionRulesReport,
  ProviderQuotaSnapshot,
  QuotaBucket,
  ReasoningEffort,
  RuntimeProfile,
  SettingsTab,
  ThemePreference,
  UsageWindow,
} from "../lib/types";
import { resolveProjectDisplayDirectory } from "../lib/types";
import { basenameOfPath, battenStore } from "../state/store";
import {
  AlertTriangleIcon,
  BattenMarkIcon,
  ChatIcon,
  CheckCircleIcon,
  CheckIcon,
  CloseIcon,
  CopyIcon,
  EditIcon,
  ExternalIcon,
  FolderIcon,
  GitBranchIcon,
  GlobeIcon,
  ImageIcon,
  ModelCubeIcon,
  PlayIcon,
  PlugIcon,
  PlusIcon,
  RetryIcon,
  SearchIcon,
  SlidersIcon,
  TerminalIcon,
  TrashIcon,
  UndoIcon,
} from "./Icons";
import { MasterDetailDialog } from "./MasterDetailDialog";
import { MemoryLearningSettingsTab } from "./MemoryLearningSettingsTab";
import { ProjectSettingsPanel } from "./ProjectSettingsPanel";
import { ProviderLogo, type ProviderBrand } from "./ProviderLogo";
import { SelectControl } from "./SelectControl";
import { ActivityPlot, MultiSeriesLinePlot, StackedBreakdownPlot } from "./UsageChart";

type TemplateChoice = "antigravity" | "codex" | "claude" | "openai" | "anthropic" | "openmath" | "local";

const TEMPLATE_PRESETS: Record<
  TemplateChoice,
  {
    label: string;
    brand: ProviderBrand;
    defaultId: string;
    defaultName: string;
    defaultDriver: RuntimeProfile["driver"];
    defaultApiFormat?: "openai" | "anthropic";
    defaultTarget: string;
    defaultModel: string;
    defaultApiKeyEnv?: string;
  }
> = {
  antigravity: {
    label: "Antigravity",
    brand: "antigravity",
    defaultId: "agy-custom",
    defaultName: "Antigravity",
    defaultDriver: "acp",
    defaultTarget: "agy acp --stdio",
    defaultModel: "gemini-helium",
  },
  codex: {
    label: "Codex",
    brand: "openai",
    defaultId: "codex-custom",
    defaultName: "Codex",
    defaultDriver: "codex-rpc",
    defaultTarget: "codex app-server --listen stdio://",
    defaultModel: "gpt-6.3-astra",
  },
  claude: {
    label: "Claude Code",
    brand: "claude",
    defaultId: "claude-custom",
    defaultName: "Claude Code",
    defaultDriver: "stream-cli",
    defaultTarget: "claude -p --output-format stream-json",
    defaultModel: "claude-sonnet-5-6",
  },
  openai: {
    label: "OpenAI API",
    brand: "openai",
    defaultId: "openai-api",
    defaultName: "OpenAI API",
    defaultDriver: "native-llm",
    defaultApiFormat: "openai",
    defaultTarget: "https://api.openai.com/v1",
    defaultModel: "gpt-6.3-astra",
    defaultApiKeyEnv: "OPENAI_API_KEY",
  },
  anthropic: {
    label: "Anthropic API",
    brand: "anthropic",
    defaultId: "anthropic-api",
    defaultName: "Anthropic API",
    defaultDriver: "native-llm",
    defaultApiFormat: "anthropic",
    defaultTarget: "https://api.anthropic.com",
    defaultModel: "claude-sonnet-5-6",
    defaultApiKeyEnv: "ANTHROPIC_API_KEY",
  },
  openmath: {
    label: "Open Math OS",
    brand: "openmath",
    defaultId: "openmath-os",
    defaultName: "Open Math OS",
    defaultDriver: "native-llm",
    defaultApiFormat: "openai",
    defaultTarget: "https://os.openmathmodel.org/v1",
    defaultModel: "deepseek/deepseek-v4.1-flash",
    defaultApiKeyEnv: "OPENMATHOS_API_KEY",
  },
  local: {
    label: "Ollama / OpenAI",
    brand: "ollama",
    defaultId: "local-custom",
    defaultName: "Ollama (Local)",
    defaultDriver: "native-llm",
    defaultApiFormat: "openai",
    defaultTarget: "http://127.0.0.1:11434/v1",
    defaultModel: "qwen3",
  },
};

const EFFORT_CHOICES: Array<{ value: ReasoningEffort; label: string }> = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "max", label: "Max" },
];

const PERMISSION_CHOICES: Array<{ value: ExecutionMode; label: string; description: string }> = [
  {
    value: "plan",
    label: "Plan (read-only)",
    description: "Inspect files and propose changes without editing your workspace.",
  },
  {
    value: "ask",
    label: "Ask for approval",
    description: "Pause and ask before applying edits or running shell commands.",
  },
  {
    value: "auto",
    label: "Approve for me",
    description: "Run safe reversible actions automatically and ask on risky steps.",
  },
  {
    value: "accept-edits",
    label: "Full access",
    description: "Apply edits automatically while deterministic safety guards stay active.",
  },
];

const USAGE_WINDOW_CHOICES: Array<{ value: UsageWindow; label: string }> = [
  { value: "24h", label: "24h" },
  { value: "7d", label: "7d" },
  { value: "30d", label: "30d" },
  { value: "all", label: "All" },
];

const SHORTCUT_CATEGORIES: Array<{ value: "all" | ShortcutCategory; label: string }> = [
  { value: "all", label: "All" },
  { value: "chat", label: "Chat" },
  { value: "navigation", label: "Navigation" },
  { value: "tools", label: "Tools" },
];

const SHORTCUT_GROUP_TITLES: Record<ShortcutCategory, string> = {
  chat: "Chat",
  navigation: "Navigation",
  tools: "Tools",
};

function formatCompactTokens(value: number): string {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`;
  }
  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(value >= 100_000 ? 0 : 1)}k`;
  }
  return value.toLocaleString();
}

function formatDurationSeconds(durationMs: number | null): string {
  if (durationMs === null || !Number.isFinite(durationMs)) {
    return "";
  }
  if (durationMs < 1000) {
    return `${Math.round(durationMs)}ms`;
  }
  return `${(durationMs / 1000).toFixed(1)}s`;
}

function formatRelativeTime(isoString: string | null): string {
  if (!isoString) {
    return "never";
  }
  const timestamp = Date.parse(isoString);
  if (!Number.isFinite(timestamp)) {
    return "";
  }
  const deltaSeconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (deltaSeconds < 60) {
    return "just now";
  }
  const deltaMinutes = Math.round(deltaSeconds / 60);
  if (deltaMinutes < 60) {
    return `${deltaMinutes}m ago`;
  }
  const deltaHours = Math.round(deltaMinutes / 60);
  if (deltaHours < 24) {
    return `${deltaHours}h ago`;
  }
  const deltaDays = Math.round(deltaHours / 24);
  return `${deltaDays}d ago`;
}

const MOBILE_SETTINGS_TABS: Array<{ tab: SettingsTab; label: string }> = [
  { tab: "providers", label: "Providers" },
  { tab: "usage", label: "Usage" },
  { tab: "mcp", label: "MCP & Tools" },
  { tab: "permissions", label: "Permissions" },
  { tab: "project", label: "Project & Budget" },
  { tab: "general", label: "General" },
  { tab: "appearance", label: "Appearance" },
  { tab: "notifications", label: "Notifications" },
  { tab: "shortcuts", label: "Shortcuts" },
  { tab: "memory", label: "Memory & Learning" },
  { tab: "environments", label: "Environments" },
  { tab: "storage", label: "Data & Storage" },
];

const SAFE_ENV_KEY_REGEX = /^[A-Za-z_][A-Za-z0-9_]*$/;

function validateHttpUrl(raw: string, fieldLabel = "API base URL"): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return `${fieldLabel} is required.`;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "URL must start with http:// or https://.";
    }
    if (!parsed.hostname || parsed.hostname.trim().length === 0) {
      return "Enter a valid URL with a hostname.";
    }
    return null;
  } catch {
    return "Enter a valid http:// or https:// URL.";
  }
}

function formatGuardLatency(metrics: DaemonMetrics | null): string {
  if (!metrics) {
    return "Unavailable";
  }
  if (metrics.guard.callCount === 0) {
    return "No checks yet";
  }
  const fmt = (ms: number) => (ms < 10 ? `${ms.toFixed(3)}ms` : `${ms.toFixed(1)}ms`);
  return `${fmt(metrics.guard.p50Ms)} / ${fmt(metrics.guard.p95Ms)}`;
}

function formatCompactPath(rawPath: string): string {
  if (rawPath.length <= 34) {
    return rawPath;
  }
  return `${rawPath.slice(0, 14)}...${rawPath.slice(-17)}`;
}

function SettingsSection(props: {
  id?: string;
  title: string;
  subtitle?: string;
  action?: JSX.Element;
  children: JSX.Element;
}) {
  return (
    <section id={props.id} class="flex flex-col gap-2">
      <div class="flex flex-wrap sm:flex-nowrap items-start sm:items-center justify-between gap-3">
        <div class="flex flex-col gap-0.5 min-w-0 flex-1">
          <h2 class="text-[14px] font-semibold text-fg">{props.title}</h2>
          <Show when={props.subtitle}>
            <p class="text-[12.5px] text-muted">{props.subtitle}</p>
          </Show>
        </div>
        <Show when={props.action}>
          <div class="shrink-0 flex items-center justify-end ml-auto">{props.action}</div>
        </Show>
      </div>
      <div class="flex flex-col gap-0.5">{props.children}</div>
    </section>
  );
}

function SettingsRow(props: {
  title: string;
  description?: string;
  children: JSX.Element;
}) {
  return (
    <div class="py-2.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-4">
      <div class="flex flex-col gap-0.5 min-w-0 flex-1">
        <span class="text-[13.5px] font-medium text-fg">{props.title}</span>
        <Show when={props.description}>
          <span class="text-[12.5px] text-muted">{props.description}</span>
        </Show>
      </div>
      <div class="flex items-center gap-1.5 shrink-0">{props.children}</div>
    </div>
  );
}

function ThemePreview(props: { variant: ThemePreference }) {
  const isDark = () => props.variant === "dark";
  const isSystem = () => props.variant === "system";
  return (
    <div
      data-theme={isSystem() ? undefined : isDark() ? "dark" : "light"}
      class="w-full h-16 rounded-control border border-line overflow-hidden flex bg-surface"
    >
      <Show
        when={isSystem()}
        fallback={
          <>
            <div class="w-1/4 h-full p-2 flex flex-col gap-1.5 bg-surface-2">
              <div class="w-full h-1.5 rounded-pill bg-line" />
              <div class="w-3/4 h-1.5 rounded-pill bg-line" />
            </div>
            <div class="flex-1 h-full p-2.5 flex flex-col gap-2 bg-surface">
              <div class="w-1/2 h-2 rounded-pill bg-fg/75" />
              <div class="w-4/5 h-1.5 rounded-pill bg-line" />
              <div class="w-3/5 h-1.5 rounded-pill bg-line" />
            </div>
          </>
        }
      >
        <div data-theme="light" class="w-1/2 h-full p-2.5 flex flex-col gap-1.5 bg-surface">
          <div class="w-3/5 h-2 rounded-pill bg-fg/75" />
          <div class="w-4/5 h-1.5 rounded-pill bg-line" />
          <div class="w-1/2 h-1.5 rounded-pill bg-line" />
        </div>
        <div data-theme="dark" class="w-1/2 h-full p-2.5 flex flex-col gap-1.5 bg-surface">
          <div class="w-3/5 h-2 rounded-pill bg-fg/75" />
          <div class="w-4/5 h-1.5 rounded-pill bg-line" />
          <div class="w-1/2 h-1.5 rounded-pill bg-line" />
        </div>
      </Show>
    </div>
  );
}

function SwitchPill(props: {
  checked: boolean;
  label: string;
  disabled?: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={props.checked}
      aria-label={props.label}
      disabled={props.disabled}
      onClick={props.onToggle}
      class={`w-10 h-6 rounded-pill p-0.5 flex items-center transition-colors shrink-0 disabled:opacity-45 disabled:cursor-not-allowed ${
        props.checked ? "bg-action justify-end" : "bg-line justify-start"
      }`}
    >
      <span class="w-5 h-5 rounded-pill bg-surface shadow-viewport" />
    </button>
  );
}

function summarizeTargetDrift(target: {
  inSync: boolean;
  readOnly?: boolean;
  servers?: Array<{ status: string }>;
}): string {
  const entries = target.servers ?? [];
  if (target.inSync) {
    return target.readOnly ? "Read-only" : "In sync";
  }
  const missingCount = entries.filter((entry) => entry.status === "missing_in_target").length;
  const mismatchCount = entries.filter((entry) => entry.status === "config_mismatch").length;
  const extraCount = entries.filter((entry) => entry.status === "extra_in_target").length;
  const parts: string[] = [];
  if (missingCount > 0) {
    parts.push(`${missingCount} missing`);
  }
  if (mismatchCount > 0) {
    parts.push(`${mismatchCount} modified`);
  }
  if (extraCount > 0) {
    parts.push(`${extraCount} extra`);
  }
  const summary = parts.length > 0 ? parts.join(", ") : "Drift detected";
  return target.readOnly ? `${summary} (read-only)` : summary;
}

function formatResetCountdown(iso: string | null): string {
  if (!iso) {
    return "";
  }
  const targetMs = Date.parse(iso);
  if (!Number.isFinite(targetMs)) {
    return "";
  }
  const remainingMinutes = Math.floor((targetMs - Date.now()) / 60_000);
  if (remainingMinutes <= 1) {
    return "Resets soon";
  }
  const days = Math.floor(remainingMinutes / (60 * 24));
  const hours = Math.floor((remainingMinutes % (60 * 24)) / 60);
  const minutes = remainingMinutes % 60;
  if (days > 0) {
    return `Resets in ${days}d ${hours}h`;
  }
  if (hours > 0) {
    return `Resets in ${hours}h ${minutes}m`;
  }
  return `Resets in ${minutes}m`;
}

function groupQuotaBuckets(buckets: QuotaBucket[]): Array<{ label: string | null; buckets: QuotaBucket[] }> {
  const groups: Array<{ label: string | null; buckets: QuotaBucket[] }> = [];
  for (const bucket of buckets) {
    const label = bucket.groupLabel ?? null;
    const existing = groups.find((entry) => entry.label === label);
    if (existing) {
      existing.buckets.push(bucket);
    } else {
      groups.push({ label, buckets: [bucket] });
    }
  }
  return groups;
}

function formatNotificationHint(): string {
  if (typeof window !== "undefined" && window.battenDesktop?.isDesktop) {
    return "Desktop notifications are ready.";
  }
  if (typeof Notification === "undefined") {
    return "Browser notifications are unavailable in this environment.";
  }
  if (Notification.permission === "granted") {
    return "Allowed in browser.";
  }
  if (Notification.permission === "denied") {
    return "Blocked in browser settings.";
  }
  return "Browser will ask permission when enabled.";
}

const persistedSettingsResults = createRoot(() => {
  const [mcpProbeByServer, setMcpProbeByServer] = createSignal<Record<string, McpProbeResult>>({});
  const [judgeTestResult, setJudgeTestResult] = createSignal<JudgeTestResult | null>(null);
  return { mcpProbeByServer, setMcpProbeByServer, judgeTestResult, setJudgeTestResult };
});

function formatUsdEstimate(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value <= 0) {
    return "$0";
  }
  if (value < 0.001) {
    return "<$0.001";
  }
  if (value < 0.1) {
    return `$${value.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")}`;
  }
  return `$${value.toFixed(2)}`;
}

export function SettingsView() {
  const { mcpProbeByServer, setMcpProbeByServer, judgeTestResult, setJudgeTestResult } =
    persistedSettingsResults;
  const [templateChoice, setTemplateChoice] = createSignal<TemplateChoice>("local");
  const [providerModalOpen, setProviderModalOpen] = createSignal(false);
  const [editingProviderId, setEditingProviderId] = createSignal<string | null>(null);
  const [editingProviderName, setEditingProviderName] = createSignal<string>("");
  const [formName, setFormName] = createSignal(TEMPLATE_PRESETS.local.defaultName);
  const [formModel, setFormModel] = createSignal(TEMPLATE_PRESETS.local.defaultModel);
  const [formEditFormat, setFormEditFormat] = createSignal<"auto" | "search_replace" | "hashline">("auto");
  const [networkStatus, setNetworkStatus] = createSignal<NetworkStatusResponse | null>(null);
  const [pairingInfo, setPairingInfo] = createSignal<PairingCodeResponse | null>(null);
  const [generatingPair, setGeneratingPair] = createSignal(false);
  const [togglingRemote, setTogglingRemote] = createSignal(false);

  const handleToggleRemoteAccess = async (nextEnabled: boolean) => {
    setTogglingRemote(true);
    try {
      const updated = await setRemoteAccessEnabled(nextEnabled);
      setNetworkStatus(updated);
      battenStore.setState("settings", "remoteAccessEnabled", Boolean(updated.lanEnabled));
      if (!updated.lanEnabled) {
        setPairingInfo(null);
        battenStore.showToast("Remote access disabled");
      } else {
        battenStore.showToast("Remote access enabled");
      }
    } catch (error) {
      if (error instanceof ApiError && (error.status === 404 || error.code === "not_found")) {
        battenStore.showToast("Daemon is outdated. Restart batten to enable remote access in UI.");
      } else {
        battenStore.showToast(
          error instanceof Error ? error.message : "Failed to update remote access",
        );
      }
    } finally {
      setTogglingRemote(false);
    }
  };

  const handleGeneratePairing = async () => {
    setGeneratingPair(true);
    try {
      if (!networkStatus()?.lanEnabled) {
        const enabledStatus = await setRemoteAccessEnabled(true);
        setNetworkStatus(enabledStatus);
        battenStore.setState("settings", "remoteAccessEnabled", Boolean(enabledStatus.lanEnabled));
      }
      const [status, codeInfo] = await Promise.all([fetchNetworkStatus(), createPairingCode()]);
      setNetworkStatus(status);
      setPairingInfo(codeInfo);
    } catch (error) {
      if (error instanceof ApiError && (error.status === 404 || error.code === "not_found")) {
        battenStore.showToast("Daemon is outdated. Restart batten to enable remote access in UI.");
      } else {
        battenStore.showToast(
          error instanceof Error ? error.message : "Failed to generate pairing QR",
        );
      }
    } finally {
      setGeneratingPair(false);
    }
  };

  const pairingQrPath = createMemo(() => {
    const firstUrl = pairingInfo()?.urls[0];
    if (!firstUrl) {
      return null;
    }
    const matrix = generateQrMatrix(firstUrl);
    const size = matrix.length;
    const margin = 2;
    const paths: string[] = [];
    for (let row = 0; row < size; row += 1) {
      for (let col = 0; col < size; col += 1) {
        if (matrix[row]![col]) {
          paths.push(`M${col + margin},${row + margin}h1v1h-1z`);
        }
      }
    }
    return { viewSize: size + margin * 2, d: paths.join(""), url: firstUrl };
  });
  const [formTarget, setFormTarget] = createSignal(TEMPLATE_PRESETS.local.defaultTarget);
  const [formApiKeyEnv, setFormApiKeyEnv] = createSignal("");
  const [formApiKeySecret, setFormApiKeySecret] = createSignal("");
  const [formPlatformKeySecret, setFormPlatformKeySecret] = createSignal("");
  const [discoveredModels, setDiscoveredModels] = createSignal<string[]>([]);
  const [editingProfileSnapshot, setEditingProfileSnapshot] = createSignal<RuntimeProfile | null>(null);
  const [validationError, setValidationError] = createSignal<string | null>(null);
  const [testResult, setTestResult] = createSignal<{ ok: boolean; message: string } | null>(null);
  const [testing, setTesting] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [syncingMcp, setSyncingMcp] = createSignal(false);
  const [importingMcp, setImportingMcp] = createSignal(false);
  const [reloadingMcp, setReloadingMcp] = createSignal(false);
  const [probingMcpServer, setProbingMcpServer] = createSignal<string | null>(null);
  const [mcpModalOpen, setMcpModalOpen] = createSignal(false);
  const [editingMcpName, setEditingMcpName] = createSignal<string | null>(null);
  const [mcpFormName, setMcpFormName] = createSignal("");
  const [mcpFormTransport, setMcpFormTransport] = createSignal<"stdio" | "http">("stdio");
  const [mcpFormCommand, setMcpFormCommand] = createSignal("");
  const [mcpFormArgs, setMcpFormArgs] = createSignal("");
  const [mcpFormUrl, setMcpFormUrl] = createSignal("");
  const [mcpFormEnv, setMcpFormEnv] = createSignal("");
  const [mcpFormEnabled, setMcpFormEnabled] = createSignal(true);
  const [mcpFormError, setMcpFormError] = createSignal<string | null>(null);
  const [savingMcp, setSavingMcp] = createSignal(false);
  const [permissionRules, setPermissionRules] = createSignal<PermissionRulesReport | null>(null);
  const [permissionsLoading, setPermissionsLoading] = createSignal(false);
  const [judgeStatus, setJudgeStatus] = createSignal<JudgeStatusReport | null>(null);
  const [judgeTesting, setJudgeTesting] = createSignal(false);
  const [judgeTestCommand, setJudgeTestCommand] = createSignal("bun run scripts/check.ts");
  const [judgeClearingCache, setJudgeClearingCache] = createSignal(false);
  const [showLocalJudgeModels, setShowLocalJudgeModels] = createSignal(false);
  const [webSearchStatus, setWebSearchStatus] = createSignal<WebSearchStatusResponse | null>(null);
  const [searxngDraft, setSearxngDraft] = createSignal("");
  const [savingSearxng, setSavingSearxng] = createSignal(false);
  const [webSearchKeyDrafts, setWebSearchKeyDrafts] = createSignal<Record<string, string>>({});
  const [savingWebSearchKey, setSavingWebSearchKey] = createSignal<string | null>(null);
  const [pendingWebSearchKeyTarget, setPendingWebSearchKeyTarget] = createSignal<
    "tavily" | "exa" | "perplexity" | "brave" | "searxng" | null
  >(null);
  const [environmentReport, setEnvironmentReport] = createSignal<EnvironmentReport | null>(null);
  const [environmentsLoading, setEnvironmentsLoading] = createSignal(false);
  const [editingToolName, setEditingToolName] = createSignal<string | null>(null);
  const [toolOverrideDraft, setToolOverrideDraft] = createSignal("");
  const [editingGuardPath, setEditingGuardPath] = createSignal(false);
  const [guardPathDraft, setGuardPathDraft] = createSignal("");
  const [newEnvKey, setNewEnvKey] = createSignal("");
  const [newEnvValue, setNewEnvValue] = createSignal("");
  const [compactionModelSaved, setCompactionModelSaved] = createSignal(false);
  const [showAdvancedGeneral, setShowAdvancedGeneral] = createSignal(false);
  const [expandedAllowRuleKeys, setExpandedAllowRuleKeys] = createSignal<Record<string, boolean>>({});
  const [newAllowRuleDraft, setNewAllowRuleDraft] = createSignal("");
  const [addingAllowRule, setAddingAllowRule] = createSignal(false);
  const [editingAllowRuleKey, setEditingAllowRuleKey] = createSignal<string | null>(null);
  const [editingAllowRuleDraft, setEditingAllowRuleDraft] = createSignal("");
  const [savingAllowRuleEdit, setSavingAllowRuleEdit] = createSignal(false);
  const [compactingStorage, setCompactingStorage] = createSignal(false);
  const [compactFeedback, setCompactFeedback] = createSignal<string | null>(null);
  const [exportingData, setExportingData] = createSignal(false);
  const [mcpFormTouched, setMcpFormTouched] = createSignal(false);
  let compactionSavedTimer: ReturnType<typeof setTimeout> | null = null;
  let customAudioInputRef: HTMLInputElement | undefined;
  let judgePollTimer: ReturnType<typeof setInterval> | null = null;
  const [manualFolderOpen, setManualFolderOpen] = createSignal(false);
  const [manualFolderDraft, setManualFolderDraft] = createSignal("");
  const [pickingDefaultFolder, setPickingDefaultFolder] = createSignal(false);
  const [recordingActionId, setRecordingActionId] = createSignal<ShortcutActionId | null>(null);
  const [shortcutFilter, setShortcutFilter] = createSignal<"all" | ShortcutCategory>("all");
  const [usageProviderFilter, setUsageProviderFilter] = createSignal<string>("all");
  const [usageSubTab, setUsageSubTab] = createSignal<"overview" | "analytics">("overview");
  const [analyticsBreakdown, setAnalyticsBreakdown] = createSignal<"provider" | "model">("provider");
  const [messagesBreakdown, setMessagesBreakdown] = createSignal<"model" | "provider">("model");
  const [providerFilterOpen, setProviderFilterOpen] = createSignal(false);
  const [providerFilter, setProviderFilter] = createSignal<ProviderFilterState>(
    DEFAULT_PROVIDER_FILTER_STATE,
  );

  let scrollContainerRef: HTMLElement | undefined;
  let providerDialogRef: HTMLDialogElement | undefined;
  let mcpDialogRef: HTMLDialogElement | undefined;
  let mcpNameInputRef: HTMLInputElement | undefined;
  let providerNameInputRef: HTMLInputElement | undefined;
  let manualFolderInputRef: HTMLInputElement | undefined;
  let providerFilterButtonRef: HTMLButtonElement | undefined;
  let providerFilterPopoverRef: HTMLDivElement | undefined;
  let providerFilterSearchRef: HTMLInputElement | undefined;

  const resetProviderForm = (choice: TemplateChoice = "local") => {
    const preset = TEMPLATE_PRESETS[choice];
    setEditingProviderId(null);
    setEditingProviderName("");
    setEditingProfileSnapshot(null);
    setTemplateChoice(choice);
    setFormName(preset.defaultName);
    setFormModel(preset.defaultModel);
    setFormTarget(preset.defaultTarget);
    setFormApiKeyEnv(preset.defaultApiKeyEnv ?? "");
    setFormApiKeySecret("");
    setFormPlatformKeySecret("");
    setDiscoveredModels([]);
    setValidationError(null);
    setTestResult(null);
  };

  const openAddProviderModal = () => {
    resetProviderForm("local");
    setProviderModalOpen(true);
  };

  const closeProviderModal = () => {
    setProviderModalOpen(false);
    setValidationError(null);
    setTestResult(null);
  };

  const selectTemplate = (choice: TemplateChoice) => {
    resetProviderForm(choice);
  };

  const resolveUniqueProviderId = (displayName: string, fallbackId: string): string => {
    const baseSlug =
      displayName
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-_]+/g, "-")
        .replace(/^-+|-+$/g, "") || fallbackId;
    const existingIds = new Set(
      (battenStore.state.providers?.profiles ?? []).map((profile) => profile.id),
    );
    if (!existingIds.has(baseSlug)) {
      return baseSlug;
    }
    let counter = 2;
    while (existingIds.has(`${baseSlug}-${counter}`)) {
      counter += 1;
    }
    return `${baseSlug}-${counter}`;
  };

  const providerNameError = createMemo(() =>
    formName().trim().length === 0 ? "Provider name is required." : null,
  );

  const providerModelError = createMemo(() =>
    formModel().trim().length === 0 ? "Default model is required." : null,
  );

  const providerTargetError = createMemo(() => {
    const preset = TEMPLATE_PRESETS[templateChoice()];
    const cleanTarget = formTarget().trim();
    if (preset.defaultDriver === "native-llm") {
      return validateHttpUrl(cleanTarget, "API base URL");
    }
    return cleanTarget.length === 0 ? "CLI command is required." : null;
  });

  const validateProviderForm = (): string | null =>
    providerNameError() ?? providerModelError() ?? providerTargetError();

  const canSubmitProviderForm = createMemo(
    () => !providerNameError() && !providerModelError() && !providerTargetError(),
  );

  const buildProfilePayload = () => {
    const preset = TEMPLATE_PRESETS[templateChoice()];
    const existing = editingProfileSnapshot();
    const cleanName = formName().trim();
    const cleanId =
      editingProviderId() ?? resolveUniqueProviderId(cleanName, preset.defaultId);
    const cleanApiKeyEnv = formApiKeyEnv().trim();
    const cleanModel = formModel().trim();
    const mergedModels = Array.from(
      new Set([
        ...discoveredModels(),
        ...(cleanModel ? [cleanModel] : []),
        ...(existing?.models ?? []),
      ]),
    );
    return preset.defaultDriver === "native-llm"
      ? {
          id: cleanId,
          label: cleanName,
          displayName: cleanName,
          driver: preset.defaultDriver,
          baseUrl: formTarget().trim(),
          apiFormat: existing?.apiFormat ?? preset.defaultApiFormat ?? ("openai" as const),
          apiKeyEnv: cleanApiKeyEnv || undefined,
          envKeys: cleanApiKeyEnv ? [cleanApiKeyEnv] : [],
          defaultModel: cleanModel,
          editFormat: formEditFormat(),
          models: mergedModels,
          supportedEfforts: existing?.supportedEfforts ?? ["low", "medium", "high", "max"],
          capabilities: existing?.capabilities,
          enabled: true,
        }
      : {
          id: cleanId,
          label: cleanName,
          displayName: cleanName,
          driver: preset.defaultDriver,
          command: formTarget().trim().split(/\s+/).filter(Boolean),
          defaultModel: cleanModel,
          models: existing?.models ?? [],
          supportedEfforts: existing?.supportedEfforts ?? [],
          capabilities: existing?.capabilities,
          enabled: existing?.enabled ?? true,
        };
  };

  const deriveDefaultEnvKey = (providerId: string, presetChoice: TemplateChoice): string => {
    const presetDefaultEnv = TEMPLATE_PRESETS[presetChoice].defaultApiKeyEnv;
    if (presetDefaultEnv) {
      return presetDefaultEnv;
    }
    const normalized = providerId
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "");
    return normalized ? `${normalized}_API_KEY` : "BATTEN_CUSTOM_API_KEY";
  };

  const handleTest = async () => {
    const errorMessage = validateProviderForm();
    if (errorMessage) {
      setValidationError(errorMessage);
      return;
    }
    setValidationError(null);
    setTesting(true);
    setTestResult(null);
    try {
      const preset = TEMPLATE_PRESETS[templateChoice()];
      const resolvedId =
        editingProviderId() ?? resolveUniqueProviderId(formName().trim(), preset.defaultId);
      let effectiveEnvKey = formApiKeyEnv().trim();
      const pendingSecret = formApiKeySecret().trim();
      if (pendingSecret && !effectiveEnvKey) {
        effectiveEnvKey = deriveDefaultEnvKey(resolvedId, templateChoice());
        setFormApiKeyEnv(effectiveEnvKey);
      }
      if (effectiveEnvKey && pendingSecret) {
        await saveProviderSecret(effectiveEnvKey, pendingSecret);
        setFormApiKeySecret("");
      }
      const pendingPlatformKey = formPlatformKeySecret().trim();
      if (templateChoice() === "openmath" && pendingPlatformKey) {
        await saveProviderSecret("OPENMATHOS_PLATFORM_KEY", pendingPlatformKey);
        setFormPlatformKeySecret("");
      }
      const response = await testProvider(buildProfilePayload());
      if (response.discoveredModels && response.discoveredModels.length > 0) {
        setDiscoveredModels(response.discoveredModels);
        if (!formModel().trim()) {
          setFormModel(response.discoveredModels[0]!);
        }
      }
      setTestResult({ ok: response.ok, message: response.message });
    } catch (error) {
      setTestResult({
        ok: false,
        message: error instanceof Error ? error.message : "Test failed",
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    const errorMessage = validateProviderForm();
    if (errorMessage) {
      setValidationError(errorMessage);
      return;
    }
    setValidationError(null);
    setTestResult(null);
    setSaving(true);
    try {
      const preset = TEMPLATE_PRESETS[templateChoice()];
      const resolvedId =
        editingProviderId() ?? resolveUniqueProviderId(formName().trim(), preset.defaultId);
      let effectiveEnvKey = formApiKeyEnv().trim();
      const pendingSecret = formApiKeySecret().trim();
      if (pendingSecret && !effectiveEnvKey) {
        effectiveEnvKey = deriveDefaultEnvKey(resolvedId, templateChoice());
        setFormApiKeyEnv(effectiveEnvKey);
      }
      if (effectiveEnvKey && pendingSecret) {
        await saveProviderSecret(effectiveEnvKey, pendingSecret);
        setFormApiKeySecret("");
      }
      const pendingPlatformKey = formPlatformKeySecret().trim();
      if (templateChoice() === "openmath" && pendingPlatformKey) {
        await saveProviderSecret("OPENMATHOS_PLATFORM_KEY", pendingPlatformKey);
        setFormPlatformKeySecret("");
      }
      const payload = buildProfilePayload();
      await saveProvider(payload);
      await battenStore.refreshProviders();
      void battenStore.refreshUsage(battenStore.state.usageWindow, true);
      battenStore.showToast(`Saved ${payload.label}`);
      setEditingProviderId(null);
      setEditingProviderName("");
      setEditingProfileSnapshot(null);
      setDiscoveredModels([]);
      setTestResult(null);
      setProviderModalOpen(false);
    } catch (error) {
      setValidationError(
        error instanceof Error ? error.message : "Failed to save provider",
      );
    } finally {
      setSaving(false);
    }
  };

  const editExistingProvider = (profile: RuntimeProfile) => {
    const readableName = formatProviderDisplayName(profile);
    const isOpenMath =
      profile.id.toLowerCase().includes("openmath") ||
      (profile.baseUrl ?? "").toLowerCase().includes("os.openmathmodel.org");
    setEditingProviderId(profile.id);
    setEditingProviderName(readableName);
    setEditingProfileSnapshot(profile);
    setFormName(readableName);
    setFormModel(profile.defaultModel);
    setFormEditFormat(profile.editFormat ?? "auto");
    setFormApiKeyEnv(profile.apiKeyEnv ?? profile.envKeys[0] ?? "");
    setFormApiKeySecret("");
    setFormPlatformKeySecret("");
    setDiscoveredModels(profile.models ?? []);
    if (profile.driver === "native-llm") {
      const loweredBaseUrl = (profile.baseUrl ?? "").toLowerCase();
      if (isOpenMath) {
        setTemplateChoice("openmath");
        setFormTarget(profile.baseUrl ?? "https://os.openmathmodel.org/v1");
      } else if (
        profile.apiFormat === "anthropic" ||
        loweredBaseUrl.includes("api.anthropic.com")
      ) {
        setTemplateChoice("anthropic");
        setFormTarget(profile.baseUrl ?? "https://api.anthropic.com");
      } else if (loweredBaseUrl.includes("api.openai.com")) {
        setTemplateChoice("openai");
        setFormTarget(profile.baseUrl ?? "https://api.openai.com/v1");
      } else {
        setTemplateChoice("local");
        setFormTarget(profile.baseUrl ?? "http://127.0.0.1:11434/v1");
      }
    } else if (profile.driver === "codex-rpc") {
      setTemplateChoice("codex");
      setFormTarget((profile.command ?? []).join(" "));
    } else if (profile.driver === "stream-cli") {
      setTemplateChoice("claude");
      setFormTarget((profile.command ?? []).join(" "));
    } else {
      setTemplateChoice("antigravity");
      setFormTarget((profile.command ?? []).join(" "));
    }
    setValidationError(null);
    setTestResult(null);
    setProviderModalOpen(true);
  };

  const configureProviderFromUsage = (profileId: string) => {
    const targetProfile = (battenStore.state.providers?.profiles ?? []).find(
      (profile) => profile.id === profileId,
    );
    battenStore.openSettings("providers");
    if (targetProfile) {
      editExistingProvider(targetProfile);
    } else {
      openAddProviderModal();
    }
  };

  const editingProviderHint = createMemo(() => {
    const activeId = editingProviderId();
    if (!activeId) {
      return null;
    }
    const status = (battenStore.state.providers?.statuses ?? []).find(
      (entry) => entry.profile.id === activeId,
    );
    if (!status) {
      return null;
    }
    if (status.missingEnvKey) {
      return `Paste your key in API key above or set ${status.missingEnvKey} in your environment.`;
    }
    if (status.binaryFound === false) {
      return "CLI binary not found on PATH.";
    }
    return null;
  });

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

  const handleSyncMcp = async () => {
    setSyncingMcp(true);
    try {
      const response = await syncMcp(false);
      const results = (response.results ?? []) as Array<{
        id?: string;
        applied?: boolean;
        added?: string[];
        updated?: string[];
        pruned?: string[];
      }>;
      const addedCount = results.reduce((sum, entry) => sum + (entry.added?.length ?? 0), 0);
      const updatedCount = results.reduce((sum, entry) => sum + (entry.updated?.length ?? 0), 0);
      const appliedCount = results.filter((entry) => entry.applied).length;
      if (appliedCount > 0) {
        const details: string[] = [];
        if (addedCount > 0) {
          details.push(`${addedCount} added`);
        }
        if (updatedCount > 0) {
          details.push(`${updatedCount} updated`);
        }
        battenStore.showToast(
          details.length > 0
            ? `Synced ${appliedCount} client${appliedCount === 1 ? "" : "s"} (${details.join(", ")})`
            : `Synced ${appliedCount} client${appliedCount === 1 ? "" : "s"}`,
        );
      } else {
        const hasExtras = (battenStore.state.mcpDrift?.targets ?? []).some((target) =>
          (target.servers ?? []).some((entry) => entry.status === "extra_in_target"),
        );
        battenStore.showToast(
          hasExtras
            ? "No missing servers to push. Use Import extras to pull client-only servers."
            : "All connected clients are already in sync",
        );
      }
      await battenStore.refreshMcp();
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : "MCP sync failed");
    } finally {
      setSyncingMcp(false);
    }
  };

  const handleImportMcp = async () => {
    setImportingMcp(true);
    try {
      const result = await importExternalMcp();
      const importedCount = result.imported ?? 0;
      battenStore.showToast(
        importedCount > 0
          ? `Imported ${importedCount} MCP server${importedCount === 1 ? "" : "s"}`
          : "No new external MCP servers found",
      );
      await battenStore.refreshMcp();
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : "MCP import failed");
    } finally {
      setImportingMcp(false);
    }
  };

  const handleReloadMcp = async (serverName?: string, probe = false) => {
    if (serverName) {
      setProbingMcpServer(serverName);
    } else {
      setReloadingMcp(true);
    }
    try {
      const response = await reloadMcpServers({ serverName, probe });
      battenStore.setState("mcpDrift", response.report);
      if (response.probe && serverName) {
        setMcpProbeByServer((previous) => ({ ...previous, [serverName]: response.probe! }));
        battenStore.showToast(
          response.probe.ok
            ? `${serverName}: ${response.probe.toolCount} tool${response.probe.toolCount === 1 ? "" : "s"} ready`
            : `${serverName}: ${response.probe.error ?? "Probe failed"}`,
        );
      } else {
        battenStore.showToast("MCP config reloaded");
      }
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : "MCP reload failed");
    } finally {
      if (serverName) {
        setProbingMcpServer(null);
      } else {
        setReloadingMcp(false);
      }
    }
  };

  const openAddMcpModal = () => {
    setEditingMcpName(null);
    setMcpFormName("");
    setMcpFormTransport("stdio");
    setMcpFormCommand("");
    setMcpFormArgs("");
    setMcpFormUrl("");
    setMcpFormEnv("");
    setMcpFormEnabled(true);
    setMcpFormTouched(false);
    setMcpFormError(null);
    setMcpModalOpen(true);
  };

  const openEditMcpModal = (entry: McpUnifiedServerEntry) => {
    setEditingMcpName(entry.inCanonical ? entry.serverName : null);
    setMcpFormName(entry.serverName);
    setMcpFormTransport(entry.transport ?? (entry.url ? "http" : "stdio"));
    setMcpFormCommand(entry.command ?? "");
    setMcpFormArgs((entry.args ?? []).join(" "));
    setMcpFormUrl(entry.url ?? "");
    setMcpFormEnv("");
    setMcpFormEnabled(entry.enabled !== false);
    setMcpFormTouched(false);
    setMcpFormError(null);
    setMcpModalOpen(true);
  };

  const closeMcpModal = () => {
    setMcpModalOpen(false);
    setMcpFormTouched(false);
    setMcpFormError(null);
  };

  const mcpNameError = createMemo(() =>
    mcpFormName().trim().length === 0 ? "Server name is required." : null,
  );

  const mcpCommandError = createMemo(() =>
    mcpFormTransport() === "stdio" && mcpFormCommand().trim().length === 0
      ? "Command is required."
      : null,
  );

  const mcpUrlError = createMemo(() =>
    mcpFormTransport() === "http" ? validateHttpUrl(mcpFormUrl(), "Endpoint URL") : null,
  );

  const canSubmitMcpForm = createMemo(
    () => !mcpNameError() && !mcpCommandError() && !mcpUrlError(),
  );

  const parseEnvLines = (raw: string): Record<string, string> => {
    const env: Record<string, string> = {};
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) {
        continue;
      }
      const separatorIndex = trimmed.indexOf("=");
      if (separatorIndex > 0) {
        const key = trimmed.slice(0, separatorIndex).trim();
        const value = trimmed.slice(separatorIndex + 1).trim();
        if (key) {
          env[key] = value;
        }
      }
    }
    return env;
  };

  const handleSaveMcp = async () => {
    setMcpFormTouched(true);
    const firstError = mcpNameError() ?? mcpCommandError() ?? mcpUrlError();
    if (firstError) {
      setMcpFormError(firstError);
      return;
    }
    const cleanName = mcpFormName().trim();
    const transport = mcpFormTransport();
    const cleanCommand = mcpFormCommand().trim();
    const cleanUrl = mcpFormUrl().trim();
    const argsList = mcpFormArgs().trim().split(/\s+/).filter(Boolean);
    const envMap = transport === "stdio" ? parseEnvLines(mcpFormEnv()) : {};
    setMcpFormError(null);
    setSavingMcp(true);
    try {
      const response = await upsertMcpServer({
        name: cleanName,
        ...(transport === "stdio"
          ? { command: cleanCommand, args: argsList }
          : { url: cleanUrl }),
        ...(Object.keys(envMap).length > 0 ? { env: envMap } : {}),
        enabled: mcpFormEnabled(),
      });
      battenStore.setState("mcpDrift", response.report);
      battenStore.showToast(
        editingMcpName() ? `Updated ${cleanName}` : `Added ${cleanName}`,
      );
      closeMcpModal();
    } catch (error) {
      setMcpFormError(error instanceof Error ? error.message : "Failed to save MCP server");
    } finally {
      setSavingMcp(false);
    }
  };

  const handleToggleMcpEnabled = async (entry: McpUnifiedServerEntry) => {
    const nextEnabled = entry.enabled === false;
    try {
      const response = await patchMcpServer(entry.serverName, { enabled: nextEnabled });
      battenStore.setState("mcpDrift", response.report);
      battenStore.showToast(`${entry.serverName} ${nextEnabled ? "enabled" : "disabled"}`);
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : "Failed to update MCP server");
    }
  };

  const handleDeleteMcp = (serverName: string) => {
    const canonicalPath = battenStore.state.mcpDrift?.canonicalPath ?? "~/.batten/mcp.json";
    battenStore.requestConfirmation({
      title: `Remove "${serverName}"?`,
      description: `Deletes this server entry from ${canonicalPath}. External clients are left untouched until you sync.`,
      confirmLabel: "Remove",
      tone: "danger",
      onConfirm: async () => {
        try {
          const response = await deleteMcpServer(serverName);
          battenStore.setState("mcpDrift", response.report);
          battenStore.showToast(`Removed ${serverName}`);
        } catch (error) {
          battenStore.showToast(error instanceof Error ? error.message : "Failed to remove MCP server");
        }
      },
    });
  };

  const renderMcpServerIcon = (serverName: string) => {
    const category = resolveMcpServerCategory(serverName);
    if (category === "browser") return <GlobeIcon class="w-4 h-4 text-fg shrink-0" />;
    if (category === "git") return <GitBranchIcon class="w-4 h-4 text-fg shrink-0" />;
    if (category === "workspace") return <FolderIcon class="w-4 h-4 text-fg shrink-0" />;
    if (category === "social") return <ChatIcon class="w-4 h-4 text-fg shrink-0" />;
    if (category === "terminal") return <TerminalIcon class="w-4 h-4 text-fg shrink-0" />;
    if (category === "media") return <ImageIcon class="w-4 h-4 text-fg shrink-0" />;
    if (category === "cube") return <ModelCubeIcon class="w-4 h-4 text-fg shrink-0" />;
    return <PlugIcon class="w-4 h-4 text-fg shrink-0" />;
  };

  const renderMcpClientLogo = (sourceLabel: string, sizeClass = "w-3.5 h-3.5") => {
    const brand = resolveMcpClientBrand(sourceLabel);
    if (brand === "batten") {
      return <BattenMarkIcon class={`${sizeClass} text-fg shrink-0`} />;
    }
    if (brand === "antigravity" || brand === "openai" || brand === "claude") {
      return (
        <ProviderLogo
          brand={brand}
          class={`${sizeClass} text-muted shrink-0`}
        />
      );
    }
    return <PlugIcon class={`${sizeClass} text-muted shrink-0`} />;
  };

  const stopJudgePolling = () => {
    if (judgePollTimer !== null) {
      clearInterval(judgePollTimer);
      judgePollTimer = null;
    }
  };

  onCleanup(() => {
    stopJudgePolling();
    if (compactionSavedTimer !== null) {
      clearTimeout(compactionSavedTimer);
      compactionSavedTimer = null;
    }
  });

  const formatMegabytes = (bytes: number): string => {
    if (!Number.isFinite(bytes) || bytes <= 0) {
      return "0 MB";
    }
    return `${(bytes / (1024 * 1024)).toFixed(bytes >= 100 * 1024 * 1024 ? 0 : 1)} MB`;
  };

  const syncJudgePolling = (report: JudgeStatusReport | null) => {
    const hasActiveDownload = Boolean(
      report?.models.some(
        (entry) => entry.state === "downloading" || entry.state === "downloading_runtime",
      ),
    );
    if (hasActiveDownload && judgePollTimer === null) {
      judgePollTimer = setInterval(() => {
        void fetchSafetyJudgeStatus()
          .then((fresh) => {
            setJudgeStatus(fresh);
            syncJudgePolling(fresh);
          })
          .catch(() => {
            stopJudgePolling();
          });
      }, 800);
    } else if (!hasActiveDownload) {
      stopJudgePolling();
    }
  };

  const refreshJudgeStatus = async () => {
    try {
      const status = await fetchSafetyJudgeStatus();
      setJudgeStatus(status);
      syncJudgePolling(status);
    } catch {
      // Keep UI responsive when judge status endpoint is unavailable.
    }
  };

  const handleDownloadJudge = async (modelId: string) => {
    try {
      const status = await downloadSafetyJudgeModel(modelId);
      setJudgeStatus(status);
      syncJudgePolling(status);
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : "Failed to start download");
    }
  };

  const handleCancelJudgeDownload = async (modelId: string) => {
    try {
      const response = await cancelSafetyJudgeDownload(modelId);
      setJudgeStatus(response.status);
      syncJudgePolling(response.status);
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : "Failed to cancel download");
    }
  };

  const handleDeleteJudgeModel = async (modelId: string) => {
    try {
      const response = await deleteSafetyJudgeModel(modelId);
      setJudgeStatus(response.status);
      syncJudgePolling(response.status);
      if (battenStore.state.settings.autoJudgeModelId === modelId) {
        battenStore.setState("settings", response.settings);
      }
      setJudgeTestResult(null);
      battenStore.showToast("Removed local safety judge model");
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : "Failed to delete model");
    }
  };

  const handleTestJudge = async () => {
    setJudgeTesting(true);
    setJudgeTestResult(null);
    try {
      const command = judgeTestCommand().trim() || "bun run scripts/check.ts";
      const result = await testSafetyJudge(command);
      setJudgeTestResult(result);
    } catch (error) {
      setJudgeTestResult({
        ok: false,
        error: error instanceof Error ? error.message : "Safety judge test failed",
      });
    } finally {
      setJudgeTesting(false);
    }
  };

  const handleClearJudgeCache = async () => {
    setJudgeClearingCache(true);
    try {
      const response = await clearSafetyJudgeCache();
      setJudgeStatus(response.status);
      battenStore.showToast(
        response.cleared > 0
          ? `Cleared ${response.cleared} cached allow verdict${response.cleared === 1 ? "" : "s"}`
          : "Judge verdict cache is already empty",
      );
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : "Failed to clear cache");
    } finally {
      setJudgeClearingCache(false);
    }
  };

  const updateJudgeSettingsAndRefresh = async (patch: Record<string, unknown>) => {
    await battenStore.updateSettings(patch);
    setJudgeTestResult(null);
    await refreshJudgeStatus();
  };

  const handleCustomAudioUpload = (event: Event) => {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) {
      return;
    }
    const check = validateCustomAudioFile({ type: file.type, size: file.size });
    if (!check.ok) {
      battenStore.showToast(check.error ?? "Invalid audio file");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      if (result.startsWith("data:audio/")) {
        void battenStore.updateSettings({
          agentSoundPreset: "custom",
          agentSoundCustomDataUrl: result,
        });
        battenStore.showToast(`Loaded custom sound: ${file.name}`);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSaveToolOverride = async (toolName: string) => {
    const trimmed = toolOverrideDraft().trim();
    const nextOverrides = { ...battenStore.state.settings.toolPathOverrides };
    if (trimmed.length > 0) {
      nextOverrides[toolName] = trimmed;
    } else {
      delete nextOverrides[toolName];
    }
    await battenStore.updateSettings({ toolPathOverrides: nextOverrides });
    setEditingToolName(null);
    setToolOverrideDraft("");
    await refreshEnvironments();
    battenStore.showToast(trimmed ? `Updated ${toolName} path` : `Reset ${toolName} to auto-detect`);
  };

  const handleSaveGuardPath = async () => {
    const trimmed = guardPathDraft().trim();
    await battenStore.updateSettings({ guardBinaryPath: trimmed.length > 0 ? trimmed : null });
    setEditingGuardPath(false);
    setGuardPathDraft("");
    await refreshEnvironments();
    battenStore.showToast(trimmed ? "Updated guard binary path" : "Reset guard path to default");
  };

  const envKeyValidationError = createMemo(() => {
    const key = newEnvKey().trim();
    if (!key) {
      return null;
    }
    return SAFE_ENV_KEY_REGEX.test(key)
      ? null
      : "Use a valid env key (start with a letter or _, then letters, numbers, or _).";
  });

  const canAddEnvVar = createMemo(() => SAFE_ENV_KEY_REGEX.test(newEnvKey().trim()));

  const handleAddEnvVar = async () => {
    const key = newEnvKey().trim();
    if (!SAFE_ENV_KEY_REGEX.test(key)) {
      battenStore.showToast("Use a valid env key (letters, numbers, underscore)");
      return;
    }
    const nextVars = {
      ...battenStore.state.settings.customEnvVars,
      [key]: newEnvValue(),
    };
    await battenStore.updateSettings({ customEnvVars: nextVars });
    setNewEnvKey("");
    setNewEnvValue("");
    await refreshEnvironments();
    battenStore.showToast(`Saved ${key}`);
  };

  const handleRemoveEnvVar = async (key: string) => {
    const nextVars = { ...battenStore.state.settings.customEnvVars };
    delete nextVars[key];
    await battenStore.updateSettings({ customEnvVars: nextVars });
    await refreshEnvironments();
    battenStore.showToast(`Removed ${key}`);
  };

  const copyDiagnosticsReport = async () => {
    const lines = [
      `batten version: ${battenStore.state.health?.version ?? "unknown"}`,
      `connection: ${battenStore.state.connectionState}`,
      `host: ${typeof window !== "undefined" ? window.location.origin : "127.0.0.1"}`,
      `guard: ${battenStore.state.health?.guardAvailable ? "Active" : "Unavailable"}`,
      `guard latency: ${formatGuardLatency(battenStore.state.metrics)}`,
      `sessions (active / hibernated): ${battenStore.state.metrics?.activeInstances ?? 0} / ${battenStore.state.metrics?.hibernatedSessions ?? 0}`,
      `shell: ${battenStore.state.settings.defaultShell}`,
    ];
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      battenStore.showToast("Copied diagnostics");
    } catch {
      battenStore.showToast("Could not copy diagnostics");
    }
  };

  const judgeApiModelOptions = createMemo(() => {
    const options: Array<{ value: string; label: string }> = [
      { value: "", label: "Auto-pick fastest ready model" },
    ];
    const seen = new Set<string>([""]);
    const statuses = battenStore.state.providers?.statuses ?? [];
    for (const status of statuses) {
      if (!status.ready || status.profile.driver !== "native-llm") {
        continue;
      }
      const profile = status.profile;
      const providerLabel = formatProviderDisplayName(profile);
      const candidates = Array.from(
        new Set([
          ...(profile.defaultModel ? [profile.defaultModel] : []),
          ...profile.models,
        ]),
      ).filter((model) => model.trim().length > 0);
      for (const model of candidates) {
        const value = `${profile.id}:${model}`;
        if (seen.has(value)) {
          continue;
        }
        seen.add(value);
        const fastTag = isFastJudgeModelName(model) ? " [fast]" : "";
        options.push({
          value,
          label: `${formatModelDisplayName(model)} (${providerLabel})${fastTag}`,
        });
      }
    }
    const savedValue = (battenStore.state.settings.autoJudgeApiModel ?? "").trim();
    if (savedValue && !seen.has(savedValue)) {
      options.push({ value: savedValue, label: `Saved: ${savedValue}` });
    }
    return options;
  });

  const resolvedJudgeSummary = createMemo(() => {
    const status = judgeStatus();
    if (!battenStore.state.settings.autoJudgeEnabled) {
      return "Fast deterministic rules handle safe reads, edits, builds, tests, lint, and reversible git commands at zero cost.";
    }
    if (!status) {
      return "Checking available judge models...";
    }
    if (status.resolvedBackend === "api" && status.resolvedModelLabel) {
      const fallbackNote =
        battenStore.state.settings.autoJudgeBackend === "auto" && status.localFallbackReady
          ? " Local offline fallback ready."
          : "";
      return status.resolvedSource === "auto"
        ? `Using ${status.resolvedModelLabel} (auto-selected fastest ready model).${fallbackNote}`
        : `Using ${status.resolvedModelLabel}.${fallbackNote}`;
    }
    if (status.resolvedBackend === "local" && status.resolvedModelLabel) {
      return `Using ${status.resolvedModelLabel} on your machine.`;
    }
    if (battenStore.state.settings.autoJudgeBackend === "local") {
      return "Download and activate a local GGUF model below, or switch backend to Auto.";
    }
    if (battenStore.state.settings.autoJudgeBackend === "api" && battenStore.state.settings.autoJudgeApiModel) {
      return "The selected API model is unavailable right now. Falling back to manual prompts.";
    }
    return "No ready API or local model found. Fast rules still run, and unfamiliar commands ask you.";
  });

  const backgroundModelOptions = createMemo(() => {
    const options: Array<{ value: string; label: string }> = [
      { value: "", label: "Follow thread model (default)" },
    ];
    const seen = new Set<string>([""]);
    const statuses = battenStore.state.providers?.statuses ?? [];
    for (const status of statuses) {
      if (!status.ready || status.profile.driver !== "native-llm") {
        continue;
      }
      const profile = status.profile;
      const providerLabel = formatProviderDisplayName(profile);
      const candidates = Array.from(
        new Set([
          ...(profile.defaultModel ? [profile.defaultModel] : []),
          ...profile.models,
        ]),
      ).filter((model) => model.trim().length > 0);
      for (const model of candidates) {
        const value = `${profile.id}::${model}`;
        if (seen.has(value)) {
          continue;
        }
        seen.add(value);
        options.push({
          value,
          label: `${formatModelDisplayName(model)} (${providerLabel})`,
        });
      }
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
    const statuses = battenStore.state.providers?.statuses ?? [];
    for (const status of statuses) {
      if (!status.ready || status.profile.driver !== "native-llm") {
        continue;
      }
      const profile = status.profile;
      const providerLabel = formatProviderDisplayName(profile);
      const candidates = Array.from(
        new Set([
          ...(profile.defaultModel ? [profile.defaultModel] : []),
          ...profile.models,
        ]),
      ).filter((model) => model.trim().length > 0);
      for (const model of candidates) {
        const value = `${profile.id}:${model}`;
        if (seen.has(value)) {
          continue;
        }
        seen.add(value);
        options.push({
          value,
          label: `${formatModelDisplayName(model)} (${providerLabel})`,
        });
      }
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
    setCompactionModelSaved(true);
    if (compactionSavedTimer !== null) {
      clearTimeout(compactionSavedTimer);
    }
    compactionSavedTimer = setTimeout(() => {
      setCompactionModelSaved(false);
    }, 2400);
    battenStore.showToast("Saved compaction model");
  };

  const handleAddAlwaysAllowRule = async () => {
    const key = newAllowRuleDraft().trim();
    if (!key) {
      return;
    }
    setAddingAllowRule(true);
    try {
      const updated = await battenStore.addAlwaysAllowRule(key);
      if (updated) {
        setPermissionRules((previous) =>
          previous ? { ...previous, alwaysAllowRules: updated } : previous,
        );
        setNewAllowRuleDraft("");
      }
    } finally {
      setAddingAllowRule(false);
    }
  };

  const handleSaveEditAlwaysAllowRule = async (oldKey: string) => {
    const nextKey = editingAllowRuleDraft().trim();
    if (!nextKey) {
      return;
    }
    setSavingAllowRuleEdit(true);
    try {
      const updated = await battenStore.updateAlwaysAllowRule(oldKey, nextKey);
      if (updated) {
        setPermissionRules((previous) =>
          previous ? { ...previous, alwaysAllowRules: updated } : previous,
        );
        setEditingAllowRuleKey(null);
        setEditingAllowRuleDraft("");
      }
    } finally {
      setSavingAllowRuleEdit(false);
    }
  };

  const handleCompactStorage = async () => {
    setCompactingStorage(true);
    setCompactFeedback(null);
    try {
      const result = await battenStore.compactStorage();
      if (result) {
        const formatSize = (bytes: number) =>
          bytes >= 1024 * 1024
            ? `${(bytes / (1024 * 1024)).toFixed(2)} MB`
            : `${Math.max(1, Math.round(bytes / 1024))} KB`;
        setCompactFeedback(
          `${formatSize(result.databaseBytesBefore)} -> ${formatSize(result.databaseBytesAfter)}`,
        );
      }
    } finally {
      setCompactingStorage(false);
    }
  };

  const handleExportAllData = async () => {
    setExportingData(true);
    try {
      await battenStore.exportAllData();
    } finally {
      setExportingData(false);
    }
  };

  const refreshPermissions = async () => {
    setPermissionsLoading(true);
    try {
      const [report] = await Promise.all([
        fetchPermissionRules(),
        refreshJudgeStatus(),
      ]);
      setPermissionRules(report);
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : "Failed to load permissions");
    } finally {
      setPermissionsLoading(false);
    }
  };

  const handleToggleGuardRule = async (ruleId: string) => {
    const current = battenStore.state.settings.disabledGuardRules;
    const next = current.includes(ruleId)
      ? current.filter((entry) => entry !== ruleId)
      : [...current, ruleId];
    await battenStore.updateSettings({ disabledGuardRules: next });
    await refreshPermissions();
  };

  const handleRevokeAlwaysAllow = async (key?: string) => {
    try {
      const response = await revokeAlwaysAllowRule(key);
      setPermissionRules((previous) =>
        previous ? { ...previous, alwaysAllowRules: response.alwaysAllowRules } : previous,
      );
      battenStore.showToast(key ? "Revoked saved rule" : "Cleared all saved rules");
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : "Failed to revoke rule");
    }
  };

  const refreshEnvironments = async () => {
    setEnvironmentsLoading(true);
    try {
      const report = await fetchEnvironments();
      setEnvironmentReport(report);
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : "Failed to load environments");
    } finally {
      setEnvironmentsLoading(false);
    }
  };

  const refreshWebSearchStatus = async () => {
    try {
      const report = await fetchWebSearchStatus();
      setWebSearchStatus(report);
      battenStore.setState("webSearchStatus", report);
      setSearxngDraft(report.searxngUrl ?? "");
    } catch {
      // Keep prior status on transient network failure.
    }
  };

  const handleSaveSearxngUrl = async () => {
    setSavingSearxng(true);
    try {
      const trimmed = searxngDraft().trim();
      await battenStore.updateSettings({ searxngUrl: trimmed.length > 0 ? trimmed : null });
      await refreshWebSearchStatus();
      battenStore.showToast(trimmed ? "Saved SearXNG URL" : "Cleared SearXNG URL");
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : "Failed to save SearXNG URL");
    } finally {
      setSavingSearxng(false);
    }
  };

  const handleSaveWebSearchKey = async (
    envKey: "TAVILY_API_KEY" | "EXA_API_KEY" | "PERPLEXITY_API_KEY" | "BRAVE_API_KEY",
  ) => {
    const value = (webSearchKeyDrafts()[envKey] ?? "").trim();
    if (!value) {
      return;
    }
    setSavingWebSearchKey(envKey);
    try {
      await saveProviderSecret(envKey, value);
      setWebSearchKeyDrafts((previous) => ({ ...previous, [envKey]: "" }));
      await refreshWebSearchStatus();
      battenStore.showToast(`Saved ${envKey}`);
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : `Failed to save ${envKey}`);
    } finally {
      setSavingWebSearchKey(null);
    }
  };

  createEffect(() => {
    const tab = battenStore.state.settingsTab;
    if (tab === "permissions") {
      void refreshPermissions();
    } else if (tab === "mcp") {
      stopJudgePolling();
      void refreshWebSearchStatus();
    } else if (tab === "general") {
      stopJudgePolling();
      void fetchNetworkStatus()
        .then(setNetworkStatus)
        .catch(() => setNetworkStatus(null));
    } else if (tab === "environments") {
      stopJudgePolling();
      void refreshEnvironments();
    } else {
      stopJudgePolling();
    }
  });

  createEffect(() => {
    const tab = battenStore.state.settingsTab;
    const scrollTarget = battenStore.state.settingsScrollTarget;
    if (!scrollTarget) {
      return;
    }
    battenStore.setState("settingsScrollTarget", null);
    if (tab === "mcp" && scrollTarget.startsWith("web-search:")) {
      const requestedBackend = scrollTarget.slice("web-search:".length);
      if (
        requestedBackend === "tavily" ||
        requestedBackend === "exa" ||
        requestedBackend === "perplexity" ||
        requestedBackend === "brave" ||
        requestedBackend === "searxng"
      ) {
        setPendingWebSearchKeyTarget(requestedBackend);
      }
      setTimeout(() => {
        document.getElementById("batten-web-search-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 100);
      return;
    }
    setTimeout(() => {
      document.getElementById(scrollTarget)?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 100);
  });

  const effectiveDefaultProfileId = createMemo(() =>
    battenStore.resolvedDefaultProfileId() ?? battenStore.state.settings.defaultProfileId,
  );

  const statuses = createMemo(() => battenStore.state.providers?.statuses ?? []);
  const activeProviderFilterCount = createMemo(() =>
    countActiveProviderFilters(providerFilter()),
  );
  const filteredStatuses = createMemo(() =>
    filterAndSortProviders(
      statuses(),
      providerFilter(),
      battenStore.state.settings.defaultProfileId,
    ),
  );
  const hasRemovableProvider = createMemo(() =>
    filteredStatuses().some((entry) => entry.source === "user"),
  );
  const updateProviderFilter = (patch: Partial<ProviderFilterState>) => {
    setProviderFilter((current) => ({ ...current, ...patch }));
  };
  const resetProviderFilter = () => {
    setProviderFilter(DEFAULT_PROVIDER_FILTER_STATE);
  };
  const activeThreads = createMemo(() =>
    battenStore.state.threads.filter((thread) => !thread.archived),
  );
  const archivedThreads = createMemo(() =>
    battenStore.state.threads.filter((thread) => thread.archived),
  );
  const currentDefaultFolder = () =>
    battenStore.state.settings.defaultWorkingDirectory ?? "";

  const hasCustomShortcuts = createMemo(
    () => Object.keys(battenStore.state.settings.keybindings).length > 0,
  );

  const selectedPermissionMeta = createMemo(
    () =>
      PERMISSION_CHOICES.find((choice) => choice.value === battenStore.state.settings.defaultMode) ??
      PERMISSION_CHOICES[2]!,
  );

  const providerNameById = createMemo(() => {
    const names = new Map<string, string>();
    for (const entry of statuses()) {
      names.set(entry.profile.id, formatProviderDisplayName(entry.profile));
    }
    for (const entry of battenStore.state.usageReport?.providers ?? []) {
      names.set(entry.profileId, entry.displayName);
    }
    return names;
  });

  const providerDriverById = createMemo(() => {
    const drivers = new Map<string, RuntimeProfile["driver"]>();
    for (const entry of statuses()) {
      drivers.set(entry.profile.id, entry.profile.driver);
    }
    for (const entry of battenStore.state.usageReport?.providers ?? []) {
      if (
        entry.driver === "acp" ||
        entry.driver === "codex-rpc" ||
        entry.driver === "stream-cli" ||
        entry.driver === "native-llm"
      ) {
        drivers.set(entry.profileId, entry.driver);
      }
    }
    return drivers;
  });

  const asProfileDriver = (rawDriver: string | undefined): RuntimeProfile["driver"] => {
    if (
      rawDriver === "acp" ||
      rawDriver === "codex-rpc" ||
      rawDriver === "stream-cli" ||
      rawDriver === "native-llm"
    ) {
      return rawDriver;
    }
    return "acp";
  };

  const filteredUsageRecent = createMemo(() => {
    const report = battenStore.state.usageReport;
    if (!report) {
      return [];
    }
    const filterId = usageProviderFilter();
    if (filterId === "all") {
      return report.recent;
    }
    return report.recent.filter((entry) => entry.profileId === filterId);
  });

  const shortcutGroups = createMemo(() => {
    const activeFilter = shortcutFilter();
    const categories: ShortcutCategory[] =
      activeFilter === "all" ? ["chat", "navigation", "tools"] : [activeFilter];
    return categories.map((category) => ({
      category,
      title: SHORTCUT_GROUP_TITLES[category],
      items: SHORTCUT_DEFINITIONS.filter((entry) => entry.category === category),
    }));
  });

  const sendTestNotification = () => {
    if (typeof window !== "undefined" && typeof window.battenDesktop?.showNotification === "function") {
      void battenStore.sendTestDesktopNotification().then((sent) => {
        battenStore.showToast(
          sent ? "Sent test notification" : "Desktop notifications are unavailable",
        );
      });
      return;
    }
    if (typeof Notification === "undefined") {
      battenStore.showToast("Browser notifications are unavailable");
      return;
    }
    if (Notification.permission === "granted") {
      const notification = new Notification("batten", { body: "Notifications are working." });
      notification.onclick = () => {
        window.focus();
        notification.close();
      };
      battenStore.showToast("Sent test notification");
      return;
    }
    if (Notification.permission === "denied") {
      battenStore.showToast("Notifications are blocked in browser settings");
      return;
    }
    void Notification.requestPermission().then((permission) => {
      if (permission === "granted") {
        const notification = new Notification("batten", { body: "Notifications are working." });
        notification.onclick = () => {
          window.focus();
          notification.close();
        };
        battenStore.showToast("Notifications enabled");
      } else {
        battenStore.showToast("Notification permission dismissed");
      }
    });
  };

  createEffect(() => {
    if (!providerDialogRef) {
      return;
    }
    if (providerModalOpen()) {
      if (!providerDialogRef.open) {
        providerDialogRef.showModal();
      }
      queueMicrotask(() => {
        providerNameInputRef?.focus();
      });
    } else if (providerDialogRef.open) {
      providerDialogRef.close();
    }
  });

  createEffect(() => {
    if (!providerDialogRef || !providerModalOpen()) {
      return;
    }
    const cleanup = attachDialogBackdropDismiss(providerDialogRef, closeProviderModal);
    onCleanup(cleanup);
  });

  createEffect(() => {
    if (!mcpDialogRef) {
      return;
    }
    if (mcpModalOpen()) {
      if (!mcpDialogRef.open) {
        mcpDialogRef.showModal();
      }
      queueMicrotask(() => {
        mcpNameInputRef?.focus();
      });
    } else if (mcpDialogRef.open) {
      mcpDialogRef.close();
    }
  });

  createEffect(() => {
    if (!mcpDialogRef || !mcpModalOpen()) {
      return;
    }
    const cleanup = attachDialogBackdropDismiss(mcpDialogRef, closeMcpModal);
    onCleanup(cleanup);
  });

  createEffect(() => {
    void battenStore.state.settingsTab;
    setRecordingActionId(null);
    setProviderFilterOpen(false);
    if (scrollContainerRef && !battenStore.state.settingsScrollTarget) {
      scrollContainerRef.scrollTop = 0;
    }
  });

  createEffect(() => {
    if (!providerFilterOpen()) {
      return;
    }
    queueMicrotask(() => {
      providerFilterSearchRef?.focus();
    });
    const cleanup = attachDismissHandlers(
      () => [providerFilterPopoverRef, providerFilterButtonRef],
      () => setProviderFilterOpen(false),
    );
    onCleanup(cleanup);
  });

  createEffect(() => {
    const activeId = recordingActionId();
    battenStore.setState("recordingShortcut", Boolean(activeId));
    if (!activeId) {
      return;
    }
    const handleKeyCapture = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const captured = captureKeyboardEvent(event);
      if (captured.kind === "ignore") {
        return;
      }
      if (captured.kind === "cancel") {
        setRecordingActionId(null);
        return;
      }
      if (captured.kind === "invalid") {
        battenStore.showToast(captured.reason);
        return;
      }
      const existingBindings = battenStore.state.settings.keybindings;
      const conflict = SHORTCUT_DEFINITIONS.find(
        (entry) =>
          entry.id !== activeId &&
          normalizeShortcutCombo(resolveShortcut(entry.id, existingBindings)) === captured.combo,
      );
      if (conflict) {
        setRecordingActionId(null);
        battenStore.showToast(`Already used by ${conflict.label}`);
        return;
      }
      const definition = SHORTCUT_DEFINITIONS.find((entry) => entry.id === activeId);
      const overrideValue =
        definition && captured.combo === definition.defaultCombo ? null : captured.combo;
      setRecordingActionId(null);
      void battenStore.updateKeybinding(activeId, overrideValue).then(() => {
        battenStore.showToast(
          definition ? `Updated ${definition.label} shortcut` : "Shortcut updated",
        );
      });
    };
    const handleBlur = () => setRecordingActionId(null);
    window.addEventListener("keydown", handleKeyCapture, true);
    window.addEventListener("blur", handleBlur);
    onCleanup(() => {
      battenStore.setState("recordingShortcut", false);
      window.removeEventListener("keydown", handleKeyCapture, true);
      window.removeEventListener("blur", handleBlur);
    });
  });

  const [memorySidepanelHost, setMemorySidepanelHost] = createSignal<HTMLDivElement | undefined>(undefined);
  const [memorySidepanelOpen, setMemorySidepanelOpen] = createSignal(false);

  createEffect(() => {
    if (battenStore.state.settingsTab !== "memory") {
      setMemorySidepanelOpen(false);
    }
  });

  return (
    <div class="flex-1 flex gap-2.5 min-w-0 min-h-0">
    <main
      ref={scrollContainerRef}
      class={`flex-1 bg-surface rounded-viewport border border-line overflow-y-auto shadow-viewport min-w-0 min-h-0 ${
        memorySidepanelOpen() && battenStore.state.settingsTab === "memory" ? "hidden md:block" : ""
      }`}
    >
      <div class="sticky top-0 z-20 md:hidden bg-surface/95 backdrop-blur-sm">
        <div class="max-w-[720px] mx-auto px-4 sm:px-10 h-11 flex items-center justify-between gap-3">
          <div class="min-w-0">
            <SelectControl
              ariaLabel="Settings section"
              align="start"
              class="[&_select:focus-visible]:outline [&_select:focus-visible]:outline-[1.5px] [&_select:focus-visible]:outline-fg/40"
              value={battenStore.state.settingsTab}
              onChange={(value) => battenStore.openSettings(value as SettingsTab)}
              options={MOBILE_SETTINGS_TABS.map((item) => ({
                value: item.tab,
                label: item.label,
              }))}
            />
          </div>
          <button
            type="button"
            aria-label="Close settings"
            title="Close settings (Escape)"
            onClick={() => battenStore.closeSettings()}
            class="h-7 rounded-pill px-2.5 -mr-1 text-[12.5px] font-medium text-muted hover:text-fg hover:bg-surface-2 flex items-center gap-1 transition-colors shrink-0"
          >
            <CloseIcon class="w-3.5 h-3.5 shrink-0" />
            <span>Close</span>
          </button>
        </div>
      </div>
      <div
        class={`mx-auto py-6 sm:py-8 flex flex-col gap-8 ${
          battenStore.state.settingsTab === "memory"
            ? `max-w-[960px] ${memorySidepanelOpen() ? "px-4 sm:px-6" : "px-4 sm:px-10"}`
            : "max-w-[720px] px-4 sm:px-10"
        }`}
      >
        <Show when={battenStore.state.settingsTab === "providers"}>
          <div class="flex flex-wrap items-center justify-between gap-4">
            <div class="flex flex-col gap-1">
              <h1 class="text-[22px] font-medium tracking-tight text-fg">Providers</h1>
              <p class="text-[13px] text-muted">
                Connect AI coding assistants and choose defaults for new threads.
              </p>
            </div>
            <button
              type="button"
              onClick={() => openAddProviderModal()}
              class="rounded-pill bg-action text-action-fg px-4 py-2 text-[13px] font-medium flex items-center gap-1.5 hover:opacity-90 transition-opacity shrink-0"
            >
              <PlusIcon class="w-3.5 h-3.5" />
              <span>Add provider</span>
            </button>
          </div>

          <section class="flex flex-col gap-2.5">
            <div class="flex items-center justify-between gap-3">
              <div class="flex items-baseline gap-2 min-w-0">
                <h2 class="text-[14px] font-semibold text-fg">Connected</h2>
                <Show when={statuses().length > 0}>
                  <span class="text-[12px] text-subtle tabular-nums">
                    {filteredStatuses().length === statuses().length
                      ? `${statuses().length}`
                      : `${filteredStatuses().length} of ${statuses().length}`}
                  </span>
                </Show>
              </div>
              <Show when={statuses().length > 0}>
                <div class="relative shrink-0">
                  <button
                    ref={providerFilterButtonRef}
                    type="button"
                    aria-label="Filter and sort providers"
                    aria-expanded={providerFilterOpen()}
                    aria-haspopup="true"
                    onClick={() => setProviderFilterOpen(!providerFilterOpen())}
                    class={`h-7 rounded-control px-2 flex items-center gap-1.5 text-[12px] font-medium transition-colors ${
                      activeProviderFilterCount() > 0
                        ? "bg-action text-action-fg"
                        : "text-muted hover:text-fg hover:bg-surface-2"
                    }`}
                  >
                    <SlidersIcon class="w-3.5 h-3.5 shrink-0" />
                    <span>Filter</span>
                    <Show when={activeProviderFilterCount() > 0}>
                      <span class="text-[11px] tabular-nums opacity-85">
                        {activeProviderFilterCount()}
                      </span>
                    </Show>
                  </button>

                  <Show when={providerFilterOpen()}>
                    <div
                      ref={providerFilterPopoverRef}
                      role="dialog"
                      aria-label="Sort and filter providers"
                      class="absolute right-0 top-full mt-1.5 z-30 w-[280px] max-w-[calc(100vw-48px)] rounded-card border border-line bg-surface shadow-popover p-3 flex flex-col gap-3"
                    >
                      <div class="flex items-center justify-between gap-2">
                        <span class="text-[12px] font-medium text-fg">Sort &amp; filter</span>
                        <Show when={activeProviderFilterCount() > 0}>
                          <button
                            type="button"
                            onClick={() => resetProviderFilter()}
                            class="text-[11.5px] font-medium text-muted hover:text-fg transition-colors"
                          >
                            Reset
                          </button>
                        </Show>
                      </div>

                      <div class="h-8 rounded-control border border-line bg-surface px-2.5 flex items-center gap-1.5 focus-within:border-fg">
                        <SearchIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                        <input
                          ref={providerFilterSearchRef}
                          type="text"
                          aria-label="Search connected providers"
                          value={providerFilter().query}
                          onInput={(event) =>
                            updateProviderFilter({ query: event.currentTarget.value })
                          }
                          onKeyDown={(event) => {
                            if (event.key === "Escape" && providerFilter().query.length > 0) {
                              event.stopPropagation();
                              updateProviderFilter({ query: "" });
                            }
                          }}
                          placeholder="Search providers..."
                          class="flex-1 min-w-0 bg-transparent text-[12px] text-fg placeholder:text-subtle focus:outline-none"
                        />
                        <Show when={providerFilter().query.length > 0}>
                          <button
                            type="button"
                            aria-label="Clear provider search"
                            onClick={() => {
                              updateProviderFilter({ query: "" });
                              providerFilterSearchRef?.focus();
                            }}
                            class="w-4 h-4 rounded-control text-muted hover:text-fg flex items-center justify-center shrink-0"
                          >
                            <CloseIcon class="w-3 h-3" />
                          </button>
                        </Show>
                      </div>

                      <div class="flex flex-col gap-1.5">
                        <span class="text-[11.5px] font-medium text-muted">Sort by</span>
                        <div class="flex flex-wrap gap-1.5">
                          {(
                            [
                              { value: "recommended", label: "Recommended" },
                              { value: "name", label: "Name" },
                              { value: "status", label: "Status" },
                              { value: "source", label: "Added first" },
                            ] as Array<{ value: ProviderSortMode; label: string }>
                          ).map((option) => (
                            <button
                              type="button"
                              aria-pressed={providerFilter().sort === option.value}
                              onClick={() => updateProviderFilter({ sort: option.value })}
                              class={`h-7 px-2.5 rounded-control text-[12px] font-medium transition-colors whitespace-nowrap ${
                                providerFilter().sort === option.value
                                  ? "bg-action text-action-fg"
                                  : "bg-surface-2/70 text-muted hover:text-fg hover:bg-surface-hover"
                              }`}
                            >
                              {option.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div class="flex flex-col gap-1.5">
                        <span class="text-[11.5px] font-medium text-muted">Status</span>
                        <div class="flex flex-wrap gap-1.5">
                          {(
                            [
                              { value: "all", label: "All" },
                              { value: "ready", label: "Ready" },
                              { value: "needs-setup", label: "Needs setup" },
                            ] as Array<{ value: ProviderStatusFilter; label: string }>
                          ).map((option) => (
                            <button
                              type="button"
                              aria-pressed={providerFilter().status === option.value}
                              onClick={() => updateProviderFilter({ status: option.value })}
                              class={`h-7 px-2.5 rounded-control text-[12px] font-medium transition-colors whitespace-nowrap ${
                                providerFilter().status === option.value
                                  ? "bg-action text-action-fg"
                                  : "bg-surface-2/70 text-muted hover:text-fg hover:bg-surface-hover"
                              }`}
                            >
                              {option.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div class="flex flex-col gap-1.5">
                        <span class="text-[11.5px] font-medium text-muted">Type</span>
                        <div class="flex flex-wrap gap-1.5">
                          {(
                            [
                              { value: "all", label: "All" },
                              { value: "cli", label: "CLI" },
                              { value: "api", label: "API & Local" },
                            ] as Array<{ value: ProviderTypeFilter; label: string }>
                          ).map((option) => (
                            <button
                              type="button"
                              aria-pressed={providerFilter().type === option.value}
                              onClick={() => updateProviderFilter({ type: option.value })}
                              class={`h-7 px-2.5 rounded-control text-[12px] font-medium transition-colors whitespace-nowrap ${
                                providerFilter().type === option.value
                                  ? "bg-action text-action-fg"
                                  : "bg-surface-2/70 text-muted hover:text-fg hover:bg-surface-hover"
                              }`}
                            >
                              {option.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div class="flex flex-col gap-1.5">
                        <span class="text-[11.5px] font-medium text-muted">Source</span>
                        <div class="flex flex-wrap gap-1.5">
                          {(
                            [
                              { value: "all", label: "All" },
                              { value: "detected", label: "Detected" },
                              { value: "user", label: "Added" },
                            ] as Array<{ value: ProviderSourceFilter; label: string }>
                          ).map((option) => (
                            <button
                              type="button"
                              aria-pressed={providerFilter().source === option.value}
                              onClick={() => updateProviderFilter({ source: option.value })}
                              class={`h-7 px-2.5 rounded-control text-[12px] font-medium transition-colors whitespace-nowrap ${
                                providerFilter().source === option.value
                                  ? "bg-action text-action-fg"
                                  : "bg-surface-2/70 text-muted hover:text-fg hover:bg-surface-hover"
                              }`}
                            >
                              {option.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  </Show>
                </div>
              </Show>
            </div>

            <Show
              when={statuses().length > 0}
              fallback={
                <div class="rounded-card border border-dashed border-line px-5 py-8 flex flex-col items-center gap-3 text-center">
                  <p class="text-[13px] text-muted">
                    No providers detected on this machine yet.
                  </p>
                  <button
                    type="button"
                    onClick={() => openAddProviderModal()}
                    class="rounded-pill bg-surface-2 hover:bg-surface-hover text-fg px-3.5 py-1.5 text-[12.5px] font-medium transition-colors"
                  >
                    Add provider
                  </button>
                </div>
              }
            >
              <div class="rounded-card border border-line bg-surface p-2 flex flex-col gap-0.5">
                <Show
                  when={filteredStatuses().length > 0}
                  fallback={
                    <div class="py-6 px-3 flex flex-col items-center gap-2 text-center">
                      <span class="text-[13px] text-muted">
                        No providers match your filters.
                      </span>
                      <button
                        type="button"
                        onClick={() => resetProviderFilter()}
                        class="rounded-pill bg-surface-2 hover:bg-surface-hover text-fg px-3 py-1 text-[12px] font-medium transition-colors"
                      >
                        Reset filters
                      </button>
                    </div>
                  }
                >
                  <For each={filteredStatuses()}>
                    {(entry) => {
                      const isDefault = () =>
                        effectiveDefaultProfileId() === entry.profile.id;
                      return (
                        <div class="py-2.5 px-3 rounded-control hover:bg-surface-2/60 flex flex-wrap items-center justify-between gap-3 transition-colors">
                          <div class="flex items-center gap-3 min-w-0 flex-1">
                            <div class="w-7 h-7 rounded-control bg-surface-2 flex items-center justify-center shrink-0">
                              <ProviderLogo
                                profile={entry.profile}
                                class="w-4 h-4 text-fg shrink-0"
                              />
                            </div>
                            <div class="flex flex-col gap-0.5 min-w-0">
                              <span class="text-[13.5px] font-medium text-fg truncate">
                                {formatProviderDisplayName(entry.profile)}
                              </span>
                              <span class="text-[12px] text-muted truncate">
                                Default: {formatModelDisplayName(entry.profile.defaultModel)}
                              </span>
                            </div>
                          </div>
                          <div class="flex items-center gap-2 shrink-0">
                            <Show
                              when={isDefault()}
                              fallback={
                                <Show when={entry.ready}>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      battenStore.setState("selectedProfileId", entry.profile.id);
                                      battenStore.setState("selectedModel", entry.profile.defaultModel);
                                      void battenStore.updateSettings({
                                        defaultProfileId: entry.profile.id,
                                        defaultModel: entry.profile.defaultModel || null,
                                      });
                                      battenStore.showToast(
                                        `Default set to ${formatProviderDisplayName(entry.profile)}`,
                                      );
                                    }}
                                    class="h-7 px-2.5 rounded-pill text-[12px] text-muted hover:text-fg hover:bg-surface-hover transition-colors"
                                  >
                                    Set default
                                  </button>
                                </Show>
                              }
                            >
                              <span class="h-7 px-2.5 flex items-center text-[12px] font-medium text-fg">Default</span>
                            </Show>
                            <Show
                              when={entry.ready}
                              fallback={
                                <span class="text-[12px] text-subtle px-1">
                                  {entry.missingEnvKey ? `Needs ${entry.missingEnvKey}` : "Not installed"}
                                </span>
                              }
                            >
                              <span class="flex items-center gap-1 text-[12px] font-medium text-ok px-1">
                                <CheckIcon class="w-3.5 h-3.5" />
                                <span>Ready</span>
                              </span>
                            </Show>
                            <button
                              type="button"
                              aria-label={`Edit ${entry.profile.label}`}
                              title="Edit provider"
                              onClick={() => editExistingProvider(entry.profile)}
                              class="w-7 h-7 rounded-control text-muted hover:text-fg hover:bg-surface-hover flex items-center justify-center transition-colors"
                            >
                              <EditIcon class="w-3.5 h-3.5" />
                            </button>
                            <Show when={hasRemovableProvider()}>
                              <Show
                                when={entry.source === "user"}
                                fallback={<span class="w-7 h-7 shrink-0" aria-hidden="true" />}
                              >
                                <button
                                  type="button"
                                  aria-label={`Remove ${entry.profile.label}`}
                                  title="Remove provider"
                                  onClick={() =>
                                    battenStore.confirmDeleteProvider(entry.profile.id, entry.profile.label)
                                  }
                                  class="w-7 h-7 rounded-control text-muted hover:text-bad hover:bg-bad/5 flex items-center justify-center transition-colors"
                                >
                                  <TrashIcon class="w-3.5 h-3.5" />
                                </button>
                              </Show>
                            </Show>
                          </div>
                        </div>
                      );
                    }}
                  </For>
                </Show>
              </div>
            </Show>
          </section>
        </Show>

        <Show when={battenStore.state.settingsTab === "usage"}>
          <div class="flex items-start justify-between gap-4">
            <div class="flex flex-col gap-1 min-w-0">
              <h1 class="text-[22px] font-medium tracking-tight text-fg">Usage</h1>
              <p class="text-[13px] text-muted">
                Plan quotas across connected providers and recent local activity.
              </p>
            </div>
            <button
              type="button"
              aria-label="Refresh usage"
              title="Refresh plan limits"
              onClick={() => void battenStore.refreshUsage(battenStore.state.usageWindow, true)}
              class="w-7 h-7 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors shrink-0"
            >
              <RetryIcon class={`w-3.5 h-3.5 ${battenStore.state.usageLoading ? "animate-spin" : ""}`} />
            </button>
          </div>

          <div class="flex items-center gap-1 p-0.5 rounded-pill bg-surface-2/70 w-fit -mt-2">
            {(
              [
                { value: "overview", label: "Overview" },
                { value: "analytics", label: "Analytics" },
              ] as const
            ).map((tabOption) => {
              const isSelected = () => usageSubTab() === tabOption.value;
              return (
                <button
                  type="button"
                  aria-pressed={isSelected()}
                  onClick={() => setUsageSubTab(tabOption.value)}
                  class={`h-7 px-3.5 rounded-pill text-[12.5px] font-medium transition-colors whitespace-nowrap ${
                    isSelected()
                      ? "bg-surface text-fg shadow-viewport"
                      : "text-muted hover:text-fg"
                  }`}
                >
                  {tabOption.label}
                </button>
              );
            })}
          </div>

          <Show
            when={battenStore.state.usageReport}
            fallback={
              <div class="rounded-card border border-line p-5 flex flex-col gap-4" aria-busy="true" aria-label="Checking plan quotas">
                <span class="text-[13px] batten-shimmer-text self-start">Checking plan quotas</span>
                <div class="flex flex-col gap-3 max-w-[460px]">
                  <For each={["82%", "64%"]}>
                    {(trackWidth) => (
                      <div class="flex flex-col gap-1.5">
                        <div class="flex items-center justify-between gap-4">
                          <div class="h-2.5 w-28 rounded-[4px] batten-skeleton-bar" />
                          <div class="h-2.5 w-14 rounded-[4px] batten-skeleton-bar" />
                        </div>
                        <div class="h-2 rounded-pill batten-skeleton-bar" style={{ width: trackWidth }} />
                      </div>
                    )}
                  </For>
                </div>
              </div>
            }
          >
            {(report) => {
              const allQuotas = createMemo<ProviderQuotaSnapshot[]>(() => report().quotas ?? []);
              const liveQuotas = createMemo(() =>
                allQuotas().filter((entry) => entry.status === "available"),
              );
              const otherConfiguredQuotas = createMemo(() =>
                allQuotas().filter(
                  (entry) =>
                    entry.status === "local" ||
                    entry.status === "unsupported" ||
                    entry.status === "error",
                ),
              );
              const unconfiguredQuotas = createMemo(() =>
                allQuotas().filter((entry) => entry.status === "not_configured"),
              );

              const turnsSeriesMeta = createMemo(() => {
                const mode = messagesBreakdown();
                const totals = new Map<string, number>();
                for (const bucket of report().series ?? []) {
                  const source = mode === "provider" ? bucket.byProvider : bucket.byModel;
                  if (!source) {
                    continue;
                  }
                  for (const [key, entry] of Object.entries(source)) {
                    totals.set(key, (totals.get(key) ?? 0) + entry.turns);
                  }
                }
                const sorted = Array.from(totals.entries())
                  .sort((left, right) => right[1] - left[1])
                  .slice(0, 4);
                return sorted.map(([key]) => ({
                  key,
                  label:
                    mode === "provider"
                      ? (providerNameById().get(key) ?? key)
                      : formatModelDisplayName(key),
                }));
              });

              const turnsLineBuckets = createMemo(() => {
                const mode = messagesBreakdown();
                const keys = turnsSeriesMeta().map((entry) => entry.key);
                return (report().series ?? []).map((bucket) => {
                  const source = mode === "provider" ? bucket.byProvider : bucket.byModel;
                  const values: Record<string, number> = {};
                  for (const key of keys) {
                    values[key] = source?.[key]?.turns ?? 0;
                  }
                  return {
                    bucketStartIso: bucket.bucketStartIso,
                    total: bucket.turns,
                    values,
                  };
                });
              });

              const toolSeriesMeta = createMemo(() =>
                (report().toolActivity?.topTools ?? []).map((entry) => ({
                  key: entry.name,
                  label: entry.name,
                })),
              );

              const toolLineBuckets = createMemo(() =>
                (report().toolActivity?.series ?? []).map((bucket) => ({
                  bucketStartIso: bucket.bucketStartIso,
                  total: bucket.total,
                  values: bucket.byTool,
                })),
              );

              const topThreads = createMemo(() => report().topThreads ?? []);

              return (
                <div class="flex flex-col gap-8">
                  <Show when={usageSubTab() === "overview"}>
                  <section class="flex flex-col gap-3">
                    <div class="flex flex-col gap-0.5">
                      <h2 class="text-[14px] font-semibold text-fg">Plan limits</h2>
                      <p class="text-[12.5px] text-muted">
                        Live allowance remaining for providers that report subscription quotas.
                      </p>
                    </div>

                    <For each={liveQuotas()}>
                      {(provider) => {
                        const bucketGroups = createMemo(() => groupQuotaBuckets(provider.buckets));
                        return (
                          <div class="rounded-card border border-line bg-surface p-5 flex flex-col gap-5">
                            <div class="flex items-center justify-between gap-3">
                              <div class="flex items-center gap-2.5 min-w-0">
                                <div class="w-7 h-7 rounded-control bg-surface-2 flex items-center justify-center shrink-0">
                                  <ProviderLogo
                                    profile={{
                                      id: provider.profileId,
                                      label: provider.displayName,
                                      driver: asProfileDriver(provider.driver),
                                    }}
                                    class="w-4 h-4 text-fg shrink-0"
                                  />
                                </div>
                                <div class="flex items-center gap-2 min-w-0">
                                  <span class="text-[14px] font-medium text-fg truncate">
                                    {provider.displayName}
                                  </span>
                                  <Show when={provider.planLabel}>
                                    <span class="text-[12px] text-muted shrink-0">
                                      {provider.planLabel}
                                    </span>
                                  </Show>
                                </div>
                              </div>
                            </div>

                            <div class="flex flex-col gap-5">
                              <For each={bucketGroups()}>
                                {(group) => (
                                  <div class="flex flex-col gap-3.5">
                                    <Show when={group.label}>
                                      <div class="text-[12.5px] font-medium text-muted">
                                        {group.label}
                                      </div>
                                    </Show>
                                    <For each={group.buckets}>
                                      {(bucket) => {
                                        const resetText = () =>
                                          formatResetCountdown(bucket.resetAt);
                                        const subtitleText = () => {
                                          const parts = [bucket.note, resetText()].filter(
                                            (value): value is string =>
                                              Boolean(value && value.length > 0),
                                          );
                                          return parts.join(". ");
                                        };
                                        return (
                                          <div class="flex flex-col gap-1.5">
                                            <div class="flex items-baseline justify-between gap-3">
                                              <div class="flex flex-col gap-0.5 min-w-0">
                                                <span class="text-[13px] font-medium text-fg">
                                                  {bucket.label}
                                                </span>
                                                <Show when={subtitleText()}>
                                                  <span class="text-[12px] text-muted">
                                                    {subtitleText()}
                                                  </span>
                                                </Show>
                                              </div>
                                              <Show
                                                when={!bucket.disabled}
                                                fallback={
                                                  <span class="text-[12px] text-subtle shrink-0">
                                                    Paused
                                                  </span>
                                                }
                                              >
                                                <span
                                                  class={`text-[12.5px] font-mono tabular-nums shrink-0 ${
                                                    bucket.remainingPercent === 0
                                                      ? "text-bad font-medium"
                                                      : "text-fg"
                                                  }`}
                                                >
                                                  {bucket.remainingPercent}% left
                                                </span>
                                              </Show>
                                            </div>
                                            <Show when={!bucket.disabled}>
                                              <div class="h-1.5 w-full rounded-pill bg-surface-2 overflow-hidden">
                                                <div
                                                  class={`h-full rounded-pill transition-[width] duration-300 ${
                                                    bucket.remainingPercent === 0
                                                      ? "bg-bad"
                                                      : "bg-action"
                                                  }`}
                                                  style={{
                                                    width: `${Math.max(0, Math.min(100, bucket.remainingPercent))}%`,
                                                  }}
                                                />
                                              </div>
                                            </Show>
                                          </div>
                                        );
                                      }}
                                    </For>
                                  </div>
                                )}
                              </For>
                            </div>
                          </div>
                        );
                      }}
                    </For>

                    <Show when={otherConfiguredQuotas().length > 0 || unconfiguredQuotas().length > 0}>
                      <div class="rounded-card border border-line bg-surface p-2 flex flex-col gap-0.5">
                        <For each={otherConfiguredQuotas()}>
                          {(provider) => (
                            <div
                              data-quota-status={provider.status}
                              class="py-2.5 px-3 rounded-control flex items-center justify-between gap-3"
                            >
                              <div class="flex items-center gap-3 min-w-0">
                                <div class="w-7 h-7 rounded-control bg-surface-2 flex items-center justify-center shrink-0">
                                  <ProviderLogo
                                    profile={{
                                      id: provider.profileId,
                                      label: provider.displayName,
                                      driver: asProfileDriver(provider.driver),
                                    }}
                                    class="w-4 h-4 text-fg shrink-0"
                                  />
                                </div>
                                <div class="flex flex-col gap-0.5 min-w-0">
                                  <span class="text-[13.5px] font-medium text-fg truncate">
                                    {provider.displayName}
                                  </span>
                                  <span class="text-[12px] text-muted truncate">
                                    {provider.reason ?? "No plan limit"}
                                  </span>
                                </div>
                              </div>
                            </div>
                          )}
                        </For>

                        <For each={unconfiguredQuotas()}>
                          {(provider) => (
                            <div
                              data-quota-status="not_configured"
                              class="py-2.5 px-3 rounded-control flex items-center justify-between gap-3 opacity-75 hover:opacity-100 hover:bg-surface-2/60 transition-[opacity,background-color]"
                            >
                              <div class="flex items-center gap-3 min-w-0">
                                <div class="w-7 h-7 rounded-control bg-surface-2 flex items-center justify-center shrink-0">
                                  <ProviderLogo
                                    profile={{
                                      id: provider.profileId,
                                      label: provider.displayName,
                                      driver: asProfileDriver(provider.driver),
                                    }}
                                    class="w-4 h-4 text-muted shrink-0"
                                  />
                                </div>
                                <div class="flex flex-col gap-0.5 min-w-0">
                                  <span class="text-[13.5px] font-medium text-muted truncate">
                                    {provider.displayName}
                                  </span>
                                  <span class="text-[12px] text-subtle truncate">
                                    Not configured
                                    {provider.reason && provider.reason !== "Not configured"
                                      ? `, ${provider.reason}`
                                      : ""}
                                  </span>
                                </div>
                              </div>
                              <button
                                type="button"
                                aria-label={`Configure ${provider.displayName}`}
                                onClick={() => configureProviderFromUsage(provider.profileId)}
                                class="rounded-pill bg-surface-2 hover:bg-surface-hover text-fg px-3 py-1 text-[12px] font-medium whitespace-nowrap transition-colors shrink-0"
                              >
                                Configure
                              </button>
                            </div>
                          )}
                        </For>
                      </div>
                    </Show>
                  </section>

                  <SettingsSection
                    title="Recent activity"
                    subtitle={
                      report().totals.turns > 0
                        ? `${formatCompactTokens(report().totals.totalTokens)} tokens across ${report().totals.turns} ${report().totals.turns === 1 ? "turn" : "turns"} in ${report().totals.threadsCount} ${report().totals.threadsCount === 1 ? "thread" : "threads"}.`
                        : "Completed local turns appear here."
                    }
                    action={
                      <div class="flex flex-wrap sm:flex-nowrap items-center justify-end gap-2 shrink-0">
                        <div class="flex items-center gap-0.5 shrink-0 flex-nowrap">
                          <For each={USAGE_WINDOW_CHOICES}>
                            {(choice) => {
                              const isActive = () => battenStore.state.usageWindow === choice.value;
                              return (
                                <button
                                  type="button"
                                  onClick={() => void battenStore.refreshUsage(choice.value)}
                                  class={`h-7 px-2.5 rounded-pill text-[12px] font-medium whitespace-nowrap transition-colors ${
                                    isActive()
                                      ? "bg-action text-action-fg"
                                      : "text-muted hover:text-fg hover:bg-surface-2"
                                  }`}
                                >
                                  {choice.label}
                                </button>
                              );
                            }}
                          </For>
                        </div>
                        <Show when={report().recent.length > 0}>
                          <SelectControl
                            ariaLabel="Filter recent usage by provider"
                            value={usageProviderFilter()}
                            onChange={(value) => setUsageProviderFilter(value)}
                            options={[
                              { value: "all", label: "All providers" },
                              ...report()
                                .providers.filter((entry) => entry.turns > 0)
                                .map((entry) => ({
                                  value: entry.profileId,
                                  label: entry.displayName,
                                })),
                            ]}
                          />
                        </Show>
                      </div>
                    }
                  >
                    <Show when={(report().series ?? []).length > 0}>
                      <ActivityPlot
                        series={report().series!}
                        window={battenStore.state.usageWindow}
                      />
                    </Show>
                    <Show
                      when={filteredUsageRecent().length > 0}
                      fallback={
                        <div class="rounded-card border border-dashed border-line p-4 text-[13px] text-subtle">
                          No turns recorded in this window yet.
                        </div>
                      }
                    >
                      <For each={filteredUsageRecent()}>
                        {(entry) => (
                          <button
                            type="button"
                            onClick={() => void battenStore.openThread(entry.threadId)}
                            class="py-2.5 px-3 -mx-3 rounded-card hover:bg-surface-2/60 flex items-center justify-between gap-4 text-left transition-colors"
                          >
                            <div class="flex items-center gap-2.5 min-w-0 flex-1">
                              <ProviderLogo
                                profile={{
                                  id: entry.profileId,
                                  label: providerNameById().get(entry.profileId) ?? entry.profileId,
                                  driver: asProfileDriver(providerDriverById().get(entry.profileId)),
                                }}
                                class="w-4 h-4 text-fg shrink-0"
                              />
                              <div class="flex flex-col gap-0.5 min-w-0">
                                <span class="text-[13px] font-medium text-fg truncate">
                                  {entry.threadTitle}
                                </span>
                                <span class="text-[12px] text-muted truncate">
                                  {providerNameById().get(entry.profileId) ?? entry.profileId}, {formatModelDisplayName(entry.model)}, {formatRelativeTime(entry.createdAt)}
                                </span>
                              </div>
                            </div>
                            <div class="flex flex-col items-end gap-0.5 shrink-0 font-mono">
                              <span class="text-[12.5px] font-medium text-fg">
                                {formatCompactTokens(entry.totalTokens)}
                              </span>
                              <span class="text-[11px] text-subtle">
                                {formatCompactTokens(entry.inputTokens)} in / {formatCompactTokens(entry.outputTokens)} out
                              </span>
                            </div>
                          </button>
                        )}
                      </For>
                    </Show>
                  </SettingsSection>
                  </Show>

                  <Show when={usageSubTab() === "analytics"}>
                    <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      <div class="rounded-card border border-line bg-surface px-3.5 py-2.5 flex flex-col gap-0.5 min-w-0">
                        <span class="text-[11.5px] text-muted">Est. spend</span>
                        <span class="text-[16px] font-semibold font-mono tabular-nums text-fg">
                          {formatUsdEstimate(report().totals.estimatedCostUsd)}
                        </span>
                        <span class="text-[11px] text-subtle truncate tabular-nums">
                          {(report().totals.unpricedTurns ?? 0) > 0
                            ? `${report().totals.pricedTurns ?? 0}/${report().totals.turns} priced`
                            : `${report().totals.turns} turns`}
                        </span>
                      </div>
                      <div class="rounded-card border border-line bg-surface px-3.5 py-2.5 flex flex-col gap-0.5 min-w-0">
                        <span class="text-[11.5px] text-muted">Cache savings</span>
                        <span class="text-[16px] font-semibold font-mono tabular-nums text-ok">
                          {formatUsdEstimate(report().totals.cacheSavingsUsd)}
                        </span>
                        <span class="text-[11px] text-subtle truncate tabular-nums">
                          {formatCompactTokens(report().totals.cachedTokens)} cached
                        </span>
                      </div>
                      <div class="rounded-card border border-line bg-surface px-3.5 py-2.5 flex flex-col gap-0.5 min-w-0">
                        <span class="text-[11.5px] text-muted">Auto-handled</span>
                        <span class="text-[16px] font-semibold font-mono tabular-nums text-fg">
                          {(report().approvalTelemetry?.totalDecisions ?? 0) > 0
                            ? `${report().approvalTelemetry!.autoHandledPercent}%`
                            : "n/a"}
                        </span>
                        <span class="text-[11px] text-subtle truncate tabular-nums">
                          {report().approvalTelemetry?.totalDecisions ?? 0} checks
                        </span>
                      </div>
                      <div class="rounded-card border border-line bg-surface px-3.5 py-2.5 flex flex-col gap-0.5 min-w-0">
                        <span class="text-[11.5px] text-muted">Judge spend</span>
                        <span class="text-[16px] font-semibold font-mono tabular-nums text-fg">
                          {formatUsdEstimate(report().approvalTelemetry?.judge.estimatedCostUsd)}
                        </span>
                        <span class="text-[11px] text-subtle truncate tabular-nums">
                          {report().approvalTelemetry?.judge.calls ?? 0} calls
                          {(report().approvalTelemetry?.judge.cacheHits ?? 0) > 0
                            ? `, ${report().approvalTelemetry!.judge.cacheHits} cached`
                            : ""}
                        </span>
                      </div>
                    </div>

                    <SettingsSection
                      title="Usage history"
                      subtitle="Compare token and turn share across providers or models."
                      action={
                        <div class="flex flex-wrap sm:flex-nowrap items-center justify-end gap-2 shrink-0">
                          <div class="flex items-center gap-0.5 shrink-0 flex-nowrap">
                            <For each={USAGE_WINDOW_CHOICES}>
                              {(choice) => {
                                const isActive = () => battenStore.state.usageWindow === choice.value;
                                return (
                                  <button
                                    type="button"
                                    onClick={() => void battenStore.refreshUsage(choice.value)}
                                    class={`h-7 px-2.5 rounded-pill text-[12px] font-medium whitespace-nowrap transition-colors ${
                                      isActive()
                                        ? "bg-action text-action-fg"
                                        : "text-muted hover:text-fg hover:bg-surface-2"
                                    }`}
                                  >
                                    {choice.label}
                                  </button>
                                );
                              }}
                            </For>
                          </div>
                          <SelectControl
                            ariaLabel="Usage history breakdown"
                            value={analyticsBreakdown()}
                            onChange={(value) =>
                              setAnalyticsBreakdown(value === "model" ? "model" : "provider")
                            }
                            options={[
                              { value: "provider", label: "By provider" },
                              { value: "model", label: "By model" },
                            ]}
                          />
                        </div>
                      }
                    >
                      <StackedBreakdownPlot
                        series={report().series ?? []}
                        window={battenStore.state.usageWindow}
                        dimension={analyticsBreakdown()}
                        providerLabels={providerNameById()}
                        formatModelLabel={formatModelDisplayName}
                      />
                    </SettingsSection>

                    <SettingsSection
                      title="Tool activity"
                      subtitle="Which tools were called most often over this window."
                    >
                      <MultiSeriesLinePlot
                        heroLabel="Tools called"
                        heroTotal={report().toolActivity?.totalCalls ?? 0}
                        unitSingular="call"
                        unitPlural="calls"
                        window={battenStore.state.usageWindow}
                        buckets={toolLineBuckets()}
                        seriesMeta={toolSeriesMeta()}
                        emptyMessage="No tool calls recorded in this window yet."
                      />
                    </SettingsSection>

                    <SettingsSection
                      title="Messages & turns"
                      subtitle="Track completed assistant turns over time."
                      action={
                        <div class="flex items-center gap-0.5 p-0.5 rounded-pill bg-surface-2/75 shrink-0">
                          {(
                            [
                              { value: "model", label: "By model" },
                              { value: "provider", label: "By provider" },
                            ] as const
                          ).map((option) => {
                            const isSelected = () => messagesBreakdown() === option.value;
                            return (
                              <button
                                type="button"
                                aria-pressed={isSelected()}
                                onClick={() => setMessagesBreakdown(option.value)}
                                class={`h-7 px-3 rounded-pill text-[12px] font-medium whitespace-nowrap transition-colors ${
                                  isSelected()
                                    ? "bg-surface text-fg shadow-viewport"
                                    : "text-muted hover:text-fg"
                                }`}
                              >
                                {option.label}
                              </button>
                            );
                          })}
                        </div>
                      }
                    >
                      <MultiSeriesLinePlot
                        heroLabel="Turns completed"
                        heroTotal={report().totals.turns}
                        unitSingular="turn"
                        unitPlural="turns"
                        window={battenStore.state.usageWindow}
                        buckets={turnsLineBuckets()}
                        seriesMeta={turnsSeriesMeta()}
                        emptyMessage="No turns recorded in this window yet."
                      />
                    </SettingsSection>

                    <SettingsSection
                      title="Top threads"
                      subtitle="Compare each conversation's share of total usage."
                    >
                      <Show
                        when={topThreads().length > 0}
                        fallback={
                          <div class="rounded-card border border-dashed border-line p-4 text-[13px] text-subtle">
                            No thread activity recorded in this window yet.
                          </div>
                        }
                      >
                        <div class="rounded-card border border-line bg-surface overflow-hidden">
                          <div class="grid grid-cols-[minmax(0,1fr)_72px_72px_76px_52px] gap-3 px-4 py-2 bg-surface-2/55 text-[11.5px] font-medium text-muted">
                            <span>Thread</span>
                            <span class="text-right">% of total</span>
                            <span class="text-right">Tokens</span>
                            <span class="text-right">Est. cost</span>
                            <span class="text-right">Turns</span>
                          </div>
                          <For each={topThreads()}>
                            {(thread) => (
                              <button
                                type="button"
                                onClick={() => void battenStore.openThread(thread.threadId)}
                                class="w-full grid grid-cols-[minmax(0,1fr)_72px_72px_76px_52px] gap-3 px-4 py-2.5 text-left text-[12.5px] hover:bg-surface-2/60 transition-colors items-center"
                              >
                                <span class="font-medium text-fg truncate">{thread.title}</span>
                                <span class="text-right font-mono tabular-nums text-muted">
                                  {thread.sharePercent.toFixed(1).replace(/\.0$/, "")}%
                                </span>
                                <span class="text-right font-mono tabular-nums text-fg">
                                  {formatCompactTokens(thread.totalTokens)}
                                </span>
                                <span class="text-right font-mono tabular-nums text-muted">
                                  {formatUsdEstimate(thread.estimatedCostUsd)}
                                </span>
                                <span class="text-right font-mono tabular-nums text-muted">
                                  {thread.turns}
                                </span>
                              </button>
                            )}
                          </For>
                        </div>
                      </Show>
                    </SettingsSection>
                  </Show>
                </div>
              );
            }}
          </Show>
        </Show>

        <Show when={battenStore.state.settingsTab === "mcp"}>
          <div class="flex items-start justify-between gap-4">
            <div class="flex flex-col gap-1 min-w-0 flex-1">
              <h1 class="text-[22px] font-medium tracking-tight text-fg">MCP &amp; Tools</h1>
              <p class="text-[13px] text-muted">
                Manage canonical servers and keep configs aligned across AI clients.
              </p>
            </div>
            <div class="flex items-center gap-2 shrink-0 flex-nowrap pt-0.5">
              <button
                type="button"
                disabled={reloadingMcp()}
                onClick={() => void handleReloadMcp()}
                class="h-8 rounded-pill bg-surface-2 hover:bg-surface-hover disabled:opacity-50 text-fg px-3 text-[12.5px] font-medium flex items-center gap-1.5 whitespace-nowrap transition-colors"
              >
                <RetryIcon class={`w-3.5 h-3.5 shrink-0 ${reloadingMcp() ? "animate-spin" : ""}`} />
                <span>Reload</span>
              </button>
              <button
                type="button"
                onClick={() => openAddMcpModal()}
                class="h-8 rounded-pill bg-action text-action-fg px-3.5 text-[12.5px] font-medium flex items-center gap-1.5 whitespace-nowrap hover:opacity-90 transition-opacity"
              >
                <PlusIcon class="w-3.5 h-3.5 shrink-0" />
                <span>Add server</span>
              </button>
            </div>
          </div>
          <Show
            when={battenStore.state.mcpDrift}
            fallback={
              <div class="rounded-card border border-dashed border-line p-4 text-[13px] text-muted">
                No MCP config found yet.
              </div>
            }
          >
            {(report) => (
              <div class="flex flex-col gap-5">
                <SettingsRow
                  title="Canonical config"
                  description="Auto hot-reloads on edit. Codex TOML is read-only."
                >
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard
                        ?.writeText(report().canonicalPath)
                        .then(() => battenStore.showToast("Copied config path"));
                    }}
                    class="h-8 rounded-pill bg-surface border border-line hover:bg-surface-2 px-3 flex items-center gap-1.5 text-[12px] font-mono text-fg transition-colors"
                    title={report().canonicalPath}
                  >
                    <span>{formatCompactPath(report().canonicalPath)}</span>
                    <CopyIcon class="w-3.5 h-3.5 shrink-0 text-muted" />
                  </button>
                </SettingsRow>

                <SettingsSection
                  title="Unified servers"
                  subtitle="Deduplicated across batten and installed AI clients."
                  action={
                    <button
                      type="button"
                      disabled={importingMcp()}
                      onClick={() => void handleImportMcp()}
                      class="h-7 rounded-pill bg-surface-2 hover:bg-surface-hover disabled:opacity-50 text-fg px-3 text-[12px] font-medium whitespace-nowrap transition-colors"
                    >
                      {importingMcp() ? "Importing..." : "Import external"}
                    </button>
                  }
                >
                  <Show
                    when={(report().unifiedServers ?? []).length > 0}
                    fallback={
                      <div class="rounded-card border border-dashed border-line p-4 text-[13px] text-muted">
                        No MCP servers detected yet.
                      </div>
                    }
                  >
                    <div class="rounded-card border border-line bg-surface p-2 flex flex-col gap-0.5">
                      <For each={report().unifiedServers ?? []}>
                        {(entry) => {
                          const compactCommand = () =>
                            formatCompactMcpCommand(entry.commandPreview, {
                              command: entry.command,
                              args: entry.args,
                              url: entry.url,
                            });
                          const probeInfo = () => mcpProbeByServer()[entry.serverName] ?? null;
                          const isProbing = () => probingMcpServer() === entry.serverName;
                          const isDisabled = () => entry.enabled === false;
                          return (
                            <div
                              class={`group px-3 py-2.5 rounded-control hover:bg-surface-2/50 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 text-[13px] transition-colors ${
                                isDisabled() ? "opacity-65" : ""
                              }`}
                            >
                              <div class="flex items-center gap-2.5 min-w-0 flex-1">
                                <div class="w-7 h-7 rounded-control bg-surface-2 flex items-center justify-center shrink-0">
                                  {renderMcpServerIcon(entry.serverName)}
                                </div>
                                <div class="flex flex-col gap-0.5 min-w-0 flex-1">
                                  <span class="font-medium text-fg truncate">
                                    {entry.serverName}
                                  </span>
                                  <div class="flex items-center gap-1.5 text-[11.5px] text-muted min-w-0">
                                    <Show when={entry.sources.length > 0}>
                                      <span class="inline-flex items-center gap-1 shrink-0" title={entry.sources.join(", ")}>
                                        <For each={entry.sources.slice(0, 3)}>
                                          {(sourceLabel) => renderMcpClientLogo(sourceLabel, "w-3 h-3")}
                                        </For>
                                      </span>
                                    </Show>
                                    <span class="flex items-baseline gap-2 min-w-0 flex-1">
                                      <span class="shrink-0" title={entry.sources.join(", ")}>
                                        {entry.sources.join(", ")}
                                      </span>
                                      <Show when={compactCommand()}>
                                        <span
                                          class="font-mono text-[11px] text-subtle batten-truncate-baseline min-w-0"
                                          title={entry.commandPreview ?? compactCommand()}
                                        >
                                          {compactCommand()}
                                        </span>
                                      </Show>
                                    </span>
                                  </div>
                                </div>
                              </div>
                              <div class="flex items-center gap-2 shrink-0">
                                <div class="hidden group-hover:flex group-focus-within:flex items-center gap-0.5">
                                  <Show when={entry.inCanonical}>
                                    <button
                                      type="button"
                                      aria-label={`Reload ${entry.serverName}`}
                                      title="Reload & probe tools"
                                      disabled={isProbing()}
                                      onClick={() => void handleReloadMcp(entry.serverName, true)}
                                      class="w-7 h-7 rounded-pill text-muted hover:text-fg hover:bg-surface-hover flex items-center justify-center transition-colors disabled:opacity-50"
                                    >
                                      <RetryIcon class={`w-3.5 h-3.5 ${isProbing() ? "animate-spin" : ""}`} />
                                    </button>
                                  </Show>
                                  <button
                                    type="button"
                                    aria-label={entry.inCanonical ? `Edit ${entry.serverName}` : `Import ${entry.serverName}`}
                                    title={entry.inCanonical ? "Edit server" : "Copy to batten config"}
                                    onClick={() => openEditMcpModal(entry)}
                                    class="w-7 h-7 rounded-pill text-muted hover:text-fg hover:bg-surface-hover flex items-center justify-center transition-colors"
                                  >
                                    <EditIcon class="w-3.5 h-3.5" />
                                  </button>
                                  <Show when={entry.inCanonical}>
                                    <button
                                      type="button"
                                      aria-label={`Delete ${entry.serverName}`}
                                      title="Remove from batten"
                                      onClick={() => handleDeleteMcp(entry.serverName)}
                                      class="w-7 h-7 rounded-pill text-muted hover:text-bad hover:bg-bad/10 flex items-center justify-center transition-colors"
                                    >
                                      <TrashIcon class="w-3.5 h-3.5" />
                                    </button>
                                  </Show>
                                </div>
                                <span
                                  class={`inline-flex items-center gap-1 text-[12px] font-medium shrink-0 ${
                                    isDisabled()
                                      ? "text-subtle"
                                      : entry.hasConflict
                                        ? "text-warn"
                                        : probeInfo() && !probeInfo()!.ok
                                          ? "text-bad"
                                          : entry.scope === "shared" || (probeInfo() && probeInfo()!.ok)
                                            ? "text-ok"
                                            : "text-muted"
                                  }`}
                                  title={
                                    probeInfo()
                                      ? probeInfo()!.ok
                                        ? `${probeInfo()!.toolCount} tools`
                                        : (probeInfo()!.error ?? "Probe failed")
                                      : undefined
                                  }
                                >
                                  <Show
                                    when={!isDisabled()}
                                    fallback={<span>Disabled</span>}
                                  >
                                    <Show when={entry.hasConflict || (probeInfo() && !probeInfo()!.ok)}>
                                      <AlertTriangleIcon class="w-3.5 h-3.5 shrink-0" />
                                    </Show>
                                    <Show when={!entry.hasConflict && !(probeInfo() && !probeInfo()!.ok) && (entry.scope === "shared" || (probeInfo() && probeInfo()!.ok))}>
                                      <CheckCircleIcon class="w-3.5 h-3.5 shrink-0" />
                                    </Show>
                                    <span>
                                      {entry.hasConflict
                                        ? `Conflict (${entry.changedKeys.join(", ")})`
                                        : probeInfo()
                                          ? probeInfo()!.ok
                                            ? `${probeInfo()!.toolCount} tools`
                                            : "Error"
                                          : entry.scope === "shared"
                                            ? "Shared"
                                            : entry.scope === "canonical_only"
                                              ? "batten only"
                                              : `${entry.sources[0] ?? "Harness"} only`}
                                    </span>
                                  </Show>
                                </span>
                                <Show when={entry.inCanonical}>
                                  <SwitchPill
                                    checked={!isDisabled()}
                                    label={`Toggle ${entry.serverName}`}
                                    onToggle={() => void handleToggleMcpEnabled(entry)}
                                  />
                                </Show>
                              </div>
                            </div>
                          );
                        }}
                      </For>
                    </div>
                  </Show>
                </SettingsSection>

                <SettingsSection
                  title="Connected clients"
                  subtitle="Sync canonical MCP servers to JSON and TOML clients (Antigravity, Codex, Claude Code)."
                  action={
                    <div class="flex items-center gap-1.5">
                      <Show
                        when={report().targets.some((target) =>
                          target.servers.some((entry) => entry.status === "extra_in_target"),
                        )}
                      >
                        <button
                          type="button"
                          disabled={importingMcp()}
                          onClick={() => void handleImportMcp()}
                          class="h-7 rounded-pill border border-line bg-surface hover:bg-surface-2 disabled:opacity-50 px-3 text-[12px] font-medium text-fg whitespace-nowrap transition-colors"
                        >
                          {importingMcp() ? "Importing..." : "Import extras"}
                        </button>
                      </Show>
                      <Show
                        when={
                          report().canonicalCount > 0 &&
                          report().targets.some((target) => !target.readOnly)
                        }
                      >
                        <button
                          type="button"
                          disabled={syncingMcp()}
                          onClick={() => void handleSyncMcp()}
                          class="h-7 rounded-pill bg-action text-action-fg disabled:opacity-50 px-3 text-[12px] font-medium whitespace-nowrap hover:opacity-90 transition-opacity"
                        >
                          {syncingMcp() ? "Syncing..." : "Sync all"}
                        </button>
                      </Show>
                    </div>
                  }
                >
                  <Show
                    when={report().targets.length > 0}
                    fallback={
                      <div class="rounded-card border border-dashed border-line p-4 text-[13px] text-muted">
                        No MCP client targets detected on this machine.
                      </div>
                    }
                  >
                    <div class="rounded-card border border-line bg-surface p-2 flex flex-col gap-0.5">
                      <For each={report().targets}>
                        {(target) => {
                          const driftTooltip = () => {
                            const extraNames = target.servers
                              .filter((entry) => entry.status === "extra_in_target")
                              .map((entry) => entry.serverName);
                            const missingNames = target.servers
                              .filter((entry) => entry.status === "missing_in_target")
                              .map((entry) => entry.serverName);
                            const modifiedNames = target.servers
                              .filter((entry) => entry.status === "config_mismatch")
                              .map((entry) => entry.serverName);
                            const parts: string[] = [];
                            if (extraNames.length > 0) {
                              parts.push(`Extra: ${extraNames.join(", ")}`);
                            }
                            if (missingNames.length > 0) {
                              parts.push(`Missing: ${missingNames.join(", ")}`);
                            }
                            if (modifiedNames.length > 0) {
                              parts.push(`Modified: ${modifiedNames.join(", ")}`);
                            }
                            return parts.length > 0 ? parts.join(" | ") : target.filePath;
                          };
                          return (
                            <div
                              class="px-3 py-2.5 rounded-control flex items-center justify-between gap-3 text-[13px]"
                              title={driftTooltip()}
                            >
                              <div class="flex items-center gap-2.5 min-w-0">
                                <div class="w-7 h-7 rounded-control bg-surface-2 flex items-center justify-center shrink-0">
                                  {renderMcpClientLogo(target.label ?? target.id, "w-4 h-4")}
                                </div>
                                <span class="font-medium text-fg truncate">
                                  {target.label ?? target.id}
                                </span>
                              </div>
                              <span
                                class={`inline-flex items-center gap-1 shrink-0 text-[12.5px] ${
                                  target.inSync ? "text-ok" : "text-warn"
                                }`}
                              >
                                <Show
                                  when={target.inSync}
                                  fallback={<AlertTriangleIcon class="w-3.5 h-3.5 shrink-0" />}
                                >
                                  <CheckCircleIcon class="w-3.5 h-3.5 shrink-0" />
                                </Show>
                                <span>{summarizeTargetDrift(target)}</span>
                              </span>
                            </div>
                          );
                        }}
                      </For>
                    </div>
                  </Show>
                </SettingsSection>
              </div>
            )}
          </Show>

          <SettingsSection
            id="batten-web-search-section"
            title="Web search"
            subtitle="Default Auto uses a zero-key 3-engine router (Brave HTML, DuckDuckGo, Bing RSS) with 15m cooldown failover, or promotes any configured key or SearXNG instance."
          >
            <SettingsRow
              title="Search provider"
              description={
                (() => {
                  const status = webSearchStatus();
                  const bridgeNote = status?.desktopBridgeConnected
                    ? " Desktop Chromium TLS & SPA fallback active."
                    : "";
                  if (battenStore.state.settings.webSearchProvider === "auto" && status) {
                    const resolvedLabel =
                      status.resolvedProvider === "free_router"
                        ? "3-engine free router"
                        : status.resolvedProvider;
                    return `Active backend: ${resolvedLabel}.${bridgeNote}`;
                  }
                  return `Applies immediately to new turns without restarting.${bridgeNote}`;
                })()
              }
            >
              <SelectControl
                ariaLabel="Web search provider"
                value={battenStore.state.settings.webSearchProvider ?? "auto"}
                onChange={(value) => {
                  setPendingWebSearchKeyTarget(null);
                  void battenStore
                    .updateSettings({ webSearchProvider: value as WebSearchProvider })
                    .then(() => refreshWebSearchStatus());
                }}
                options={[
                  { value: "auto", label: "Auto (3-engine free or saved key)" },
                  { value: "exa_mcp", label: "Exa MCP (zero-key)" },
                  { value: "brave_html", label: "Brave HTML (free)" },
                  { value: "duckduckgo", label: "DuckDuckGo (free)" },
                  { value: "bing_rss", label: "Bing RSS (free)" },
                  { value: "tavily", label: "Tavily (API key)" },
                  { value: "exa", label: "Exa (API key)" },
                  { value: "perplexity", label: "Perplexity (API key)" },
                  { value: "brave", label: "Brave Search (API key)" },
                  { value: "searxng", label: "SearXNG (local)" },
                  { value: "disabled", label: "Disabled" },
                ]}
              />
            </SettingsRow>

            {(() => {
              const activeConfigBackend = () =>
                pendingWebSearchKeyTarget() ?? battenStore.state.settings.webSearchProvider ?? "auto";
              const keySpecs = {
                tavily: { envKey: "TAVILY_API_KEY" as const, label: "Tavily API key", hint: "1,000 free/mo, no card" },
                exa: { envKey: "EXA_API_KEY" as const, label: "Exa API key", hint: "Semantic & code search" },
                perplexity: { envKey: "PERPLEXITY_API_KEY" as const, label: "Perplexity API key", hint: "Fast snippets" },
                brave: { envKey: "BRAVE_API_KEY" as const, label: "Brave Search API key", hint: "Independent index" },
              };
              const selectedKeySpec = () => {
                const backend = activeConfigBackend();
                if (
                  backend === "tavily" ||
                  backend === "exa" ||
                  backend === "perplexity" ||
                  backend === "brave"
                ) {
                  return keySpecs[backend];
                }
                return null;
              };
              return (
                <>
                  <Show when={activeConfigBackend() === "searxng"}>
                    <SettingsRow
                      title="SearXNG base URL"
                      description="Self-hosted endpoint (for example http://127.0.0.1:8080)."
                    >
                      <div class="flex items-center gap-2 w-full sm:w-auto">
                        <input
                          type="url"
                          value={searxngDraft()}
                          onInput={(event) => setSearxngDraft(event.currentTarget.value)}
                          placeholder="http://127.0.0.1:8080"
                          class="h-8 w-full sm:w-56 rounded-control border border-line bg-surface px-2.5 text-[12.5px] font-mono text-fg placeholder:text-subtle outline-none focus:border-fg/40"
                        />
                        <button
                          type="button"
                          disabled={
                            savingSearxng() ||
                            searxngDraft().trim() === (battenStore.state.settings.searxngUrl ?? "").trim()
                          }
                          onClick={() => void handleSaveSearxngUrl()}
                          class="h-8 rounded-pill bg-action text-action-fg disabled:opacity-40 px-3.5 text-[12px] font-medium shrink-0 transition-opacity"
                        >
                          {savingSearxng() ? "Saving..." : "Save"}
                        </button>
                      </div>
                    </SettingsRow>
                  </Show>
                  <Show when={selectedKeySpec()}>
                    {(spec) => {
                      const isConfigured = () =>
                        Boolean(webSearchStatus()?.configuredKeys[spec().envKey]);
                      const draft = () => webSearchKeyDrafts()[spec().envKey] ?? "";
                      const isSaving = () => savingWebSearchKey() === spec().envKey;
                      return (
                        <SettingsRow
                          title={spec().label}
                          description={`${spec().hint}. Status: ${isConfigured() ? "Configured" : "Not set"}.`}
                        >
                          <div class="flex items-center gap-2 w-full sm:w-auto">
                            <input
                              type="password"
                              value={draft()}
                              onInput={(event) => {
                                const nextValue = event.currentTarget.value;
                                setWebSearchKeyDrafts((previous) => ({
                                  ...previous,
                                  [spec().envKey]: nextValue,
                                }));
                              }}
                              placeholder={isConfigured() ? "Replace key..." : spec().envKey}
                              class="h-8 w-full sm:w-56 rounded-control border border-line bg-surface px-2.5 text-[12px] font-mono text-fg placeholder:text-subtle outline-none focus:border-fg/40"
                            />
                            <button
                              type="button"
                              disabled={isSaving() || !draft().trim()}
                              onClick={() => void handleSaveWebSearchKey(spec().envKey)}
                              class="h-8 rounded-pill bg-action text-action-fg disabled:opacity-40 px-3.5 text-[12px] font-medium shrink-0 transition-opacity"
                            >
                              {isSaving() ? "Saving..." : "Save"}
                            </button>
                          </div>
                        </SettingsRow>
                      );
                    }}
                  </Show>
                </>
              );
            })()}
          </SettingsSection>
        </Show>

        <Show when={battenStore.state.settingsTab === "general"}>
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
                              applyDefaults: false,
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
              <div class="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <span class="text-[12px] text-muted">
                  Switches layout and guidance immediately without changing your saved safety or model settings.
                </span>
                <div class="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      void battenStore.applyExperienceProfile(
                        battenStore.state.settings.experienceProfile,
                        { applyDefaults: true },
                      )
                    }
                    class="h-7 rounded-pill bg-surface border border-line hover:bg-surface-hover px-3 text-[11.5px] font-medium text-fg transition-colors shrink-0"
                  >
                    Apply {getExperienceProfileMeta(battenStore.state.settings.experienceProfile).label} defaults
                  </button>
                  <button
                    type="button"
                    onClick={() => battenStore.setState("quickStartModalOpen", true)}
                    class="h-7 rounded-pill bg-surface-2 hover:bg-surface-hover px-3 text-[11.5px] font-medium text-fg transition-colors shrink-0"
                  >
                    Re-run Getting Started
                  </button>
                </div>
              </div>
            </div>
          </SettingsSection>

          <SettingsSection id="settings-automation" title="Automation">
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
                <div class="flex items-center gap-2">
                  <Show when={compactionModelSaved()}>
                    <span class="text-[11.5px] font-medium text-ok shrink-0">
                      Saved
                    </span>
                  </Show>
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
                </div>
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
                  class="w-20 h-8 rounded-control border border-line bg-surface px-2.5 text-[12.5px] font-mono tabular-nums text-fg text-right focus:outline-none focus:border-accent"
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
            <Show when={battenStore.state.settings.experienceProfile === "guided"}>
              <div class="px-4 py-2.5 flex items-center justify-between gap-2">
                <span class="text-[12px] text-muted">
                  Background task limits, compaction model, and schedule runtime options.
                </span>
                <button
                  type="button"
                  onClick={() => setShowAdvancedGeneral((previous) => !previous)}
                  class="h-7 rounded-pill bg-surface-2 hover:bg-surface-hover px-3 text-[11.5px] font-medium text-fg transition-colors shrink-0"
                >
                  {showAdvancedGeneral() ? "Hide advanced options" : "Show advanced options"}
                </button>
              </div>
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

          <SettingsSection id="settings-remote-access" title="Remote access">
            <SettingsRow
              title="Allow LAN / Tailscale access"
              description={
                networkStatus()?.lanLockedByCli
                  ? "Enabled for this session via the --lan startup flag."
                  : networkStatus()?.lanEnabled
                    ? networkStatus()?.urls[0]
                      ? `Listening on ${networkStatus()!.urls[0]} for devices on your local Wi-Fi or Tailscale.`
                      : "Devices on your local Wi-Fi or Tailscale can connect to this batten instance."
                    : "Let phones or laptops on your local Wi-Fi or Tailscale connect without restarting batten."
              }
            >
              <SwitchPill
                checked={Boolean(networkStatus()?.lanEnabled)}
                disabled={togglingRemote() || Boolean(networkStatus()?.lanLockedByCli)}
                label="Allow LAN / Tailscale access"
                onToggle={() => void handleToggleRemoteAccess(!networkStatus()?.lanEnabled)}
              />
            </SettingsRow>
            <SettingsRow
              title="Pair another device"
              description="Create a 2-minute single-use QR code and link to sign in from another device."
            >
              <button
                type="button"
                disabled={generatingPair() || togglingRemote()}
                onClick={() => void handleGeneratePairing()}
                class="h-8 rounded-pill bg-action text-action-fg px-3 text-[12px] font-medium hover:opacity-90 disabled:opacity-45 transition-opacity shrink-0"
              >
                {generatingPair()
                  ? "Generating..."
                  : networkStatus()?.lanEnabled
                    ? "Generate pairing QR"
                    : "Enable & generate QR"}
              </button>
            </SettingsRow>
            <Show when={pairingInfo()}>
              {(info) => (
                <div class="rounded-card border border-line bg-surface-2/40 p-3 flex flex-col sm:flex-row items-start sm:items-center gap-4">
                  <Show when={pairingQrPath()}>
                    {(qr) => (
                      <svg
                        viewBox={`0 0 ${qr().viewSize} ${qr().viewSize}`}
                        width="136"
                        height="136"
                        shape-rendering="crispEdges"
                        aria-label="LAN pairing QR code"
                        class="rounded-control bg-white p-1 shrink-0 border border-line"
                      >
                        <rect width={qr().viewSize} height={qr().viewSize} fill="#ffffff" />
                        <path d={qr().d} fill="#111114" />
                      </svg>
                    )}
                  </Show>
                  <div class="flex flex-col gap-1.5 min-w-0 flex-1">
                    <div class="font-mono text-[14px] font-semibold text-fg tracking-wider select-text">
                      {info().code}
                    </div>
                    <div class="text-[11.5px] text-muted">
                      Expires {new Date(info().expiresAt).toLocaleTimeString()}. Single-use code.
                    </div>
                    <Show when={info().urls[0]}>
                      {(firstUrl) => (
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard?.writeText(firstUrl());
                            battenStore.showToast("Copied pairing URL");
                          }}
                          class="self-start rounded-pill bg-surface border border-line hover:bg-surface-2 px-2.5 py-1 text-[11.5px] font-mono text-fg truncate max-w-full"
                        >
                          {firstUrl()}
                        </button>
                      )}
                    </Show>
                  </div>
                </div>
              )}
            </Show>
          </SettingsSection>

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
                title={manualFolderOpen() ? "Close path editor" : "Edit default folder path manually"}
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
                class={`h-8 rounded-pill border px-3 text-[12.5px] font-medium flex items-center gap-1.5 transition-colors ${
                  manualFolderOpen()
                    ? "border-fg/30 bg-surface-hover text-fg"
                    : "border-line bg-surface text-muted hover:text-fg hover:bg-surface-2"
                }`}
              >
                <EditIcon class="w-3.5 h-3.5 shrink-0" />
                <span>{manualFolderOpen() ? "Close" : "Edit path"}</span>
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
        </Show>

        <Show when={battenStore.state.settingsTab === "appearance"}>
          <div class="flex flex-col gap-1">
            <h1 class="text-[22px] font-medium tracking-tight text-fg">Appearance</h1>
            <p class="text-[13px] text-muted">Follow your system theme or pin Light or Dark.</p>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {(
              [
                { value: "system", label: "System", description: "Match device setting" },
                { value: "light", label: "Light", description: "Bright minimal surface" },
                { value: "dark", label: "Dark", description: "Low-glare dark surface" },
              ] as Array<{ value: ThemePreference; label: string; description: string }>
            ).map((option) => {
              const isActive = () => battenStore.state.settings.theme === option.value;
              return (
                <button
                  type="button"
                  onClick={() => void battenStore.updateSettings({ theme: option.value })}
                  class={`rounded-card p-3 border text-left flex flex-col gap-2.5 transition-colors ${
                    isActive()
                      ? "border-fg bg-surface-2/60"
                      : "border-line bg-surface hover:bg-surface-2/40"
                  }`}
                >
                  <ThemePreview variant={option.value} />
                  <div class="flex items-center justify-between gap-2">
                    <div class="flex flex-col">
                      <span class="text-[13px] font-medium text-fg">{option.label}</span>
                      <span class="text-[11.5px] text-muted">{option.description}</span>
                    </div>
                    <Show when={isActive()}>
                      <CheckIcon class="w-4 h-4 text-fg shrink-0" />
                    </Show>
                  </div>
                </button>
              );
            })}
          </div>
          <SettingsSection title="Typography">
            <SettingsRow
              title="Font size"
              description="Scale UI and transcript text size across batten."
            >
              <SelectControl
                ariaLabel="Font size"
                value={battenStore.state.settings.fontSize}
                onChange={(value) =>
                  void battenStore.updateSettings({
                    fontSize: value as "compact" | "default" | "large",
                  })
                }
                options={[
                  { value: "compact", label: "Compact" },
                  { value: "default", label: "Default" },
                  { value: "large", label: "Large" },
                ]}
              />
            </SettingsRow>
            <SettingsRow
              title="Chat width"
              description="Adjust reading column width for conversations and the composer."
            >
              <SelectControl
                ariaLabel="Chat width"
                value={battenStore.state.settings.chatWidth}
                onChange={(value) =>
                  void battenStore.updateSettings({
                    chatWidth: value as "compact" | "default" | "wide",
                  })
                }
                options={[
                  { value: "compact", label: "Compact" },
                  { value: "default", label: "Balanced" },
                  { value: "wide", label: "Wide" },
                ]}
              />
            </SettingsRow>
            <SettingsRow
              title="Interface zoom"
              description="Zoom the entire interface (Ctrl+=, Ctrl+-, Ctrl+0)."
            >
              <div class="flex items-center gap-1.5">
                <button
                  type="button"
                  aria-label="Zoom out"
                  title="Zoom out (Ctrl+-)"
                  disabled={(battenStore.state.settings.uiZoom ?? 1) <= UI_ZOOM_MIN}
                  onClick={() => void battenStore.adjustUiZoom(-1)}
                  class="w-7 h-7 rounded-pill bg-surface-2 hover:bg-surface-hover disabled:opacity-40 text-fg flex items-center justify-center text-[14px] leading-none transition-colors"
                >
                  −
                </button>
                <SelectControl
                  ariaLabel="Interface zoom"
                  value={String(clampUiZoom(battenStore.state.settings.uiZoom ?? 1))}
                  onChange={(value) => {
                    const parsed = Number(value);
                    if (Number.isFinite(parsed)) {
                      void battenStore.updateSettings({ uiZoom: clampUiZoom(parsed) });
                    }
                  }}
                  options={(() => {
                    const current = clampUiZoom(battenStore.state.settings.uiZoom ?? 1);
                    const presetValues = Array.from(new Set([...UI_ZOOM_PRESETS, current])).sort(
                      (left, right) => left - right,
                    );
                    return presetValues.map((value) => ({
                      value: String(value),
                      label: formatUiZoomPercent(value),
                    }));
                  })()}
                />
                <button
                  type="button"
                  aria-label="Zoom in"
                  title="Zoom in (Ctrl+=)"
                  disabled={(battenStore.state.settings.uiZoom ?? 1) >= UI_ZOOM_MAX}
                  onClick={() => void battenStore.adjustUiZoom(1)}
                  class="w-7 h-7 rounded-pill bg-surface-2 hover:bg-surface-hover disabled:opacity-40 text-fg flex items-center justify-center text-[14px] leading-none transition-colors"
                >
                  +
                </button>
                <Show when={Math.abs((battenStore.state.settings.uiZoom ?? 1) - 1) > 0.005}>
                  <button
                    type="button"
                    onClick={() => void battenStore.adjustUiZoom(0)}
                    class="h-7 rounded-pill px-2.5 text-[12px] font-medium text-muted hover:text-fg hover:bg-surface-2 transition-colors"
                  >
                    Reset
                  </button>
                </Show>
              </div>
            </SettingsRow>
          </SettingsSection>
        </Show>

        <Show when={battenStore.state.settingsTab === "notifications"}>
          <div class="flex flex-col gap-1">
            <h1 class="text-[22px] font-medium tracking-tight text-fg">Notifications</h1>
            <p class="text-[13px] text-muted">Alerts when a turn needs approval or finishes in the background.</p>
          </div>
          <SettingsSection title="Desktop alerts">
            <SettingsRow
              title="Enable notifications"
              description={formatNotificationHint()}
            >
              <SwitchPill
                checked={battenStore.state.settings.notifications}
                label="Enable notifications"
                onToggle={() => void battenStore.toggleNotifications()}
              />
            </SettingsRow>
            <SettingsRow
              title="Agent sound"
              description="Play a subtle chime when a turn completes."
            >
              <SwitchPill
                checked={battenStore.state.settings.agentSound}
                label="Agent sound"
                onToggle={() =>
                  void battenStore.updateSettings({
                    agentSound: !battenStore.state.settings.agentSound,
                  })
                }
              />
            </SettingsRow>
            <Show when={battenStore.state.settings.agentSound}>
              <SettingsRow
                title="Sound style"
                description="Choose a built-in chime or upload your own short audio clip."
              >
                <SelectControl
                  ariaLabel="Agent sound style"
                  value={battenStore.state.settings.agentSoundPreset ?? "chime"}
                  onChange={(value) =>
                    void battenStore.updateSettings({
                      agentSoundPreset: value as AgentSoundPreset,
                    })
                  }
                  options={AGENT_SOUND_PRESETS.map((option) => ({
                    value: option.value,
                    label: option.label,
                  }))}
                />
                <button
                  type="button"
                  aria-label="Preview agent sound"
                  onClick={() =>
                    playAgentSound(
                      battenStore.state.settings.agentSoundPreset ?? "chime",
                      battenStore.state.settings.agentSoundCustomDataUrl ?? null,
                    )
                  }
                  class="h-8 rounded-pill bg-surface-2 hover:bg-surface-hover px-3 text-[12.5px] font-medium text-fg inline-flex items-center gap-1.5 transition-colors"
                >
                  <PlayIcon class="w-3 h-3" />
                  <span>Play</span>
                </button>
              </SettingsRow>
              <Show when={(battenStore.state.settings.agentSoundPreset ?? "chime") === "custom"}>
                <SettingsRow
                  title="Custom audio file"
                  description={
                    battenStore.state.settings.agentSoundCustomDataUrl
                      ? "Saved locally. Plays when a turn finishes."
                      : "WAV, MP3, OGG, or M4A up to 250 KB."
                  }
                >
                  <input
                    ref={customAudioInputRef}
                    type="file"
                    accept="audio/*"
                    class="hidden"
                    onChange={handleCustomAudioUpload}
                  />
                  <button
                    type="button"
                    onClick={() => customAudioInputRef?.click()}
                    class="h-8 rounded-pill bg-surface border border-line hover:bg-surface-2 px-3 text-[12.5px] font-medium text-fg transition-colors"
                  >
                    {battenStore.state.settings.agentSoundCustomDataUrl ? "Replace audio" : "Upload audio"}
                  </button>
                  <Show when={battenStore.state.settings.agentSoundCustomDataUrl}>
                    <button
                      type="button"
                      onClick={() =>
                        void battenStore.updateSettings({
                          agentSoundCustomDataUrl: null,
                          agentSoundPreset: "chime",
                        })
                      }
                      class="h-8 rounded-pill px-2.5 text-[12px] font-medium text-muted hover:text-bad hover:bg-bad/5 transition-colors"
                    >
                      Clear
                    </button>
                  </Show>
                </SettingsRow>
              </Show>
            </Show>
            <SettingsRow
              title="Test notification"
              description="Send a sample notification to confirm browser alerts work."
            >
              <button
                type="button"
                onClick={() => sendTestNotification()}
                class="h-8 rounded-pill bg-surface border border-line hover:bg-surface-2 px-3 text-[12.5px] font-medium text-fg transition-colors"
              >
                Send test
              </button>
            </SettingsRow>
          </SettingsSection>
        </Show>

        <Show when={battenStore.state.settingsTab === "shortcuts"}>
          <div class="flex flex-wrap items-start justify-between gap-4">
            <div class="flex flex-col gap-1">
              <h1 class="text-[22px] font-medium tracking-tight text-fg">Keyboard shortcuts</h1>
              <p class="text-[13px] text-muted">
                Review and change keyboard shortcuts. Press Escape while recording to cancel.
              </p>
            </div>
            <Show when={hasCustomShortcuts()}>
              <button
                type="button"
                onClick={() => {
                  setRecordingActionId(null);
                  battenStore.confirmResetAllKeybindings();
                }}
                class="rounded-pill bg-surface-2 hover:bg-surface-hover px-3.5 py-2 text-[12.5px] font-medium text-fg transition-colors shrink-0"
              >
                Reset all to defaults
              </button>
            </Show>
          </div>

          <div class="flex items-center gap-1.5">
            <For each={SHORTCUT_CATEGORIES}>
              {(category) => {
                const isActive = () => shortcutFilter() === category.value;
                return (
                  <button
                    type="button"
                    onClick={() => setShortcutFilter(category.value)}
                    class={`h-7 px-3 rounded-pill text-[12px] font-medium whitespace-nowrap transition-colors ${
                      isActive()
                        ? "bg-action text-action-fg"
                        : "bg-surface-2 hover:bg-surface-hover text-fg"
                    }`}
                  >
                    {category.label}
                  </button>
                );
              }}
            </For>
          </div>

          <div class="flex flex-col gap-6">
            <For each={shortcutGroups()}>
              {(group) => (
                <SettingsSection title={group.title}>
                  <For each={group.items}>
                    {(item) => {
                      const isRecording = () => recordingActionId() === item.id;
                      const isCustomized = () =>
                        Boolean(battenStore.state.settings.keybindings[item.id]);
                      const displayText = () =>
                        isRecording()
                          ? "Press keys..."
                          : formatBindingForDisplay(
                              resolveShortcut(item.id, battenStore.state.settings.keybindings),
                            );
                      return (
                        <SettingsRow title={item.label} description={item.description}>
                          <button
                            type="button"
                            aria-label={`Edit shortcut for ${item.label}`}
                            aria-pressed={isRecording()}
                            data-shortcut-recording={isRecording() ? "true" : "false"}
                            onClick={() =>
                              setRecordingActionId((previous) =>
                                previous === item.id ? null : item.id,
                              )
                            }
                            class={`h-7 min-w-[92px] px-2.5 rounded-pill font-mono text-[11.5px] font-medium flex items-center justify-center gap-1.5 transition-colors ${
                              isRecording()
                                ? "bg-action text-action-fg"
                                : "text-muted hover:text-fg hover:bg-surface-hover"
                            }`}
                          >
                            <span>{displayText()}</span>
                            <Show when={!isRecording()}>
                              <EditIcon class="w-3 h-3 shrink-0" />
                            </Show>
                          </button>
                          <Show when={isCustomized() && !isRecording()}>
                            <button
                              type="button"
                              aria-label={`Reset ${item.label} shortcut`}
                              title="Reset to default"
                              onClick={() => {
                                void battenStore.updateKeybinding(item.id, null).then(() => {
                                  battenStore.showToast(`Reset ${item.label} shortcut`);
                                });
                              }}
                              class="w-7 h-7 rounded-control text-muted hover:text-fg hover:bg-surface-hover flex items-center justify-center transition-colors"
                            >
                              <UndoIcon class="w-3.5 h-3.5" />
                            </button>
                          </Show>
                        </SettingsRow>
                      );
                    }}
                  </For>
                </SettingsSection>
              )}
            </For>
          </div>
        </Show>

        <Show when={battenStore.state.settingsTab === "project"}>
          <ProjectSettingsPanel />
        </Show>

        <Show when={battenStore.state.settingsTab === "permissions"}>
          <div class="flex flex-col gap-1">
            <h1 class="text-[22px] font-medium tracking-tight text-fg">Permissions</h1>
            <p class="text-[13px] text-muted">
              Set the default session mode, auto-approval judge, guard rules, and saved approvals.
            </p>
          </div>
          <Show
            when={!permissionsLoading() && permissionRules()}
            fallback={
              <div class="flex flex-col gap-2" aria-busy="true">
                <div class="h-14 rounded-card batten-skeleton-bar" />
                <div class="h-14 rounded-card batten-skeleton-bar" />
              </div>
            }
          >
            {(report) => (
              <div class="flex flex-col gap-6">
                <SettingsSection
                  title="Session defaults"
                  subtitle="Applied to new turns unless overridden per project or thread."
                >
                  <Show
                    when={battenStore.state.settings.experienceProfile === "guided"}
                    fallback={
                      <SettingsRow
                        title="Workspace sandbox"
                        description={
                          report().sandboxStatus
                            ? `Contains shell commands inside the workspace (backend: ${report().sandboxStatus!.backend}${report().sandboxStatus!.kernelEnforced ? ", kernel enforced" : ", guarded process containment"}).`
                            : "Contains shell commands inside the workspace and reduces approval prompts."
                        }
                      >
                        <SelectControl
                          ariaLabel="Workspace sandbox"
                          value={battenStore.state.settings.sandboxMode}
                          onChange={(value) =>
                            void battenStore.updateSettings({
                              sandboxMode: value as SandboxMode,
                            })
                          }
                          options={[
                            { value: "auto", label: "Auto (Guided & Builder)" },
                            { value: "workspace-write", label: "Workspace write" },
                            { value: "read-only", label: "Read-only" },
                            { value: "network-off", label: "Network off" },
                            { value: "off", label: "Off" },
                          ]}
                        />
                      </SettingsRow>
                    }
                  >
                    <SettingsRow
                      title="Safe Mode (this folder only)"
                      description="Keeps commands inside your project folder so batten asks for permission far less often."
                    >
                      <SwitchPill
                        checked={battenStore.state.settings.sandboxMode !== "off"}
                        label="Safe Mode (this folder only)"
                        onToggle={() =>
                          void battenStore.updateSettings({
                            sandboxMode:
                              battenStore.state.settings.sandboxMode === "off"
                                ? "workspace-write"
                                : "off",
                          })
                        }
                      />
                    </SettingsRow>
                  </Show>
                  <SettingsRow
                    title="Default permissions"
                    description={selectedPermissionMeta().description}
                  >
                    <SelectControl
                      ariaLabel="Default permissions"
                      value={battenStore.state.settings.defaultMode}
                      onChange={(value) =>
                        void battenStore.updateSettings({ defaultMode: value as ExecutionMode })
                      }
                      options={PERMISSION_CHOICES.map((choice) => ({
                        value: choice.value,
                        label: choice.label,
                      }))}
                    />
                  </SettingsRow>
                </SettingsSection>

                <SettingsSection
                  title="Auto-approval judge (Auto mode)"
                  subtitle="Fast rules run first (<1ms). Only unfamiliar commands call the judge."
                  action={
                    <Show when={judgeStatus()?.resolvedBackend === "api" || judgeStatus()?.runtimeAvailable}>
                      <span class="text-[12px] font-medium text-ok shrink-0 whitespace-nowrap">
                        {judgeStatus()?.resolvedBackend === "api"
                          ? "API judge ready"
                          : "llama.cpp ready"}
                      </span>
                    </Show>
                  }
                >
                  <SettingsRow
                    title="Approval strictness"
                    description={
                      battenStore.state.settings.autoApprovalStrictness === "cautious"
                        ? "Only strictly read-only, check, test, lint, and workspace edits auto-run."
                        : battenStore.state.settings.autoApprovalStrictness === "autonomous"
                          ? "Only blocks real danger (destructive deletes, outside-workspace writes, push/publish, secret leaks); local dev scripts, installs, and single-file workspace cleanup auto-run."
                          : "Safe dev workflows auto-run (git -C, safe scripts, checks). Judge approves safe workspace commands."
                    }
                  >
                    <SelectControl
                      ariaLabel="Approval strictness"
                      value={battenStore.state.settings.autoApprovalStrictness}
                      onChange={(value) =>
                        void updateJudgeSettingsAndRefresh({
                          autoApprovalStrictness: value as AutoApprovalStrictness,
                        })
                      }
                      options={[
                        { value: "cautious", label: "Cautious" },
                        { value: "balanced", label: "Balanced" },
                        { value: "autonomous", label: "Autonomous" },
                      ]}
                    />
                  </SettingsRow>
                  <SettingsRow
                    title="Enable AI safety judge"
                    description={resolvedJudgeSummary()}
                  >
                    <SwitchPill
                      checked={battenStore.state.settings.autoJudgeEnabled}
                      label="Enable AI safety judge"
                      onToggle={() =>
                        void updateJudgeSettingsAndRefresh({
                          autoJudgeEnabled: !battenStore.state.settings.autoJudgeEnabled,
                        })
                      }
                    />
                  </SettingsRow>
                  <Show when={battenStore.state.settings.autoJudgeEnabled}>
                    <SettingsRow
                      title="Judge backend"
                      description={
                        battenStore.state.settings.autoJudgeBackend === "auto"
                          ? "Uses your fastest ready API/local model first, then falls back to downloaded local GGUF."
                          : battenStore.state.settings.autoJudgeBackend === "api"
                            ? "Always uses a configured provider model (fast, zero disk download, tiny token budget)."
                            : "Runs offline GGUF models locally via llama.cpp with zero API cost."
                      }
                    >
                      <SelectControl
                        ariaLabel="Judge backend"
                        value={battenStore.state.settings.autoJudgeBackend}
                        onChange={(value) =>
                          void updateJudgeSettingsAndRefresh({
                            autoJudgeBackend: value as AutoJudgeBackend,
                          })
                        }
                        options={[
                          { value: "auto", label: "Auto (recommended)" },
                          { value: "api", label: "Configured model" },
                          { value: "local", label: "Local GGUF" },
                        ]}
                      />
                    </SettingsRow>
                    <Show
                      when={
                        battenStore.state.settings.autoJudgeBackend === "auto" ||
                        battenStore.state.settings.autoJudgeBackend === "api"
                      }
                    >
                      <SettingsRow
                        title="Judge model"
                        description="Auto-pick prefers small and fast models (flash, mini, haiku, nano, 0.6B to 8B) to keep cost and latency low."
                      >
                        <SelectControl
                          ariaLabel="Judge model"
                          align="end"
                          class="max-w-[240px]"
                          value={battenStore.state.settings.autoJudgeApiModel ?? ""}
                          options={judgeApiModelOptions()}
                          onChange={(value) =>
                            void updateJudgeSettingsAndRefresh({
                              autoJudgeApiModel: value.trim() || null,
                            })
                          }
                        />
                      </SettingsRow>
                    </Show>
                    <SettingsRow
                      title="Cache allow verdicts"
                      description={
                        (judgeStatus()?.cacheSize ?? 0) > 0
                          ? `Reuses safe verdicts for identical commands in this workspace (${judgeStatus()!.cacheSize} cached).`
                          : "Reuses safe verdicts for identical commands to skip repeat model calls."
                      }
                    >
                      <div class="flex items-center gap-2">
                        <Show when={(judgeStatus()?.cacheSize ?? 0) > 0}>
                          <button
                            type="button"
                            disabled={judgeClearingCache()}
                            onClick={() => void handleClearJudgeCache()}
                            class="h-7 rounded-pill bg-surface-2 hover:bg-surface-hover disabled:opacity-50 px-3 text-[12px] font-medium text-fg transition-colors"
                          >
                            {judgeClearingCache() ? "Clearing..." : "Clear"}
                          </button>
                        </Show>
                        <SwitchPill
                          checked={battenStore.state.settings.autoJudgeCacheEnabled}
                          label="Cache allow verdicts"
                          onToggle={() =>
                            void updateJudgeSettingsAndRefresh({
                              autoJudgeCacheEnabled: !battenStore.state.settings.autoJudgeCacheEnabled,
                            })
                          }
                        />
                      </div>
                    </SettingsRow>
                    <Show when={judgeStatus()?.telemetry}>
                      {(telemetry) => (
                        <div class="rounded-control bg-surface-2/45 p-3 flex flex-col gap-2.5">
                          <div class="flex items-center justify-between gap-2">
                            <span class="text-[12.5px] font-medium text-fg">
                              Live judge telemetry
                            </span>
                            <button
                              type="button"
                              aria-label="Refresh judge telemetry"
                              title="Refresh judge telemetry"
                              onClick={() => void refreshJudgeStatus()}
                              class="w-6 h-6 rounded-control text-muted hover:text-fg hover:bg-surface-hover flex items-center justify-center transition-colors shrink-0"
                            >
                              <RetryIcon class="w-3.5 h-3.5" />
                            </button>
                          </div>
                          <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
                            <div class="rounded-control bg-surface px-2.5 py-2 flex flex-col gap-0.5 min-w-0">
                              <span class="text-[11px] text-muted">L1 fast (&lt;1ms)</span>
                              <span class="text-[14px] font-semibold font-mono tabular-nums text-fg">
                                {telemetry().layer1Count}
                              </span>
                              <span class="text-[10.5px] font-mono tabular-nums text-subtle">
                                {telemetry().layer2Count} nudged
                              </span>
                            </div>
                            <div class="rounded-control bg-surface px-2.5 py-2 flex flex-col gap-0.5 min-w-0">
                              <span class="text-[11px] text-muted">Judge calls</span>
                              <span class="text-[14px] font-semibold font-mono tabular-nums text-fg">
                                {telemetry().judge.calls}
                              </span>
                              <span class="text-[10.5px] font-mono tabular-nums text-subtle truncate">
                                {telemetry().judge.cacheHits} cached
                                {telemetry().judge.avgLatencyMs !== null
                                  ? `, ${telemetry().judge.avgLatencyMs}ms`
                                  : ""}
                              </span>
                            </div>
                            <div class="rounded-control bg-surface px-2.5 py-2 flex flex-col gap-0.5 min-w-0">
                              <span class="text-[11px] text-muted">Manual asks</span>
                              <span class="text-[14px] font-semibold font-mono tabular-nums text-fg">
                                {telemetry().layer3ManualCount}
                              </span>
                              <span class="text-[10.5px] font-mono tabular-nums text-subtle">
                                {telemetry().autoHandledPercent}% auto
                              </span>
                            </div>
                            <div class="rounded-control bg-surface px-2.5 py-2 flex flex-col gap-0.5 min-w-0">
                              <span class="text-[11px] text-muted">Judge spend</span>
                              <span class="text-[14px] font-semibold font-mono tabular-nums text-fg">
                                {telemetry().judge.apiCalls > 0
                                  ? formatUsdEstimate(telemetry().judge.estimatedCostUsd)
                                  : "$0 local"}
                              </span>
                              <span class="text-[10.5px] font-mono tabular-nums text-subtle">
                                {telemetry().judge.inputTokens + telemetry().judge.outputTokens} tok
                              </span>
                            </div>
                          </div>
                          <Show
                            when={telemetry().recentJudgeCalls.length > 0}
                            fallback={
                              <span class="text-[11.5px] text-subtle">
                                No judge calls recorded yet. Fast rules handled everything so far.
                              </span>
                            }
                          >
                            <div class="flex flex-col gap-1">
                              <For each={telemetry().recentJudgeCalls.slice(0, 5)}>
                                {(entry) => (
                                  <div class="rounded-control bg-surface px-2.5 py-1.5 flex items-center gap-2 text-[11.5px] font-mono min-w-0">
                                    <span
                                      class={`font-medium shrink-0 w-10 ${
                                        entry.outcome === "allow"
                                          ? "text-ok"
                                          : entry.outcome === "error"
                                            ? "text-bad"
                                            : "text-warn"
                                      }`}
                                    >
                                      {entry.outcome === "ask_user" ? "ask" : entry.outcome}
                                    </span>
                                    <span class="text-subtle shrink-0 w-11">{entry.backend}</span>
                                    <span class="text-subtle shrink-0 tabular-nums w-12 text-right">
                                      {entry.durationMs}ms
                                    </span>
                                    <span class="text-fg truncate flex-1 min-w-0">
                                      {entry.commandPreview || entry.reason || entry.error || ""}
                                    </span>
                                  </div>
                                )}
                              </For>
                            </div>
                          </Show>
                        </div>
                      )}
                    </Show>
                    <div class="flex flex-col gap-2 pt-1">
                      <div class="flex flex-wrap sm:flex-nowrap items-center gap-2">
                        <input
                          type="text"
                          aria-label="Test judge command"
                          value={judgeTestCommand()}
                          placeholder="bun run scripts/check.ts"
                          onInput={(event) => setJudgeTestCommand(event.currentTarget.value)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter" && !judgeTesting()) {
                              event.preventDefault();
                              void handleTestJudge();
                            }
                          }}
                          class="flex-1 min-w-0 h-8 rounded-control border border-line bg-surface px-3 text-[12.5px] font-mono text-fg placeholder:text-subtle focus:outline-none focus:border-accent"
                        />
                        <button
                          type="button"
                          disabled={judgeTesting() || judgeStatus()?.resolvedBackend === "none"}
                          onClick={() => void handleTestJudge()}
                          class="h-8 rounded-pill bg-surface-2 hover:bg-surface-hover disabled:opacity-50 px-3.5 text-[12.5px] font-medium text-fg transition-colors shrink-0"
                        >
                          {judgeTesting() ? "Testing..." : "Test judge"}
                        </button>
                      </div>
                      <Show when={judgeTestResult()}>
                        {(result) => (
                          <span class={`text-[12px] ${result().ok ? "text-ok" : "text-bad"}`}>
                            {result().ok
                              ? `${result().verdict === "allow" ? "Allowed" : "Ask user"} in ${result().latencyMs ?? 0}ms${result().modelLabel ? ` via ${result().modelLabel}` : ""}${(result().inputTokens ?? 0) + (result().outputTokens ?? 0) > 0 ? `, ${(result().inputTokens ?? 0) + (result().outputTokens ?? 0)} tok` : ""} (${result().reason ?? ""})`
                              : (result().error ?? "Test failed")}
                          </span>
                        )}
                      </Show>
                    </div>
                  </Show>
                  <Show
                    when={
                      battenStore.state.settings.autoJudgeEnabled &&
                      battenStore.state.settings.autoJudgeBackend === "auto"
                    }
                  >
                    <div class="pt-1">
                      <button
                        type="button"
                        onClick={() => setShowLocalJudgeModels((open) => !open)}
                        class="min-h-8 px-2 -mx-2 rounded-control inline-flex items-center text-[12px] font-medium text-muted hover:text-fg hover:bg-surface-hover transition-colors"
                      >
                        {showLocalJudgeModels()
                          ? "Hide local offline GGUF models"
                          : "Manage local offline GGUF models (llama.cpp)"}
                      </button>
                    </div>
                  </Show>
                  <Show
                    when={
                      judgeStatus() &&
                      ((battenStore.state.settings.autoJudgeEnabled &&
                        (battenStore.state.settings.autoJudgeBackend === "local" ||
                          showLocalJudgeModels())) ||
                        judgeStatus()!.models.some(
                          (entry) =>
                            entry.state === "downloading" || entry.state === "downloading_runtime",
                        ))
                    }
                  >
                    <div class="flex flex-col gap-2 pt-1">
                      <For each={judgeStatus()!.models}>
                          {(model) => {
                            const isSelected = () =>
                              battenStore.state.settings.autoJudgeModelId === model.id;
                            const isActive = () =>
                              isSelected() && judgeStatus()?.resolvedBackend === "local";
                            const isStandbyFallback = () =>
                              isSelected() &&
                              judgeStatus()?.resolvedBackend === "api" &&
                              battenStore.state.settings.autoJudgeBackend === "auto";
                            const isDownloading = () =>
                              model.state === "downloading" || model.state === "downloading_runtime";
                            const progressPercent = () => {
                              if (!model.totalBytes || model.totalBytes <= 0) {
                                return 0;
                              }
                              return Math.min(100, Math.round((model.downloadedBytes / model.totalBytes) * 100));
                            };
                            return (
                              <div class="rounded-card border border-line bg-surface px-4 py-3 flex flex-col gap-2">
                                <div class="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3">
                                  <div class="flex flex-col gap-0.5 min-w-0 flex-1">
                                    <div class="flex items-baseline gap-2 min-w-0">
                                      <span class="text-[13.5px] font-medium text-fg batten-truncate-baseline">
                                        {model.name}
                                      </span>
                                      <span class="text-[11.5px] font-mono text-subtle shrink-0">
                                        {formatMegabytes(model.sizeBytes)}
                                      </span>
                                      <Show when={model.recommended}>
                                        <span class="text-[11.5px] font-medium text-ok shrink-0">
                                          Recommended
                                        </span>
                                      </Show>
                                      <Show when={isStandbyFallback()}>
                                        <span class="text-[11.5px] font-medium text-muted shrink-0">
                                          Fallback
                                        </span>
                                      </Show>
                                    </div>
                                    <span class="text-[12px] text-muted">{model.summary}</span>
                                    <Show when={model.error}>
                                      <span class="text-[12px] text-bad">{model.error}</span>
                                    </Show>
                                  </div>
                                  <div class="flex items-center gap-1.5 shrink-0">
                                    <Show when={isDownloading()}>
                                      <button
                                        type="button"
                                        onClick={() => void handleCancelJudgeDownload(model.id)}
                                        class="h-7 rounded-pill bg-surface-2 hover:bg-surface-hover px-3 text-[12px] font-medium text-fg transition-colors"
                                      >
                                        Cancel
                                      </button>
                                    </Show>
                                    <Show when={model.state === "available" || model.state === "error"}>
                                      <button
                                        type="button"
                                        onClick={() => void handleDownloadJudge(model.id)}
                                        class="h-7 rounded-pill bg-action text-action-fg hover:opacity-90 px-3 text-[12px] font-medium transition-opacity"
                                      >
                                        Download
                                      </button>
                                    </Show>
                                    <Show when={model.state === "downloaded"}>
                                      <button
                                        type="button"
                                        disabled={isActive()}
                                        onClick={() =>
                                          void updateJudgeSettingsAndRefresh({
                                            autoJudgeModelId: model.id,
                                            autoJudgeEnabled: true,
                                            autoJudgeBackend: "local",
                                          })
                                        }
                                        class={`h-7 rounded-pill px-3 text-[12px] font-medium transition-colors ${
                                          isActive()
                                            ? "bg-surface-2 text-ok"
                                            : "bg-action text-action-fg hover:opacity-90"
                                        }`}
                                      >
                                        {isActive() ? "Active" : "Use"}
                                      </button>
                                      <button
                                        type="button"
                                        aria-label={`Delete ${model.name}`}
                                        onClick={() => void handleDeleteJudgeModel(model.id)}
                                        class="w-7 h-7 rounded-control text-muted hover:text-bad hover:bg-bad/10 flex items-center justify-center transition-colors"
                                      >
                                        <TrashIcon class="w-3.5 h-3.5" />
                                      </button>
                                    </Show>
                                  </div>
                                </div>
                                <Show when={isDownloading()}>
                                  <div class="flex flex-col gap-1">
                                    <div class="h-1.5 w-full rounded-pill bg-surface-2 overflow-hidden">
                                      <div
                                        class="h-full rounded-pill bg-action transition-[width]"
                                        style={{ width: `${Math.max(3, progressPercent())}%` }}
                                      />
                                    </div>
                                    <span class="text-[11.5px] font-mono text-subtle">
                                      {model.state === "downloading_runtime"
                                        ? `Downloading llama.cpp runtime (${progressPercent()}%)`
                                        : `Downloading model (${formatMegabytes(model.downloadedBytes)} / ${formatMegabytes(model.totalBytes)})`}
                                    </span>
                                  </div>
                                </Show>
                              </div>
                            );
                          }}
                        </For>
                      </div>
                  </Show>
                </SettingsSection>

                <SettingsSection
                  title="Guard rules"
                  subtitle="Toggle Layer 2/3 guard checks enforced by batten."
                >
                  <For each={report().guardRules}>
                    {(rule) => {
                      const isEnabled = () =>
                        !battenStore.state.settings.disabledGuardRules.includes(rule.id);
                      return (
                        <SettingsRow title={rule.label} description={rule.description}>
                          <SwitchPill
                            checked={isEnabled()}
                            label={rule.label}
                            onToggle={() => void handleToggleGuardRule(rule.id)}
                          />
                        </SettingsRow>
                      );
                    }}
                  </For>
                </SettingsSection>

                <SettingsSection
                  title="Always-allow approvals"
                  subtitle="Commands and actions approved for automatic execution (e.g. prefix:git status, cmd:npm test, tool:read_file)."
                >
                  <div class="flex flex-wrap sm:flex-nowrap items-center gap-2 pb-2">
                    <input
                      type="text"
                      aria-label="New always-allow rule"
                      value={newAllowRuleDraft()}
                      placeholder="prefix:git status or cmd:npm test"
                      onInput={(event) => setNewAllowRuleDraft(event.currentTarget.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          void handleAddAlwaysAllowRule();
                        }
                      }}
                      class="flex-1 min-w-[200px] h-8 rounded-control border border-line bg-surface px-3 font-mono text-[12px] text-fg placeholder:text-subtle focus:outline-none focus:border-fg"
                    />
                    <button
                      type="button"
                      disabled={addingAllowRule() || newAllowRuleDraft().trim().length === 0}
                      onClick={() => void handleAddAlwaysAllowRule()}
                      class="h-8 rounded-pill bg-action text-action-fg px-3.5 text-[12px] font-medium hover:opacity-90 disabled:opacity-45 transition-opacity shrink-0"
                    >
                      {addingAllowRule() ? "Adding..." : "Add rule"}
                    </button>
                  </div>
                  <Show
                    when={report().alwaysAllowRules.length > 0}
                    fallback={
                      <div class="rounded-card border border-dashed border-line p-4 text-[12.5px] text-subtle">
                        No saved always-allow rules yet.
                      </div>
                    }
                  >
                    <div class="flex flex-col gap-2">
                      <div class="flex flex-col gap-1.5">
                        <For each={report().alwaysAllowRules}>
                          {(entry) => {
                            const isEditing = () => editingAllowRuleKey() === entry.key;
                            const isExpanded = () => Boolean(expandedAllowRuleKeys()[entry.key]);
                            const parsed = () => parseAlwaysAllowRuleDisplay(entry);
                            return (
                              <Show
                                when={!isEditing()}
                                fallback={
                                  <div class="rounded-control bg-surface-2/45 p-2.5 flex flex-wrap sm:flex-nowrap items-center gap-2">
                                    <input
                                      type="text"
                                      aria-label={`Edit rule ${entry.key}`}
                                      value={editingAllowRuleDraft()}
                                      onInput={(event) => setEditingAllowRuleDraft(event.currentTarget.value)}
                                      onKeyDown={(event) => {
                                        if (event.key === "Enter") {
                                          event.preventDefault();
                                          void handleSaveEditAlwaysAllowRule(entry.key);
                                        } else if (event.key === "Escape") {
                                          event.stopPropagation();
                                          setEditingAllowRuleKey(null);
                                          setEditingAllowRuleDraft("");
                                        }
                                      }}
                                      class="flex-1 min-w-[180px] h-8 rounded-control border border-line bg-surface px-3 font-mono text-[12px] text-fg focus:outline-none focus:border-fg"
                                    />
                                    <button
                                      type="button"
                                      disabled={
                                        savingAllowRuleEdit() ||
                                        editingAllowRuleDraft().trim().length === 0
                                      }
                                      onClick={() => void handleSaveEditAlwaysAllowRule(entry.key)}
                                      class="h-7 rounded-pill bg-action text-action-fg px-3 text-[12px] font-medium hover:opacity-90 disabled:opacity-45 transition-opacity shrink-0"
                                    >
                                      {savingAllowRuleEdit() ? "Saving..." : "Save"}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setEditingAllowRuleKey(null);
                                        setEditingAllowRuleDraft("");
                                      }}
                                      class="h-7 rounded-pill bg-surface-2 hover:bg-surface-hover px-3 text-[12px] font-medium text-fg transition-colors shrink-0"
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                }
                              >
                                <div class="rounded-control bg-surface-2/45 px-3 py-2 flex flex-col gap-2">
                                  <div class="flex items-center justify-between gap-3 min-w-0">
                                    <div class="flex-1 min-w-0 flex items-center gap-2">
                                      <span class="rounded-chip bg-surface-2 border border-line px-1.5 py-0.5 text-[10.5px] font-mono text-muted shrink-0">
                                        {parsed().scopeLabel}
                                      </span>
                                      <span
                                        title={parsed().fullPattern}
                                        class="font-mono text-[12px] text-fg truncate min-w-0"
                                      >
                                        {parsed().summaryText}
                                      </span>
                                      <Show when={parsed().isLong}>
                                        <button
                                          type="button"
                                          aria-expanded={isExpanded()}
                                          onClick={() =>
                                            setExpandedAllowRuleKeys((previous) => ({
                                              ...previous,
                                              [entry.key]: !previous[entry.key],
                                            }))
                                          }
                                          class="h-6 rounded-pill px-2 text-[11px] font-medium text-muted hover:text-fg hover:bg-surface-2 transition-colors shrink-0"
                                        >
                                          {isExpanded() ? "Less" : "More"}
                                        </button>
                                      </Show>
                                    </div>
                                    <div class="flex items-center gap-1.5 shrink-0">
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setEditingAllowRuleKey(entry.key);
                                          setEditingAllowRuleDraft(entry.key);
                                        }}
                                        class="h-7 rounded-pill bg-surface-2 hover:bg-surface-hover px-3 text-[12px] font-medium text-fg transition-colors"
                                      >
                                        Edit
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => void handleRevokeAlwaysAllow(entry.key)}
                                        class="h-7 rounded-pill bg-surface border border-line hover:bg-surface-2 px-3 text-[12px] font-medium text-bad transition-colors"
                                      >
                                        Revoke
                                      </button>
                                    </div>
                                  </div>
                                  <Show when={isExpanded()}>
                                    <div class="rounded-control bg-code-bg px-2.5 py-2 flex flex-col gap-1">
                                      <code class="font-mono text-[11.5px] text-fg break-all leading-relaxed">
                                        {parsed().fullPattern}
                                      </code>
                                      <span class="font-mono text-[10.5px] text-subtle break-all">
                                        Raw key: {entry.key}
                                      </span>
                                    </div>
                                  </Show>
                                </div>
                              </Show>
                            );
                          }}
                        </For>
                      </div>
                      <div class="flex justify-end pt-1">
                        <button
                          type="button"
                          onClick={() => void handleRevokeAlwaysAllow()}
                          class="h-8 rounded-pill bg-surface-2 hover:bg-surface-hover px-3.5 text-[12px] font-medium text-fg transition-colors"
                        >
                          Clear all ({report().alwaysAllowRules.length})
                        </button>
                      </div>
                    </div>
                  </Show>
                </SettingsSection>
              </div>
            )}
          </Show>
        </Show>

        <Show when={battenStore.state.settingsTab === "memory"}>
          <MemoryLearningSettingsTab
            activeProjectDirectory={(() => {
              const thread = battenStore.state.threads.find(
                (entry) => entry.id === battenStore.state.activeThreadId,
              );
              return thread && !battenStore.isScratchDirectory(thread.workingDirectory)
                ? resolveProjectDisplayDirectory(thread.workingDirectory)
                : "";
            })()}
            sidepanelMount={memorySidepanelHost()}
            onSidepanelOpenChange={setMemorySidepanelOpen}
          />
        </Show>

        <Show when={battenStore.state.settingsTab === "environments"}>
          <div class="flex flex-wrap items-center justify-between gap-4">
            <div class="flex flex-col gap-1">
              <h1 class="text-[22px] font-medium tracking-tight text-fg">Environments</h1>
              <p class="text-[13px] text-muted">
                Customize your default shell, guard binary, CLI tool paths, and environment variables.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void refreshEnvironments()}
              class="rounded-pill bg-surface-2 hover:bg-surface-hover text-fg px-3.5 py-2 text-[13px] font-medium flex items-center gap-1.5 transition-colors"
            >
              <RetryIcon class="w-3.5 h-3.5" />
              <span>Refresh</span>
            </button>
          </div>
          <Show
            when={!environmentsLoading() && environmentReport()}
            fallback={
              <div class="flex flex-col gap-2" aria-busy="true">
                <div class="h-14 rounded-card batten-skeleton-bar" />
                <div class="h-14 rounded-card batten-skeleton-bar" />
              </div>
            }
          >
            {(report) => (
              <div class="flex flex-col gap-6">
                <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] font-mono text-muted">
                  <span>{report().platform} / {report().arch}</span>
                  <span>{report().activeProvidersCount} enabled providers</span>
                </div>

                <SettingsSection title="Execution runtime">
                  <SettingsRow
                    title="Default shell"
                    description={`Active executable: ${report().shell}`}
                  >
                    <SelectControl
                      ariaLabel="Default shell"
                      value={battenStore.state.settings.defaultShell}
                      onChange={(value) => {
                        void battenStore
                          .updateSettings({ defaultShell: value as DefaultShell })
                          .then(() => refreshEnvironments());
                      }}
                      options={(report().availableShells ?? []).map((option) => ({
                        value: option.id,
                        label: option.available ? option.label : `${option.label} (missing)`,
                      }))}
                    />
                  </SettingsRow>
                  <SettingsRow
                    title="batten-exec guard"
                    description={
                      report().guardBinaryOverride
                        ? `Custom path: ${report().guardBinaryOverride}`
                        : (report().guardBinaryPath || "Native Rust command isolation and policy guard.")
                    }
                  >
                    <span
                      class={`text-[12px] font-medium mr-1 ${
                        !battenStore.state.settings.useNativeGuard
                          ? "text-muted"
                          : report().guardAvailable
                            ? "text-ok"
                            : "text-bad"
                      }`}
                    >
                      {!battenStore.state.settings.useNativeGuard
                        ? "Disabled"
                        : report().guardAvailable
                          ? "Available"
                          : "Missing"}
                    </span>
                    <button
                      type="button"
                      aria-label="Edit guard binary path"
                      onClick={() => {
                        const next = !editingGuardPath();
                        setEditingGuardPath(next);
                        if (next) {
                          setGuardPathDraft(report().guardBinaryOverride ?? "");
                        }
                      }}
                      class="h-6 px-2.5 rounded-pill text-[11.5px] font-medium text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
                    >
                      Path
                    </button>
                    <SwitchPill
                      checked={battenStore.state.settings.useNativeGuard}
                      label="Enable batten-exec guard"
                      onToggle={() => {
                        void battenStore
                          .updateSettings({
                            useNativeGuard: !battenStore.state.settings.useNativeGuard,
                          })
                          .then(() => refreshEnvironments());
                      }}
                    />
                  </SettingsRow>
                  <Show when={editingGuardPath()}>
                    <div class="flex items-center gap-2 pb-2">
                      <input
                        type="text"
                        value={guardPathDraft()}
                        placeholder="Leave empty for bundled guard binary"
                        onInput={(event) => setGuardPathDraft(event.currentTarget.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            void handleSaveGuardPath();
                          }
                        }}
                        class="flex-1 min-w-0 h-8 rounded-control border border-line bg-surface px-3 font-mono text-[12px] text-fg focus:outline-none focus:border-fg"
                      />
                      <button
                        type="button"
                        onClick={() => void handleSaveGuardPath()}
                        class="h-8 rounded-pill bg-action text-action-fg px-3.5 text-[12px] font-medium hover:opacity-90 transition-opacity"
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setGuardPathDraft("");
                          void handleSaveGuardPath();
                        }}
                        class="h-8 rounded-pill bg-surface-2 hover:bg-surface-hover px-3 text-[12px] font-medium text-fg transition-colors"
                      >
                        Reset
                      </button>
                    </div>
                  </Show>
                </SettingsSection>

                <SettingsSection
                  title="Language servers (Auto-LSP)"
                  subtitle="Lazy-started automatically for instant post-edit diagnostics and code navigation."
                >
                  <For each={report().lspServers ?? []}>
                    {(server) => (
                      <SettingsRow
                        title={server.label}
                        description={
                          server.available
                            ? `${server.executablePath ?? "Detected"} (${server.extensions.join(", ")})`
                            : `Install: ${server.installHint}`
                        }
                      >
                        <span
                          class={`text-[12px] font-medium whitespace-nowrap ${
                            server.running || server.available
                              ? "text-ok"
                              : "text-muted"
                          }`}
                        >
                          {server.running
                            ? `Running (${server.avgLatencyMs} ms)`
                            : server.available
                              ? "Available"
                              : "Not installed"}
                        </span>
                      </SettingsRow>
                    )}
                  </For>
                </SettingsSection>

                <SettingsSection
                  title="CLI tool paths"
                  subtitle="Override detected binary locations when multiple versions are installed."
                >
                  <For each={report().tools}>
                    {(tool) => {
                      const isEditing = () => editingToolName() === tool.name;
                      return (
                        <div class="flex flex-col">
                          <SettingsRow
                            title={tool.name}
                            description={tool.path || "Not found in PATH"}
                          >
                            <span
                              class={`text-[12px] font-medium ${
                                tool.available ? "text-ok" : "text-bad"
                              }`}
                            >
                              {tool.overridePath
                                ? tool.available
                                  ? "Custom"
                                  : "Missing"
                                : tool.available
                                  ? "Ready"
                                  : "Missing"}
                            </span>
                            <button
                              type="button"
                              aria-label={`Override path for ${tool.name}`}
                              onClick={() => {
                                if (isEditing()) {
                                  setEditingToolName(null);
                                  setToolOverrideDraft("");
                                } else {
                                  setEditingToolName(tool.name);
                                  setToolOverrideDraft(tool.overridePath ?? tool.detectedPath ?? "");
                                }
                              }}
                              class="w-7 h-7 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
                            >
                              <EditIcon class="w-3.5 h-3.5" />
                            </button>
                          </SettingsRow>
                          <Show when={isEditing()}>
                            <div class="flex items-center gap-2 pb-2">
                              <input
                                type="text"
                                value={toolOverrideDraft()}
                                placeholder={`Path to ${tool.name} executable`}
                                onInput={(event) => setToolOverrideDraft(event.currentTarget.value)}
                                onKeyDown={(event) => {
                                  if (event.key === "Enter") {
                                    event.preventDefault();
                                    void handleSaveToolOverride(tool.name);
                                  }
                                }}
                                class="flex-1 min-w-0 h-8 rounded-control border border-line bg-surface px-3 font-mono text-[12px] text-fg focus:outline-none focus:border-fg"
                              />
                              <button
                                type="button"
                                onClick={() => void handleSaveToolOverride(tool.name)}
                                class="h-8 rounded-pill bg-action text-action-fg px-3.5 text-[12px] font-medium hover:opacity-90 transition-opacity"
                              >
                                Save
                              </button>
                              <Show when={tool.overridePath}>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setToolOverrideDraft("");
                                    void handleSaveToolOverride(tool.name);
                                  }}
                                  class="h-8 rounded-pill bg-surface-2 hover:bg-surface-hover px-3 text-[12px] font-medium text-fg transition-colors"
                                >
                                  Reset
                                </button>
                              </Show>
                            </div>
                          </Show>
                        </div>
                      );
                    }}
                  </For>
                </SettingsSection>

                <SettingsSection
                  title="Environment variables"
                  subtitle="Passed to shell commands and local terminal runs."
                >
                  <Show when={Object.keys(battenStore.state.settings.customEnvVars ?? {}).length > 0}>
                    <div class="flex flex-col gap-1 pb-2">
                      <For each={Object.entries(battenStore.state.settings.customEnvVars ?? {})}>
                        {([key, value]) => (
                          <SettingsRow title={key} description={value}>
                            <button
                              type="button"
                              aria-label={`Remove ${key}`}
                              onClick={() => void handleRemoveEnvVar(key)}
                              class="h-7 rounded-pill bg-surface-2 hover:bg-bad/10 hover:text-bad px-3 text-[12px] font-medium text-muted transition-colors"
                            >
                              Remove
                            </button>
                          </SettingsRow>
                        )}
                      </For>
                    </div>
                  </Show>
                  <div class="flex flex-col gap-1 pt-1">
                    <div class="flex flex-wrap sm:flex-nowrap items-center gap-2">
                      <input
                        type="text"
                        aria-label="Environment variable name"
                        aria-invalid={Boolean(envKeyValidationError())}
                        value={newEnvKey()}
                        placeholder="KEY"
                        onInput={(event) => setNewEnvKey(event.currentTarget.value)}
                        class="w-36 h-8 rounded-control border border-line bg-surface px-3 font-mono text-[12px] text-fg focus:outline-none focus:border-fg"
                      />
                      <input
                        type="text"
                        aria-label="Environment variable value"
                        value={newEnvValue()}
                        placeholder="value"
                        onInput={(event) => setNewEnvValue(event.currentTarget.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" && canAddEnvVar()) {
                            event.preventDefault();
                            void handleAddEnvVar();
                          }
                        }}
                        class="flex-1 min-w-[140px] h-8 rounded-control border border-line bg-surface px-3 font-mono text-[12px] text-fg focus:outline-none focus:border-fg"
                      />
                      <button
                        type="button"
                        disabled={!canAddEnvVar()}
                        onClick={() => void handleAddEnvVar()}
                        class="h-8 rounded-pill bg-action text-action-fg px-3.5 text-[12px] font-medium hover:opacity-90 disabled:opacity-45 transition-opacity shrink-0"
                      >
                        Add
                      </button>
                    </div>
                    <Show when={envKeyValidationError()}>
                      {(message) => (
                        <p class="text-[11.5px] text-bad">{message()}</p>
                      )}
                    </Show>
                  </div>
                </SettingsSection>
              </div>
            )}
          </Show>
        </Show>

        <Show when={battenStore.state.settingsTab === "storage"}>
          <div class="flex flex-col gap-1">
            <h1 class="text-[22px] font-medium tracking-tight text-fg">Data &amp; Storage</h1>
            <p class="text-[13px] text-muted">
              Manage archived threads, local SQLite storage, and daemon diagnostics.
            </p>
          </div>

          <SettingsSection title="Local storage">
            <SettingsRow title="Active threads" description="Stored locally in SQLite WAL with zstd compression.">
              <span class="font-mono text-[13px] text-fg">{activeThreads().length}</span>
            </SettingsRow>
            <SettingsRow
              title="Database maintenance"
              description={
                compactFeedback()
                  ? `Compacted SQLite database (${compactFeedback()}).`
                  : "Reclaim unused space in the local SQLite database or export all conversations."
              }
            >
              <button
                type="button"
                disabled={compactingStorage()}
                onClick={() => void handleCompactStorage()}
                class="h-8 rounded-pill bg-surface border border-line hover:bg-surface-2 disabled:opacity-50 px-3 text-[12.5px] font-medium text-fg transition-colors shrink-0"
              >
                {compactingStorage() ? "Compacting..." : "Compact storage"}
              </button>
              <button
                type="button"
                disabled={exportingData()}
                onClick={() => void handleExportAllData()}
                class="h-8 rounded-pill bg-action text-action-fg hover:opacity-90 disabled:opacity-50 px-3 text-[12.5px] font-medium transition-opacity shrink-0"
              >
                {exportingData() ? "Exporting..." : "Export all threads (JSON)"}
              </button>
            </SettingsRow>
          </SettingsSection>

          <SettingsSection
            title="Archived threads"
            subtitle={
              archivedThreads().length > 0
                ? `${archivedThreads().length} hidden from sidebar until restored.`
                : "Hidden from sidebar until restored."
            }
          >
            <Show
              when={archivedThreads().length > 0}
              fallback={
                <div class="rounded-card border border-dashed border-line p-4 text-[13px] text-muted">
                  No archived threads.
                </div>
              }
            >
              <For each={archivedThreads()}>
                {(thread) => (
                  <SettingsRow
                    title={thread.title}
                    description={basenameOfPath(resolveProjectDisplayDirectory(thread.workingDirectory))}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        void battenStore
                          .handleThreadPatch(thread.id, { archived: false })
                          .then(() => battenStore.showToast("Thread restored"))
                      }
                      class="h-7 rounded-pill bg-surface border border-line hover:bg-surface-2 px-3 text-[12px] font-medium text-fg transition-colors"
                    >
                      Restore
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete ${thread.title}`}
                      onClick={() => battenStore.confirmDeleteThread(thread.id)}
                      class="w-7 h-7 rounded-control text-muted hover:text-bad hover:bg-bad/5 flex items-center justify-center transition-colors"
                    >
                      <TrashIcon class="w-3.5 h-3.5" />
                    </button>
                  </SettingsRow>
                )}
              </For>
            </Show>
          </SettingsSection>

          <SettingsSection
            title="Daemon & Diagnostics"
            subtitle="Live status for the connected local daemon."
            action={
              <div class="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void copyDiagnosticsReport()}
                  class="h-8 rounded-pill bg-surface-2 hover:bg-surface-hover text-fg px-3 text-[12.5px] font-medium flex items-center gap-1.5 transition-colors shrink-0"
                >
                  <CopyIcon class="w-3.5 h-3.5" />
                  <span>Copy diagnostics</span>
                </button>
                <button
                  type="button"
                  onClick={() => void battenStore.refreshConnectionStatus()}
                  class="h-8 rounded-pill bg-surface border border-line hover:bg-surface-2 text-fg px-3 text-[12.5px] font-medium flex items-center gap-1.5 transition-colors shrink-0"
                >
                  <RetryIcon class="w-3.5 h-3.5" />
                  <span>Refresh</span>
                </button>
              </div>
            }
          >
            <SettingsRow title="Connection status">
              <span
                class={`text-[13px] font-medium ${
                  battenStore.state.connectionState === "connected" ? "text-ok" : "text-warn"
                }`}
              >
                {battenStore.state.connectionState === "connected" ? "Connected" : "Reconnecting"}
              </span>
            </SettingsRow>
            <SettingsRow title="Host">
              <span class="font-mono text-[12.5px] text-fg select-text">
                {typeof window !== "undefined" ? window.location.origin : "127.0.0.1"}
              </span>
            </SettingsRow>
            <SettingsRow title="Version">
              <span class="font-mono text-[12.5px] text-fg select-text">
                {battenStore.state.health?.version ?? "unknown"}
              </span>
            </SettingsRow>
            <SettingsRow title="Safety guard">
              <span class="font-mono text-[12.5px] text-fg">
                {battenStore.state.health?.guardAvailable ? "Active" : "Unavailable"}
              </span>
            </SettingsRow>
            <SettingsRow title="Guard latency (p50 / p95)">
              <span class="font-mono text-[12.5px] text-fg">
                {formatGuardLatency(battenStore.state.metrics)}
              </span>
            </SettingsRow>
            <SettingsRow title="Active / Hibernated sessions">
              <span class="font-mono text-[12.5px] text-fg">
                {battenStore.state.metrics?.activeInstances ?? 0} / {battenStore.state.metrics?.hibernatedSessions ?? 0}
              </span>
            </SettingsRow>
          </SettingsSection>
        </Show>
      </div>

      <MasterDetailDialog
        dialogRef={(element) => {
          providerDialogRef = element;
        }}
        titleId="provider-modal-title"
        title={
          editingProviderId()
            ? `Edit ${editingProviderName() || "provider"}`
            : TEMPLATE_PRESETS[templateChoice()].label
        }
        subtitle={
          TEMPLATE_PRESETS[templateChoice()].defaultDriver === "native-llm"
            ? TEMPLATE_PRESETS[templateChoice()].defaultApiFormat === "anthropic"
              ? "Anthropic Messages HTTP endpoint"
              : "OpenAI-compatible HTTP endpoint"
            : "Local CLI agent subprocess"
        }
        headerLeading={
          <ProviderLogo
            brand={TEMPLATE_PRESETS[templateChoice()].brand}
            class="w-4 h-4 text-fg shrink-0"
          />
        }
        dialogSizeClass={editingProviderId() ? "w-[540px]" : "w-[700px] sm:h-[500px]"}
        showSidebar={!editingProviderId()}
        onClose={() => closeProviderModal()}
        sidebar={
          <>
              <div class="px-2 pb-0.5 text-[13px] font-medium text-fg hidden sm:block">
                Add provider
              </div>
              <div class="flex sm:flex-col gap-1 sm:gap-0.5 shrink-0">
                <span
                  class="hidden sm:block px-2 pb-1 text-[11px] font-medium text-subtle"
                  title="Local CLI coding agent tools run as subprocesses on your machine"
                >
                  CLI agents
                </span>
                {(["antigravity", "codex", "claude"] as TemplateChoice[]).map((choice) => (
                  <button
                    type="button"
                    aria-pressed={templateChoice() === choice}
                    onClick={() => selectTemplate(choice)}
                    class={`w-auto sm:w-full px-2.5 py-1.5 rounded-control flex items-center gap-2 text-[12.5px] whitespace-nowrap transition-colors text-left ${
                      templateChoice() === choice
                        ? "bg-surface text-fg font-medium shadow-viewport"
                        : "text-muted hover:text-fg hover:bg-surface-hover"
                    }`}
                  >
                    <ProviderLogo
                      brand={TEMPLATE_PRESETS[choice].brand}
                      class="w-3.5 h-3.5 shrink-0"
                    />
                    <span>{TEMPLATE_PRESETS[choice].label}</span>
                  </button>
                ))}
              </div>
              <div class="flex sm:flex-col gap-1 sm:gap-0.5 shrink-0">
                <span class="hidden sm:block px-2 pb-1 text-[11px] font-medium text-subtle">
                  API &amp; local
                </span>
                {(["openai", "anthropic", "openmath", "local"] as TemplateChoice[]).map((choice) => (
                  <button
                    type="button"
                    aria-pressed={templateChoice() === choice}
                    onClick={() => selectTemplate(choice)}
                    class={`w-auto sm:w-full px-2.5 py-1.5 rounded-control flex items-center gap-2 text-[12.5px] whitespace-nowrap transition-colors text-left ${
                      templateChoice() === choice
                        ? "bg-surface text-fg font-medium shadow-viewport"
                        : "text-muted hover:text-fg hover:bg-surface-hover"
                    }`}
                  >
                    <ProviderLogo
                      brand={TEMPLATE_PRESETS[choice].brand}
                      class="w-3.5 h-3.5 shrink-0"
                    />
                    <span>{TEMPLATE_PRESETS[choice].label}</span>
                  </button>
                ))}
              </div>
            </>
        }
        footerLeading={
          <>
            <Show when={validationError()}>
              {(message) => <div class="text-bad truncate" title={message()}>{message()}</div>}
            </Show>
            <Show when={!validationError() && testResult()}>
              {(result) => (
                <div
                  class={`truncate ${result().ok ? "text-ok" : "text-bad"}`}
                  title={result().message}
                >
                  {result().message}
                </div>
              )}
            </Show>
          </>
        }
        footerActions={
          <>
            <button
              type="button"
              onClick={() => closeProviderModal()}
              class="rounded-pill bg-surface-2 hover:bg-surface-hover text-fg px-3.5 py-1.5 text-[12.5px] font-medium transition-colors"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={testing() || !canSubmitProviderForm()}
              onClick={() => void handleTest()}
              class="rounded-pill bg-surface-2 hover:bg-surface-hover disabled:opacity-50 text-fg px-3.5 py-1.5 text-[12.5px] font-medium transition-colors"
            >
              {testing() ? "Testing..." : "Test connection"}
            </button>
            <button
              type="button"
              disabled={saving() || testing() || !canSubmitProviderForm()}
              onClick={() => void handleSave()}
              class="rounded-pill bg-action text-action-fg disabled:opacity-50 px-4 py-1.5 text-[12.5px] font-medium hover:opacity-90 transition-opacity"
            >
              {saving() ? "Saving..." : "Save"}
            </button>
          </>
        }
      >
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
          <div class="flex flex-col gap-1.5">
            <label for="provider-name-input" class="text-[12px] font-medium text-muted">
              Name
            </label>
            <input
              id="provider-name-input"
              name="batten-provider-name"
              ref={providerNameInputRef}
              type="text"
              required
              aria-invalid={Boolean(providerNameError())}
              autocomplete="off"
              spellcheck={false}
              value={formName()}
              onInput={(event) => {
                setFormName(event.currentTarget.value);
                setValidationError(null);
              }}
              class="h-9 rounded-control border border-line bg-surface px-3 text-[13px] text-fg focus:outline-none focus:border-fg"
            />
            <Show when={providerNameError()}>
              {(message) => <p class="text-[11.5px] text-bad">{message()}</p>}
            </Show>
          </div>
          <div class="flex flex-col gap-1.5">
            <label for="provider-model-input" class="text-[12px] font-medium text-muted">
              Default model
            </label>
            <input
              id="provider-model-input"
              name="batten-provider-model"
              type="text"
              required
              aria-invalid={Boolean(providerModelError())}
              autocomplete="off"
              spellcheck={false}
              value={formModel()}
              onInput={(event) => {
                setFormModel(event.currentTarget.value);
                setValidationError(null);
              }}
              class="h-9 rounded-control border border-line bg-surface px-3 text-[13px] text-fg focus:outline-none focus:border-fg"
            />
            <Show when={providerModelError()}>
              {(message) => <p class="text-[11.5px] text-bad">{message()}</p>}
            </Show>
          </div>
          <div class="sm:col-span-2 flex flex-col gap-1.5">
            <label for="provider-target-input" class="text-[12px] font-medium text-muted">
              {TEMPLATE_PRESETS[templateChoice()].defaultDriver === "native-llm"
                ? "API base URL"
                : "CLI command"}
            </label>
            <input
              id="provider-target-input"
              name="batten-provider-target"
              type={TEMPLATE_PRESETS[templateChoice()].defaultDriver === "native-llm" ? "url" : "text"}
              required
              aria-invalid={Boolean(providerTargetError())}
              autocomplete="off"
              spellcheck={false}
              value={formTarget()}
              onInput={(event) => {
                setFormTarget(event.currentTarget.value);
                setValidationError(null);
              }}
              class="h-9 rounded-control border border-line bg-surface px-3 font-mono text-[12.5px] text-fg focus:outline-none focus:border-fg"
            />
            <Show when={providerTargetError()}>
              {(message) => <p class="text-[11.5px] text-bad">{message()}</p>}
            </Show>
          </div>
          <Show when={TEMPLATE_PRESETS[templateChoice()].defaultDriver === "native-llm"}>
            <div class="flex flex-col gap-1.5">
              <label
                for="provider-envkey-input"
                class="text-[12px] font-medium text-muted"
                title="Environment variable name read from your environment or secrets.env"
              >
                Env variable
              </label>
              <input
                id="provider-envkey-input"
                name="batten-provider-envkey"
                type="text"
                autocomplete="off"
                spellcheck={false}
                value={formApiKeyEnv()}
                placeholder="Optional for local Ollama"
                onInput={(event) => setFormApiKeyEnv(event.currentTarget.value)}
                class="h-9 rounded-control border border-line bg-surface px-3 font-mono text-[12px] text-fg focus:outline-none focus:border-fg"
              />
            </div>
            <div class="flex flex-col gap-1.5">
              <label
                for="provider-secret-input"
                class="text-[12px] font-medium text-muted"
                title="Paste an API key directly (encrypted locally in secrets.env)"
              >
                API key
              </label>
              <input
                id="provider-secret-input"
                name="batten-provider-api-key"
                type="password"
                autocomplete="new-password"
                spellcheck={false}
                value={formApiKeySecret()}
                placeholder={(() => {
                  const activeId = editingProviderId();
                  const status = activeId
                    ? (battenStore.state.providers?.statuses ?? []).find(
                        (entry) => entry.profile.id === activeId,
                      )
                    : null;
                  if (status && !status.missingEnvKey && formApiKeyEnv().trim()) {
                    return "Saved (blank to keep)";
                  }
                  return templateChoice() === "openmath" ? "Paste nuc_ak_... key" : "Paste API key";
                })()}
                onInput={(event) => setFormApiKeySecret(event.currentTarget.value)}
                class="h-9 rounded-control border border-line bg-surface px-3 font-mono text-[12px] text-fg focus:outline-none focus:border-fg"
              />
            </div>
            <p class="sm:col-span-2 text-[11.5px] text-subtle">
              API key (paste directly) OR Env variable name (read from environment). Leave both blank for local servers.
            </p>
          </Show>
          <Show when={templateChoice() === "openmath"}>
            <div class="sm:col-span-2 flex flex-col gap-1.5">
              <label for="provider-platform-key-input" class="text-[12px] font-medium text-muted">
                Platform key (optional, for team quota)
              </label>
              <input
                id="provider-platform-key-input"
                name="batten-provider-platform-key"
                type="password"
                autocomplete="new-password"
                spellcheck={false}
                value={formPlatformKeySecret()}
                placeholder={
                  battenStore.state.providers?.platformKeyConfigured
                    ? "Saved (blank to keep)"
                    : "Paste nuc_oc_... key"
                }
                onInput={(event) => setFormPlatformKeySecret(event.currentTarget.value)}
                class="h-9 rounded-control border border-line bg-surface px-3 font-mono text-[12px] text-fg focus:outline-none focus:border-fg"
              />
              <p class="text-[11.5px] text-subtle">
                Open Math OS is a hosted model router (os.openmathmodel.org). Create API keys in Settings -&gt; API keys; keys stay encrypted locally in secrets.env.
              </p>
            </div>
          </Show>
          <Show when={TEMPLATE_PRESETS[templateChoice()].defaultDriver === "native-llm"}>
            <div class="sm:col-span-2 flex items-center justify-between gap-3 pt-1">
              <div class="flex flex-col gap-0.5">
                <span class="text-[12px] font-medium text-muted">Edit format</span>
                <span class="text-[11px] text-subtle">
                  Auto enables hashline anchors (content-hashed line numbers for reliable edits) on local/small models (swage, ollama, llamacpp).
                </span>
              </div>
              <SelectControl
                ariaLabel="Edit format"
                value={formEditFormat()}
                onChange={(value) => setFormEditFormat(value as "auto" | "search_replace" | "hashline")}
                options={[
                  { value: "auto", label: "Auto" },
                  { value: "search_replace", label: "Search & Replace" },
                  { value: "hashline", label: "Hashline" },
                ]}
              />
            </div>
          </Show>
        </div>

        <Show when={editingProviderHint()}>
          {(hint) => (
            <div class="rounded-control bg-surface-2/80 px-3 py-2 text-[12px] text-muted">
              {hint()}
            </div>
          )}
        </Show>
      </MasterDetailDialog>

      <MasterDetailDialog
        dialogRef={(element) => {
          mcpDialogRef = element;
        }}
        ariaLabel={editingMcpName() ? `Edit ${editingMcpName()}` : "Add MCP server"}
        title={mcpFormTransport() === "stdio" ? "Stdio command" : "HTTP URL"}
        subtitle={`Saved to ${battenStore.state.mcpDrift?.canonicalPath ?? "~/.batten/mcp.json"} and hot-reloaded automatically.`}
        headerLeading={
          mcpFormTransport() === "stdio" ? (
            <TerminalIcon class="w-4 h-4 text-fg shrink-0" />
          ) : (
            <GlobeIcon class="w-4 h-4 text-fg shrink-0" />
          )
        }
        sidebarWidthClass="sm:w-[192px]"
        dialogSizeClass="w-[660px] sm:h-[460px]"
        onClose={() => closeMcpModal()}
        sidebar={
          <>
            <div class="px-2 pb-0.5 text-[13px] font-medium text-fg hidden sm:block">
              {editingMcpName() ? "Edit server" : "Add MCP server"}
            </div>
            <div class="flex sm:flex-col gap-1 sm:gap-0.5 shrink-0">
              <span class="hidden sm:block px-2 pb-1 text-[11px] font-medium text-subtle">
                Transport
              </span>
              <button
                type="button"
                aria-pressed={mcpFormTransport() === "stdio"}
                onClick={() => {
                  setMcpFormTransport("stdio");
                  setMcpFormError(null);
                }}
                class={`w-auto sm:w-full px-2.5 py-1.5 rounded-control flex items-center gap-2 text-[12.5px] whitespace-nowrap transition-colors text-left ${
                  mcpFormTransport() === "stdio"
                    ? "bg-surface text-fg font-medium shadow-viewport"
                    : "text-muted hover:text-fg hover:bg-surface-hover"
                }`}
              >
                <TerminalIcon class="w-3.5 h-3.5 shrink-0" />
                <span>Stdio command</span>
              </button>
              <button
                type="button"
                aria-pressed={mcpFormTransport() === "http"}
                onClick={() => {
                  setMcpFormTransport("http");
                  setMcpFormError(null);
                }}
                class={`w-auto sm:w-full px-2.5 py-1.5 rounded-control flex items-center gap-2 text-[12.5px] whitespace-nowrap transition-colors text-left ${
                  mcpFormTransport() === "http"
                    ? "bg-surface text-fg font-medium shadow-viewport"
                    : "text-muted hover:text-fg hover:bg-surface-hover"
                }`}
              >
                <GlobeIcon class="w-3.5 h-3.5 shrink-0" />
                <span>HTTP URL</span>
              </button>
            </div>
          </>
        }
        footerLeading={
          <Show when={mcpFormError()}>
            {(message) => <div class="text-bad truncate" title={message()}>{message()}</div>}
          </Show>
        }
        footerActions={
          <>
            <button
              type="button"
              onClick={() => closeMcpModal()}
              class="rounded-pill bg-surface-2 hover:bg-surface-hover text-fg px-3.5 py-1.5 text-[12.5px] font-medium transition-colors"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={savingMcp() || !canSubmitMcpForm()}
              onClick={() => void handleSaveMcp()}
              class="rounded-pill bg-action text-action-fg disabled:opacity-50 px-4 py-1.5 text-[12.5px] font-medium hover:opacity-90 transition-opacity"
            >
              {savingMcp() ? "Saving..." : "Save"}
            </button>
          </>
        }
      >
        <div class="flex flex-col gap-3">
          <div class="flex flex-col gap-1.5">
            <label for="mcp-name-input" class="text-[12px] font-medium text-muted">
              Server name
            </label>
            <input
              ref={mcpNameInputRef}
              id="mcp-name-input"
              type="text"
              required
              disabled={Boolean(editingMcpName())}
              aria-invalid={Boolean(mcpFormTouched() && mcpNameError())}
              value={mcpFormName()}
              placeholder="e.g. context7"
              onInput={(event) => {
                setMcpFormName(event.currentTarget.value);
                setMcpFormTouched(true);
                setMcpFormError(null);
              }}
              onBlur={() => setMcpFormTouched(true)}
              class="h-9 rounded-control border border-line bg-surface px-3 font-mono text-[12.5px] text-fg disabled:opacity-60 focus:outline-none focus:border-fg"
            />
            <Show when={mcpFormTouched() && mcpNameError()}>
              {(message) => <p class="text-[11.5px] text-bad">{message()}</p>}
            </Show>
          </div>

          <Show
            when={mcpFormTransport() === "stdio"}
            fallback={
              <div class="flex flex-col gap-1.5">
                <label for="mcp-url-input" class="text-[12px] font-medium text-muted">
                  Endpoint URL
                </label>
                <input
                  id="mcp-url-input"
                  type="url"
                  required
                  aria-invalid={Boolean((mcpFormTouched() || mcpFormUrl().trim().length > 0) && mcpUrlError())}
                  value={mcpFormUrl()}
                  placeholder="https://mcp.example.com/sse"
                  onInput={(event) => {
                    setMcpFormUrl(event.currentTarget.value);
                    setMcpFormTouched(true);
                    setMcpFormError(null);
                  }}
                  onBlur={() => setMcpFormTouched(true)}
                  class="h-9 rounded-control border border-line bg-surface px-3 font-mono text-[12.5px] text-fg focus:outline-none focus:border-fg"
                />
                <Show when={(mcpFormTouched() || mcpFormUrl().trim().length > 0) && mcpUrlError()}>
                  {(message) => <p class="text-[11.5px] text-bad">{message()}</p>}
                </Show>
              </div>
            }
          >
            <div class="flex flex-col gap-1.5">
              <label for="mcp-command-input" class="text-[12px] font-medium text-muted">
                Command
              </label>
              <input
                id="mcp-command-input"
                type="text"
                required
                aria-invalid={Boolean(mcpFormTouched() && mcpCommandError())}
                value={mcpFormCommand()}
                placeholder="npx.cmd"
                onInput={(event) => {
                  setMcpFormCommand(event.currentTarget.value);
                  setMcpFormTouched(true);
                  setMcpFormError(null);
                }}
                onBlur={() => setMcpFormTouched(true)}
                class="h-9 rounded-control border border-line bg-surface px-3 font-mono text-[12.5px] text-fg focus:outline-none focus:border-fg"
              />
              <Show when={mcpFormTouched() && mcpCommandError()}>
                {(message) => <p class="text-[11.5px] text-bad">{message()}</p>}
              </Show>
            </div>
            <div class="flex flex-col gap-1.5">
              <label for="mcp-args-input" class="text-[12px] font-medium text-muted">
                Arguments (space-separated)
              </label>
              <input
                id="mcp-args-input"
                type="text"
                value={mcpFormArgs()}
                placeholder="-y @upstash/context7-mcp"
                onInput={(event) => setMcpFormArgs(event.currentTarget.value)}
                class="h-9 rounded-control border border-line bg-surface px-3 font-mono text-[12.5px] text-fg focus:outline-none focus:border-fg"
              />
            </div>
          </Show>

          <Show
            when={mcpFormTransport() === "stdio"}
            fallback={
              <p class="text-[12px] text-muted">
                Environment variables apply to stdio servers only.
              </p>
            }
          >
            <div class="flex flex-col gap-1.5">
              <label for="mcp-env-input" class="text-[12px] font-medium text-muted">
                Environment variables (optional, KEY=VALUE per line)
              </label>
              <textarea
                id="mcp-env-input"
                rows={2}
                value={mcpFormEnv()}
                placeholder="API_KEY=your_value"
                onInput={(event) => setMcpFormEnv(event.currentTarget.value)}
                class="rounded-control border border-line bg-surface px-3 py-2 font-mono text-[12px] text-fg focus:outline-none focus:border-fg resize-y"
              />
            </div>
          </Show>

          <div class="flex items-center justify-between gap-3 pt-1">
            <span class="text-[12.5px] text-fg">Enabled</span>
            <SwitchPill
              checked={mcpFormEnabled()}
              label="Enable MCP server"
              onToggle={() => setMcpFormEnabled((previous) => !previous)}
            />
          </div>
        </div>
      </MasterDetailDialog>
    </main>
    <div
      ref={setMemorySidepanelHost}
      data-memory-sidepanel-host="true"
      class={
        memorySidepanelOpen() && battenStore.state.settingsTab === "memory"
          ? "flex-1 md:flex-none md:w-[380px] lg:w-[420px] shrink-0 flex min-w-0 min-h-0 [&>div]:flex [&>div]:flex-1 [&>div]:min-w-0 [&>div]:min-h-0"
          : "hidden"
      }
    />
    </div>
  );
}
