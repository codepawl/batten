import { createEffect, onCleanup, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { attachDismissHandlers } from "../../lib/dismiss";
import {
  countActiveSidebarFilters,
  type SidebarFilterState,
  type SidebarSortMode,
  type SidebarStatusFilter,
} from "../../lib/sidebar-list";
import { SearchIcon } from "../Icons";
import { SelectControl } from "../SelectControl";

export type SidebarFilterSection = "projects" | "conversations";

export interface OpenFilterMenuState {
  section: SidebarFilterSection;
  left: number;
  top: number;
}

export const POPOVER_WIDTH_PX = 264;
export const POPOVER_ESTIMATED_HEIGHT_PX = 250;

export function SidebarFilterPopover(props: {
  openFilterMenu: () => OpenFilterMenuState | null;
  getSectionFilter: (section: SidebarFilterSection) => SidebarFilterState;
  updateSectionFilter: (
    section: SidebarFilterSection,
    patch: Partial<SidebarFilterState>,
  ) => void;
  resetSectionFilter: (section: SidebarFilterSection) => void;
  getAnchorRefs: () => Array<HTMLElement | undefined>;
  onClose: () => void;
}) {
  let filterPopoverRef: HTMLDivElement | undefined;
  let filterSearchInputRef: HTMLInputElement | undefined;

  createEffect(() => {
    if (!props.openFilterMenu()) {
      return;
    }
    queueMicrotask(() => {
      filterSearchInputRef?.focus();
    });
    const handleResize = () => props.onClose();
    window.addEventListener("resize", handleResize);
    const cleanup = attachDismissHandlers(
      () => [filterPopoverRef, ...props.getAnchorRefs()],
      props.onClose,
    );
    onCleanup(() => {
      window.removeEventListener("resize", handleResize);
      cleanup();
    });
  });

  return (
    <Show when={props.openFilterMenu()}>
      {(menuState) => {
        const section = () => menuState().section;
        const activeFilter = () => props.getSectionFilter(section());
        const activeCount = () => countActiveSidebarFilters(activeFilter());
        const sectionLabel = () => (section() === "projects" ? "Projects" : "Conversations");
        return (
          <Portal>
            <div
              ref={filterPopoverRef}
              role="dialog"
              aria-label={`Sort and filter ${sectionLabel()}`}
              style={{
                left: `${menuState().left}px`,
                top: `${menuState().top}px`,
                width: `${POPOVER_WIDTH_PX}px`,
              }}
              class="fixed z-50 rounded-card border border-line bg-surface shadow-glass p-3 flex flex-col gap-3"
            >
              <div class="flex items-center justify-between gap-2">
                <span class="text-[12px] font-medium text-fg">{sectionLabel()}</span>
                <Show when={activeCount() > 0}>
                  <button
                    type="button"
                    onClick={() => props.resetSectionFilter(section())}
                    class="text-[11.5px] font-medium text-muted hover:text-fg transition-colors"
                  >
                    Reset
                  </button>
                </Show>
              </div>

              <div class="h-8 rounded-control border border-line bg-surface px-2.5 flex items-center gap-1.5 focus-within:border-fg">
                <SearchIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                <input
                  ref={filterSearchInputRef}
                  type="text"
                  value={activeFilter().query}
                  onInput={(event) =>
                    props.updateSectionFilter(section(), { query: event.currentTarget.value })
                  }
                  placeholder={
                    section() === "projects" ? "Filter projects..." : "Filter conversations..."
                  }
                  aria-label={`Filter ${sectionLabel().toLowerCase()}`}
                  class="flex-1 min-w-0 bg-transparent text-[12px] text-fg placeholder:text-subtle focus:outline-none"
                />
              </div>

              <div class="flex items-center justify-between gap-2">
                <span class="text-[11.5px] text-muted">Sort by</span>
                <SelectControl
                  ariaLabel={`Sort ${sectionLabel().toLowerCase()}`}
                  value={activeFilter().sort}
                  onChange={(value) =>
                    props.updateSectionFilter(section(), { sort: value as SidebarSortMode })
                  }
                  options={[
                    { value: "manual", label: "Manual" },
                    { value: "recent", label: "Recent" },
                    { value: "oldest", label: "Oldest" },
                    { value: "name", label: "A-Z" },
                    { value: "status", label: "Status" },
                  ]}
                />
              </div>

              <div class="flex flex-col gap-1.5">
                <span class="text-[11.5px] text-muted">Status</span>
                <div class="flex items-center gap-1 flex-nowrap">
                  {(
                    [
                      { value: "all", label: "All" },
                      { value: "active", label: "Running" },
                      { value: "pinned", label: "Pinned" },
                      { value: "attention", label: "Attention" },
                    ] as Array<{ value: SidebarStatusFilter; label: string }>
                  ).map((choice) => (
                    <button
                      type="button"
                      aria-pressed={activeFilter().status === choice.value}
                      onClick={() => props.updateSectionFilter(section(), { status: choice.value })}
                      class={`h-6 px-2 rounded-pill text-[11px] font-medium whitespace-nowrap transition-colors ${
                        activeFilter().status === choice.value
                          ? "bg-action text-action-fg"
                          : "bg-surface-2 hover:bg-surface-hover text-muted hover:text-fg"
                      }`}
                    >
                      {choice.label}
                    </button>
                  ))}
                </div>
              </div>

              <div class="flex items-center justify-between gap-2 pt-0.5">
                <span class="text-[12px] text-fg">Archived only</span>
                <button
                  type="button"
                  role="switch"
                  aria-label="Archived only"
                  aria-checked={activeFilter().archivedOnly}
                  onClick={() =>
                    props.updateSectionFilter(section(), {
                      archivedOnly: !activeFilter().archivedOnly,
                    })
                  }
                  class={`w-8 h-[18px] rounded-pill p-0.5 flex items-center transition-colors shrink-0 ${
                    activeFilter().archivedOnly
                      ? "bg-action justify-end"
                      : "bg-line border border-fg/15 justify-start"
                  }`}
                >
                  <span
                    class={`w-3.5 h-3.5 rounded-pill transition-transform ${
                      activeFilter().archivedOnly ? "bg-action-fg" : "bg-surface"
                    }`}
                  />
                </button>
              </div>
            </div>
          </Portal>
        );
      }}
    </Show>
  );
}
