import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import {
  countActiveSidebarFilters,
  DEFAULT_SIDEBAR_FILTER_STATE,
  filterAndSortThreads,
  sortProjectGroups,
  type SidebarFilterState,
} from "../../lib/sidebar-list";
import { resolveProjectDisplayDirectory, type ThreadRecord } from "../../lib/types";
import { basenameOfPath, battenStore } from "../../state/store";
import {
  ChatPlusIcon,
  FolderPlusIcon,
  PlusIcon,
  SettingsIcon,
  SlidersIcon,
} from "../Icons";
import {
  type OpenFilterMenuState,
  POPOVER_ESTIMATED_HEIGHT_PX,
  POPOVER_WIDTH_PX,
  SidebarFilterPopover,
  type SidebarFilterSection,
} from "./SidebarFilterPopover";
import { type ProjectGroup, SidebarProjectGroup } from "./SidebarProjectGroup";
import { SidebarSettingsNav } from "./SidebarSettingsNav";
import {
  type DragPayload,
  type DropIndicator,
  GENERAL_GROUP_KEY,
  getThreadStatus,
  SidebarThreadRow,
} from "./SidebarThreadRow";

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

  const clearDragState = () => {
    setDragPayload(null);
    setDropIndicator(null);
    battenStore.setState("draggingThread", null);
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
      statusById: getThreadStatus,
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
        statusById: getThreadStatus,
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

  const toggleProject = (key: string) => {
    setCollapsedProjects((previous) => ({ ...previous, [key]: !previous[key] }));
  };

  const toggleBranches = (threadId: string) => {
    setExpandedThreads((previous) => ({ ...previous, [threadId]: !previous[threadId] }));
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
                            <span class="text-[11px] font-medium tabular-nums leading-none shrink-0">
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
                        {(group) => (
                          <SidebarProjectGroup
                            group={group}
                            allProjectKeys={() => projectGroups().map((entry) => entry.key)}
                            isCollapsed={Boolean(collapsedProjects()[group.key])}
                            onToggleCollapse={toggleProject}
                            expandedThreads={expandedThreads}
                            onToggleBranches={toggleBranches}
                            nowMs={nowMs}
                            dragPayload={dragPayload}
                            setDragPayload={setDragPayload}
                            dropIndicator={dropIndicator}
                            setDropIndicator={setDropIndicator}
                            clearDragState={clearDragState}
                            getSectionFilter={getSectionFilter}
                            updateSectionFilter={updateSectionFilter}
                          />
                        )}
                      </For>
                    </Show>
                  </div>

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
                            <span class="text-[11px] font-medium tabular-nums leading-none shrink-0">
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
                          {(thread) => (
                            <SidebarThreadRow
                              thread={thread}
                              indented={false}
                              projectLabel="Conversations"
                              isGeneral={true}
                              groupKey={GENERAL_GROUP_KEY}
                              targetDirectory=""
                              groupThreadIds={generalThreads().map((entry) => entry.id)}
                              nowMs={nowMs}
                              isExpanded={Boolean(expandedThreads()[thread.id])}
                              onToggleBranches={toggleBranches}
                              dragPayload={dragPayload}
                              setDragPayload={setDragPayload}
                              dropIndicator={dropIndicator}
                              setDropIndicator={setDropIndicator}
                              clearDragState={clearDragState}
                              getSectionFilter={getSectionFilter}
                              updateSectionFilter={updateSectionFilter}
                            />
                          )}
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
          <SidebarSettingsNav />
        </Show>
      </aside>
      <SidebarFilterPopover
        openFilterMenu={openFilterMenu}
        getSectionFilter={getSectionFilter}
        updateSectionFilter={updateSectionFilter}
        resetSectionFilter={resetSectionFilter}
        getAnchorRefs={() => [projectsFilterButtonRef, conversationsFilterButtonRef]}
        onClose={() => setOpenFilterMenu(null)}
      />
    </Show>
  );
}
