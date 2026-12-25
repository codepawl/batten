import { onCleanup, onMount, Show, createEffect } from "solid-js";
import { AuthGate } from "./components/AuthGate";
import { handleMathCopyEvent } from "./lib/math-copy";
import { ChatCanvas } from "./components/ChatCanvas";
import { BattenWaveMark } from "./components/Icons";
import { ImageAnnotatorModal } from "./components/ImageAnnotatorModal";
import { InspectorPane } from "./components/InspectorPane";
import { NewThreadView } from "./components/NewThreadView";
import { PanelResizeHandle } from "./components/PanelResizeHandle";
import {
  BrowserConnectorModal,
  CommandPalette,
  ConfirmModal,
  ContextMenus,
  MoveFolderModal,
  RenameThreadModal,
} from "./components/Overlays";
import { resolveResponsivePanelVisibility } from "./lib/panel-resize";
import { SettingsView } from "./components/SettingsView";
import { Sidebar } from "./components/Sidebar";
import { Topbar } from "./components/Topbar";
import { matchesKeyboardEvent, resolveShortcut } from "./lib/shortcuts";
import { battenStore, suppressTransitionsDuringThemeSwitch } from "./state/store";

declare global {
  interface Window {
    battenDesktop?: {
      isDesktop: boolean;
      platform: string;
      onMemoryRelease: (callback: () => void) => () => void;
      requestMemoryRelease: () => Promise<void>;
      minimizeWindow?: () => Promise<void>;
      toggleMaximizeWindow?: () => Promise<void>;
      closeWindow?: () => Promise<void>;
      isWindowMaximized?: () => Promise<boolean>;
      onWindowMaximizedChange?: (callback: (maximized: boolean) => void) => () => void;
      onAppNavigate?: (callback: (delta: -1 | 1) => void) => () => void;
      setZoomFactor?: (factor: number) => Promise<void>;
    };
  }
}

