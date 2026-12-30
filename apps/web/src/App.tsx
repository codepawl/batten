import { lazy, onCleanup, onMount, Show, Suspense, createEffect } from "solid-js";
import { AppNoticeStack } from "./components/AppNoticeStack";
import { AuthGate } from "./components/AuthGate";
import { handleMathCopyEvent } from "./lib/math-copy";
import { BattenWaveMark } from "./components/Icons";
import { NewThreadView } from "./components/NewThreadView";
import { PanelResizeHandle } from "./components/PanelResizeHandle";
import { ConfirmModal } from "./components/overlays/ConfirmModal";
import { ContextMenus } from "./components/overlays/ContextMenus";
import { CreateProjectModal } from "./components/overlays/CreateProjectModal";
import { MoveFolderModal } from "./components/overlays/MoveFolderModal";
import { RenameThreadModal } from "./components/overlays/RenameThreadModal";
import {
  MOBILE_BREAKPOINT,
  resolveResponsivePanelTransition,
  resolveResponsivePanelVisibility,
} from "./lib/panel-resize";
import { Sidebar } from "./components/Sidebar";
import { Topbar } from "./components/Topbar";
import { matchesKeyboardEvent, resolveShortcut } from "./lib/shortcuts";
import { battenStore, suppressTransitionsDuringThemeSwitch } from "./state/store";

