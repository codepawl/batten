import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js";
import { resolveProjectDisplayDirectory } from "../../lib/types";
import { basenameOfPath, battenStore } from "../../state/store";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  FolderIcon,
  InspectorIcon,
  MoreIcon,
  SearchIcon,
  SidebarIcon,
  TerminalIcon,
  WindowMaximizeIcon,
  WindowMinimizeIcon,
  WindowRestoreIcon,
} from "../Icons";
import { AppMenu } from "./AppMenu";
import { formatTopbarShortcut } from "./app-menu-items";
import { useTopbarSearchLayout } from "./use-topbar-search-layout";

export function Topbar() {
  const [isMaximized, setIsMaximized] = createSignal(false);
  const { searchLayout, setHeaderRef, setLeftControlsRef, setRightControlsRef } =
    useTopbarSearchLayout();
  const isDesktop = () => Boolean(window.battenDesktop?.isDesktop);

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

  return (
    <header
      ref={setHeaderRef}
      onDblClick={(event) => {
        if (isDesktop() && event.target === event.currentTarget) {
          void window.battenDesktop?.toggleMaximizeWindow?.();
        }
      }}
      class="batten-window-drag h-[44px] px-2 sm:px-3 flex items-center justify-between gap-1.5 sm:gap-2 shrink-0 relative min-w-0"
    >
      <div
        ref={setLeftControlsRef}
        class="batten-window-no-drag flex items-center gap-1 sm:gap-1.5 shrink-0 relative w-fit"
      >
        <AppMenu hasThread={Boolean(activeThread())} canUseThreadTools={canUseThreadTools()} />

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
          {formatTopbarShortcut("commandPalette")}
        </span>
      </button>

      <div
        ref={setRightControlsRef}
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
          onClick={() => battenStore.toggleTerminalTab()}
          class={`w-7 h-7 rounded-control items-center justify-center transition-colors disabled:opacity-40 disabled:pointer-events-none ${
            canUseThreadTools() ? "flex" : "hidden sm:flex"
          } ${
            canUseThreadTools() &&
            battenStore.state.inspectorOpen &&
            battenStore.state.inspectorTab === "terminal"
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
                    x: rect.right - 186,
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
            battenStore.toggleInspector(next);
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
          <div class="flex items-center gap-0.5 ml-1.5">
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
