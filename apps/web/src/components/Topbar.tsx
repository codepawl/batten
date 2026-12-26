import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { exportThread } from "../lib/api";
import { attachDismissHandlers } from "../lib/dismiss";
import { formatBindingForDisplay, resolveShortcut } from "../lib/shortcuts";
import { computeCenteredSearchLayout, type CenteredSearchLayout } from "../lib/topbar-search-layout";
import { resolveProjectDisplayDirectory, type ThemePreference } from "../lib/types";
import { basenameOfPath, battenStore } from "../state/store";
import {
  CheckIcon,
  ChevronDownIcon,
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
  disabledReason?: string;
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
  const [searchLayout, setSearchLayout] = createSignal<CenteredSearchLayout | null>(null);
  const isDesktop = () => Boolean(window.battenDesktop?.isDesktop);
  let headerRef: HTMLElement | undefined;
  let leftControlsRef: HTMLDivElement | undefined;
  let rightControlsRef: HTMLDivElement | undefined;
  let observedCenterPane: HTMLElement | null = null;
  let layoutObserver: ResizeObserver | undefined;
  let appMenuButtonRef: HTMLButtonElement | undefined;
  let appMenuRef: HTMLDivElement | undefined;

  const measureSearchLayout = () => {
    if (
      typeof window === "undefined" ||
      window.innerWidth < 768 ||
      !headerRef ||
      !leftControlsRef ||
      !rightControlsRef
    ) {
      setSearchLayout((previous) => (previous === null ? previous : null));
      return;
    }
    const centerPane = document.querySelector<HTMLElement>('[data-center-pane="true"]');
    if (centerPane && centerPane !== observedCenterPane && layoutObserver) {
      if (observedCenterPane) {
        layoutObserver.unobserve(observedCenterPane);
      }
      layoutObserver.observe(centerPane);
      observedCenterPane = centerPane;
    }
    if (!centerPane) {
      setSearchLayout((previous) => (previous === null ? previous : null));
      return;
    }
    const paneRect = centerPane.getBoundingClientRect();
    if (paneRect.width <= 0) {
      setSearchLayout((previous) => (previous === null ? previous : null));
      return;
    }
    const rawZoom = Number.parseFloat(document.documentElement.style.zoom || "1");
    const zoom = Number.isFinite(rawZoom) && rawZoom > 0 ? rawZoom : 1;
    const headerRect = headerRef.getBoundingClientRect();
    const leftRect = leftControlsRef.getBoundingClientRect();
    const rightRect = rightControlsRef.getBoundingClientRect();
    const next = computeCenteredSearchLayout({
      headerWidth: headerRect.width / zoom,
      leftControlsRight: (leftRect.right - headerRect.left) / zoom,
      rightControlsLeft: (rightRect.left - headerRect.left) / zoom,
      centerPaneLeft: (paneRect.left - headerRect.left) / zoom,
      centerPaneWidth: paneRect.width / zoom,
    });
    setSearchLayout((previous) => {
      if (previous === null && next === null) {
        return previous;
      }
      if (previous && next && previous.left === next.left && previous.width === next.width) {
        return previous;
      }
      return next;
    });
  };

  onMount(() => {
    if (typeof ResizeObserver !== "undefined") {
      layoutObserver = new ResizeObserver(() => measureSearchLayout());
      if (headerRef) {
        layoutObserver.observe(headerRef);
      }
      if (leftControlsRef) {
        layoutObserver.observe(leftControlsRef);
      }
      if (rightControlsRef) {
        layoutObserver.observe(rightControlsRef);
      }
    }
    window.addEventListener("resize", measureSearchLayout);
    queueMicrotask(measureSearchLayout);
    onCleanup(() => {
      window.removeEventListener("resize", measureSearchLayout);
      layoutObserver?.disconnect();
      layoutObserver = undefined;
      observedCenterPane = null;
    });
  });

  createEffect(() => {
    void battenStore.state.sidebarOpen;
    void battenStore.state.sidebarWidth;
    void battenStore.state.inspectorOpen;
    void battenStore.state.inspectorWidth;
    void battenStore.state.view;
    void battenStore.state.activeThreadId;
    void battenStore.state.settings.uiZoom;
    queueMicrotask(measureSearchLayout);
  });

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
      return `Search in ${basenameOfPath(resolveProjectDisplayDirectory(thread.workingDirectory))} or commands...`;
    }
    return "Search threads, projects, or commands...";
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
    if (battenStore.state.activeThreadId) {
      void battenStore.handleQuickFork({
        threadId: battenStore.state.activeThreadId,
        workspaceMode: "current",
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
                void battenStore.pickWorkspaceFolder().then((outcome) => {
                  if (outcome === "remote_fallback") {
                    battenStore.openManualFolderModal("new-thread");
                  }
                });
              },
            },
            {
              label: "Fork thread",
              disabled: !hasThread || !hasNodes,
              disabledReason: !hasThread ? "Open a thread first" : "Send a message first",
              onSelect: openForkDialog,
            },
          ],
          [
            {
              label: "Export Markdown",
              disabled: !hasThread,
              disabledReason: "Open a thread first",
              onSelect: () => void handleExport("md"),
            },
            {
              label: "Export JSONL",
              disabled: !hasThread,
              disabledReason: "Open a thread first",
              onSelect: () => void handleExport("jsonl"),
            },
          ],
          [
            {
              label: "Settings",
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
              disabledReason: !hasThread ? "Open a thread first" : "No messages to copy",
              onSelect: () => void handleCopyTranscript(),
            },
            {
              label: "Undo last change",
              disabled: !hasThread || !hasDiff,
              disabledReason: !hasThread ? "Open a thread first" : "No file edits to undo",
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
              checked: battenStore.state.sidebarOpen,
              onSelect: () => {
                closeAppMenu();
                battenStore.handleToggleSidebar();
              },
            },
            {
              label: "Inspector",
              checked: canUseThreadTools() && battenStore.state.inspectorOpen,
              disabled: !canUseThreadTools(),
              disabledReason: "Open a thread first",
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
              checked: canUseThreadTools() && battenStore.state.terminalOpen,
              disabled: !canUseThreadTools(),
              disabledReason: "Open a thread first",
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
              label: "Quick start guide",
              onSelect: () => {
                closeAppMenu();
                battenStore.setState("quickStartModalOpen", true);
              },
            },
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
      title={action.disabled && action.disabledReason ? action.disabledReason : undefined}
      onClick={() => action.onSelect()}
      class="w-full px-2.5 py-1.5 rounded-control hover:bg-surface-2 disabled:opacity-45 flex items-center justify-between gap-3 text-left text-fg transition-colors whitespace-nowrap"
    >
      <span class="flex items-center gap-2 min-w-0">
        <span class="w-3.5 h-3.5 flex items-center justify-center shrink-0">
          <Show when={action.checked}>
            <CheckIcon class="w-3.5 h-3.5 text-fg" />
          </Show>
        </span>
        <span class="flex flex-col min-w-0">
          <span class="truncate">{action.label}</span>
          <Show when={action.disabled && action.disabledReason}>
            <span class="text-[10.5px] text-subtle truncate">{action.disabledReason}</span>
          </Show>
        </span>
      </span>
      <Show when={action.shortcut}>
        <span class="hidden sm:inline font-mono text-[11px] text-subtle shrink-0">{action.shortcut}</span>
      </Show>
    </button>
  );

  return (
    <header
      ref={headerRef}
      onDblClick={(event) => {
        if (isDesktop() && event.target === event.currentTarget) {
          void window.battenDesktop?.toggleMaximizeWindow?.();
        }
      }}
      class="batten-window-drag h-[44px] px-2 sm:px-3 flex items-center justify-between gap-1.5 sm:gap-2 shrink-0 relative min-w-0"
    >
      <div
        ref={leftControlsRef}
        class="batten-window-no-drag flex items-center gap-1 sm:gap-1.5 shrink-0 relative w-fit"
      >
        <button
          ref={appMenuButtonRef}
          type="button"
          aria-label="App menu"
          title="Menu (File, Edit, View, Help)"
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
          class="w-7 h-7 rounded-control flex items-center justify-center gap-0.5 transition-colors text-fg hover:bg-surface-hover"
        >
          <BattenMarkIcon class="w-3.5 h-3.5 shrink-0" />
          <ChevronDownIcon class="w-2.5 h-2.5 text-muted shrink-0 -ml-0.5" />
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

        <div class="flex items-center gap-0.5 text-muted">
          <button
            type="button"
            aria-label="Back"
            title={
              battenStore.state.view === "settings" && !canGoBack()
                ? "Close Settings"
                : "Back (Alt+Left)"
            }
            disabled={!canGoBack() && battenStore.state.view !== "settings"}
            onClick={() => {
              if (canGoBack()) {
                battenStore.navigateHistory(-1);
              } else {
                battenStore.closeSettings();
              }
            }}
            class={`w-7 h-7 rounded-control hover:bg-surface-hover disabled:opacity-40 items-center justify-center transition-colors ${
              canGoBack() || battenStore.state.view === "settings" ? "flex" : "hidden sm:flex"
            }`}
          >
            <ChevronLeftIcon class="w-4 h-4" />
          </button>
          <button
            type="button"
            aria-label="Forward"
            title="Forward (Alt+Right)"
            disabled={!canGoForward()}
            onClick={() => battenStore.navigateHistory(1)}
            class="hidden sm:flex w-7 h-7 rounded-control hover:bg-surface-hover disabled:opacity-40 items-center justify-center transition-colors"
          >
            <ChevronRightIcon class="w-4 h-4" />
          </button>
        </div>
      </div>

      <button
        type="button"
        aria-label="Search threads, projects, or commands"
        title={searchPlaceholder()}
        onClick={() => battenStore.setState("cmdkOpen", true)}
        style={
          searchLayout()
            ? { left: `${searchLayout()!.left}px`, width: `${searchLayout()!.width}px` }
            : undefined
        }
        class={`batten-window-no-drag h-8 min-w-0 rounded-pill bg-surface border border-line px-3 flex items-center justify-between gap-2 shadow-viewport hover:bg-surface-2 transition-colors ${
          searchLayout()
            ? "md:absolute md:top-1/2 md:-translate-y-1/2 md:mx-0"
            : "flex-1 w-full max-w-[470px] mx-1 sm:mx-4"
        }`}
      >
        <div class="flex items-center gap-2 text-[12.5px] text-muted truncate min-w-0">
          <SearchIcon class="w-3.5 h-3.5 text-muted shrink-0" />
          <span class="lg:hidden truncate">Search...</span>
          <span class="hidden lg:inline truncate">{searchPlaceholder()}</span>
        </div>
        <span class="hidden lg:inline font-mono text-[11px] text-muted shrink-0">
          {formatBindingForDisplay(resolveShortcut("commandPalette", battenStore.state.settings.keybindings))}
        </span>
      </button>

      <div
        ref={rightControlsRef}
        class="batten-window-no-drag flex items-center gap-0.5 sm:gap-1 w-fit relative shrink-0"
      >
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
          class={`w-7 h-7 rounded-control items-center justify-center transition-colors disabled:opacity-40 disabled:pointer-events-none ${
            canUseThreadTools() ? "flex" : "hidden sm:flex"
          } ${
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
                  const displayDir = resolveProjectDisplayDirectory(thread().workingDirectory);
                  battenStore.closeAllPopovers();
                  battenStore.setState("contextMenu", {
                    kind: "thread",
                    x: rect.right - 220,
                    y: rect.bottom + 6,
                    threadId: thread().id,
                    projectDirectory: thread().workingDirectory,
                    projectLabel: isGeneral ? "General" : basenameOfPath(displayDir),
                    isGeneral,
                  });
                }}
                class="w-7 h-7 rounded-control flex items-center justify-center transition-colors text-muted hover:text-fg hover:bg-surface-hover"
              >
                <MoreIcon class="w-4 h-4" />
              </button>
            );
          }}
        </Show>
        <div class="hidden sm:block w-px h-4 bg-line mx-1" />
        <button
          type="button"
          aria-label="Toggle sidebar"
          title="Sidebar"
          aria-pressed={battenStore.state.sidebarOpen}
          onClick={() => battenStore.handleToggleSidebar()}
          class={`w-7 h-7 rounded-control flex items-center justify-center transition-colors ${
            battenStore.state.sidebarOpen
              ? "bg-surface-hover text-fg"
              : "text-muted hover:text-fg hover:bg-surface-hover"
          }`}
        >
          <SidebarIcon class="w-4 h-4" />
        </button>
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
          class={`w-7 h-7 rounded-control items-center justify-center transition-colors disabled:opacity-40 disabled:pointer-events-none ${
            canUseThreadTools() ? "flex" : "hidden sm:flex"
          } ${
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
