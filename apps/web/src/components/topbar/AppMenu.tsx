import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { attachDismissHandlers } from "../../lib/dismiss";
import { battenStore } from "../../state/store";
import {
  BattenMarkIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
} from "../Icons";
import {
  type AppMenuAction,
  type AppMenuCategoryId,
  buildAppMenuCategories,
} from "./app-menu-items";

export function AppMenu(props: {
  hasThread: boolean;
  canUseThreadTools: boolean;
}) {
  const [activeSubmenu, setActiveSubmenu] = createSignal<AppMenuCategoryId | null>(null);
  let appMenuButtonRef: HTMLButtonElement | undefined;
  let appMenuRef: HTMLDivElement | undefined;

  const closeAppMenu = () => {
    setActiveSubmenu(null);
    battenStore.setState("appMenuOpen", false);
  };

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

  const appMenuCategories = createMemo(() =>
    buildAppMenuCategories({
      hasThread: props.hasThread,
      canUseThreadTools: props.canUseThreadTools,
      closeAppMenu,
    }),
  );

  const renderMenuActionRow = (action: AppMenuAction) => (
    <button
      type="button"
      role="menuitem"
      disabled={action.disabled}
      title={action.disabled && action.disabledReason ? action.disabledReason : undefined}
      onClick={() => action.onSelect()}
      class="w-full px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 disabled:opacity-45 flex items-center justify-between gap-2.5 text-left text-fg transition-colors whitespace-nowrap"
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
    <>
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
          class="absolute left-0 top-9 z-40 w-52 sm:w-40 rounded-card bg-surface border border-glass-border ring-1 ring-glass-ring shadow-glass p-1 flex flex-col gap-0.5 text-[12px] leading-[1.25]"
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
                    class={`w-full px-2 py-1 min-h-[26px] rounded-control flex items-center justify-between gap-2 text-left transition-colors ${
                      isOpen()
                        ? "bg-surface-hover text-fg font-medium"
                        : "text-fg hover:bg-surface-2"
                    }`}
                  >
                    <span>{category.label}</span>
                    <ChevronRightIcon
                      class={`w-3 h-3 text-muted shrink-0 transition-transform ${
                        isOpen() ? "rotate-90 sm:rotate-0" : ""
                      }`}
                    />
                  </button>

                  <Show when={isOpen()}>
                    <div class="hidden sm:block absolute left-full top-[-4px] pl-2 z-50">
                      <div
                        role="menu"
                        aria-label={`${category.label} menu`}
                        class="w-52 rounded-card bg-surface border border-glass-border ring-1 ring-glass-ring shadow-glass p-1 flex flex-col gap-1.5 text-[12px] leading-[1.25]"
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

                    <div class="sm:hidden pl-2 py-1 flex flex-col gap-1.5">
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
    </>
  );
}
