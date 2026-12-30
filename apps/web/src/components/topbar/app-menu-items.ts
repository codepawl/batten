import { exportThread } from "../../lib/api";
import { formatBindingForDisplay, resolveShortcut } from "../../lib/shortcuts";
import type { ThemePreference } from "../../lib/types";
import { battenStore } from "../../state/store";

export type AppMenuCategoryId = "file" | "edit" | "view" | "help";

export interface AppMenuAction {
  label: string;
  shortcut?: string;
  disabled?: boolean;
  disabledReason?: string;
  checked?: boolean;
  onSelect: () => void;
}

export interface AppMenuCategory {
  id: AppMenuCategoryId;
  label: string;
  groups: AppMenuAction[][];
}

export async function exportThreadFile(threadId: string | null, format: "md" | "jsonl"): Promise<void> {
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
}

export async function copyThreadTranscript(threadId: string | null): Promise<void> {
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
}

export function formatTopbarShortcut(actionId: Parameters<typeof resolveShortcut>[0]): string {
  return formatBindingForDisplay(resolveShortcut(actionId, battenStore.state.settings.keybindings));
}

export function buildAppMenuCategories(options: {
  hasThread: boolean;
  canUseThreadTools: boolean;
  closeAppMenu: () => void;
}): AppMenuCategory[] {
  const { hasThread, canUseThreadTools, closeAppMenu } = options;
  const hasNodes = battenStore.state.nodes.length > 0;
  const hasDiff = (battenStore.state.liveDiff?.files.length ?? 0) > 0;
  const currentTheme = battenStore.state.settings.theme;

  const setTheme = (theme: ThemePreference) => {
    closeAppMenu();
    void battenStore.updateSettings({ theme });
  };

  const handleExport = (format: "md" | "jsonl") => {
    const threadId = battenStore.state.activeThreadId;
    battenStore.setState("moreMenuOpen", false);
    closeAppMenu();
    void exportThreadFile(threadId, format);
  };

  const handleCopyTranscript = () => {
    const threadId = battenStore.state.activeThreadId;
    closeAppMenu();
    void copyThreadTranscript(threadId);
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

  return [
    {
      id: "file",
      label: "File",
      groups: [
        [
          {
            label: "New thread",
            shortcut: formatTopbarShortcut("newThread"),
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
            onSelect: () => handleExport("md"),
          },
          {
            label: "Export JSONL",
            disabled: !hasThread,
            disabledReason: "Open a thread first",
            onSelect: () => handleExport("jsonl"),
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
            shortcut: formatTopbarShortcut("commandPalette"),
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
            onSelect: handleCopyTranscript,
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
            checked: canUseThreadTools && battenStore.state.inspectorOpen,
            disabled: !canUseThreadTools,
            disabledReason: "Open a thread first",
            onSelect: () => {
              closeAppMenu();
              if (!canUseThreadTools) {
                battenStore.showToast("Open a thread to use inspector");
                return;
              }
              const next = !battenStore.state.inspectorOpen;
              battenStore.toggleInspector(next);
            },
          },
          {
            label: "Terminal",
            checked: canUseThreadTools && battenStore.state.terminalOpen,
            disabled: !canUseThreadTools,
            disabledReason: "Open a thread first",
            onSelect: () => {
              closeAppMenu();
              if (!canUseThreadTools) {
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
            label: "Getting started setup",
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
}
