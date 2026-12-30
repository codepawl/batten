import { createMemo, For, Show } from "solid-js";
import { isSettingsTabVisible } from "../../lib/experience-profile";
import type { SettingsTab } from "../../lib/types";
import { battenStore } from "../../state/store";
import {
  BellIcon,
  DatabaseIcon,
  FolderIcon,
  GaugeIcon,
  KeyboardIcon,
  LayersIcon,
  MonitorIcon,
  PlugIcon,
  ShieldIcon,
  SlidersIcon,
  SparkleIcon,
  SunIcon,
} from "../Icons";

interface SettingsNavEntry {
  tab: SettingsTab;
  label: string;
  icon: () => ReturnType<typeof LayersIcon>;
  badge?: () => number;
}

interface SettingsNavGroup {
  title: string;
  items: SettingsNavEntry[];
}

export function SidebarSettingsNav() {
  const driftCount = createMemo(() => {
    const report = battenStore.state.mcpDrift;
    if (!report) {
      return 0;
    }
    const conflictCount = (report.unifiedServers ?? []).filter((entry) => entry.hasConflict).length;
    const writableDriftCount =
      report.canonicalCount > 0
        ? report.targets.filter((target) => !target.readOnly && !target.inSync).length
        : 0;
    return conflictCount + writableDriftCount;
  });

  const settingsGroups: SettingsNavGroup[] = [
    {
      title: "AI & Usage",
      items: [
        {
          tab: "providers",
          label: "Providers",
          icon: () => <LayersIcon class="w-4 h-4 shrink-0" />,
        },
        {
          tab: "usage",
          label: "Usage",
          icon: () => <GaugeIcon class="w-4 h-4 shrink-0" />,
        },
        {
          tab: "mcp",
          label: "MCP & Tools",
          icon: () => <PlugIcon class="w-4 h-4 shrink-0" />,
          badge: () => driftCount(),
        },
        {
          tab: "permissions",
          label: "Permissions",
          icon: () => <ShieldIcon class="w-4 h-4 shrink-0" />,
        },
        {
          tab: "project",
          label: "Project & Budget",
          icon: () => <FolderIcon class="w-4 h-4 shrink-0" />,
        },
      ],
    },
    {
      title: "App",
      items: [
        {
          tab: "general",
          label: "General",
          icon: () => <SlidersIcon class="w-4 h-4 shrink-0" />,
        },
        {
          tab: "appearance",
          label: "Appearance",
          icon: () => <SunIcon class="w-4 h-4 shrink-0" />,
        },
        {
          tab: "notifications",
          label: "Notifications",
          icon: () => <BellIcon class="w-4 h-4 shrink-0" />,
        },
        {
          tab: "shortcuts",
          label: "Keyboard shortcuts",
          icon: () => <KeyboardIcon class="w-4 h-4 shrink-0" />,
        },
      ],
    },
    {
      title: "Data & System",
      items: [
        {
          tab: "memory",
          label: "Memory & Learning",
          icon: () => <SparkleIcon class="w-4 h-4 shrink-0" />,
        },
        {
          tab: "environments",
          label: "Environments",
          icon: () => <MonitorIcon class="w-4 h-4 shrink-0" />,
        },
        {
          tab: "storage",
          label: "Data & Storage",
          icon: () => <DatabaseIcon class="w-4 h-4 shrink-0" />,
        },
      ],
    },
  ];

  const renderSettingsItem = (entry: SettingsNavEntry) => {
    const badgeCount = () => entry.badge?.() ?? 0;
    return (
      <button
        type="button"
        onClick={() => battenStore.openSettings(entry.tab)}
        class={`w-full px-2.5 py-1.5 rounded-control flex items-center justify-between text-left text-[13px] transition-colors ${
          battenStore.state.settingsTab === entry.tab
            ? "bg-surface-hover font-medium text-fg"
            : "text-muted hover:text-fg hover:bg-surface-hover"
        }`}
      >
        <span class="flex items-center gap-2.5 min-w-0 flex-1">
          {entry.icon()}
          <span class="flex items-baseline justify-between gap-2 min-w-0 flex-1">
            <span class="batten-truncate-baseline min-w-0">{entry.label}</span>
            <Show when={badgeCount() > 0}>
              <span class="font-mono text-[11px] text-muted shrink-0">{badgeCount()}</span>
            </Show>
          </span>
        </span>
      </button>
    );
  };

  return (
    <div class="flex-1 flex flex-col justify-between min-h-0">
      <div class="flex-1 flex flex-col justify-start gap-5 pt-0.5 overflow-y-auto">
        <For
          each={settingsGroups
            .map((group) => ({
              ...group,
              items: group.items.filter((entry) =>
                isSettingsTabVisible(
                  entry.tab,
                  battenStore.state.settings.experienceProfile,
                  battenStore.state.showAllSettingsTabs,
                ),
              ),
            }))
            .filter((group) => group.items.length > 0)}
        >
          {(group) => (
            <div class="flex flex-col gap-0.5">
              <div class="text-[12px] text-muted font-normal px-2.5 pb-1">{group.title}</div>
              <For each={group.items}>{(entry) => renderSettingsItem(entry)}</For>
            </div>
          )}
        </For>
        <Show when={battenStore.state.settings.experienceProfile !== "pro"}>
          <button
            type="button"
            onClick={() =>
              battenStore.setState("showAllSettingsTabs", (previous) => !previous)
            }
            class="w-full px-2.5 py-1.5 rounded-control text-left text-[12px] text-muted hover:text-fg hover:bg-surface-hover transition-colors"
          >
            {battenStore.state.showAllSettingsTabs
              ? "Show fewer settings"
              : "Show all settings"}
          </button>
        </Show>
      </div>
    </div>
  );
}
