import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import type { SettingsTab, ThreadRecord } from "../lib/types";
import { basenameOfPath, battenStore } from "../state/store";
import { ProviderLogo, resolveModelBrand, type ProviderBrand } from "./ProviderLogo";
import {
  ArchiveIcon,
  BellIcon,
  LayersIcon,
  DatabaseIcon,
  FolderIcon,
  FolderOpenIcon,
  GaugeIcon,
  KeyboardIcon,
  MoreVerticalIcon,
  PinIcon,
  PlugIcon,
  PlusIcon,
  SettingsIcon,
  SlidersIcon,
  SunIcon,
} from "./Icons";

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

interface ProjectGroup {
  key: string;
  label: string;
  directory: string;
  isGeneral: boolean;
  threads: ThreadRecord[];
}

function formatRelativeTime(iso: string, nowMs: number): string {
  const parsedMs = Date.parse(iso);
  if (!Number.isFinite(parsedMs)) {
    return "";
  }
  const elapsedSeconds = Math.max(0, Math.floor((nowMs - parsedMs) / 1000));
  if (elapsedSeconds < 60) {
    return "now";
  }
  const minutesAgo = Math.floor(elapsedSeconds / 60);
  if (minutesAgo < 60) {
    return `${minutesAgo}m`;
  }
  const hoursAgo = Math.floor(minutesAgo / 60);
  if (hoursAgo < 24) {
    return `${hoursAgo}h`;
  }
  const daysAgo = Math.floor(hoursAgo / 24);
  if (daysAgo < 7) {
    return `${daysAgo}d`;
  }
  const weeksAgo = Math.floor(daysAgo / 7);
  return `${weeksAgo}w`;
}

