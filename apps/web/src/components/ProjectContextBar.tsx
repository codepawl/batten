import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { attachDismissHandlers } from "../lib/dismiss";
import { resolveProjectDisplayDirectory } from "../lib/types";
import { basenameOfPath, battenStore } from "../state/store";
import {
  CheckIcon,
  ChevronDownIcon,
  FolderIcon,
  FolderOffIcon,
  FolderPlusIcon,
  GitBranchIcon,
  SearchIcon,
  WorktreeIcon,
} from "./Icons";

function normalizeKey(targetPath: string): string {
  return targetPath.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
}

function parentFolderLabel(targetPath: string): string {
  const normalized = targetPath.replaceAll("\\", "/").replace(/\/+$/, "");
  const lastSlash = normalized.lastIndexOf("/");
  if (lastSlash <= 0) {
    return "";
  }
  const parent = normalized.slice(0, lastSlash);
  return basenameOfPath(parent);
}

export function ProjectContextBar(props: { placement?: "top" | "bottom" }) {
  const popoverPositionClass = () =>
    props.placement === "top" ? "bottom-[calc(100%+8px)]" : "top-[calc(100%+8px)]";
  const [projectMenuOpen, setProjectMenuOpen] = createSignal(false);
  const [branchMenuOpen, setBranchMenuOpen] = createSignal(false);
  const [searchQuery, setSearchQuery] = createSignal("");
  const [pickingFolder, setPickingFolder] = createSignal(false);
  const [manualInputOpen, setManualInputOpen] = createSignal(false);
  const [manualPath, setManualPath] = createSignal("");

  let projectButtonRef: HTMLButtonElement | undefined;
  let projectMenuRef: HTMLDivElement | undefined;
  let searchInputRef: HTMLInputElement | undefined;
  let manualInputRef: HTMLInputElement | undefined;
  let branchButtonRef: HTMLButtonElement | undefined;
  let branchMenuRef: HTMLDivElement | undefined;

  createEffect(() => {
    if (!projectMenuOpen()) {
      setSearchQuery("");
      setManualInputOpen(false);
      return;
    }
    queueMicrotask(() => {
      searchInputRef?.focus();
    });
    const cleanup = attachDismissHandlers(
      () => [projectButtonRef, projectMenuRef],
      () => setProjectMenuOpen(false),
    );
    onCleanup(cleanup);
  });

  createEffect(() => {
    if (!branchMenuOpen()) {
      return;
    }
    const cleanup = attachDismissHandlers(
      () => [branchButtonRef, branchMenuRef],
      () => setBranchMenuOpen(false),
    );
    onCleanup(cleanup);
  });

  createEffect(() => {
    if (manualInputOpen()) {
      queueMicrotask(() => {
        manualInputRef?.focus();
      });
    }
  });

  const selectedDirectory = createMemo(() => battenStore.state.newThreadDirectory.trim());
  const displayDirectory = createMemo(() => resolveProjectDisplayDirectory(selectedDirectory()));
  const hasProject = createMemo(() => displayDirectory().length > 0);
  const selectedKey = createMemo(() => normalizeKey(displayDirectory()));
  const projectInfo = createMemo(() => battenStore.state.newThreadProjectInfo);
  const isWorktreeSelected = createMemo(
    () =>
      battenStore.state.newThreadWorkspaceMode === "auto-worktree" ||
      (selectedDirectory().length > 0 && displayDirectory() !== selectedDirectory()),
  );

  const projectLabel = createMemo(() => {
    if (hasProject()) {
      return basenameOfPath(displayDirectory());
    }
    return "Choose project";
  });

  const looksLikeFolderPath = (value: string): boolean => {
    const trimmed = value.trim();
    if (!trimmed) {
      return false;
    }
    return (
      /^[A-Za-z]:[\\/]/.test(trimmed) ||
      trimmed.startsWith("/") ||
      trimmed.startsWith("~") ||
      trimmed.startsWith("\\\\") ||
      trimmed.includes("/") ||
      trimmed.includes("\\")
    );
  };

  const directFolderCandidate = createMemo(() => {
    const trimmed = searchQuery().trim();
    if (!looksLikeFolderPath(trimmed)) {
      return null;
    }
    const normalizedInput = normalizeKey(resolveProjectDisplayDirectory(trimmed));
    const exactKnown = battenStore.state.knownProjects.some(
      (entry) => normalizeKey(resolveProjectDisplayDirectory(entry.path)) === normalizedInput,
    );
    return exactKnown ? null : trimmed;
  });

  const branchLabel = createMemo(() => {
    if (battenStore.state.newThreadWorkspaceMode === "auto-worktree") {
      return "New worktree";
    }
    return projectInfo()?.branch ?? "HEAD";
  });

  const duplicateNames = createMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of battenStore.state.knownProjects) {
      const lowered = entry.name.toLowerCase();
      counts.set(lowered, (counts.get(lowered) ?? 0) + 1);
    }
    const duplicates = new Set<string>();
    for (const [name, count] of counts) {
      if (count > 1) {
        duplicates.add(name);
      }
    }
    return duplicates;
  });

  const filteredProjects = createMemo(() => {
    const query = searchQuery().trim().toLowerCase();
    const projects = battenStore.state.knownProjects;
    if (!query) {
      return projects;
    }
    return projects.filter(
      (entry) =>
        entry.name.toLowerCase().includes(query) ||
        entry.path.toLowerCase().includes(query),
    );
  });

  const handleSelectProject = (directory: string) => {
    setProjectMenuOpen(false);
    void battenStore.selectNewThreadProject(directory);
  };

  const handleNewProject = async () => {
    if (pickingFolder()) {
      return;
    }
    setPickingFolder(true);
    try {
      const outcome = await battenStore.pickWorkspaceFolder();
      if (outcome === "picked") {
        setProjectMenuOpen(false);
      } else if (outcome === "remote_fallback") {
        setManualPath(selectedDirectory());
        setManualInputOpen(true);
      }
    } finally {
      setPickingFolder(false);
    }
  };

  const handleApplyManualPath = () => {
    const trimmed = manualPath().trim();
    if (!trimmed) {
      return;
    }
    setManualInputOpen(false);
    setProjectMenuOpen(false);
    void battenStore.selectNewThreadProject(trimmed);
  };

  return (
    <div class="px-2 py-1 flex items-center gap-1 flex-wrap relative z-20">
      <div class="relative inline-flex items-center">
        <button
          ref={projectButtonRef}
          type="button"
          aria-label="Choose project"
          title={hasProject() ? displayDirectory() : "Choose a project folder"}
          aria-expanded={projectMenuOpen()}
          data-revealed={projectMenuOpen() ? "true" : "false"}
          onClick={() => {
            const next = !projectMenuOpen();
            setBranchMenuOpen(false);
            battenStore.closeAllPopovers();
            setProjectMenuOpen(next);
            if (next) {
              void battenStore.refreshProjects();
            }
          }}
          class={`batten-reveal-host h-7 rounded-pill px-2.5 text-[12px] font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap ${
            hasProject()
              ? "text-fg hover:bg-surface-hover"
              : "text-muted hover:text-fg hover:bg-surface-hover"
          }`}
        >
          <FolderIcon class="w-3.5 h-3.5 text-muted shrink-0" />
          <span class="truncate max-w-[180px] sm:max-w-[240px]">{projectLabel()}</span>
          <Show when={isWorktreeSelected()}>
            <span class="rounded-chip bg-surface-2 border border-line px-1.5 py-px text-[10.5px] font-medium text-muted shrink-0">
              Worktree
            </span>
          </Show>
          <ChevronDownIcon
            class={`batten-hover-reveal w-3 h-3 text-muted shrink-0 transition-transform duration-150 ${
              projectMenuOpen() ? "rotate-180" : ""
            }`}
          />
        </button>

        <Show when={projectMenuOpen()}>
          <div
            ref={projectMenuRef}
            class={`absolute ${popoverPositionClass()} left-0 z-40 w-[272px] max-w-[calc(100vw-32px)] rounded-card bg-surface/97 backdrop-blur-[16px] border border-glass-border ring-1 ring-glass-ring shadow-glass overflow-hidden flex flex-col`}
          >
            <div class="px-2.5 py-2 flex items-center gap-2 bg-surface-2/45">
              <SearchIcon class="w-3.5 h-3.5 text-muted shrink-0" />
              <input
                ref={searchInputRef}
                type="text"
                aria-label="Search projects or paste folder path"
                placeholder="Search projects or paste path..."
                value={searchQuery()}
                onInput={(event) => setSearchQuery(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    const firstMatch = filteredProjects()[0];
                    if (firstMatch) {
                      handleSelectProject(firstMatch.path);
                    } else if (directFolderCandidate()) {
                      handleSelectProject(directFolderCandidate()!);
                    }
                  }
                }}
                class="flex-1 min-w-0 bg-transparent text-[12.5px] text-fg placeholder:text-subtle focus:outline-none"
              />
            </div>

            <div class="max-h-[176px] sm:max-h-[212px] overflow-y-auto p-1 flex flex-col gap-0.5">
              <Show when={directFolderCandidate()}>
                {(candidate) => (
                  <button
                    type="button"
                    title={candidate()}
                    onClick={() => handleSelectProject(candidate())}
                    class="w-full rounded-control px-2.5 py-1.5 text-left text-[12px] text-fg hover:bg-surface-2 flex items-center gap-2 transition-colors"
                  >
                    <FolderPlusIcon class="w-3.5 h-3.5 text-info shrink-0" />
                    <span class="truncate font-mono">Use folder: {candidate()}</span>
                  </button>
                )}
              </Show>
              <Show
                when={filteredProjects().length > 0 || Boolean(directFolderCandidate())}
                fallback={
                  <div class="px-2.5 py-3 text-[12px] text-subtle text-center">
                    No matching projects
                  </div>
                }
              >
                <For each={filteredProjects()}>
                  {(entry) => {
                    const entryDisplayPath = () => resolveProjectDisplayDirectory(entry.path);
                    const entryDisplayName = () => basenameOfPath(entryDisplayPath());
                    const isSelected = () =>
                      hasProject() && normalizeKey(entryDisplayPath()) === selectedKey();
                    const showParent = () =>
                      duplicateNames().has(entryDisplayName().toLowerCase()) &&
                      parentFolderLabel(entryDisplayPath()).length > 0;
                    return (
                      <button
                        type="button"
                        title={entryDisplayPath()}
                        onClick={() => handleSelectProject(entryDisplayPath())}
                        class={`w-full rounded-control px-2.5 py-1.5 text-left text-[12.5px] flex items-center gap-2 transition-colors ${
                          isSelected()
                            ? "bg-surface-hover text-fg font-medium"
                            : "text-fg hover:bg-surface-2"
                        }`}
                      >
                        <FolderIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                        <span class="truncate flex-1 min-w-0">
                          {entryDisplayName()}
                          <Show when={showParent()}>
                            <span class="text-subtle font-normal ml-1.5 text-[11.5px]">
                              {parentFolderLabel(entryDisplayPath())}
                            </span>
                          </Show>
                        </span>
                        <Show when={isSelected()}>
                          <CheckIcon class="w-3.5 h-3.5 text-fg shrink-0" />
                        </Show>
                      </button>
                    );
                  }}
                </For>
              </Show>
            </div>

            <div class="p-1 bg-surface-2/45 flex flex-col gap-0.5">
              <Show when={manualInputOpen()}>
                <div class="px-1.5 py-1 flex items-center gap-1.5">
                  <input
                    ref={manualInputRef}
                    type="text"
                    aria-label="Project directory path"
                    placeholder="Path to project directory"
                    value={manualPath()}
                    onInput={(event) => setManualPath(event.currentTarget.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        handleApplyManualPath();
                      }
                    }}
                    class="flex-1 min-w-0 h-7 rounded-control border border-line bg-surface px-2 font-mono text-[11.5px] text-fg focus:outline-none focus:border-fg"
                  />
                  <button
                    type="button"
                    onClick={handleApplyManualPath}
                    class="h-7 rounded-pill bg-action text-action-fg px-2.5 text-[11.5px] font-medium hover:opacity-90 transition-opacity shrink-0"
                  >
                    Use
                  </button>
                </div>
              </Show>

              <button
                type="button"
                disabled={pickingFolder()}
                title="Browse or enter a project directory path"
                onClick={() => void handleNewProject()}
                class="w-full rounded-control px-2.5 py-1.5 text-left text-[12.5px] text-fg hover:bg-surface-hover flex items-center gap-2 transition-colors disabled:opacity-60"
              >
                <FolderPlusIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                <span>{pickingFolder() ? "Opening picker..." : "New project"}</span>
              </button>

              <button
                type="button"
                title="Start a general conversation without a project folder"
                onClick={() => handleSelectProject("")}
                class={`w-full rounded-control px-2.5 py-1.5 text-left text-[12.5px] flex items-center gap-2 transition-colors ${
                  !hasProject()
                    ? "bg-surface-hover text-fg font-medium"
                    : "text-fg hover:bg-surface-hover"
                }`}
              >
                <FolderOffIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                <span class="flex-1 min-w-0">No project</span>
                <Show when={!hasProject()}>
                  <CheckIcon class="w-3.5 h-3.5 text-fg shrink-0" />
                </Show>
              </button>
            </div>
          </div>
        </Show>
      </div>

      <Show when={hasProject() && projectInfo()?.isGitRepo}>
        <div class="sm:relative inline-flex items-center">
          <button
            ref={branchButtonRef}
            type="button"
            aria-label="Branch and worktree"
            aria-expanded={branchMenuOpen()}
            data-revealed={branchMenuOpen() ? "true" : "false"}
            onClick={() => {
              const next = !branchMenuOpen();
              setProjectMenuOpen(false);
              battenStore.closeAllPopovers();
              setBranchMenuOpen(next);
            }}
            class="batten-reveal-host h-7 rounded-pill px-2.5 text-[12px] font-medium text-muted hover:text-fg hover:bg-surface-hover flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <Show
              when={battenStore.state.newThreadWorkspaceMode === "auto-worktree"}
              fallback={<GitBranchIcon class="w-3.5 h-3.5 text-muted shrink-0" />}
            >
              <WorktreeIcon class="w-3.5 h-3.5 text-muted shrink-0" />
            </Show>
            <span class="truncate max-w-[140px]">{branchLabel()}</span>
            <ChevronDownIcon
              class={`batten-hover-reveal w-3 h-3 text-muted shrink-0 transition-transform duration-150 ${
                branchMenuOpen() ? "rotate-180" : ""
              }`}
            />
          </button>

          <Show when={branchMenuOpen()}>
            <div
              ref={branchMenuRef}
              class={`absolute ${popoverPositionClass()} left-2 sm:left-0 z-40 w-[264px] max-w-[calc(100vw-32px)] rounded-card bg-surface/97 backdrop-blur-[16px] border border-glass-border ring-1 ring-glass-ring shadow-glass p-1 flex flex-col gap-0.5`}
            >
              <div class="px-2.5 py-1.5 flex items-center gap-2 text-[11.5px] text-subtle">
                <FolderIcon class="w-3.5 h-3.5 shrink-0" />
                <span class="truncate">{projectLabel()}</span>
              </div>

              <button
                type="button"
                onClick={() => {
                  battenStore.setState("newThreadWorkspaceMode", "default");
                  setBranchMenuOpen(false);
                }}
                class={`w-full rounded-control px-2.5 py-1.5 text-left text-[12.5px] flex items-center gap-2 transition-colors ${
                  battenStore.state.newThreadWorkspaceMode === "default"
                    ? "bg-surface-hover text-fg font-medium"
                    : "text-fg hover:bg-surface-2"
                }`}
              >
                <GitBranchIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                <span class="truncate flex-1 min-w-0">
                  {projectInfo()?.branch ?? "HEAD"}
                </span>
                <Show when={battenStore.state.newThreadWorkspaceMode === "default"}>
                  <CheckIcon class="w-3.5 h-3.5 text-fg shrink-0" />
                </Show>
              </button>

              <button
                type="button"
                disabled={!projectInfo()?.canWorktree}
                onClick={() => {
                  battenStore.setState("newThreadWorkspaceMode", "auto-worktree");
                  setBranchMenuOpen(false);
                }}
                class={`w-full rounded-control px-2.5 py-2 text-left flex items-start gap-2 transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                  battenStore.state.newThreadWorkspaceMode === "auto-worktree"
                    ? "bg-surface-hover text-fg"
                    : "text-fg hover:bg-surface-2"
                }`}
              >
                <WorktreeIcon class="w-3.5 h-3.5 text-muted shrink-0 mt-0.5" />
                <div class="flex-1 min-w-0 flex flex-col gap-0.5">
                  <span class="text-[12.5px] font-medium leading-tight">
                    Work in a New Worktree
                  </span>
                  <span class="text-[11.5px] text-subtle leading-tight">
                    {projectInfo()?.canWorktree
                      ? "Keeps your checkout untouched"
                      : "Commit once to enable worktrees"}
                  </span>
                </div>
                <Show when={battenStore.state.newThreadWorkspaceMode === "auto-worktree"}>
                  <CheckIcon class="w-3.5 h-3.5 text-fg shrink-0 mt-0.5" />
                </Show>
              </button>
            </div>
          </Show>
        </div>
      </Show>
    </div>
  );
}
