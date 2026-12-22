import { onCleanup, onMount, Show } from "solid-js";
import { AuthGate } from "./components/AuthGate";
import { ChatCanvas } from "./components/ChatCanvas";
import { InspectorPane } from "./components/InspectorPane";
import { NewThreadView } from "./components/NewThreadView";
import {
  CommandPalette,
  ContextMenus,
  ForkModal,
  MoveFolderModal,
  RenameThreadModal,
} from "./components/Overlays";
import { SettingsView } from "./components/SettingsView";
import { Sidebar } from "./components/Sidebar";
import { Topbar } from "./components/Topbar";
import { battenStore } from "./state/store";

export function App() {
  onMount(() => {
    void battenStore.bootstrap();

    const handleKeyDown = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      const lower = event.key.toLowerCase();
      if (mod && lower === "k") {
        event.preventDefault();
        battenStore.setState("cmdkOpen", (previous) => !previous);
        return;
      }
      if (mod && event.key === ",") {
        event.preventDefault();
        battenStore.openSettings();
        return;
      }
      if (mod && lower === "b") {
        event.preventDefault();
        battenStore.handleToggleSidebar();
        return;
      }
      if (mod && event.shiftKey && lower === "i") {
        event.preventDefault();
        const next = !battenStore.state.inspectorOpen;
        battenStore.setState("inspectorOpen", next);
        if (next) {
          void battenStore.refreshTraces(battenStore.state.activeThreadId ?? undefined);
        }
        return;
      }
      if (mod && event.key === "`") {
        event.preventDefault();
        battenStore.setState("terminalOpen", (previous) => !previous);
        return;
      }
      if (mod && event.shiftKey && lower === "f") {
        event.preventDefault();
        const lastNode = battenStore.state.nodes[battenStore.state.nodes.length - 1];
        if (battenStore.state.activeThreadId && lastNode) {
          battenStore.setState("forkModal", {
            threadId: battenStore.state.activeThreadId,
            fromNodeId: lastNode.id,
            defaultLabel: `fork-${Date.now().toString(36).slice(-4)}`,
          });
        }
        return;
      }
      if (mod && lower === "n") {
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

    window.addEventListener("keydown", handleKeyDown);
    onCleanup(() => window.removeEventListener("keydown", handleKeyDown));
  });

  return (
    <Show
      when={!battenStore.state.booting}
      fallback={
        <div class="h-dvh w-full bg-shell flex items-center justify-center text-[13px] text-muted">
          Starting batten...
        </div>
      }
    >
      <Show when={!battenStore.state.authRequired} fallback={<AuthGate />}>
        <div class="h-dvh w-full bg-shell flex flex-col overflow-hidden">
          <Topbar />
          <div class="flex-1 flex gap-2.5 px-2.5 pb-2.5 min-h-0">
            <Sidebar />
            <div
              class={`flex-1 flex min-w-0 min-h-0 ${
                battenStore.state.inspectorOpen ? "hidden lg:flex" : ""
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
            </div>
            <InspectorPane />
          </div>
          <CommandPalette />
          <ForkModal />
          <RenameThreadModal />
          <MoveFolderModal />
          <ContextMenus />
          <Show when={battenStore.state.toast}>
            <div class="fixed top-[52px] left-1/2 -translate-x-1/2 z-50 rounded-pill bg-action text-action-fg px-4 py-1.5 text-[12.5px] font-medium shadow-glass pointer-events-none">
              {battenStore.state.toast}
            </div>
          </Show>
        </div>
      </Show>
    </Show>
  );
}