export function Sidebar() {
  const [collapsedProjects, setCollapsedProjects] = createSignal<Record<string, boolean>>({});
  const [expandedThreads, setExpandedThreads] = createSignal<Record<string, boolean>>({});
  const [nowMs, setNowMs] = createSignal(Date.now());

  const relativeTimeTimer = setInterval(() => {
    if (!document.hidden) {
      setNowMs(Date.now());
    }
  }, 60_000);
  const handleVisibilityChange = () => {
    if (!document.hidden) {
      setNowMs(Date.now());
    }
  };
  document.addEventListener("visibilitychange", handleVisibilityChange);
  onCleanup(() => {
    clearInterval(relativeTimeTimer);
    document.removeEventListener("visibilitychange", handleVisibilityChange);
  });

  const visibleThreads = createMemo(() =>
    battenStore.state.threads.filter((thread) => !thread.archived),
  );

  const projectGroups = createMemo<ProjectGroup[]>(() => {
    const groups = new Map<string, ProjectGroup>();
    for (const thread of visibleThreads()) {
      const isGeneral = battenStore.isScratchDirectory(thread.workingDirectory);
      const label = isGeneral ? "General" : basenameOfPath(thread.workingDirectory);
      const key = isGeneral ? "__general__" : thread.workingDirectory;
      const existing = groups.get(key);
      if (existing) {
        existing.threads.push(thread);
      } else {
        groups.set(key, {
          key,
          label,
          directory: thread.workingDirectory,
          isGeneral,
          threads: [thread],
        });
      }
    }
    const pinnedSet = new Set(battenStore.state.pinnedProjectKeys);
    return Array.from(groups.values()).sort((left, right) => {
      const leftPinned = pinnedSet.has(left.key);
      const rightPinned = pinnedSet.has(right.key);
      if (leftPinned === rightPinned) {
        return 0;
      }
      return leftPinned ? -1 : 1;
    });
  });

  const toggleProject = (key: string) => {
    setCollapsedProjects((previous) => ({ ...previous, [key]: !previous[key] }));
  };

  const toggleBranches = (threadId: string) => {
    setExpandedThreads((previous) => ({ ...previous, [threadId]: !previous[threadId] }));
  };

  const threadStatus = (
    threadId: string,
  ): "running" | "error" | "attention" | "done" | "idle" => {
    if (battenStore.state.pendingApprovals.some((entry) => entry.threadId === threadId)) {
      return "attention";
    }
    if (
      battenStore.state.streamingTurn?.threadId === threadId ||
      battenStore.state.runningThreadIds[threadId]
    ) {
      return "running";
    }
    if (battenStore.state.threadStatusById[threadId] === "error") {
      return "error";
    }
    if (battenStore.state.threadStatusById[threadId] === "done") {
      return "done";
    }
    return "idle";
  };

  const runningThreadBrand = (threadId: string): ProviderBrand => {
    const live = battenStore.state.streamingTurn;
    const activeProfileId =
      live?.threadId === threadId ? live.profileId : battenStore.state.selectedProfileId;
    const activeModel =
      live?.threadId === threadId ? live.model : battenStore.state.selectedModel;
    const matchedProfile = (battenStore.state.providers?.profiles ?? []).find(
      (entry) => entry.id === activeProfileId,
    );
    return resolveModelBrand(activeModel, matchedProfile, activeProfileId);
  };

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
          tab: "storage",
          label: "Data & Storage",
          icon: () => <DatabaseIcon class="w-4 h-4 shrink-0" />,
        },
      ],
    },
  ];

  const settingsItem = (entry: SettingsNavEntry) => {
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
        <span class="flex items-center gap-2.5 min-w-0">
          {entry.icon()}
          <span class="truncate">{entry.label}</span>
        </span>
        <Show when={badgeCount() > 0}>
          <span class="font-mono text-[11px] text-muted">{badgeCount()}</span>
        </Show>
      </button>
    );
  };

  return (
    <Show when={battenStore.state.sidebarOpen}>
      <div
        aria-hidden="true"
        onClick={() => battenStore.setState("sidebarOpen", false)}
        class="fixed md:hidden inset-x-0 top-[44px] bottom-0 z-20 bg-fg/15"
      />
      <aside class="fixed md:static top-[44px] bottom-0 left-0 z-30 w-[254px] shrink-0 bg-shell flex flex-col pt-0 pb-2 md:pb-0 px-2 md:px-0 min-h-0 shadow-glass md:shadow-none">
        <Show
          when={battenStore.state.view === "settings"}
          fallback={
            <div class="flex-1 flex flex-col justify-between min-h-0">
              <div class="flex-1 overflow-y-auto flex flex-col gap-6">
                <button
                  type="button"
                  onClick={() => battenStore.openNewThread()}
                  class="w-full h-9 rounded-pill bg-action text-action-fg text-[13px] font-medium flex items-center justify-center gap-1.5 hover:opacity-90 transition-opacity shrink-0"
                >
                  <PlusIcon class="w-3.5 h-3.5" />
                  <span>New thread</span>
                </button>

                <div class="flex flex-col gap-1">
                  <div class="px-2 py-1 text-[11px] font-medium text-muted tracking-wide">Projects</div>
                  <Show
                    when={projectGroups().length > 0}
                    fallback={
                      <div class="px-2 py-2 text-[12px] text-muted">No threads yet</div>
                    }
                  >
                    <For each={projectGroups()}>
                      {(group) => {
                        const isCollapsed = () => Boolean(collapsedProjects()[group.key]);
                        const isProjectPinned = () =>
                          battenStore.state.pinnedProjectKeys.includes(group.key);
                        const isProjectMenuOpen = () =>
                          battenStore.state.contextMenu?.kind === "project" &&
                          battenStore.state.contextMenu?.projectKey === group.key;
                        return (
                          <div class="flex flex-col gap-0.5">
                            <div
                              onContextMenu={(event) => {
                                event.preventDefault();
                                battenStore.setState("contextMenu", {
                                  kind: "project",
                                  x: event.clientX,
                                  y: event.clientY,
                                  projectKey: group.key,
                                  projectDirectory: group.directory,
                                  projectLabel: group.label,
                                  isGeneral: group.isGeneral,
                                });
                              }}
                              class={`group w-full rounded-control flex items-center justify-between transition-colors ${
                                isProjectMenuOpen()
                                  ? "bg-surface-hover"
                                  : "hover:bg-surface-hover"
                              }`}
                            >
                              <button
                                type="button"
                                aria-expanded={!isCollapsed()}
                                onClick={() => toggleProject(group.key)}
                                class="flex-1 min-w-0 px-2 py-1.5 flex items-center gap-2 text-[13px] font-medium text-fg text-left"
                              >
                                <Show
                                  when={!isCollapsed()}
                                  fallback={<FolderIcon class="w-3.5 h-3.5 text-muted shrink-0" />}
                                >
                                  <FolderOpenIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                                </Show>
                                <span class="truncate" title={group.label}>{group.label}</span>
                                <Show when={isProjectPinned()}>
                                  <PinIcon class="w-3 h-3 text-subtle shrink-0" />
                                </Show>
                              </button>

                              <Show when={isCollapsed()}>
                                <span
                                  class={`font-mono text-[11px] text-muted pr-2 shrink-0 ${
                                    isProjectMenuOpen()
                                      ? "hidden"
                                      : "group-hover:hidden group-focus-within:hidden"
                                  }`}
                                >
                                  {group.threads.length}
                                </span>
                              </Show>

                              <div
                                class={`items-center gap-0.5 pr-1 shrink-0 ${
                                  isProjectMenuOpen()
                                    ? "flex"
                                    : "hidden group-hover:flex group-focus-within:flex"
                                }`}
                              >
                                <button
                                  type="button"
                                  aria-label={`Project options for ${group.label}`}
                                  title="Project options"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    const rect = event.currentTarget.getBoundingClientRect();
                                    battenStore.setState("contextMenu", {
                                      kind: "project",
                                      x: rect.right + 4,
                                      y: rect.top,
                                      projectKey: group.key,
                                      projectDirectory: group.directory,
                                      projectLabel: group.label,
                                      isGeneral: group.isGeneral,
                                    });
                                  }}
                                  class="w-6 h-6 rounded-pill text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
                                >
                                  <MoreVerticalIcon class="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  aria-label={`New thread in ${group.label}`}
                                  title="New thread in project"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    battenStore.openNewThread(group.isGeneral ? "" : group.directory);
                                  }}
                                  class="w-6 h-6 rounded-pill text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
                                >
                                  <PlusIcon class="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>

                            <Show when={!isCollapsed()}>
                              <div class="flex flex-col gap-0.5">
                                <For each={group.threads}>
                                  {(thread) => {
                                    const branches = createMemo(
                                      () => battenStore.state.branchesByThread[thread.id] ?? [],
                                    );
                                    const childBranches = createMemo(() =>
                                      branches().filter((branch) => branch.forkFromNodeId !== null),
                                    );
                                    const isActive = () =>
                                      battenStore.state.view === "thread" &&
                                      battenStore.state.activeThreadId === thread.id;
                                    const status = createMemo(() => threadStatus(thread.id));
                                    const isExpanded = () => Boolean(expandedThreads()[thread.id]);
                                    const isThreadMenuOpen = () =>
                                      battenStore.state.contextMenu?.kind === "thread" &&
                                      battenStore.state.contextMenu?.threadId === thread.id;

                                    return (
                                      <>
                                        <div
                                          class={`group w-full rounded-control flex items-center justify-between transition-colors ${
                                            isActive() || isThreadMenuOpen()
                                              ? "bg-surface-hover text-fg font-medium"
                                              : "text-fg hover:bg-surface-hover"
                                          }`}
                                          onContextMenu={(event) => {
                                            event.preventDefault();
                                            battenStore.setState("contextMenu", {
                                              kind: "thread",
                                              x: event.clientX,
                                              y: event.clientY,
                                              threadId: thread.id,
                                              projectDirectory: thread.workingDirectory,
                                              projectLabel: group.label,
                                              isGeneral: group.isGeneral,
                                            });
                                          }}
                                        >
                                          <button
                                            type="button"
                                            onClick={() => void battenStore.openThread(thread.id)}
                                            class="flex-1 min-w-0 pl-[30px] pr-2.5 py-1.5 flex items-center justify-between gap-2 text-left text-[12.5px]"
                                          >
                                            <span class="truncate" title={thread.title}>{thread.title}</span>
                                            <span
                                              class={`items-center gap-1.5 shrink-0 ${
                                                isThreadMenuOpen()
                                                  ? "hidden"
                                                  : "flex group-hover:hidden group-focus-within:hidden"
                                              }`}
                                            >
                                              <Show when={thread.pinned}>
                                                <PinIcon class="w-3 h-3 text-subtle shrink-0" />
                                              </Show>
                                              <Show when={status() === "running"}>
                                                <span title="Running" class="inline-flex shrink-0">
                                                  <ProviderLogo
                                                    brand={runningThreadBrand(thread.id)}
                                                    class="w-3.5 h-3.5 text-fg/80 shrink-0 batten-breath"
                                                  />
                                                </span>
                                              </Show>
                                              <Show when={status() === "error"}>
                                                <span
                                                  role="status"
                                                  aria-label="Error"
                                                  title="Last turn failed"
                                                  class="w-2 h-2 rounded-pill bg-bad ring-2 ring-bad/20 shrink-0"
                                                />
                                              </Show>
                                              <Show when={status() === "attention" || status() === "done"}>
                                                <span
                                                  role="status"
                                                  aria-label={status() === "attention" ? "Needs approval" : "Completed"}
                                                  title={status() === "attention" ? "Needs approval" : "Completed"}
                                                  class="w-2 h-2 rounded-pill bg-warn ring-2 ring-warn/20 shrink-0"
                                                />
                                              </Show>
                                              <Show when={status() === "idle"}>
                                                <span class="font-mono text-[11px] text-muted tabular-nums">
                                                  {formatRelativeTime(thread.updatedAt, nowMs())}
                                                </span>
                                              </Show>
                                            </span>
                                          </button>
                                          <div
                                            class={`items-center gap-0.5 pr-1 shrink-0 ${
                                              isThreadMenuOpen()
                                                ? "flex"
                                                : "hidden group-hover:flex group-focus-within:flex"
                                            }`}
                                          >
                                            <button
                                              type="button"
                                              aria-label={`Archive ${thread.title}`}
                                              title="Archive"
                                              onClick={(event) => {
                                                event.stopPropagation();
                                                void battenStore.handleThreadPatch(thread.id, {
                                                  archived: true,
                                                });
                                              }}
                                              class="w-6 h-6 rounded-pill text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
                                            >
                                              <ArchiveIcon class="w-3.5 h-3.5" />
                                            </button>
                                            <button
                                              type="button"
                                              aria-label={`Thread options for ${thread.title}`}
                                              title="More options"
                                              onClick={(event) => {
                                                event.stopPropagation();
                                                const rect = event.currentTarget.getBoundingClientRect();
                                                battenStore.setState("contextMenu", {
                                                  kind: "thread",
                                                  x: rect.right + 4,
                                                  y: rect.top,
                                                  threadId: thread.id,
                                                  projectDirectory: thread.workingDirectory,
                                                  projectLabel: group.label,
                                                  isGeneral: group.isGeneral,
                                                });
                                              }}
                                              class="w-6 h-6 rounded-pill text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
                                            >
                                              <MoreVerticalIcon class="w-3.5 h-3.5" />
                                            </button>
                                          </div>
                                          <Show when={childBranches().length > 0}>
                                            <button
                                              type="button"
                                              onClick={(event) => {
                                                event.stopPropagation();
                                                toggleBranches(thread.id);
                                              }}
                                              class="pr-2 py-1.5 text-[11px] text-muted hover:text-fg shrink-0"
                                            >
                                              {isExpanded() ? `▾ ${childBranches().length}` : `▸ ${childBranches().length}`}
                                            </button>
                                          </Show>
                                        </div>
                                        <Show when={isExpanded()}>
                                          <For each={childBranches()}>
                                            {(branch) => (
                                              <button
                                                type="button"
                                                onClick={() => void battenStore.handleSwitchBranch(thread.id, branch.id)}
                                                class={`w-full pl-[44px] pr-2 py-1.5 rounded-control flex items-center gap-2 text-left text-[12px] transition-colors ${
                                                  battenStore.state.activeBranchId === branch.id
                                                    ? "text-fg font-medium bg-surface-2"
                                                    : "text-muted hover:text-fg hover:bg-surface-hover"
                                                }`}
                                              >
                                                <span class="truncate" title={branch.label}>{branch.label}</span>
                                              </button>
                                            )}
                                          </For>
                                        </Show>
                                      </>
                                    );
                                  }}
                                </For>
                              </div>
                            </Show>
                          </div>
                        );
                      }}
                    </For>
                  </Show>
                </div>
              </div>

              <button
                type="button"
                onClick={() => battenStore.openSettings()}
                class="w-full px-2.5 py-2 mt-2 rounded-control hover:bg-surface-hover flex items-center gap-2 text-[13px] text-muted hover:text-fg transition-colors shrink-0"
              >
                <SettingsIcon class="w-4 h-4" />
                <span>Settings</span>
              </button>
            </div>
          }
        >
          <div class="flex-1 flex flex-col justify-start gap-5 pt-0.5 overflow-y-auto">
            <For each={settingsGroups}>
              {(group) => (
                <div class="flex flex-col gap-0.5">
                  <div class="text-[12px] text-muted font-normal px-2.5 pb-1">{group.title}</div>
                  <For each={group.items}>{(entry) => settingsItem(entry)}</For>
                </div>
              )}
            </For>
          </div>
        </Show>
      </aside>
    </Show>
  );
}
