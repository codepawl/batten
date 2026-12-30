import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { attachDismissHandlers } from "../lib/dismiss";
import { isSettingsTabVisible } from "../lib/experience-profile";
import {
  BATTEN_THREAD_MIME,
  serializeDraggedSession,
} from "../lib/session-dnd";
import {
  countActiveSidebarFilters,
  DEFAULT_SIDEBAR_FILTER_STATE,
  filterAndSortThreads,
  sortProjectGroups,
  type DropInsertPosition,
  type SidebarFilterState,
  type SidebarSortMode,
  type SidebarStatusFilter,
} from "../lib/sidebar-list";
import {
  resolveProjectDisplayDirectory,
  type SettingsTab,
  type ThreadRecord,
} from "../lib/types";
import { basenameOfPath, battenStore } from "../state/store";
import { ProviderLogo, resolveModelBrand, type ProviderBrand } from "./ProviderLogo";
import { SelectControl } from "./SelectControl";
import {
  ArchiveIcon,
  BellIcon,
  ChatPlusIcon,
  LayersIcon,
  DatabaseIcon,
  FolderIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  GaugeIcon,
  KeyboardIcon,
  MonitorIcon,
  MoreVerticalIcon,
  PinIcon,
  PlugIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  ShieldIcon,
  SlidersIcon,
  SparkleIcon,
  SunIcon,
  WorktreeIcon,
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

interface DragPayload {
  kind: "thread" | "project";
  id: string;
  groupKey: string;
}

interface DropIndicator {
  kind: "thread" | "project" | "group";
  id: string;
  position: DropInsertPosition;
}

const GENERAL_GROUP_KEY = "__general__";

type SidebarFilterSection = "projects" | "conversations";

interface OpenFilterMenuState {
  section: SidebarFilterSection;
  left: number;
  top: number;
}

const POPOVER_WIDTH_PX = 264;
const POPOVER_ESTIMATED_HEIGHT_PX = 250;

export function Sidebar() {
  const [collapsedProjects, setCollapsedProjects] = createSignal<Record<string, boolean>>({});
  const [expandedThreads, setExpandedThreads] = createSignal<Record<string, boolean>>({});
  const [nowMs, setNowMs] = createSignal(Date.now());
  const [openFilterMenu, setOpenFilterMenu] = createSignal<OpenFilterMenuState | null>(null);
  const [projectsFilter, setProjectsFilter] = createSignal<SidebarFilterState>(
    DEFAULT_SIDEBAR_FILTER_STATE,
  );
  const [conversationsFilter, setConversationsFilter] = createSignal<SidebarFilterState>(
    DEFAULT_SIDEBAR_FILTER_STATE,
  );
  const [dragPayload, setDragPayload] = createSignal<DragPayload | null>(null);
  const [dropIndicator, setDropIndicator] = createSignal<DropIndicator | null>(null);
  let sidebarAsideRef: HTMLElement | undefined;
  let projectsFilterButtonRef: HTMLButtonElement | undefined;
  let conversationsFilterButtonRef: HTMLButtonElement | undefined;
  let filterPopoverRef: HTMLDivElement | undefined;
  let filterSearchInputRef: HTMLInputElement | undefined;

  const activeProjectsFilterCount = createMemo(() =>
    countActiveSidebarFilters(projectsFilter()),
  );
  const activeConversationsFilterCount = createMemo(() =>
    countActiveSidebarFilters(conversationsFilter()),
  );

  const getSectionFilter = (section: SidebarFilterSection): SidebarFilterState =>
    section === "projects" ? projectsFilter() : conversationsFilter();

  const updateSectionFilter = (
    section: SidebarFilterSection,
    patch: Partial<SidebarFilterState>,
  ) => {
    if (section === "projects") {
      setProjectsFilter((current) => ({ ...current, ...patch }));
    } else {
      setConversationsFilter((current) => ({ ...current, ...patch }));
    }
  };

  const resetSectionFilter = (section: SidebarFilterSection) => {
    if (section === "projects") {
      setProjectsFilter(DEFAULT_SIDEBAR_FILTER_STATE);
    } else {
      setConversationsFilter(DEFAULT_SIDEBAR_FILTER_STATE);
    }
  };

  const toggleSectionFilterMenu = (
    section: SidebarFilterSection,
    buttonElement: HTMLButtonElement,
  ) => {
    const current = openFilterMenu();
    if (current?.section === section) {
      setOpenFilterMenu(null);
      return;
    }
    const buttonRect = buttonElement.getBoundingClientRect();
    const sidebarRect = sidebarAsideRef?.getBoundingClientRect() ?? buttonRect;
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const preferredLeft = sidebarRect.right + 10;
    const maxLeft = Math.max(8, viewportWidth - POPOVER_WIDTH_PX - 12);
    const left = Math.min(preferredLeft, maxLeft);
    const maxTop = Math.max(52, viewportHeight - POPOVER_ESTIMATED_HEIGHT_PX - 12);
    const top = Math.max(52, Math.min(buttonRect.top - 4, maxTop));
    setOpenFilterMenu({ section, left, top });
  };

  createEffect(() => {
    if (!openFilterMenu()) {
      return;
    }
    queueMicrotask(() => {
      filterSearchInputRef?.focus();
    });
    const handleResize = () => setOpenFilterMenu(null);
    window.addEventListener("resize", handleResize);
    const cleanup = attachDismissHandlers(
      () => [filterPopoverRef, projectsFilterButtonRef, conversationsFilterButtonRef],
      () => setOpenFilterMenu(null),
    );
    onCleanup(() => {
      window.removeEventListener("resize", handleResize);
      cleanup();
    });
  });

  const clearDragState = () => {
    setDragPayload(null);
    setDropIndicator(null);
    battenStore.setState("draggingThread", null);
  };

  const computeInsertPosition = (event: DragEvent): DropInsertPosition => {
    const currentTarget = event.currentTarget as HTMLElement | null;
    if (!currentTarget) {
      return "before";
    }
    const rect = currentTarget.getBoundingClientRect();
    return event.clientY < rect.top + rect.height / 2 ? "before" : "after";
  };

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

  const generalThreads = createMemo<ThreadRecord[]>(() => {
    const base = battenStore.state.threads.filter((thread) =>
      battenStore.isScratchDirectory(thread.workingDirectory),
    );
    return filterAndSortThreads(base, conversationsFilter(), {
      orderIds: battenStore.state.threadOrderByGroup[GENERAL_GROUP_KEY] ?? [],
      statusById: (threadId) => threadStatus(threadId),
    });
  });

  const projectGroups = createMemo<ProjectGroup[]>(() => {
    const filter = projectsFilter();
    const normalizedQuery = filter.query.trim().toLowerCase();
    const groups = new Map<string, ProjectGroup>();
    for (const thread of battenStore.state.threads) {
      if (battenStore.isScratchDirectory(thread.workingDirectory)) {
        continue;
      }
      const displayDir = resolveProjectDisplayDirectory(thread.workingDirectory);
      const label = basenameOfPath(displayDir);
      const key = displayDir;
      const existing = groups.get(key);
      if (existing) {
        existing.threads.push(thread);
      } else {
        groups.set(key, {
          key,
          label,
          directory: displayDir,
          threads: [thread],
        });
      }
    }
    const filteredGroups: ProjectGroup[] = [];
    for (const group of groups.values()) {
      const projectLabelMatch =
        normalizedQuery.length > 0 && group.label.toLowerCase().includes(normalizedQuery);
      const sortedThreads = filterAndSortThreads(group.threads, filter, {
        orderIds: battenStore.state.threadOrderByGroup[group.key] ?? [],
        statusById: (threadId) => threadStatus(threadId),
        projectLabelMatch,
      });
      if (sortedThreads.length === 0) {
        continue;
      }
      filteredGroups.push({ ...group, threads: sortedThreads });
    }
    return sortProjectGroups(filteredGroups, filter, {
      projectOrder: battenStore.state.projectOrder,
      pinnedProjectKeys: battenStore.state.pinnedProjectKeys,
    });
  });

  const showProjectsSection = () => true;

  const renderThreadRow = (
    thread: ThreadRecord,
    options: {
      indented: boolean;
      projectLabel: string;
      isGeneral: boolean;
      groupKey: string;
      targetDirectory: string;
      groupThreadIds: readonly string[];
    },
  ) => {
    const branches = createMemo(() => battenStore.state.branchesByThread[thread.id] ?? []);
    const childBranches = createMemo(() =>
      branches().filter((branch) => branch.forkFromNodeId !== null),
    );
    const isActive = () =>
      battenStore.state.view === "thread" && battenStore.state.activeThreadId === thread.id;
    const status = createMemo(() => threadStatus(thread.id));
    const isExpanded = () => Boolean(expandedThreads()[thread.id]);
    const isThreadMenuOpen = () =>
      battenStore.state.contextMenu?.kind === "thread" &&
      battenStore.state.contextMenu?.threadId === thread.id;
    const isDragging = () =>
      dragPayload()?.kind === "thread" && dragPayload()?.id === thread.id;
    const dropSide = () => {
      const indicator = dropIndicator();
      if (!indicator || indicator.kind !== "thread" || indicator.id !== thread.id) {
        return null;
      }
      return indicator.position;
    };

    return (
      <>
        <div
          draggable={true}
          onDragStart={(event) => {
            const draggedSession = {
              threadId: thread.id,
              title: thread.title,
              workingDirectory: thread.workingDirectory,
              branchId: thread.activeBranchId,
            };
            setDragPayload({
              kind: "thread",
              id: thread.id,
              groupKey: options.groupKey,
            });
            battenStore.setState("draggingThread", draggedSession);
            event.dataTransfer?.setData("text/plain", thread.id);
            event.dataTransfer?.setData(
              BATTEN_THREAD_MIME,
              serializeDraggedSession(draggedSession),
            );
            if (event.dataTransfer) {
              event.dataTransfer.effectAllowed = "copyMove";
            }
          }}
          onDragEnd={clearDragState}
          onDragOver={(event) => {
            const payload = dragPayload();
            if (!payload || payload.kind !== "thread" || payload.id === thread.id) {
              return;
            }
            event.preventDefault();
            if (event.dataTransfer) {
              event.dataTransfer.dropEffect = "move";
            }
            if (payload.groupKey !== options.groupKey) {
              setDropIndicator({
                kind: "group",
                id: options.groupKey,
                position: computeInsertPosition(event),
              });
            } else {
              setDropIndicator({
                kind: "thread",
                id: thread.id,
                position: computeInsertPosition(event),
              });
            }
          }}
          onDragLeave={() => {
            const indicator = dropIndicator();
            if (indicator?.kind === "thread" && indicator.id === thread.id) {
              setDropIndicator(null);
            }
          }}
          onDrop={(event) => {
            const payload = dragPayload();
            if (!payload || payload.kind !== "thread" || payload.id === thread.id) {
              clearDragState();
              return;
            }
            event.preventDefault();
            event.stopPropagation();
            const position = computeInsertPosition(event);
            clearDragState();
            const targetSection: SidebarFilterSection = options.isGeneral ? "conversations" : "projects";
            if (getSectionFilter(targetSection).sort !== "manual") {
              updateSectionFilter(targetSection, { sort: "manual" });
            }
            if (payload.groupKey === options.groupKey) {
              battenStore.reorderThreadsInGroup(
                options.groupKey,
                options.groupThreadIds,
                payload.id,
                thread.id,
                position,
              );
            } else {
              void battenStore.moveThreadToGroup(
                payload.id,
                options.targetDirectory,
                options.groupKey,
                options.groupThreadIds,
                thread.id,
                position,
              );
            }
          }}
          class={`group relative w-full rounded-control flex items-center justify-between transition-colors ${
            isDragging() ? "opacity-40" : ""
          } ${
            isActive()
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
              projectLabel: options.projectLabel,
              isGeneral: options.isGeneral,
            });
          }}
        >
          <Show when={dropSide() === "before"}>
            <span
              aria-hidden="true"
              class="pointer-events-none absolute inset-x-1.5 top-0 h-[2px] rounded-pill bg-fg/70 z-10"
            />
          </Show>
          <Show when={dropSide() === "after"}>
            <span
              aria-hidden="true"
              class="pointer-events-none absolute inset-x-1.5 bottom-0 h-[2px] rounded-pill bg-fg/70 z-10"
            />
          </Show>
          <button
            type="button"
            onPointerDown={() => battenStore.prefetchThread(thread.id)}
            onPointerEnter={() => {
              const target = window.setTimeout(() => {
                battenStore.prefetchThread(thread.id);
              }, 80);
              const clear = () => window.clearTimeout(target);
              document.addEventListener("pointerup", clear, { once: true });
            }}
            onClick={(event) => {
              if (event.detail > 0) {
                event.currentTarget.blur();
              }
              void battenStore.openThread(thread.id);
            }}
            class={`flex-1 min-w-0 py-1.5 flex items-center justify-between gap-3 text-left text-[12.5px] ${
              options.indented ? "pl-[30px] pr-2.5" : "px-2"
            }`}
          >
            <span class="flex items-center gap-1.5 min-w-0">
              <span class="batten-truncate-baseline min-w-0" title={thread.title}>{thread.title}</span>
              <Show when={thread.workspaceMode === "auto-worktree"}>
                <span title="Isolated worktree" class="inline-flex shrink-0">
                  <WorktreeIcon class="w-3 h-3 text-subtle shrink-0" />
                </span>
              </Show>
            </span>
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
                  anchorRect: {
                    top: rect.top,
                    bottom: rect.bottom,
                    left: rect.left,
                    right: rect.right,
                  },
                  threadId: thread.id,
                  projectDirectory: thread.workingDirectory,
                  projectLabel: options.projectLabel,
                  isGeneral: options.isGeneral,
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
                class={`w-full pr-2 py-1.5 rounded-control flex items-center gap-2 text-left text-[12px] transition-colors ${
                  options.indented ? "pl-[44px]" : "pl-[22px]"
                } ${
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
  };

  const toggleProject = (key: string) => {
    setCollapsedProjects((previous) => ({ ...previous, [key]: !previous[key] }));
  };

  const toggleBranches = (threadId: string) => {
    setExpandedThreads((previous) => ({ ...previous, [threadId]: !previous[threadId] }));
  };

  function threadStatus(
    threadId: string,
  ): "running" | "error" | "attention" | "done" | "idle" {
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
  }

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
    <Show when={battenStore.state.sidebarOpen}>
      <div
        aria-hidden="true"
        onClick={() => battenStore.setState("sidebarOpen", false)}
        class="fixed md:hidden inset-x-0 top-[44px] bottom-0 z-20 bg-fg/15"
      />
      <aside
        ref={sidebarAsideRef}
        style={{ "--batten-sidebar-width": `${battenStore.state.sidebarWidth}px` }}
        class={`fixed md:static top-[44px] bottom-0 left-0 z-30 w-[254px] md:w-[var(--batten-sidebar-width,254px)] shrink-0 bg-shell flex flex-col pt-0 pb-2 md:pb-0 px-2 md:px-0 min-h-0 shadow-glass md:shadow-none transition-[opacity,transform] duration-150 ${
          battenStore.state.sidebarWillCollapse ? "opacity-45 -translate-x-1" : ""
        }`}
      >
        <Show
          when={battenStore.state.view === "settings"}
          fallback={
            <div class="flex-1 flex flex-col justify-between min-h-0">
              <div class="flex-1 overflow-y-auto flex flex-col gap-5">
                <button
                  type="button"
                  onClick={() => battenStore.openNewThread()}
                  class="w-full h-8 rounded-pill bg-action text-action-fg text-[12.5px] font-medium flex items-center justify-center gap-1.5 hover:opacity-90 transition-opacity shrink-0"
                >
                  <PlusIcon class="w-3.5 h-3.5" />
                  <span>New thread</span>
                </button>

                <div class="flex flex-col gap-5">
                  <Show when={showProjectsSection()}>
                    <div class="flex flex-col gap-1">
                      <div class="group/section px-2 py-1 flex items-center justify-between">
                        <span class="text-[11px] font-medium text-muted tracking-wide">Projects</span>
                        <div class="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            aria-label="New project"
                            title="New project"
                            onClick={() => battenStore.setState("createProjectModalOpen", true)}
                            class="w-6 h-6 rounded-pill text-muted hover:text-fg hover:bg-surface-hover flex items-center justify-center opacity-0 pointer-events-none group-hover/section:opacity-100 group-hover/section:pointer-events-auto group-focus-within/section:opacity-100 group-focus-within/section:pointer-events-auto transition-[opacity,color,background-color]"
                          >
                            <FolderPlusIcon class="w-3.5 h-3.5 shrink-0" />
                          </button>
                          <button
                            ref={projectsFilterButtonRef}
                            type="button"
                            aria-label="Filter and sort projects"
                            aria-expanded={openFilterMenu()?.section === "projects"}
                            aria-haspopup="true"
                            title="Sort & filter projects"
                            onClick={(event) =>
                              toggleSectionFilterMenu("projects", event.currentTarget)
                            }
                            class={`h-6 rounded-pill flex items-center justify-center gap-1 transition-colors ${
                              activeProjectsFilterCount() > 0
                                ? "px-2 bg-action text-action-fg"
                                : "w-6 text-muted hover:text-fg hover:bg-surface-hover"
                            }`}
                          >
                            <SlidersIcon class="w-3 h-3 shrink-0" />
                            <Show when={activeProjectsFilterCount() > 0}>
                              <span class="text-[10px] font-medium tabular-nums leading-none shrink-0">
                                {activeProjectsFilterCount()}
                              </span>
                            </Show>
                          </button>
                        </div>
                      </div>
                      <Show
                        when={projectGroups().length > 0}
                        fallback={
                          <div class="px-2 py-1.5 flex items-center justify-between gap-2 text-[12px] text-muted">
                            <span>
                              {activeProjectsFilterCount() > 0
                                ? "No matching projects"
                                : "No projects yet"}
                            </span>
                            <Show when={activeProjectsFilterCount() > 0}>
                              <button
                                type="button"
                                onClick={() => resetSectionFilter("projects")}
                                class="text-fg hover:underline font-medium shrink-0"
                              >
                                Reset
                              </button>
                            </Show>
                          </div>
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
                            const isProjectDragging = () =>
                              dragPayload()?.kind === "project" && dragPayload()?.id === group.key;
                            const projectDropSide = () => {
                              const indicator = dropIndicator();
                              if (!indicator || indicator.kind !== "project" || indicator.id !== group.key) {
                                return null;
                              }
                              return indicator.position;
                            };
                            const isThreadDropTarget = () => {
                              const indicator = dropIndicator();
                              return Boolean(
                                indicator &&
                                  indicator.kind === "group" &&
                                  indicator.id === group.key,
                              );
                            };
                            const groupThreadIds = () => group.threads.map((entry) => entry.id);
                            return (
                              <div
                                onDragLeave={(event) => {
                                  const nextTarget = event.relatedTarget as Node | null;
                                  if (nextTarget && event.currentTarget.contains(nextTarget)) {
                                    return;
                                  }
                                  const indicator = dropIndicator();
                                  if (indicator?.kind === "group" && indicator.id === group.key) {
                                    setDropIndicator(null);
                                  }
                                }}
                                class={`flex flex-col gap-0.5 rounded-control transition-colors ${
                                  isThreadDropTarget()
                                    ? "ring-1 ring-fg/35 bg-surface-hover/40"
                                    : ""
                                }`}
                              >
                                <div
                                  draggable={true}
                                  onDragStart={(event) => {
                                    setDragPayload({
                                      kind: "project",
                                      id: group.key,
                                      groupKey: group.key,
                                    });
                                    event.dataTransfer?.setData("text/plain", group.key);
                                    if (event.dataTransfer) {
                                      event.dataTransfer.effectAllowed = "move";
                                    }
                                  }}
                                  onDragEnd={clearDragState}
                                  onDragOver={(event) => {
                                    const payload = dragPayload();
                                    if (!payload) {
                                      return;
                                    }
                                    if (payload.kind === "project" && payload.id !== group.key) {
                                      event.preventDefault();
                                      setDropIndicator({
                                        kind: "project",
                                        id: group.key,
                                        position: computeInsertPosition(event),
                                      });
                                    } else if (payload.kind === "thread" && payload.groupKey !== group.key) {
                                      event.preventDefault();
                                      setDropIndicator({
                                        kind: "group",
                                        id: group.key,
                                        position: "before",
                                      });
                                    }
                                  }}
                                  onDragLeave={() => {
                                    const indicator = dropIndicator();
                                    if (indicator?.kind === "project" && indicator.id === group.key) {
                                      setDropIndicator(null);
                                    }
                                  }}
                                  onDrop={(event) => {
                                    const payload = dragPayload();
                                    if (!payload) {
                                      clearDragState();
                                      return;
                                    }
                                    event.preventDefault();
                                    event.stopPropagation();
                                    const position = computeInsertPosition(event);
                                    clearDragState();
                                    if (payload.kind === "project" && payload.id !== group.key) {
                                      if (projectsFilter().sort !== "manual") {
                                        updateSectionFilter("projects", { sort: "manual" });
                                      }
                                      battenStore.reorderProjects(
                                        projectGroups().map((entry) => entry.key),
                                        payload.id,
                                        group.key,
                                        position,
                                      );
                                    } else if (payload.kind === "thread" && payload.groupKey !== group.key) {
                                      if (projectsFilter().sort !== "manual") {
                                        updateSectionFilter("projects", { sort: "manual" });
                                      }
                                      void battenStore.moveThreadToGroup(
                                        payload.id,
                                        group.directory,
                                        group.key,
                                        groupThreadIds(),
                                      );
                                    }
                                  }}
                                  onContextMenu={(event) => {
                                    event.preventDefault();
                                    battenStore.setState("contextMenu", {
                                      kind: "project",
                                      x: event.clientX,
                                      y: event.clientY,
                                      projectKey: group.key,
                                      projectDirectory: group.directory,
                                      projectLabel: group.label,
                                      isGeneral: false,
                                    });
                                  }}
                                  class={`group relative w-full rounded-control flex items-center justify-between transition-colors ${
                                    isProjectDragging() ? "opacity-40" : ""
                                  } ${
                                    isThreadDropTarget()
                                      ? "bg-surface-hover/70"
                                      : "hover:bg-surface-hover"
                                  }`}
                                >
                                  <Show when={projectDropSide() === "before"}>
                                    <span
                                      aria-hidden="true"
                                      class="pointer-events-none absolute inset-x-1.5 top-0 h-[2px] rounded-pill bg-fg/70 z-10"
                                    />
                                  </Show>
                                  <Show when={projectDropSide() === "after"}>
                                    <span
                                      aria-hidden="true"
                                      class="pointer-events-none absolute inset-x-1.5 bottom-0 h-[2px] rounded-pill bg-fg/70 z-10"
                                    />
                                  </Show>
                                  <button
                                    type="button"
                                    aria-expanded={!isCollapsed()}
                                    onClick={(event) => {
                                      if (event.detail > 0) {
                                        event.currentTarget.blur();
                                      }
                                      toggleProject(group.key);
                                    }}
                                    class="flex-1 min-w-0 px-2 py-1.5 flex items-center gap-2 text-[12.5px] font-normal text-left transition-colors text-muted group-hover:text-fg"
                                  >
                                    <Show
                                      when={!isCollapsed()}
                                      fallback={<FolderIcon class="w-3.5 h-3.5 text-muted/80 group-hover:text-muted transition-colors shrink-0" />}
                                    >
                                      <FolderOpenIcon class="w-3.5 h-3.5 text-muted/80 group-hover:text-muted transition-colors shrink-0" />
                                    </Show>
                                    <span class="truncate" title={group.label}>{group.label}</span>
                                    <Show when={isProjectPinned()}>
                                      <PinIcon class="w-3 h-3 text-subtle shrink-0" />
                                    </Show>
                                  </button>

                                  <Show when={isThreadDropTarget()}>
                                    <span class="text-[11px] font-medium text-fg pr-2 whitespace-nowrap shrink-0 max-w-[130px] truncate">
                                      Move to {group.label}
                                    </span>
                                  </Show>

                                  <Show when={isCollapsed() && !isThreadDropTarget()}>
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
                                      isThreadDropTarget()
                                        ? "hidden"
                                        : isProjectMenuOpen()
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
                                          anchorRect: {
                                            top: rect.top,
                                            bottom: rect.bottom,
                                            left: rect.left,
                                            right: rect.right,
                                          },
                                          projectKey: group.key,
                                          projectDirectory: group.directory,
                                          projectLabel: group.label,
                                          isGeneral: false,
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
                                        battenStore.openNewThread(group.directory);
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
                                      {(thread) =>
                                        renderThreadRow(thread, {
                                          indented: true,
                                          projectLabel: group.label,
                                          isGeneral: false,
                                          groupKey: group.key,
                                          targetDirectory: group.directory,
                                          groupThreadIds: groupThreadIds(),
                                        })
                                      }
                                    </For>
                                  </div>
                                </Show>
                              </div>
                            );
                          }}
                        </For>
                      </Show>
                    </div>
                  </Show>

                  <div
                    onDragOver={(event) => {
                      const payload = dragPayload();
                      if (payload?.kind === "thread" && payload.groupKey !== GENERAL_GROUP_KEY) {
                        event.preventDefault();
                        setDropIndicator({
                          kind: "group",
                          id: GENERAL_GROUP_KEY,
                          position: "before",
                        });
                      }
                    }}
                    onDragLeave={(event) => {
                      const nextTarget = event.relatedTarget as Node | null;
                      if (nextTarget && event.currentTarget.contains(nextTarget)) {
                        return;
                      }
                      const indicator = dropIndicator();
                      if (indicator?.kind === "group" && indicator.id === GENERAL_GROUP_KEY) {
                        setDropIndicator(null);
                      }
                    }}
                    onDrop={(event) => {
                      const payload = dragPayload();
                      if (!payload || payload.kind !== "thread" || payload.groupKey === GENERAL_GROUP_KEY) {
                        clearDragState();
                        return;
                      }
                      event.preventDefault();
                      clearDragState();
                      if (conversationsFilter().sort !== "manual") {
                        updateSectionFilter("conversations", { sort: "manual" });
                      }
                      void battenStore.moveThreadToGroup(
                        payload.id,
                        "",
                        GENERAL_GROUP_KEY,
                        generalThreads().map((entry) => entry.id),
                      );
                    }}
                    class={`flex flex-col gap-1 rounded-control transition-colors ${
                      dropIndicator()?.kind === "group" && dropIndicator()?.id === GENERAL_GROUP_KEY
                        ? "ring-1 ring-fg/35 bg-surface-hover/50"
                        : ""
                    }`}
                  >
                    <div class="group/section px-2 py-1 flex items-center justify-between gap-2">
                      <span class="text-[11px] font-medium text-muted tracking-wide">
                        Conversations
                      </span>
                      <Show
                        when={
                          dropIndicator()?.kind === "group" &&
                          dropIndicator()?.id === GENERAL_GROUP_KEY
                        }
                      >
                        <span class="text-[11px] font-medium text-fg whitespace-nowrap shrink-0">
                          Move to General
                        </span>
                      </Show>
                      <div
                        class={`items-center gap-1 shrink-0 ${
                          dropIndicator()?.kind === "group" &&
                          dropIndicator()?.id === GENERAL_GROUP_KEY
                            ? "hidden"
                            : "flex"
                        }`}
                      >
                        <button
                          type="button"
                          aria-label="New conversation"
                          title="New conversation"
                          onClick={() => battenStore.openNewThread("")}
                          class="w-6 h-6 rounded-pill text-muted hover:text-fg hover:bg-surface-hover flex items-center justify-center opacity-0 pointer-events-none group-hover/section:opacity-100 group-hover/section:pointer-events-auto group-focus-within/section:opacity-100 group-focus-within/section:pointer-events-auto transition-[opacity,color,background-color]"
                        >
                          <ChatPlusIcon class="w-3.5 h-3.5 shrink-0" />
                        </button>
                        <button
                          ref={conversationsFilterButtonRef}
                          type="button"
                          aria-label="Filter and sort conversations"
                          aria-expanded={openFilterMenu()?.section === "conversations"}
                          aria-haspopup="true"
                          title="Sort & filter conversations"
                          onClick={(event) =>
                            toggleSectionFilterMenu("conversations", event.currentTarget)
                          }
                          class={`h-6 rounded-pill flex items-center justify-center gap-1 transition-colors ${
                            activeConversationsFilterCount() > 0
                              ? "px-2 bg-action text-action-fg"
                              : "w-6 text-muted hover:text-fg hover:bg-surface-hover"
                          }`}
                        >
                          <SlidersIcon class="w-3 h-3 shrink-0" />
                          <Show when={activeConversationsFilterCount() > 0}>
                            <span class="text-[10px] font-medium tabular-nums leading-none shrink-0">
                              {activeConversationsFilterCount()}
                            </span>
                          </Show>
                        </button>
                      </div>
                    </div>
                    <Show
                      when={generalThreads().length > 0}
                      fallback={
                        <div class="px-2 py-1.5 flex items-center justify-between gap-2 text-[12px] text-muted">
                          <span>
                            {activeConversationsFilterCount() > 0
                              ? "No matching chats"
                              : "No conversations yet"}
                          </span>
                          <Show when={activeConversationsFilterCount() > 0}>
                            <button
                              type="button"
                              onClick={() => resetSectionFilter("conversations")}
                              class="text-fg hover:underline font-medium shrink-0"
                            >
                              Reset
                            </button>
                          </Show>
                        </div>
                      }
                    >
                      <div class="flex flex-col gap-0.5">
                        <For each={generalThreads()}>
                          {(thread) =>
                            renderThreadRow(thread, {
                              indented: false,
                              projectLabel: "Conversations",
                              isGeneral: true,
                              groupKey: GENERAL_GROUP_KEY,
                              targetDirectory: "",
                              groupThreadIds: generalThreads().map((entry) => entry.id),
                            })
                          }
                        </For>
                      </div>
                    </Show>
                  </div>
                </div>
              </div>

              <div class="mt-2 flex flex-col gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => battenStore.openSettings()}
                  class="w-full px-2.5 py-2 rounded-control hover:bg-surface-hover flex items-center gap-2 text-[13px] text-muted hover:text-fg transition-colors shrink-0"
                >
                  <SettingsIcon class="w-4 h-4" />
                  <span>Settings</span>
                </button>
              </div>
            </div>
          }
        >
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
                    <For each={group.items}>{(entry) => settingsItem(entry)}</For>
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
        </Show>
      </aside>
      <Show when={openFilterMenu()}>
        {(menuState) => {
          const section = () => menuState().section;
          const activeFilter = () => getSectionFilter(section());
          const activeCount = () => countActiveSidebarFilters(activeFilter());
          const sectionLabel = () => (section() === "projects" ? "Projects" : "Conversations");
          return (
            <Portal>
              <div
                ref={filterPopoverRef}
                role="dialog"
                aria-label={`Sort and filter ${sectionLabel()}`}
                style={{
                  left: `${menuState().left}px`,
                  top: `${menuState().top}px`,
                  width: `${POPOVER_WIDTH_PX}px`,
                }}
                class="fixed z-50 rounded-card border border-line bg-surface shadow-glass p-3 flex flex-col gap-3"
              >
                <div class="flex items-center justify-between gap-2">
                  <span class="text-[12px] font-medium text-fg">{sectionLabel()}</span>
                  <Show when={activeCount() > 0}>
                    <button
                      type="button"
                      onClick={() => resetSectionFilter(section())}
                      class="text-[11.5px] font-medium text-muted hover:text-fg transition-colors"
                    >
                      Reset
                    </button>
                  </Show>
                </div>

                <div class="h-8 rounded-control border border-line bg-surface px-2.5 flex items-center gap-1.5 focus-within:border-fg">
                  <SearchIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                  <input
                    ref={filterSearchInputRef}
                    type="text"
                    value={activeFilter().query}
                    onInput={(event) =>
                      updateSectionFilter(section(), { query: event.currentTarget.value })
                    }
                    placeholder={
                      section() === "projects" ? "Filter projects..." : "Filter conversations..."
                    }
                    aria-label={`Filter ${sectionLabel().toLowerCase()}`}
                    class="flex-1 min-w-0 bg-transparent text-[12px] text-fg placeholder:text-subtle focus:outline-none"
                  />
                </div>

                <div class="flex items-center justify-between gap-2">
                  <span class="text-[11.5px] text-muted">Sort by</span>
                  <SelectControl
                    ariaLabel={`Sort ${sectionLabel().toLowerCase()}`}
                    value={activeFilter().sort}
                    onChange={(value) =>
                      updateSectionFilter(section(), { sort: value as SidebarSortMode })
                    }
                    options={[
                      { value: "manual", label: "Manual" },
                      { value: "recent", label: "Recent" },
                      { value: "oldest", label: "Oldest" },
                      { value: "name", label: "A-Z" },
                      { value: "status", label: "Status" },
                    ]}
                  />
                </div>

                <div class="flex flex-col gap-1.5">
                  <span class="text-[11.5px] text-muted">Status</span>
                  <div class="flex items-center gap-1 flex-nowrap">
                    {(
                      [
                        { value: "all", label: "All" },
                        { value: "active", label: "Running" },
                        { value: "pinned", label: "Pinned" },
                        { value: "attention", label: "Attention" },
                      ] as Array<{ value: SidebarStatusFilter; label: string }>
                    ).map((choice) => (
                      <button
                        type="button"
                        aria-pressed={activeFilter().status === choice.value}
                        onClick={() => updateSectionFilter(section(), { status: choice.value })}
                        class={`h-6 px-2 rounded-pill text-[11px] font-medium whitespace-nowrap transition-colors ${
                          activeFilter().status === choice.value
                            ? "bg-action text-action-fg"
                            : "bg-surface-2 hover:bg-surface-hover text-muted hover:text-fg"
                        }`}
                      >
                        {choice.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div class="flex items-center justify-between gap-2 pt-0.5">
                  <span class="text-[12px] text-fg">Archived only</span>
                  <button
                    type="button"
                    role="switch"
                    aria-label="Archived only"
                    aria-checked={activeFilter().archivedOnly}
                    onClick={() =>
                      updateSectionFilter(section(), {
                        archivedOnly: !activeFilter().archivedOnly,
                      })
                    }
                    class={`w-8 h-[18px] rounded-pill p-0.5 flex items-center transition-colors shrink-0 ${
                      activeFilter().archivedOnly
                        ? "bg-action justify-end"
                        : "bg-line border border-fg/15 justify-start"
                    }`}
                  >
                    <span
                      class={`w-3.5 h-3.5 rounded-pill transition-transform ${
                        activeFilter().archivedOnly ? "bg-action-fg" : "bg-surface"
                      }`}
                    />
                  </button>
                </div>
              </div>
            </Portal>
          );
        }}
      </Show>
    </Show>
  );
}
