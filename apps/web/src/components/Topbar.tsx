import { createEffect, createMemo, onCleanup, Show } from "solid-js";
import { exportThread } from "../lib/api";
import { attachDismissHandlers } from "../lib/dismiss";
import { formatBindingForDisplay, resolveShortcut } from "../lib/shortcuts";
import { basenameOfPath, battenStore } from "../state/store";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  FolderIcon,
  InspectorIcon,
  MoreIcon,
  SidebarIcon,
  TerminalIcon,
} from "./Icons";

const SETTINGS_TAB_LABELS: Record<string, string> = {
  providers: "Providers",
  mcp: "MCP & Tools",
  checks: "Checks",
  approvals: "Approvals",
  general: "General",
  appearance: "Appearance",
  notifications: "Notifications",
  shortcuts: "Keyboard shortcuts",
  connections: "Connections",
  storage: "Storage & Export",
};

export function Topbar() {
  let moreButtonRef: HTMLButtonElement | undefined;
  let moreMenuRef: HTMLDivElement | undefined;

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

  return (
    <header class="h-[44px] px-2 sm:px-3 flex items-center justify-between gap-1.5 sm:gap-2 shrink-0 relative min-w-0">
      <div class="flex items-center gap-1 sm:gap-1.5 shrink-0">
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
            class="w-6 h-6 rounded-control hover:bg-surface-hover disabled:opacity-40 flex items-center justify-center transition-colors"
          >
            <ChevronLeftIcon class="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            aria-label="Forward"
            disabled={!canGoForward()}
            onClick={() => battenStore.navigateHistory(1)}
            class="w-6 h-6 rounded-control hover:bg-surface-hover disabled:opacity-40 flex items-center justify-center transition-colors"
          >
            <ChevronRightIcon class="w-3.5 h-3.5" />
          </button>
        </div>
        <button
          type="button"
          aria-label="batten home"
          onClick={() => battenStore.openNewThread()}
          class="flex items-center justify-center gap-2 min-w-7 min-h-7 px-1 sm:px-1.5 rounded-control hover:bg-surface-hover transition-colors"
        >
          <img src="/brand/codepawl-mark.svg" alt="CodePawl" class="w-4 h-4 shrink-0" />
          <span class="hidden sm:inline font-wordmark font-semibold text-[15px] tracking-tight text-fg">batten</span>
        </button>
      </div>

      <button
        type="button"
        onClick={() => battenStore.setState("cmdkOpen", true)}
        class="h-8 flex-1 min-w-0 max-w-[470px] mx-1 sm:mx-4 rounded-pill bg-surface border border-line px-2.5 sm:px-3.5 flex items-center justify-between shadow-viewport hover:bg-surface-2 transition-colors"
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

      <div class="flex items-center gap-0.5 sm:gap-1 relative shrink-0">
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
              disabled={!battenStore.state.activeThreadId}
              onClick={() => void handleExport("md")}
              class="px-2.5 py-1.5 rounded-control hover:bg-surface-2 disabled:opacity-40 text-left text-fg transition-colors"
            >
              Export Markdown
            </button>
            <button
              type="button"
              disabled={!battenStore.state.activeThreadId}
              onClick={() => void handleExport("jsonl")}
              class="px-2.5 py-1.5 rounded-control hover:bg-surface-2 disabled:opacity-40 text-left text-fg transition-colors"
            >
              Export JSONL
            </button>
            <button
              type="button"
              disabled={!battenStore.state.activeThreadId || battenStore.state.nodes.length === 0}
              onClick={() => {
                battenStore.setState("moreMenuOpen", false);
                const lastNode = battenStore.state.nodes[battenStore.state.nodes.length - 1];
                if (battenStore.state.activeThreadId && lastNode) {
                  battenStore.setState("forkModal", {
                    threadId: battenStore.state.activeThreadId,
                    fromNodeId: lastNode.id,
                    defaultLabel: `fork-${Date.now().toString(36).slice(-4)}`,
                  });
                }
              }}
              class="px-2.5 py-1.5 rounded-control hover:bg-surface-2 disabled:opacity-40 text-left text-fg transition-colors"
            >
              Fork thread
            </button>
          </div>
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