const ChatCanvas = lazy(() =>
  import("./components/ChatCanvas").then((mod) => ({ default: mod.ChatCanvas })),
);
const InspectorPane = lazy(() =>
  import("./components/InspectorPane").then((mod) => ({ default: mod.InspectorPane })),
);
const SettingsView = lazy(() =>
  import("./components/SettingsView").then((mod) => ({ default: mod.SettingsView })),
);
const ImageAnnotatorModal = lazy(() =>
  import("./components/ImageAnnotatorModal").then((mod) => ({ default: mod.ImageAnnotatorModal })),
);
const CommandPalette = lazy(() =>
  import("./components/overlays/CommandPalette").then((mod) => ({ default: mod.CommandPalette })),
);
const BrowserConnectorModal = lazy(() =>
  import("./components/overlays/BrowserConnectorModal").then((mod) => ({
    default: mod.BrowserConnectorModal,
  })),
);
const QuickStartModal = lazy(() =>
  import("./components/overlays/QuickStartModal").then((mod) => ({
    default: mod.QuickStartModal,
  })),
);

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
      setPreventSleep?: (enabled: boolean) => Promise<boolean>;
      focusWindow?: () => Promise<void>;
      pickFolders?: (options?: {
        defaultPath?: string;
        multiple?: boolean;
        title?: string;
      }) => Promise<{ cancelled: boolean; paths: string[] }>;
      showNotification?: (payload: {
        id: string;
        title: string;
        body: string;
        kind: "turn_completed" | "approval" | "question" | "test";
        threadId?: string;
        approvalId?: string;
        questionId?: string;
        actions?: Array<{ id: string; text: string }>;
        hasReply?: boolean;
        replyPlaceholder?: string;
      }) => Promise<boolean>;
      onNotificationResponse?: (
        callback: (response: {
          id: string;
          type: "click" | "action" | "reply";
          kind: "turn_completed" | "approval" | "question" | "test";
          threadId?: string;
          approvalId?: string;
          questionId?: string;
          actionId?: string;
          actionText?: string;
          text?: string;
        }) => void,
      ) => () => void;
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
      if (
        battenStore.state.recordingShortcut ||
        document.querySelector("[data-shortcut-recording='true']")
      ) {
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
          battenStore.openInspectorNewTab();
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
        battenStore.toggleInspector(next);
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
      if (event.key === "Escape" && !event.defaultPrevented) {
        const hadOpenOverlay =
          battenStore.state.modelPopoverOpen ||
          battenStore.state.quickAddOpen ||
          battenStore.state.moreMenuOpen ||
          battenStore.state.appMenuOpen ||
          Boolean(battenStore.state.contextMenu) ||
          document.documentElement.dataset.overlayOpen === "true";
        const hasOpenDialog = Boolean(document.querySelector("dialog[open]"));
        battenStore.setState("modelPopoverOpen", false);
        battenStore.setState("quickAddOpen", false);
        battenStore.setState("moreMenuOpen", false);
        battenStore.setState("contextMenu", null);
        if (
          !hadOpenOverlay &&
          !hasOpenDialog &&
          battenStore.state.view === "settings"
        ) {
          event.preventDefault();
          battenStore.closeSettings();
        }
      }
    };

    let previousSidebarOpen = battenStore.state.sidebarOpen;
    let previousInspectorOpen = battenStore.state.inspectorOpen;
    let previousViewportWidth = window.innerWidth;
    const applyResponsivePanels = (crossedIntoMobile = false) => {
      const inspectorVisible =
        battenStore.state.inspectorOpen &&
        battenStore.state.view === "thread" &&
        Boolean(battenStore.state.activeThreadId);
      const next = resolveResponsivePanelTransition({
        viewportWidth: window.innerWidth,
        sidebarOpen: battenStore.state.sidebarOpen,
        inspectorOpen: battenStore.state.inspectorOpen,
        inspectorVisible,
        previousSidebarOpen,
        previousInspectorOpen,
        sidebarAutoCollapsed: battenStore.state.sidebarAutoCollapsed,
        crossedIntoMobile,
      });
      if (next.sidebarOpen !== battenStore.state.sidebarOpen) {
        battenStore.setState("sidebarOpen", next.sidebarOpen);
      }
      if (next.inspectorOpen !== battenStore.state.inspectorOpen) {
        battenStore.setState("inspectorOpen", next.inspectorOpen);
      }
      if (next.sidebarAutoCollapsed !== battenStore.state.sidebarAutoCollapsed) {
        battenStore.setState("sidebarAutoCollapsed", next.sidebarAutoCollapsed);
      }
      previousSidebarOpen = next.sidebarOpen;
      previousInspectorOpen = next.inspectorOpen;
      battenStore.reconcilePanelWidthsForViewport(window.innerWidth);
    };

    const handleWindowResize = () => {
      const crossedIntoMobile =
        previousViewportWidth >= MOBILE_BREAKPOINT && window.innerWidth < MOBILE_BREAKPOINT;
      previousViewportWidth = window.innerWidth;
      applyResponsivePanels(crossedIntoMobile);
    };
    const handleHashChange = () => {
      if (window.location.hash.includes("token=")) {
        void battenStore.bootstrap();
      }
    };
    const handlePopState = () => {
      battenStore.handlePopState();
    };
    window.addEventListener("resize", handleWindowResize);
    window.addEventListener("hashchange", handleHashChange);
    window.addEventListener("popstate", handlePopState);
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
    createEffect(() => {
      const enabled = battenStore.state.settings.preventSleepWhileRunning;
      const hasRunning =
        Object.keys(battenStore.state.runningThreadIds).length > 0 ||
        battenStore.state.goalRunning;
      if (typeof window.battenDesktop?.setPreventSleep === "function") {
        void window.battenDesktop.setPreventSleep(Boolean(enabled && hasRunning));
      }
    });
    const disposeMemoryRelease = window.battenDesktop?.onMemoryRelease(() => {
      battenStore.releaseTransientMemory();
    });
    const disposeAppNavigate = window.battenDesktop?.onAppNavigate?.((delta) => {
      triggerSideNavigation(delta);
    });
    const disposeNotificationResponse = window.battenDesktop?.onNotificationResponse?.((response) => {
      void battenStore.handleDesktopNotificationResponse(response);
    });

    onCleanup(() => {
      window.removeEventListener("resize", handleWindowResize);
      window.removeEventListener("hashchange", handleHashChange);
      window.removeEventListener("popstate", handlePopState);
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
      disposeNotificationResponse?.();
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
        if (!next.sidebarOpen) {
          battenStore.setState("sidebarAutoCollapsed", true);
        }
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
        <div class="h-[calc(100dvh/var(--batten-ui-zoom,1))] w-full bg-shell flex flex-col items-center justify-center gap-3 text-[13px]">
          <BattenWaveMark class="w-7 h-7 text-fg/85" />
          <span class="batten-shimmer-text font-medium tracking-[-0.01em]">
            Starting batten
          </span>
        </div>
      }
    >
      <Show when={!battenStore.state.authRequired} fallback={<AuthGate />}>
        <div class="h-[calc(100dvh/var(--batten-ui-zoom,1))] w-full bg-shell flex flex-col overflow-hidden">
          <Topbar />
          <div class="flex-1 flex gap-2.5 px-2 sm:px-3 pb-2.5 min-h-0">
            <Sidebar />
            <Show when={battenStore.state.sidebarOpen}>
              <PanelResizeHandle side="left" class="hidden md:flex" />
            </Show>
            <div
              data-center-pane="true"
              class={`batten-center-pane relative flex-1 flex min-w-0 min-h-0 ${
                battenStore.state.sidebarOpen ||
                (battenStore.state.inspectorOpen &&
                  battenStore.state.view === "thread" &&
                  Boolean(battenStore.state.activeThreadId))
                  ? "hidden md:flex"
                  : ""
              }`}
            >
              <Show when={battenStore.state.view === "new-thread"}>
                <NewThreadView />
              </Show>
              <Show when={battenStore.state.view === "thread"}>
                <Suspense fallback={null}>
                  <ChatCanvas />
                </Suspense>
              </Show>
              <Show when={battenStore.state.view === "settings"}>
                <Suspense fallback={null}>
                  <SettingsView />
                </Suspense>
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
              <Suspense fallback={null}>
                <InspectorPane />
              </Suspense>
            </Show>
          </div>
          <Show when={battenStore.state.cmdkOpen}>
            <Suspense fallback={null}>
              <CommandPalette />
            </Suspense>
          </Show>
          <Show when={battenStore.state.annotatorTarget}>
            <Suspense fallback={null}>
              <ImageAnnotatorModal />
            </Suspense>
          </Show>
          <Show when={battenStore.state.browserConnectorModalOpen}>
            <Suspense fallback={null}>
              <BrowserConnectorModal />
            </Suspense>
          </Show>
          <Show when={battenStore.state.quickStartModalOpen}>
            <Suspense fallback={null}>
              <QuickStartModal />
            </Suspense>
          </Show>
          <RenameThreadModal />
          <CreateProjectModal />
          <MoveFolderModal />
          <ConfirmModal />
          <ContextMenus />
          <Show when={battenStore.state.toast || battenStore.state.updateAvailable}>
            <div
              data-app-notice-anchor="bottom-right"
              class="fixed bottom-4 right-4 z-[60] max-w-[min(420px,calc(100vw-32px))] pointer-events-none flex justify-end"
            >
              <AppNoticeStack floating align="end" />
            </div>
          </Show>
        </div>
      </Show>
    </Show>
  );
}
