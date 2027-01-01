import type { ExperienceProfile } from "@batten/protocol";
import { isSlashActionDefaultVisible } from "../../lib/experience-profile";
import type { PromptTokenKind } from "../../lib/prompt-tokens";
import { formatSessionMentionValue } from "../../lib/session-dnd";
import type { McpDriftResponse, SkillEntry, ThreadRecord, WorkspaceEntry } from "../../lib/types";

export interface BuiltinActionItem {
  command: string;
  name: string;
  description: string;
  source: "Action";
  immediate: boolean;
}

export const BUILTIN_ACTIONS: BuiltinActionItem[] = [
  { command: "/research", name: "research", description: "Read-only investigation with primary citations", source: "Action", immediate: false },
  { command: "/code", name: "code", description: "Targeted edit with sibling pattern sweep", source: "Action", immediate: false },
  { command: "/goal", name: "goal", description: "Verified goal loop (--rounds, --budget, --minutes, --fork)", source: "Action", immediate: false },
  { command: "/swarm", name: "swarm", description: "Cross-vendor parallel worktree swarm with merge gates", source: "Action", immediate: false },
  { command: "/audit", name: "audit", description: "Whole-repo read-only audit & finding ledger", source: "Action", immediate: true },
  { command: "/loop", name: "loop", description: "Recurring background check (auto-expires in 72h)", source: "Action", immediate: false },
  { command: "/schedule", name: "schedule", description: "Create or manage background schedules", source: "Action", immediate: true },
  { command: "/undo", name: "undo", description: "Undo last turn and restore files + prompt", source: "Action", immediate: true },
  { command: "/redo", name: "redo", description: "Redo last undone turn and files", source: "Action", immediate: true },
  { command: "/compact", name: "compact", description: "Compact older context into a checkpoint", source: "Action", immediate: true },
  { command: "/tasks", name: "tasks", description: "Open tasks and background activity", source: "Action", immediate: true },
  { command: "/checks", name: "checks", description: "Run workspace verification checks", source: "Action", immediate: true },
  { command: "/review", name: "review", description: "Run cross-vendor code review on diff", source: "Action", immediate: true },
  { command: "/fork", name: "fork", description: "Branch conversation from latest turn", source: "Action", immediate: true },
  { command: "/new", name: "new", description: "Start a new conversation", source: "Action", immediate: true },
  { command: "/settings", name: "settings", description: "Open Settings view", source: "Action", immediate: true },
  { command: "/connect", name: "connect", description: "Connect search providers, browser, or MCP tools", source: "Action", immediate: true },
  { command: "/clear", name: "clear", description: "Clear draft and attachments", source: "Action", immediate: true },
];

export interface SlashMenuItem {
  key: string;
  command: string;
  name: string;
  description: string;
  icon?: string;
  source: "Action" | "Workspace" | "Global" | "Builtin";
  immediate: boolean;
}

export type MentionGroupName = "Files & Folders" | "Conversations" | "MCP Servers";

export interface MentionMenuItem {
  key: string;
  group: MentionGroupName;
  kind: PromptTokenKind;
  value: string;
  label: string;
  subtitle: string;
}

export interface MentionGroup {
  name: MentionGroupName;
  entries: Array<MentionMenuItem & { flatIndex: number }>;
}

export interface ActiveTrigger {
  kind: "/" | "@";
  query: string;
  textNode: Text;
  startOffset: number;
  endOffset: number;
}

