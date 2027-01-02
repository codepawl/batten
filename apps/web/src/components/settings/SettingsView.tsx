import { createEffect, createSignal, lazy, Show, Suspense } from "solid-js";
import type { SettingsTab } from "../../lib/types";
import { resolveProjectDisplayDirectory } from "../../lib/types";
import { battenStore } from "../../state/store";
import { CloseIcon } from "../Icons";
import { ProjectSettingsPanel } from "../ProjectSettingsPanel";

const MemoryLearningSettingsTab = lazy(() =>
  import("../MemoryLearningSettingsTab").then((m) => ({
    default: m.MemoryLearningSettingsTab,
  })),
);
import { SelectControl } from "../SelectControl";
import { AppearanceTab } from "./AppearanceTab";
import { EnvironmentsTab } from "./EnvironmentsTab";
import { GeneralTab } from "./GeneralTab";
import { createMcpModalController, McpServerModal } from "./McpServerModal";
import { McpTab } from "./McpTab";
import { NotificationsTab } from "./NotificationsTab";
import { PermissionsTab } from "./PermissionsTab";
import { ProviderFormModal } from "./ProviderFormModal";
import { createProviderModalController } from "./providerModalState";
import { ProvidersTab } from "./ProvidersTab";
import { MOBILE_SETTINGS_TABS } from "./SettingsPrimitives";
import { ShortcutsTab } from "./ShortcutsTab";
import { StorageTab } from "./StorageTab";
import { UsageTab } from "./UsageTab";
import type { PendingWebSearchKeyTarget } from "./WebSearchSection";

