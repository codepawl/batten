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
  FolderIcon,
  InspectorIcon,
  MoreIcon,
  SidebarIcon,
  TerminalIcon,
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

const SETTINGS_TAB_LABELS: Record<string, string> = {
  providers: "Providers",
  usage: "Usage",
  mcp: "MCP & Tools",
  general: "General",
  appearance: "Appearance",
  notifications: "Notifications",
  shortcuts: "Keyboard shortcuts",
  storage: "Data & Storage",
};

export function Topbar() {
  const [activeSubmenu, setActiveSubmenu] = createSignal<AppMenuCategoryId | null>(null);
  let moreButtonRef: HTMLButtonElement | undefined;
  let moreMenuRef: HTMLDivElement | undefined;
  let appMenuButtonRef: HTMLButtonElement | undefined;
  let appMenuRef: HTMLDivElement | undefined;

  const closeAppMenu = () => {
    setActiveSubmenu(null);
    battenStore.setState("appMenuOpen", false);
  };

  createEffect(() => {
    if (!battenStore.state.moreMenuOpen) {
      return;
    }
    const cleanup = attachDismissHandlers(
      () => [moreButtonRef, moreMenuRef],
      () => battenStore.setState("moreMenuOpen", false),
    );
    onCleanup(cleanup);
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

  const canGoBack = () => battenStore.state.navIndex > 0;
  const canGoForward = () => battenStore.state.navIndex < battenStore.state.navHistory.length - 1;

  const omniboxLeft = createMemo(() => {
    if (battenStore.state.view === "settings") {
      return "Settings";
    }
    const thread = activeThread();
    if (thread) {
      if (battenStore.isScratchDirectory(thread.workingDirectory)) {
        return "General";
      }
      const base = basenameOfPath(thread.workingDirectory);
      return thread.workspaceMode === "auto-worktree" ? `${base} / worktree` : base;
    }
    return battenStore.state.newThreadDirectory
      ? basenameOfPath(battenStore.state.newThreadDirectory)
      : "batten";
  });

  const omniboxRight = createMemo(() => {
    if (battenStore.state.view === "settings") {
      return SETTINGS_TAB_LABELS[battenStore.state.settingsTab] ?? "Settings";
    }
    return activeThread()?.title ?? "New thread";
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
                  void battenStore.undoThreadOrFile(currentThreadId);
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
              checked: battenStore.state.inspectorOpen,
              onSelect: () => {
                closeAppMenu();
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
              checked: battenStore.state.terminalOpen,
              onSelect: () => {
                closeAppMenu();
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
    <header class="h-[44px] px-2 sm:px-3 flex items-center justify-between gap-1.5 sm:gap-2 xl:grid xl:grid-cols-[minmax(0,1fr)_minmax(0,470px)_minmax(0,1fr)] xl:items-center shrink-0 relative min-w-0">
      <div class="flex items-center gap-1 sm:gap-1.5 shrink-0 relative">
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
          <img src="/brand/codepawl-mark.svg" alt="batten" class="w-4 h-4 shrink-0" />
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
        onClick={() => battenStore.setState("cmdkOpen", true)}
        class="h-8 flex-1 w-full min-w-0 max-w-[470px] mx-1 sm:mx-4 xl:mx-0 rounded-pill bg-surface border border-line px-2.5 sm:px-3.5 flex items-center justify-between shadow-viewport hover:bg-surface-2 transition-colors"
      >
        <div class="flex items-center gap-1.5 sm:gap-2 text-[12px] truncate min-w-0">
          <span class="hidden sm:inline font-mono text-muted shrink-0">{omniboxLeft()}</span>
          <span class="hidden sm:inline text-line shrink-0">|</span>
          <span class="text-fg font-medium truncate">{omniboxRight()}</span>
        </div>
        <span class="hidden sm:inline font-mono text-[11px] text-subtle shrink-0 pl-2">
          {formatBindingForDisplay(resolveShortcut("commandPalette", battenStore.state.settings.keybindings))}
        </span>
      </button>

      <div class="flex items-center gap-0.5 sm:gap-1 xl:justify-end relative shrink-0">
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
          title="Terminal"
          onClick={() => battenStore.setState("terminalOpen", (previous) => !previous)}
          class={`w-7 h-7 rounded-control flex items-center justify-center transition-colors ${
            battenStore.state.terminalOpen
              ? "bg-surface-hover text-fg"
              : "text-muted hover:text-fg hover:bg-surface-hover"
          }`}
        >
          <TerminalIcon class="w-4 h-4" />
        </button>
        <Show when={activeThread()}>
          <button
            ref={moreButtonRef}
            type="button"
            aria-label="More options"
            title="More"
            aria-expanded={battenStore.state.moreMenuOpen}
            onClick={() => {
              const next = !battenStore.state.moreMenuOpen;
              battenStore.closeAllPopovers(next ? "more" : undefined);
              battenStore.setState("moreMenuOpen", next);
            }}
            class={`w-7 h-7 rounded-control flex items-center justify-center transition-colors ${
              battenStore.state.moreMenuOpen
                ? "bg-surface-hover text-fg"
                : "text-muted hover:text-fg hover:bg-surface-hover"
            }`}
          >
            <MoreIcon class="w-4 h-4" />
          </button>
          <Show when={battenStore.state.moreMenuOpen}>
            <div
              ref={moreMenuRef}
              class="absolute right-10 top-9 z-40 w-48 rounded-card bg-surface/95 backdrop-blur-[14px] border border-glass-border ring-1 ring-glass-ring shadow-glass p-1.5 flex flex-col gap-0.5 text-[12.5px]"
            >
              <button
                type="button"
                onClick={() => void handleExport("md")}
                class="px-2.5 py-1.5 rounded-control hover:bg-surface-2 text-left text-fg transition-colors"
              >
                Export Markdown
              </button>
              <button
                type="button"
                onClick={() => void handleExport("jsonl")}
                class="px-2.5 py-1.5 rounded-control hover:bg-surface-2 text-left text-fg transition-colors"
              >
                Export JSONL
              </button>
              <button
                type="button"
                disabled={battenStore.state.nodes.length === 0}
                onClick={openForkDialog}
                class="px-2.5 py-1.5 rounded-control hover:bg-surface-2 disabled:opacity-40 text-left text-fg transition-colors"
              >
                Fork thread
              </button>
            </div>
          </Show>
        </Show>
        <div class="hidden sm:block w-px h-4 bg-line mx-1" />
        <button
          type="button"
          aria-label="Toggle inspector"
          aria-pressed={battenStore.state.inspectorOpen}
          onClick={() => {
            const next = !battenStore.state.inspectorOpen;
            battenStore.setState("inspectorOpen", next);
            if (next) {
              void battenStore.refreshTraces(battenStore.state.activeThreadId ?? undefined);
            }
          }}
          class={`w-7 h-7 rounded-control flex items-center justify-center transition-colors ${
            battenStore.state.inspectorOpen
              ? "bg-surface-hover text-fg"
              : "text-muted hover:text-fg hover:bg-surface-hover"
          }`}
        >
          <InspectorIcon class="w-4 h-4" />
        </button>
      </div>
    </header>
  );
}