export interface McpServerSummary {
  serverName: string;
  scopeLabel: string;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function collectMcpServers(report: McpDriftResponse["report"] | null): McpServerSummary[] {
  if (!report) {
    return [];
  }
  const unified = report.unifiedServers ?? [];
  if (unified.length > 0) {
    return unified.slice(0, 12).map((entry) => ({
      serverName: entry.serverName,
      scopeLabel: entry.hasConflict
        ? "Conflict"
        : entry.scope === "shared"
          ? "Shared"
          : entry.scope === "canonical_only"
            ? "batten only"
            : `${entry.sources[0] ?? "Harness"} only`,
    }));
  }
  const fallback = new Map<string, string>();
  for (const target of report.targets) {
    for (const server of target.servers ?? []) {
      if (!fallback.has(server.serverName)) {
        fallback.set(server.serverName, `${target.label ?? target.id} only`);
      }
    }
  }
  return Array.from(fallback.entries())
    .slice(0, 12)
    .map(([serverName, scopeLabel]) => ({ serverName, scopeLabel }));
}

export function buildSlashMenuItems(
  rawQuery: string,
  installedSkills: readonly SkillEntry[],
  experienceProfile: ExperienceProfile,
): SlashMenuItem[] {
  const query = rawQuery.trim().toLowerCase();
  const seenNames = new Set<string>();
  const combined: SlashMenuItem[] = [];
  for (const entry of BUILTIN_ACTIONS) {
    const normalized = entry.name.trim().toLowerCase();
    if (seenNames.has(normalized)) {
      continue;
    }
    seenNames.add(normalized);
    combined.push({
      key: `action:${entry.command}`,
      command: entry.command,
      name: entry.name,
      description: entry.description,
      source: entry.source,
      immediate: entry.immediate,
    });
  }
  for (const skill of installedSkills) {
    const normalized = skill.name.trim().toLowerCase();
    if (seenNames.has(normalized)) {
      continue;
    }
    seenNames.add(normalized);
    combined.push({
      key: `skill:${skill.source}:${skill.name}`,
      command: `/${skill.name}`,
      name: skill.name,
      description: skill.description || "Installed skill",
      icon: skill.icon,
      source: skill.source,
      immediate: false,
    });
  }
  if (!query) {
    return combined
      .filter((entry) => entry.source !== "Action" || isSlashActionDefaultVisible(entry.command, experienceProfile))
      .slice(0, 24);
  }
  return combined
    .filter(
      (entry) =>
        entry.name.toLowerCase().includes(query) ||
        entry.description.toLowerCase().includes(query),
    )
    .sort((left, right) => {
      const leftPrefix = left.name.toLowerCase().startsWith(query) ? 0 : 1;
      const rightPrefix = right.name.toLowerCase().startsWith(query) ? 0 : 1;
      if (leftPrefix !== rightPrefix) {
        return leftPrefix - rightPrefix;
      }
      return left.name.localeCompare(right.name);
    })
    .slice(0, 24);
}

export function buildMentionMenuItems(options: {
  rawQuery: string;
  workspaceEntries: readonly WorkspaceEntry[];
  threads: readonly ThreadRecord[];
  activeView: string;
  activeThreadId: string | null;
  mcpServers: readonly McpServerSummary[];
  resolveFolderLabel: (workingDirectory: string) => string;
}): MentionMenuItem[] {
  const query = options.rawQuery.trim().toLowerCase();
  const items: MentionMenuItem[] = [];

  for (const entry of options.workspaceEntries.slice(0, 12)) {
    items.push({
      key: `fs:${entry.kind}:${entry.path}`,
      group: "Files & Folders",
      kind: entry.kind,
      value: entry.path,
      label: entry.name,
      subtitle: entry.path,
    });
  }

  const matchingThreads = options.threads
    .filter((thread) => !thread.archived)
    .filter(
      (thread) =>
        !(options.activeView === "thread" && thread.id === options.activeThreadId),
    )
    .filter((thread) => !query || thread.title.toLowerCase().includes(query))
    .slice(0, 4);
  for (const thread of matchingThreads) {
    items.push({
      key: `thread:${thread.id}`,
      group: "Conversations",
      kind: "session",
      value: formatSessionMentionValue(thread.id),
      label: thread.title,
      subtitle: options.resolveFolderLabel(thread.workingDirectory),
    });
  }

  const matchingMcp = options.mcpServers
    .filter((entry) => !query || entry.serverName.toLowerCase().includes(query))
    .slice(0, 5);
  for (const server of matchingMcp) {
    items.push({
      key: `mcp:${server.serverName}`,
      group: "MCP Servers",
      kind: "mention",
      value: `@${server.serverName}`,
      label: server.serverName,
      subtitle: server.scopeLabel,
    });
  }

  return items;
}

export function groupMentionItems(items: readonly MentionMenuItem[]): MentionGroup[] {
  const order: MentionGroupName[] = [
    "Files & Folders",
    "Conversations",
    "MCP Servers",
  ];
  let runningIndex = 0;
  return order
    .map((groupName) => {
      const groupEntries = items
        .filter((entry) => entry.group === groupName)
        .map((entry) => {
          const flatIndex = runningIndex;
          runningIndex += 1;
          return { ...entry, flatIndex };
        });
      return { name: groupName, entries: groupEntries };
    })
    .filter((group) => group.entries.length > 0);
}