export function SettingsView() {
  const providerModal = createProviderModalController();
  const mcpModal = createMcpModalController();
  const [pendingWebSearchKeyTarget, setPendingWebSearchKeyTarget] =
    createSignal<PendingWebSearchKeyTarget>(null);
  const [memorySidepanelHost, setMemorySidepanelHost] = createSignal<HTMLDivElement | undefined>(
    undefined,
  );
  const [memorySidepanelOpen, setMemorySidepanelOpen] = createSignal(false);

  let scrollContainerRef: HTMLElement | undefined;

  createEffect(() => {
    const tab = battenStore.state.settingsTab;
    const scrollTarget = battenStore.state.settingsScrollTarget;
    if (!scrollTarget) {
      return;
    }
    battenStore.setState("settingsScrollTarget", null);
    if (tab === "mcp" && scrollTarget.startsWith("web-search:")) {
      const requestedBackend = scrollTarget.slice("web-search:".length);
      if (
        requestedBackend === "tavily" ||
        requestedBackend === "exa" ||
        requestedBackend === "perplexity" ||
        requestedBackend === "brave" ||
        requestedBackend === "searxng"
      ) {
        setPendingWebSearchKeyTarget(requestedBackend);
      }
      setTimeout(() => {
        document
          .getElementById("batten-web-search-section")
          ?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 100);
      return;
    }
    setTimeout(() => {
      document.getElementById(scrollTarget)?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 100);
  });

  createEffect(() => {
    void battenStore.state.settingsTab;
    if (scrollContainerRef && !battenStore.state.settingsScrollTarget) {
      scrollContainerRef.scrollTop = 0;
    }
  });

  createEffect(() => {
    if (battenStore.state.settingsTab !== "memory") {
      setMemorySidepanelOpen(false);
    }
  });

  return (
    <div class="flex-1 flex gap-2.5 min-w-0 min-h-0">
      <main
        ref={scrollContainerRef}
        class={`flex-1 bg-surface rounded-viewport border border-line overflow-y-auto shadow-viewport min-w-0 min-h-0 ${
          memorySidepanelOpen() && battenStore.state.settingsTab === "memory" ? "hidden md:block" : ""
        }`}
      >
        <div class="sticky top-0 z-20 md:hidden bg-surface/95 backdrop-blur-sm">
          <div class="max-w-[720px] mx-auto px-4 sm:px-10 h-11 flex items-center justify-between gap-3">
            <div class="min-w-0">
              <SelectControl
                ariaLabel="Settings section"
                align="start"
                class="[&_select:focus-visible]:outline [&_select:focus-visible]:outline-[1.5px] [&_select:focus-visible]:outline-fg/40"
                value={battenStore.state.settingsTab}
                onChange={(value) => battenStore.openSettings(value as SettingsTab)}
                options={MOBILE_SETTINGS_TABS.map((item) => ({
                  value: item.tab,
                  label: item.label,
                }))}
              />
            </div>
            <button
              type="button"
              aria-label="Close settings"
              title="Close settings (Escape)"
              onClick={() => battenStore.closeSettings()}
              class="h-7 rounded-pill px-2.5 -mr-1 text-[12.5px] font-medium text-muted hover:text-fg hover:bg-surface-2 flex items-center gap-1 transition-colors shrink-0"
            >
              <CloseIcon class="w-3.5 h-3.5 shrink-0" />
              <span>Close</span>
            </button>
          </div>
        </div>
        <div
          class={`mx-auto py-6 sm:py-8 flex flex-col gap-8 ${
            battenStore.state.settingsTab === "memory"
              ? `max-w-[960px] ${memorySidepanelOpen() ? "px-4 sm:px-6" : "px-4 sm:px-10"}`
              : "max-w-[720px] px-4 sm:px-10"
          }`}
        >
          <Show when={battenStore.state.settingsTab === "providers"}>
            <ProvidersTab
              onAddProvider={providerModal.openAddProviderModal}
              onEditProvider={providerModal.editExistingProvider}
            />
          </Show>

          <Show when={battenStore.state.settingsTab === "usage"}>
            <UsageTab onConfigureProvider={providerModal.configureProviderFromUsage} />
          </Show>

          <Show when={battenStore.state.settingsTab === "mcp"}>
            <McpTab
              onAddServer={mcpModal.openAddMcpModal}
              onOpenPreset={mcpModal.openPresetMcpModal}
              onEditServer={mcpModal.openEditMcpModal}
              pendingWebSearchTarget={pendingWebSearchKeyTarget()}
              onClearPendingWebSearchTarget={() => setPendingWebSearchKeyTarget(null)}
            />
          </Show>

          <Show when={battenStore.state.settingsTab === "general"}>
            <GeneralTab />
          </Show>

          <Show when={battenStore.state.settingsTab === "appearance"}>
            <AppearanceTab />
          </Show>

          <Show when={battenStore.state.settingsTab === "notifications"}>
            <NotificationsTab />
          </Show>

          <Show when={battenStore.state.settingsTab === "shortcuts"}>
            <ShortcutsTab />
          </Show>

          <Show when={battenStore.state.settingsTab === "project"}>
            <ProjectSettingsPanel />
          </Show>

          <Show when={battenStore.state.settingsTab === "permissions"}>
            <PermissionsTab />
          </Show>

          <Show when={battenStore.state.settingsTab === "memory"}>
            <Suspense fallback={null}>
              <MemoryLearningSettingsTab
                activeProjectDirectory={(() => {
                  const thread = battenStore.state.threads.find(
                    (entry) => entry.id === battenStore.state.activeThreadId,
                  );
                  return thread && !battenStore.isScratchDirectory(thread.workingDirectory)
                    ? resolveProjectDisplayDirectory(thread.workingDirectory)
                    : "";
                })()}
                sidepanelMount={memorySidepanelHost()}
                onSidepanelOpenChange={setMemorySidepanelOpen}
              />
            </Suspense>
          </Show>

          <Show when={battenStore.state.settingsTab === "environments"}>
            <EnvironmentsTab />
          </Show>

          <Show when={battenStore.state.settingsTab === "storage"}>
            <StorageTab />
          </Show>
        </div>

        <ProviderFormModal controller={providerModal} />
        <McpServerModal controller={mcpModal} />
      </main>
      <div
        ref={setMemorySidepanelHost}
        data-memory-sidepanel-host="true"
        class={
          memorySidepanelOpen() && battenStore.state.settingsTab === "memory"
            ? "flex-1 md:flex-none md:w-[380px] lg:w-[420px] shrink-0 flex min-w-0 min-h-0 [&>div]:flex [&>div]:flex-1 [&>div]:min-w-0 [&>div]:min-h-0"
            : "hidden"
        }
      />
    </div>
  );
}
