import { createMemo, createSignal, For, Show } from "solid-js";
import { formatShortcut } from "../lib/platform";
import type { SettingsTab, ThreadRecord } from "../lib/types";
import { basenameOfPath, battenStore } from "../state/store";
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  BellIcon,
  ChatIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CpuIcon,
  DatabaseIcon,
  FolderIcon,
  KeyboardIcon,
  LinkIcon,
  LockIcon,
  PlugIcon,
  PlusIcon,
  SettingsIcon,
  ShieldCheckIcon,
  SlidersIcon,
  SpinnerIcon,
  SunIcon,
} from "./Icons";

interface ProjectGroup {
  key: string;
  label: string;
  directory: string;
  threads: ThreadRecord[];
}

export function Sidebar() {
  const [collapsedProjects, setCollapsedProjects] = createSignal<Record<string, boolean>>({});
  const [expandedThreads, setExpandedThreads] = createSignal<Record<string, boolean>>({});

  const visibleThreads = createMemo(() =>
    battenStore.state.threads.filter((thread) => !thread.archived),
  );

  const projectGroups = createMemo<ProjectGroup[]>(() => {
    const groups = new Map<string, ProjectGroup>();
    for (const thread of visibleThreads()) {
      const label = basenameOfPath(thread.workingDirectory);
      const key = thread.workingDirectory;
      const existing = groups.get(key);
      if (existing) {
        existing.threads.push(thread);
      } else {
        groups.set(key, { key, label, directory: thread.workingDirectory, threads: [thread] });
      }
    }
    return Array.from(groups.values());
  });

  const recentThreads = createMemo(() => visibleThreads().slice(0, 5));

  const toggleProject = (key: string) => {
    setCollapsedProjects((previous) => ({ ...previous, [key]: !previous[key] }));
  };

  const toggleBranches = (threadId: string) => {
    setExpandedThreads((previous) => ({ ...previous, [threadId]: !previous[threadId] }));
  };

  const threadStatus = (threadId: string): "approval" | "running" | "idle" => {
    if (battenStore.state.pendingApprovals.some((entry) => entry.threadId === threadId)) {
      return "approval";
    }
    if (battenStore.state.streamingTurn?.threadId === threadId) {
      return "running";
    }
    return "idle";
  };

  const driftCount = createMemo(() => {
    const report = battenStore.state.mcpDrift;
    if (!report) {
      return 0;
    }
    return report.targets.filter((target) => !target.inSync).length;
  });

  const settingsItem = (tab: SettingsTab, label: string, icon: () => ReturnType<typeof CpuIcon>, badge?: number) => (
    <button
      type="button"
      onClick={() => battenStore.openSettings(tab)}
      class={`w-full px-2.5 py-1.5 rounded-control flex items-center justify-between text-left text-[13px] transition-colors ${
        battenStore.state.settingsTab === tab
          ? "bg-surface-hover font-medium text-fg"
          : "text-muted hover:text-fg hover:bg-surface-hover"
      }`}
    >
      <span class="flex items-center gap-2.5">
        {icon()}
        <span>{label}</span>
      </span>
      <Show when={badge && badge > 0}>
        <span class="font-mono text-[11px] text-subtle">{badge}</span>
      </Show>
    </button>
  );

  return (
    <Show when={battenStore.state.sidebarOpen}>
      <div
        aria-hidden="true"
        onClick={() => battenStore.setState("sidebarOpen", false)}
        class="fixed md:hidden inset-x-0 inset-y-[44px] z-20 bg-fg/15"
      />
      <aside class="fixed md:static inset-y-[44px] left-0 z-30 w-[254px] shrink-0 bg-shell flex flex-col pt-1 pb-1 px-2 md:px-1 min-h-0 shadow-glass md:shadow-none">
        <Show
          when={battenStore.state.view === "settings"}
          fallback={
            <div class="flex-1 flex flex-col justify-between min-h-0">
              <div class="flex-1 overflow-y-auto flex flex-col gap-6 pr-0.5">
                <button
                  type="button"
                  onClick={() => battenStore.openNewThread()}
                  class="w-full h-9 rounded-pill bg-action text-action-fg text-[13px] font-medium flex items-center justify-center gap-1.5 hover:opacity-90 transition-opacity shrink-0"
                >
                  <PlusIcon class="w-3.5 h-3.5" />
                  <span>New thread</span>
                </button>

                <div class="flex flex-col gap-1">
                  <div class="px-2 py-1 text-[11px] font-medium text-subtle tracking-wide">Projects</div>
                  <Show
                    when={projectGroups().length > 0}
                    fallback={
                      <div class="px-2 py-2 text-[12px] text-subtle">No threads yet</div>
                    }
                  >
                    <For each={projectGroups()}>
                      {(group) => {
                        const isCollapsed = () => Boolean(collapsedProjects()[group.key]);
                        return (
                          <div class="flex flex-col gap-0.5">
                            <button
                              type="button"
                              onClick={() => toggleProject(group.key)}
                              onContextMenu={(event) => {
                                event.preventDefault();
                                battenStore.setState("contextMenu", {
                                  kind: "project",
                                  x: event.clientX,
                                  y: event.clientY,
                                  projectKey: group.key,
                                  projectDirectory: group.directory,
                                });
                              }}
                              class="w-full px-2 py-1.5 rounded-control flex items-center justify-between text-[13px] font-medium text-fg hover:bg-surface-hover transition-colors"
                            >
                              <span class="flex items-center gap-1.5 truncate">
                                <Show
                                  when={!isCollapsed()}
                                  fallback={<ChevronRightIcon class="w-3.5 h-3.5 text-muted" />}
                                >
                                  <ChevronDownIcon class="w-3.5 h-3.5 text-muted" />
                                </Show>
                                <FolderIcon class="w-3.5 h-3.5 text-muted" />
                                <span class="truncate">{group.label}</span>
                              </span>
                              <Show when={isCollapsed()}>
                                <span class="font-mono text-[11px] text-subtle">{group.threads.length}</span>
                              </Show>
                            </button>

                            <Show when={!isCollapsed()}>
                              <div class="pl-3 flex flex-col gap-0.5">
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

                                    return (
                                      <>
                                        <div
                                          class={`w-full rounded-control flex items-center justify-between transition-colors ${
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
                                            });
                                          }}
                                        >
                                          <button
                                            type="button"
                                            onClick={() => void battenStore.openThread(thread.id)}
                                            class="flex-1 min-w-0 px-2.5 py-1.5 flex items-center gap-2 text-left text-[12.5px]"
                                          >
                                            <Show when={status() === "approval"}>
                                              <AlertTriangleIcon class="w-3.5 h-3.5 text-warn shrink-0" />
                                            </Show>
                                            <Show when={status() === "running"}>
                                              <SpinnerIcon class="w-3.5 h-3.5 text-fg shrink-0" />
                                            </Show>
                                            <Show when={status() === "idle"}>
                                              <CheckIcon class="w-3.5 h-3.5 text-ok shrink-0" />
                                            </Show>
                                            <span class="truncate">{thread.title}</span>
                                          </button>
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
                                                class={`w-full pl-7 pr-2.5 py-1.5 rounded-control flex items-center gap-2 text-left text-[12px] transition-colors ${
                                                  battenStore.state.activeBranchId === branch.id
                                                    ? "text-fg font-medium bg-surface-2"
                                                    : "text-muted hover:text-fg hover:bg-surface-hover"
                                                }`}
                                              >
                                                <span class="truncate">{branch.label}</span>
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

                <Show when={recentThreads().length > 0}>
                  <div class="flex flex-col gap-0.5">
                    <div class="px-2 py-1 text-[11px] font-medium text-subtle tracking-wide">Recents</div>
                    <For each={recentThreads()}>
                      {(thread) => (
                        <button
                          type="button"
                          onClick={() => void battenStore.openThread(thread.id)}
                          class="w-full px-2.5 py-1.5 rounded-control hover:bg-surface-hover flex items-center gap-2 text-left text-[12.5px] text-muted hover:text-fg transition-colors"
                        >
                          <ChatIcon class="w-3.5 h-3.5 shrink-0" />
                          <span class="truncate">{thread.title}</span>
                        </button>
                      )}
                    </For>
                  </div>
                </Show>
              </div>

              <button
                type="button"
                onClick={() => battenStore.openSettings()}
                class="w-full px-2.5 py-2 mt-2 rounded-control hover:bg-surface-hover flex items-center justify-between text-[13px] text-muted hover:text-fg transition-colors shrink-0"
              >
                <span class="flex items-center gap-2">
                  <SettingsIcon class="w-4 h-4" />
                  <span>Settings</span>
                </span>
                <span class="font-mono text-[11px] text-subtle">{formatShortcut(",")}</span>
              </button>
            </div>
          }
        >
          <div class="flex-1 flex flex-col justify-start gap-6 overflow-y-auto">
            <button
              type="button"
              onClick={() => {
                if (battenStore.state.activeThreadId) {
                  void battenStore.openThread(battenStore.state.activeThreadId);
                } else {
                  battenStore.openNewThread();
                }
              }}
              class="w-full h-9 px-2.5 rounded-control hover:bg-surface-hover flex items-center gap-2.5 text-[13px] font-medium text-fg transition-colors"
            >
              <ArrowLeftIcon class="w-4 h-4 text-muted shrink-0" />
              <span>Back to chats</span>
            </button>

            <div class="flex flex-col gap-0.5">
              <div class="text-[12px] text-subtle font-normal px-2.5 pb-1">AI &amp; Tools</div>
              {settingsItem("providers", "Providers", () => <CpuIcon class="w-4 h-4 shrink-0" />)}
              {settingsItem("mcp", "MCP & Tools", () => <PlugIcon class="w-4 h-4 shrink-0" />, driftCount())}
              {settingsItem("checks", "Checks", () => <ShieldCheckIcon class="w-4 h-4 shrink-0" />)}
              {settingsItem("approvals", "Approvals", () => <LockIcon class="w-4 h-4 shrink-0" />)}
            </div>

            <div class="flex flex-col gap-0.5">
              <div class="text-[12px] text-subtle font-normal px-2.5 pb-1">App</div>
              {settingsItem("general", "General", () => <SlidersIcon class="w-4 h-4 shrink-0" />)}
              {settingsItem("appearance", "Appearance", () => <SunIcon class="w-4 h-4 shrink-0" />)}
              {settingsItem("notifications", "Notifications", () => <BellIcon class="w-4 h-4 shrink-0" />)}
              {settingsItem("shortcuts", "Keyboard shortcuts", () => <KeyboardIcon class="w-4 h-4 shrink-0" />)}
            </div>

            <div class="flex flex-col gap-0.5">
              <div class="text-[12px] text-subtle font-normal px-2.5 pb-1">System</div>
              {settingsItem("connections", "Connections", () => <LinkIcon class="w-4 h-4 shrink-0" />)}
              {settingsItem("storage", "Storage & Export", () => <DatabaseIcon class="w-4 h-4 shrink-0" />)}
            </div>
          </div>
        </Show>
      </aside>
    </Show>
  );
}