export function App() {
  onMount(() => {
    void battenStore.bootstrap();

    let lastSideNavAtMs = 0;
    const triggerSideNavigation = (delta: -1 | 1) => {
      const nowMs = Date.now();
      if (nowMs - lastSideNavAtMs < 120) {
        return;
      }
      lastSideNavAtMs = nowMs;
      battenStore.navigateHistory(delta);
    };

    const handleMouseDown = (event: MouseEvent) => {
      if (event.button === 3 || event.button === 4) {
        event.preventDefault();
      }
    };

    const handleMouseUp = (event: MouseEvent) => {
      if (event.button === 3) {
        event.preventDefault();
        triggerSideNavigation(-1);
      } else if (event.button === 4) {
        event.preventDefault();
        triggerSideNavigation(1);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (battenStore.state.recordingShortcut) {
        return;
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        const target = event.target as HTMLElement | null;
        const isEditable =
          Boolean(
            target &&
              (target.tagName === "INPUT" ||
                target.tagName === "TEXTAREA" ||
                target.isContentEditable),
          );
        if (!isEditable && event.key === "ArrowLeft") {
          event.preventDefault();
          triggerSideNavigation(-1);
          return;
        }
        if (!isEditable && event.key === "ArrowRight") {
          event.preventDefault();
          triggerSideNavigation(1);
          return;
        }
      }
      const bindings = battenStore.state.settings.keybindings;
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === "t"
      ) {
        if (battenStore.state.view === "thread" && battenStore.state.activeThreadId) {
          event.preventDefault();
          battenStore.setState("inspectorOpen", true);
          battenStore.setState("inspectorTab", "new-tab");
          void battenStore.refreshBackgroundTasks();
          return;
        }
      }
      if (matchesKeyboardEvent(event, resolveShortcut("commandPalette", bindings))) {
        event.preventDefault();
        battenStore.setState("cmdkOpen", (previous) => !previous);
        return;
      }
      if (matchesKeyboardEvent(event, resolveShortcut("openSettings", bindings))) {
        event.preventDefault();
        battenStore.openSettings();
        return;
      }
      if (matchesKeyboardEvent(event, resolveShortcut("toggleSidebar", bindings))) {
        event.preventDefault();
        battenStore.handleToggleSidebar();
        return;
      }
      if (matchesKeyboardEvent(event, resolveShortcut("toggleInspector", bindings))) {
        event.preventDefault();
        if (battenStore.state.view !== "thread" || !battenStore.state.activeThreadId) {
          battenStore.showToast("Open a thread to use inspector");
          return;
        }
        const next = !battenStore.state.inspectorOpen;
        battenStore.setState("inspectorOpen", next);
        if (next) {
          void battenStore.refreshTraces(battenStore.state.activeThreadId ?? undefined);
        }
        return;
      }
      if (matchesKeyboardEvent(event, resolveShortcut("toggleTerminal", bindings))) {
        event.preventDefault();
        if (battenStore.state.view !== "thread" || !battenStore.state.activeThreadId) {
          battenStore.showToast("Open a thread to use terminal");
          return;
        }
        battenStore.setState("terminalOpen", (previous) => !previous);
        return;
      }
      if (matchesKeyboardEvent(event, resolveShortcut("forkThread", bindings))) {
        event.preventDefault();
        if (battenStore.state.activeThreadId) {
          void battenStore.handleQuickFork({
            threadId: battenStore.state.activeThreadId,
            workspaceMode: "current",
          });
        }
        return;
      }
      if (matchesKeyboardEvent(event, resolveShortcut("zoomIn", bindings))) {
        event.preventDefault();
        void battenStore.adjustUiZoom(1);
        return;
      }
      if (matchesKeyboardEvent(event, resolveShortcut("zoomOut", bindings))) {
        event.preventDefault();
        void battenStore.adjustUiZoom(-1);
        return;
      }
      if (matchesKeyboardEvent(event, resolveShortcut("zoomReset", bindings))) {
        event.preventDefault();
        void battenStore.adjustUiZoom(0);
        return;
      }
      if (matchesKeyboardEvent(event, resolveShortcut("newThread", bindings))) {
        event.preventDefault();
        battenStore.openNewThread();
        return;
      }
      if (event.key === "Escape") {
        battenStore.setState("modelPopoverOpen", false);
        battenStore.setState("quickAddOpen", false);
        battenStore.setState("moreMenuOpen", false);
        battenStore.setState("contextMenu", null);
      }
    };

    let previousSidebarOpen = battenStore.state.sidebarOpen;
    let previousInspectorOpen = battenStore.state.inspectorOpen;
    const applyResponsivePanels = (crossedIntoMobile = false) => {
      const inspectorVisible =
        battenStore.state.inspectorOpen &&
        battenStore.state.view === "thread" &&
        Boolean(battenStore.state.activeThreadId);
      const next = resolveResponsivePanelVisibility({
        viewportWidth: window.innerWidth,
        sidebarOpen: battenStore.state.sidebarOpen,
        inspectorOpen: battenStore.state.inspectorOpen,
        inspectorVisible,
        previousSidebarOpen,
        previousInspectorOpen,
        crossedIntoMobile,
      });
      if (next.sidebarOpen !== battenStore.state.sidebarOpen) {
        battenStore.setState("sidebarOpen", next.sidebarOpen);
      }
      if (next.inspectorOpen !== battenStore.state.inspectorOpen) {
        battenStore.setState("inspectorOpen", next.inspectorOpen);
      }
      previousSidebarOpen = next.sidebarOpen;
      previousInspectorOpen = next.inspectorOpen;
      battenStore.reconcilePanelWidthsForViewport(window.innerWidth);
    };

    const handleWindowResize = () => {
      applyResponsivePanels(false);
    };
    window.addEventListener("resize", handleWindowResize);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("mousedown", handleMouseDown);
    window.addEventListener("mouseup", handleMouseUp);
    const mobileQuery = window.matchMedia("(max-width: 767px)");
    const handleViewportChange = (event: MediaQueryListEvent) => {
      if (event.matches) {
        applyResponsivePanels(true);
      }
    };
    const compactDesktopQuery = window.matchMedia("(max-width: 1023px)");
    const handleCompactDesktopChange = (event: MediaQueryListEvent) => {
      if (event.matches) {
        applyResponsivePanels(false);
      }
    };
    mobileQuery.addEventListener("change", handleViewportChange);
    compactDesktopQuery.addEventListener("change", handleCompactDesktopChange);
    document.addEventListener("copy", handleMathCopyEvent);

    const colorSchemeQuery = window.matchMedia("(prefers-color-scheme: dark)");
    const handleThemeTransition = () => {
      suppressTransitionsDuringThemeSwitch();
      void document.documentElement.offsetHeight;
    };
    colorSchemeQuery.addEventListener("change", handleThemeTransition);

    const themeObserver = new MutationObserver(handleThemeTransition);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    const disposeMemoryRelease = window.battenDesktop?.onMemoryRelease(() => {
      battenStore.releaseTransientMemory();
    });
    const disposeAppNavigate = window.battenDesktop?.onAppNavigate?.((delta) => {
      triggerSideNavigation(delta);
    });

    onCleanup(() => {
      window.removeEventListener("resize", handleWindowResize);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("mousedown", handleMouseDown);
      window.removeEventListener("mouseup", handleMouseUp);
      mobileQuery.removeEventListener("change", handleViewportChange);
      compactDesktopQuery.removeEventListener("change", handleCompactDesktopChange);
      document.removeEventListener("copy", handleMathCopyEvent);
      colorSchemeQuery.removeEventListener("change", handleThemeTransition);
      themeObserver.disconnect();
      disposeMemoryRelease?.();
      disposeAppNavigate?.();
    });
  });

  let previousSidebarOpen = battenStore.state.sidebarOpen;
  let previousInspectorOpen = battenStore.state.inspectorOpen;
  createEffect(() => {
    const sidebarOpen = battenStore.state.sidebarOpen;
    const inspectorOpen = battenStore.state.inspectorOpen;
    void battenStore.state.view;
    void battenStore.state.activeThreadId;
    void battenStore.state.settings.uiZoom;
    if (typeof window !== "undefined") {
      const inspectorVisible =
        inspectorOpen &&
        battenStore.state.view === "thread" &&
        Boolean(battenStore.state.activeThreadId);
      const next = resolveResponsivePanelVisibility({
        viewportWidth: window.innerWidth,
        sidebarOpen,
        inspectorOpen,
        inspectorVisible,
        previousSidebarOpen,
        previousInspectorOpen,
      });
      if (next.sidebarOpen !== sidebarOpen) {
        battenStore.setState("sidebarOpen", next.sidebarOpen);
      }
      if (next.inspectorOpen !== inspectorOpen) {
        battenStore.setState("inspectorOpen", next.inspectorOpen);
      }
      battenStore.reconcilePanelWidthsForViewport(window.innerWidth);
    }
    previousSidebarOpen = sidebarOpen;
    previousInspectorOpen = inspectorOpen;
  });

  return (
    <Show
      when={!battenStore.state.booting}
      fallback={
        <div class="h-dvh w-full bg-shell flex flex-col items-center justify-center gap-3 text-[13px]">
          <BattenWaveMark class="w-7 h-7 text-fg/85" />
          <span class="batten-shimmer-text font-medium tracking-[-0.01em]">
            Starting batten
          </span>
        </div>
      }
    >
      <Show when={!battenStore.state.authRequired} fallback={<AuthGate />}>
        <div class="h-dvh w-full bg-shell flex flex-col overflow-hidden">
          <Topbar />
          <div class="flex-1 flex gap-2.5 px-2 sm:px-3 pb-2.5 min-h-0">
            <Sidebar />
            <Show when={battenStore.state.sidebarOpen}>
              <PanelResizeHandle side="left" class="hidden md:flex" />
            </Show>
            <div
              class={`relative flex-1 flex min-w-0 min-h-0 ${
                battenStore.state.inspectorOpen &&
                battenStore.state.view === "thread" &&
                Boolean(battenStore.state.activeThreadId)
                  ? "hidden md:flex"
                  : ""
              }`}
            >
              <Show when={battenStore.state.view === "new-thread"}>
                <NewThreadView />
              </Show>
              <Show when={battenStore.state.view === "thread"}>
                <ChatCanvas />
              </Show>
              <Show when={battenStore.state.view === "settings"}>
                <SettingsView />
              </Show>
              <Show when={battenStore.state.toast}>
                <div
                  class={`absolute inset-x-0 z-50 flex justify-center pointer-events-none px-3 ${
                    battenStore.state.view === "settings" ? "bottom-5" : "bottom-[118px]"
                  }`}
                >
                  <div class="rounded-pill bg-action text-action-fg px-4 py-1.5 text-[12.5px] font-medium shadow-glass whitespace-nowrap">
                    {battenStore.state.toast}
                  </div>
                </div>
              </Show>
              <Show when={battenStore.state.updateAvailable}>
                <div class="absolute inset-x-0 top-3 z-50 flex justify-center pointer-events-none px-3">
                  <div
                    data-update-banner="true"
                    class="pointer-events-auto rounded-pill bg-surface border border-line shadow-glass pl-3.5 pr-1.5 py-1 flex items-center gap-2.5 text-[12.5px] whitespace-nowrap"
                  >
                    <span class="text-fg font-medium leading-none">App updated</span>
                    <button
                      type="button"
                      onClick={() => window.location.reload()}
                      class="h-6 rounded-pill bg-action text-action-fg px-2.5 text-[11.5px] font-medium leading-none inline-flex items-center justify-center hover:opacity-90 transition-opacity"
                    >
                      Reload
                    </button>
                  </div>
                </div>
              </Show>
            </div>
            <Show
              when={
                battenStore.state.inspectorOpen &&
                battenStore.state.view === "thread" &&
                Boolean(battenStore.state.activeThreadId)
              }
            >
              <PanelResizeHandle side="right" class="hidden md:flex" />
            </Show>
            <InspectorPane />
          </div>
          <CommandPalette />
          <ImageAnnotatorModal />
          <BrowserConnectorModal />
          <RenameThreadModal />
          <MoveFolderModal />
          <ConfirmModal />
          <ContextMenus />
        </div>
      </Show>
    </Show>
  );
}
