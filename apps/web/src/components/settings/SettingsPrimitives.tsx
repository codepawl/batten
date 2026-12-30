import { createRoot, createSignal, type JSX, Show } from "solid-js";
import type { ShortcutCategory } from "../../lib/shortcuts";
import type {
  DaemonMetrics,
  ExecutionMode,
  JudgeTestResult,
  McpProbeResult,
  QuotaBucket,
  ReasoningEffort,
  RuntimeProfile,
  SettingsTab,
  ThemePreference,
  UsageWindow,
} from "../../lib/types";

export const EFFORT_CHOICES: Array<{ value: ReasoningEffort; label: string }> = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "max", label: "Max" },
];

export const PERMISSION_CHOICES: Array<{
  value: ExecutionMode;
  label: string;
  description: string;
}> = [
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

export const USAGE_WINDOW_CHOICES: Array<{ value: UsageWindow; label: string }> = [
  { value: "24h", label: "24h" },
  { value: "7d", label: "7d" },
  { value: "30d", label: "30d" },
  { value: "all", label: "All" },
];

export const SHORTCUT_CATEGORIES: Array<{ value: "all" | ShortcutCategory; label: string }> = [
  { value: "all", label: "All" },
  { value: "chat", label: "Chat" },
  { value: "navigation", label: "Navigation" },
  { value: "tools", label: "Tools" },
];

export const SHORTCUT_GROUP_TITLES: Record<ShortcutCategory, string> = {
  chat: "Chat",
  navigation: "Navigation",
  tools: "Tools",
};

export const MOBILE_SETTINGS_TABS: Array<{ tab: SettingsTab; label: string }> = [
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

export const SAFE_ENV_KEY_REGEX = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function formatCompactTokens(value: number): string {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`;
  }
  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(value >= 100_000 ? 0 : 1)}k`;
  }
  return value.toLocaleString();
}

export function formatDurationSeconds(durationMs: number | null): string {
  if (durationMs === null || !Number.isFinite(durationMs)) {
    return "";
  }
  if (durationMs < 1000) {
    return `${Math.round(durationMs)}ms`;
  }
  return `${(durationMs / 1000).toFixed(1)}s`;
}

export function formatRelativeTime(isoString: string | null): string {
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

export function validateHttpUrl(raw: string, fieldLabel = "API base URL"): string | null {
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

export function formatGuardLatency(metrics: DaemonMetrics | null): string {
  if (!metrics) {
    return "Unavailable";
  }
  if (metrics.guard.callCount === 0) {
    return "No checks yet";
  }
  const fmt = (ms: number) => (ms < 10 ? `${ms.toFixed(3)}ms` : `${ms.toFixed(1)}ms`);
  return `${fmt(metrics.guard.p50Ms)} / ${fmt(metrics.guard.p95Ms)}`;
}

export function formatCompactPath(rawPath: string): string {
  if (rawPath.length <= 34) {
    return rawPath;
  }
  return `${rawPath.slice(0, 14)}...${rawPath.slice(-17)}`;
}

export function formatMegabytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 MB";
  }
  return `${(bytes / (1024 * 1024)).toFixed(bytes >= 100 * 1024 * 1024 ? 0 : 1)} MB`;
}

export function summarizeTargetDrift(target: {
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

export function formatResetCountdown(iso: string | null): string {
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

export function groupQuotaBuckets(
  buckets: QuotaBucket[],
): Array<{ label: string | null; buckets: QuotaBucket[] }> {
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

export function formatNotificationHint(): string {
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

export function formatUsdEstimate(value: number | null | undefined): string {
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

export function asProfileDriver(rawDriver: string | undefined): RuntimeProfile["driver"] {
  if (
    rawDriver === "acp" ||
    rawDriver === "codex-rpc" ||
    rawDriver === "stream-cli" ||
    rawDriver === "native-llm"
  ) {
    return rawDriver;
  }
  return "acp";
}

export const persistedSettingsResults = createRoot(() => {
  const [mcpProbeByServer, setMcpProbeByServer] = createSignal<Record<string, McpProbeResult>>({});
  const [judgeTestResult, setJudgeTestResult] = createSignal<JudgeTestResult | null>(null);
  return { mcpProbeByServer, setMcpProbeByServer, judgeTestResult, setJudgeTestResult };
});

export function SettingsSection(props: {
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

export function SettingsRow(props: {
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

export function ThemePreview(props: { variant: ThemePreference }) {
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

export function SwitchPill(props: {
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
