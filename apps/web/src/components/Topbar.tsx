import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { exportThread } from "../lib/api";
import { attachDismissHandlers } from "../lib/dismiss";
import { formatBindingForDisplay, resolveShortcut } from "../lib/shortcuts";
import type { ThemePreference } from "../lib/types";
import { basenameOfPath, battenStore } from "../state/store";
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  BattenMarkIcon,
  FolderIcon,
  InspectorIcon,
  MoreIcon,
  SearchIcon,
  SidebarIcon,
  TerminalIcon,
  WindowMaximizeIcon,
  WindowMinimizeIcon,
  WindowRestoreIcon,
} from "./Icons";

type AppMenuCategoryId = "file" | "edit" | "view" | "help";

interface AppMenuAction {
  label: string;
  shortcut?: string;
  disabled?: boolean;
  checked?: boolean;
  onSelect: () => void;
}

interface AppMenuCategory {
  id: AppMenuCategoryId;
  label: string;
  groups: AppMenuAction[][];
}

export function Topbar() {
  const [activeSubmenu, setActiveSubmenu] = createSignal<AppMenuCategoryId | null>(null);
  const [isMaximized, setIsMaximized] = createSignal(false);
  const isDesktop = () => Boolean(window.battenDesktop?.isDesktop);
  let appMenuButtonRef: HTMLButtonElement | undefined;
  let appMenuRef: HTMLDivElement | undefined;

  const closeAppMenu = () => {
    setActiveSubmenu(null);
    battenStore.setState("appMenuOpen", false);
  };

  createEffect(() => {
    const desktopBridge = window.battenDesktop;
    if (!desktopBridge?.isDesktop) {
      return;
    }
    void desktopBridge.isWindowMaximized?.().then((maximized) => {
      setIsMaximized(Boolean(maximized));
    });
    const dispose = desktopBridge.onWindowMaximizedChange?.((maximized) => {
      setIsMaximized(Boolean(maximized));
    });
    onCleanup(() => {
      dispose?.();
    });
  });

  createEffect(() => {
    if (!battenStore.state.appMenuOpen) {
      setActiveSubmenu(null);
      return;
    }
    const cleanup = attachDismissHandlers(
      () => [appMenuButtonRef, appMenuRef],
      closeAppMenu,
    );
    onCleanup(cleanup);
  });

  const activeThread = createMemo(() =>
    battenStore.state.threads.find((entry) => entry.id === battenStore.state.activeThreadId) ?? null,
  );
  const canUseThreadTools = () => battenStore.state.view === "thread" && Boolean(activeThread());

  const canGoBack = () => battenStore.state.navIndex > 0;
  const canGoForward = () => battenStore.state.navIndex < battenStore.state.navHistory.length - 1;

  const searchPlaceholder = createMemo(() => {
    const thread = activeThread();
    if (
      battenStore.state.view === "thread" &&
      thread &&
      !battenStore.isScratchDirectory(thread.workingDirectory)
    ) {
      return `Search in ${basenameOfPath(thread.workingDirectory)} or commands...`;
    }
    return "Search threads, files, or commands...";
  });

  const handleExport = async (format: "md" | "jsonl") => {
    const threadId = battenStore.state.activeThreadId;
    battenStore.setState("moreMenuOpen", false);
    closeAppMenu();
    if (!threadId) {
      return;
    }
    try {
      const content = await exportThread(threadId, format);
      const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${threadId}.${format}`;
      link.click();
      URL.revokeObjectURL(url);
      battenStore.showToast(`Exported .${format}`);
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : "Export failed");
    }
  };

  const handleCopyTranscript = async () => {
    const threadId = battenStore.state.activeThreadId;
    closeAppMenu();
    if (!threadId) {
      return;
    }
    try {
      const content = await exportThread(threadId, "md");
      await navigator.clipboard?.writeText(content);
      battenStore.showToast("Copied transcript");
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : "Copy failed");
    }
  };

  const openForkDialog = () => {
    battenStore.setState("moreMenuOpen", false);
    closeAppMenu();
    const lastNode = battenStore.state.nodes[battenStore.state.nodes.length - 1];
    if (battenStore.state.activeThreadId && lastNode) {
      battenStore.setState("forkModal", {
        threadId: battenStore.state.activeThreadId,
        fromNodeId: lastNode.id,
        defaultLabel: `fork-${Date.now().toString(36).slice(-4)}`,
      });
    }
  };

  const shortcutText = (actionId: Parameters<typeof resolveShortcut>[0]) =>
    formatBindingForDisplay(resolveShortcut(actionId, battenStore.state.settings.keybindings));

  const setTheme = (theme: ThemePreference) => {
    closeAppMenu();
    void battenStore.updateSettings({ theme });
  };

  const appMenuCategories = createMemo<AppMenuCategory[]>(() => {
    const hasThread = Boolean(activeThread());
    const hasNodes = battenStore.state.nodes.length > 0;
    const hasDiff = (battenStore.state.liveDiff?.files.length ?? 0) > 0;
    const currentTheme = battenStore.state.settings.theme;

    return [
      {
        id: "file",
        label: "File",
        groups: [
          [
            {
              label: "New thread",
              shortcut: shortcutText("newThread"),
              onSelect: () => {
                closeAppMenu();
                battenStore.openNewThread();
              },
            },
            {
              label: "Open folder...",
              onSelect: () => {
                closeAppMenu();
                battenStore.openNewThread();
                void battenStore.pickWorkspaceFolder();
              },
            },
            {
              label: "Fork thread",
              shortcut: shortcutText("forkThread"),
              disabled: !hasThread || !hasNodes,
              onSelect: openForkDialog,
            },
          ],
          [
            {
              label: "Export Markdown",
              disabled: !hasThread,
              onSelect: () => void handleExport("md"),
            },
            {
              label: "Export JSONL",
              disabled: !hasThread,
              onSelect: () => void handleExport("jsonl"),
            },
          ],
          [
            {
              label: "Settings",
              shortcut: shortcutText("openSettings"),
              onSelect: () => {
                closeAppMenu();
                battenStore.openSettings();
              },
            },
          ],
        ],
      },
      {
        id: "edit",
        label: "Edit",
        groups: [
          [
            {
              label: "Command palette",
              shortcut: shortcutText("commandPalette"),
              onSelect: () => {
                closeAppMenu();
                battenStore.setState("cmdkOpen", true);
              },
            },
          ],
          [
            {
              label: "Copy transcript",
              disabled: !hasThread || !hasNodes,
              onSelect: () => void handleCopyTranscript(),
            },
            {
              label: "Undo last change",
              disabled: !hasThread || !hasDiff,
              onSelect: () => {
                closeAppMenu();
                const currentThreadId = battenStore.state.activeThreadId;
                if (currentThreadId) {
                  battenStore.confirmUndoChanges(currentThreadId);
                }
              },
            },
          ],
        ],
      },
      {
        id: "view",
        label: "View",
        groups: [
          [
            {
              label: "Sidebar",
              shortcut: shortcutText("toggleSidebar"),
              checked: battenStore.state.sidebarOpen,
              onSelect: () => {
                closeAppMenu();
                battenStore.handleToggleSidebar();
              },
            },
            {
              label: "Inspector",
              shortcut: shortcutText("toggleInspector"),
              checked: canUseThreadTools() && battenStore.state.inspectorOpen,
              disabled: !canUseThreadTools(),
              onSelect: () => {
                closeAppMenu();
                if (!canUseThreadTools()) {
                  battenStore.showToast("Open a thread to use inspector");
                  return;
                }
                const next = !battenStore.state.inspectorOpen;
                battenStore.setState("inspectorOpen", next);
                if (next) {
                  void battenStore.refreshTraces(battenStore.state.activeThreadId ?? undefined);
                }
              },
            },
            {
              label: "Terminal",
              shortcut: shortcutText("toggleTerminal"),
              checked: canUseThreadTools() && battenStore.state.terminalOpen,
              disabled: !canUseThreadTools(),
              onSelect: () => {
                closeAppMenu();
                if (!canUseThreadTools()) {
                  battenStore.showToast("Open a thread to use terminal");
                  return;
                }
                battenStore.setState("terminalOpen", (previous) => !previous);
              },
            },
          ],
          [
            {
              label: "Theme: System",
              checked: currentTheme === "system",
              onSelect: () => setTheme("system"),
            },
            {
              label: "Theme: Light",
              checked: currentTheme === "light",
              onSelect: () => setTheme("light"),
            },
            {
              label: "Theme: Dark",
              checked: currentTheme === "dark",
              onSelect: () => setTheme("dark"),
            },
          ],
        ],
      },
      {
        id: "help",
        label: "Help",
        groups: [
          [
            {
              label: "Usage",
              onSelect: () => {
                closeAppMenu();
                battenStore.openSettings("usage");
              },
            },
            {
              label: "Keyboard shortcuts",
              onSelect: () => {
                closeAppMenu();
                battenStore.openSettings("shortcuts");
              },
            },
            {
              label: "Daemon & diagnostics",
              onSelect: () => {
                closeAppMenu();
                battenStore.openSettings("storage");
              },
            },
          ],
          [
            {
              label: "Reload window",
              onSelect: () => {
                closeAppMenu();
                window.location.reload();
              },
            },
          ],
        ],
      },
    ];
  });

  const renderMenuActionRow = (action: AppMenuAction) => (
    <button
      type="button"
      role="menuitem"
      disabled={action.disabled}
      onClick={() => action.onSelect()}
      class="w-full px-2.5 py-1.5 rounded-control hover:bg-surface-2 disabled:opacity-40 flex items-center justify-between gap-3 text-left text-fg transition-colors whitespace-nowrap"
    >
      <span class="flex items-center gap-2 min-w-0">
        <span class="w-3.5 h-3.5 flex items-center justify-center shrink-0">
          <Show when={action.checked}>
            <CheckIcon class="w-3.5 h-3.5 text-fg" />
          </Show>
        </span>
        <span class="truncate">{action.label}</span>
      </span>
      <Show when={action.shortcut}>
        <span class="hidden sm:inline font-mono text-[11px] text-subtle shrink-0">{action.shortcut}</span>
      </Show>
    </button>
  );

  return (
    <header class="batten-window-drag h-[44px] px-2 sm:px-3 flex items-center justify-between gap-1.5 sm:gap-2 xl:grid xl:grid-cols-[minmax(0,1fr)_minmax(0,470px)_minmax(0,1fr)] xl:items-center shrink-0 relative min-w-0">
      <div class="batten-window-no-drag flex items-center gap-1 sm:gap-1.5 shrink-0 relative">
        <button
          ref={appMenuButtonRef}
          type="button"
          aria-label="App menu"
          title="batten"
          aria-haspopup="menu"
          aria-expanded={battenStore.state.appMenuOpen}
          onClick={() => {
            const next = !battenStore.state.appMenuOpen;
            battenStore.closeAllPopovers(next ? "appMenu" : undefined);
            battenStore.setState("appMenuOpen", next);
            if (!next) {
              setActiveSubmenu(null);
            }
          }}
          class={`w-7 h-7 rounded-control flex items-center justify-center transition-colors ${
            battenStore.state.appMenuOpen
              ? "bg-surface-hover text-fg"
              : "text-fg hover:bg-surface-hover"
          }`}
        >
          <BattenMarkIcon class="w-4 h-4 shrink-0" />
        </button>

        <Show when={battenStore.state.appMenuOpen}>
          <div
            ref={appMenuRef}
            role="menu"
            aria-label="Application menu"
            class="absolute left-0 top-9 z-40 w-60 sm:w-44 rounded-card bg-surface border border-glass-border ring-1 ring-glass-ring shadow-glass p-1.5 flex flex-col gap-0.5 text-[12.5px]"
          >
            <For each={appMenuCategories()}>
              {(category) => {
                const isOpen = () => activeSubmenu() === category.id;
                return (
                  <div
                    class="relative"
                    onPointerEnter={(event) => {
                      if (event.pointerType === "mouse" && window.innerWidth >= 640) {
                        setActiveSubmenu(category.id);
                      }
                    }}
                  >
                    <button
                      type="button"
                      role="menuitem"
                      aria-haspopup="menu"
                      aria-expanded={isOpen()}
                      onClick={() => {
                        if (window.innerWidth >= 640) {
                          setActiveSubmenu(category.id);
                          return;
                        }
                        setActiveSubmenu((previous) =>
                          previous === category.id ? null : category.id,
                        );
                      }}
                      class={`w-full px-2.5 py-1.5 rounded-control flex items-center justify-between gap-2 text-left transition-colors ${
                        isOpen()
                          ? "bg-surface-hover text-fg font-medium"
                          : "text-fg hover:bg-surface-2"
                      }`}
                    >
                      <span>{category.label}</span>
                      <ChevronRightIcon
                        class={`w-3.5 h-3.5 text-muted shrink-0 transition-transform ${
                          isOpen() ? "rotate-90 sm:rotate-0" : ""
                        }`}
                      />
                    </button>

                    <Show when={isOpen()}>
                      <div class="hidden sm:block absolute left-full top-[-6px] pl-3.5 z-50">
                        <div
                          role="menu"
                          aria-label={`${category.label} menu`}
                          class="w-60 rounded-card bg-surface border border-glass-border ring-1 ring-glass-ring shadow-glass p-1.5 flex flex-col gap-2 text-[12.5px]"
                        >
                          <For each={category.groups}>
                            {(group) => (
                              <div class="flex flex-col gap-0.5">
                                <For each={group}>{(action) => renderMenuActionRow(action)}</For>
                              </div>
                            )}
                          </For>
                        </div>
                      </div>

                      <div class="sm:hidden pl-2 py-1 flex flex-col gap-2">
                        <For each={category.groups}>
                          {(group) => (
                            <div class="flex flex-col gap-0.5">
                              <For each={group}>{(action) => renderMenuActionRow(action)}</For>
                            </div>
                          )}
                        </For>
                      </div>
                    </Show>
                  </div>
                );
              }}
            </For>
          </div>
        </Show>

        <button
          type="button"
          aria-label="Toggle sidebar"
          onClick={() => battenStore.handleToggleSidebar()}
          class={`w-7 h-7 rounded-control flex items-center justify-center transition-colors ${
            battenStore.state.sidebarOpen
              ? "bg-surface-hover text-fg"
              : "text-muted hover:text-fg hover:bg-surface-hover"
          }`}
        >
          <SidebarIcon class="w-4 h-4" />
        </button>
        <div class="hidden sm:flex items-center gap-0.5 text-muted">
          <button
            type="button"
            aria-label="Back"
            disabled={!canGoBack()}
            onClick={() => battenStore.navigateHistory(-1)}
            class="w-7 h-7 rounded-control hover:bg-surface-hover disabled:opacity-40 flex items-center justify-center transition-colors"
          >
            <ChevronLeftIcon class="w-4 h-4" />
          </button>
          <button
            type="button"
            aria-label="Forward"
            disabled={!canGoForward()}
            onClick={() => battenStore.navigateHistory(1)}
            class="w-7 h-7 rounded-control hover:bg-surface-hover disabled:opacity-40 flex items-center justify-center transition-colors"
          >
            <ChevronRightIcon class="w-4 h-4" />
          </button>
        </div>
      </div>

      <button
        type="button"
        aria-label="Search threads, files, or commands"
        title={searchPlaceholder()}
        onClick={() => battenStore.setState("cmdkOpen", true)}
        class="batten-window-no-drag h-8 flex-1 w-full min-w-0 max-w-[470px] mx-1 sm:mx-4 xl:mx-0 rounded-pill bg-surface border border-line px-3 flex items-center justify-between shadow-viewport hover:bg-surface-2 transition-colors"
      >
        <div class="flex items-center gap-2 text-[12.5px] text-muted truncate min-w-0">
          <SearchIcon class="w-3.5 h-3.5 text-muted shrink-0" />
          <span class="sm:hidden truncate">Search...</span>
          <span class="hidden sm:inline truncate">{searchPlaceholder()}</span>
        </div>
        <span class="hidden sm:inline font-mono text-[11px] text-muted shrink-0 pl-2">
          {formatBindingForDisplay(resolveShortcut("commandPalette", battenStore.state.settings.keybindings))}
        </span>
      </button>

      <div class="batten-window-no-drag flex items-center gap-0.5 sm:gap-1 xl:justify-end relative shrink-0">
        <button
          type="button"
          aria-label="Open folder"
          title="Open folder"
          onClick={() => void battenStore.triggerOpenExternal("folder")}
          class="hidden sm:flex w-7 h-7 rounded-control text-muted hover:text-fg hover:bg-surface-hover items-center justify-center transition-colors"
        >
          <FolderIcon class="w-4 h-4" />
        </button>
        <button
          type="button"
          aria-label="Toggle terminal"
          title={canUseThreadTools() ? "Terminal" : "Open a thread to use terminal"}
          disabled={!canUseThreadTools()}
          onClick={() => battenStore.setState("terminalOpen", (previous) => !previous)}
          class={`w-7 h-7 rounded-control flex items-center justify-center transition-colors disabled:opacity-40 disabled:pointer-events-none ${
            canUseThreadTools() && battenStore.state.terminalOpen
              ? "bg-surface-hover text-fg"
              : "text-muted hover:text-fg hover:bg-surface-hover"
          }`}
        >
          <TerminalIcon class="w-4 h-4" />
        </button>
        <Show when={activeThread()}>
          {(thread) => {
            const isThreadMenuOpen = () =>
              battenStore.state.contextMenu?.kind === "thread" &&
              battenStore.state.contextMenu?.threadId === thread().id;
            return (
              <button
                type="button"
                aria-label="More options"
                title="More"
                aria-haspopup="menu"
                aria-expanded={isThreadMenuOpen()}
                onClick={(event) => {
                  event.stopPropagation();
                  if (isThreadMenuOpen()) {
                    battenStore.setState("contextMenu", null);
                    return;
                  }
                  const rect = event.currentTarget.getBoundingClientRect();
                  const isGeneral = battenStore.isScratchDirectory(thread().workingDirectory);
                  battenStore.closeAllPopovers();
                  battenStore.setState("contextMenu", {
                    kind: "thread",
                    x: rect.right - 220,
                    y: rect.bottom + 6,
                    threadId: thread().id,
                    projectDirectory: thread().workingDirectory,
                    projectLabel: isGeneral ? "General" : basenameOfPath(thread().workingDirectory),
                    isGeneral,
                  });
                }}
                class={`w-7 h-7 rounded-control flex items-center justify-center transition-colors ${
                  isThreadMenuOpen()
                    ? "bg-surface-hover text-fg"
                    : "text-muted hover:text-fg hover:bg-surface-hover"
                }`}
              >
                <MoreIcon class="w-4 h-4" />
              </button>
            );
          }}
        </Show>
        <div class="hidden sm:block w-px h-4 bg-line mx-1" />
        <button
          type="button"
          aria-label="Toggle inspector"
          title={canUseThreadTools() ? "Inspector" : "Open a thread to use inspector"}
          disabled={!canUseThreadTools()}
          aria-pressed={canUseThreadTools() && battenStore.state.inspectorOpen}
          onClick={() => {
            if (!canUseThreadTools()) {
              return;
            }
            const next = !battenStore.state.inspectorOpen;
            battenStore.setState("inspectorOpen", next);
            if (next) {
              void battenStore.refreshTraces(battenStore.state.activeThreadId ?? undefined);
            }
          }}
          class={`w-7 h-7 rounded-control flex items-center justify-center transition-colors disabled:opacity-40 disabled:pointer-events-none ${
            canUseThreadTools() && battenStore.state.inspectorOpen
              ? "bg-surface-hover text-fg"
              : "text-muted hover:text-fg hover:bg-surface-hover"
          }`}
        >
          <InspectorIcon class="w-4 h-4" />
        </button>
        <Show when={isDesktop()}>
          <div class="w-px h-4 bg-line mx-1" />
          <div class="flex items-center gap-0.5">
            <button
              type="button"
              aria-label="Minimize"
              title="Minimize"
              onClick={() => window.battenDesktop?.minimizeWindow?.()}
              class="w-7 h-7 rounded-control text-muted hover:text-fg hover:bg-surface-hover flex items-center justify-center transition-colors"
            >
              <WindowMinimizeIcon class="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              aria-label={isMaximized() ? "Restore" : "Maximize"}
              title={isMaximized() ? "Restore" : "Maximize"}
              onClick={() => window.battenDesktop?.toggleMaximizeWindow?.()}
              class="w-7 h-7 rounded-control text-muted hover:text-fg hover:bg-surface-hover flex items-center justify-center transition-colors"
            >
              <Show
                when={isMaximized()}
                fallback={<WindowMaximizeIcon class="w-3.5 h-3.5" />}
              >
                <WindowRestoreIcon class="w-3.5 h-3.5" />
              </Show>
            </button>
            <button
              type="button"
              aria-label="Close"
              title="Close"
              onClick={() => window.battenDesktop?.closeWindow?.()}
              class="w-7 h-7 rounded-control text-muted hover:bg-bad hover:text-action-fg flex items-center justify-center transition-colors"
            >
              <CloseIcon class="w-3.5 h-3.5" />
            </button>
          </div>
        </Show>
      </div>
    </header>
  );
}
