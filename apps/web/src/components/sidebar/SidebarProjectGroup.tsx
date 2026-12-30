import { For, Show } from "solid-js";
import type { SidebarFilterState } from "../../lib/sidebar-list";
import type { ThreadRecord } from "../../lib/types";
import { battenStore } from "../../state/store";
import {
  FolderIcon,
  FolderOpenIcon,
  MoreVerticalIcon,
  PinIcon,
  PlusIcon,
} from "../Icons";
import type { SidebarFilterSection } from "./SidebarFilterPopover";
import {
  computeInsertPosition,
  type DragPayload,
  type DropIndicator,
  SidebarThreadRow,
} from "./SidebarThreadRow";

export interface ProjectGroup {
  key: string;
  label: string;
  directory: string;
  threads: ThreadRecord[];
}

export function SidebarProjectGroup(props: {
  group: ProjectGroup;
  allProjectKeys: () => string[];
  isCollapsed: boolean;
  onToggleCollapse: (key: string) => void;
  expandedThreads: () => Record<string, boolean>;
  onToggleBranches: (threadId: string) => void;
  nowMs: () => number;
  dragPayload: () => DragPayload | null;
  setDragPayload: (payload: DragPayload | null) => void;
  dropIndicator: () => DropIndicator | null;
  setDropIndicator: (indicator: DropIndicator | null) => void;
  clearDragState: () => void;
  getSectionFilter: (section: SidebarFilterSection) => SidebarFilterState;
  updateSectionFilter: (
    section: SidebarFilterSection,
    patch: Partial<SidebarFilterState>,
  ) => void;
}) {
  const isProjectPinned = () =>
    battenStore.state.pinnedProjectKeys.includes(props.group.key);
  const isProjectMenuOpen = () =>
    battenStore.state.contextMenu?.kind === "project" &&
    battenStore.state.contextMenu?.projectKey === props.group.key;
  const isProjectDragging = () =>
    props.dragPayload()?.kind === "project" && props.dragPayload()?.id === props.group.key;
  const projectDropSide = () => {
    const indicator = props.dropIndicator();
    if (!indicator || indicator.kind !== "project" || indicator.id !== props.group.key) {
      return null;
    }
    return indicator.position;
  };
  const isThreadDropTarget = () => {
    const indicator = props.dropIndicator();
    return Boolean(
      indicator &&
        indicator.kind === "group" &&
        indicator.id === props.group.key,
    );
  };
  const groupThreadIds = () => props.group.threads.map((entry) => entry.id);

  return (
    <div
      onDragLeave={(event) => {
        const nextTarget = event.relatedTarget as Node | null;
        if (nextTarget && event.currentTarget.contains(nextTarget)) {
          return;
        }
        const indicator = props.dropIndicator();
        if (indicator?.kind === "group" && indicator.id === props.group.key) {
          props.setDropIndicator(null);
        }
      }}
      class={`flex flex-col gap-0.5 rounded-control transition-colors ${
        isThreadDropTarget() ? "ring-1 ring-fg/35 bg-surface-hover/40" : ""
      }`}
    >
      <div
        draggable={true}
        onDragStart={(event) => {
          props.setDragPayload({
            kind: "project",
            id: props.group.key,
            groupKey: props.group.key,
          });
          event.dataTransfer?.setData("text/plain", props.group.key);
          if (event.dataTransfer) {
            event.dataTransfer.effectAllowed = "move";
          }
        }}
        onDragEnd={props.clearDragState}
        onDragOver={(event) => {
          const payload = props.dragPayload();
          if (!payload) {
            return;
          }
          if (payload.kind === "project" && payload.id !== props.group.key) {
            event.preventDefault();
            props.setDropIndicator({
              kind: "project",
              id: props.group.key,
              position: computeInsertPosition(event),
            });
          } else if (payload.kind === "thread" && payload.groupKey !== props.group.key) {
            event.preventDefault();
            props.setDropIndicator({
              kind: "group",
              id: props.group.key,
              position: "before",
            });
          }
        }}
        onDragLeave={() => {
          const indicator = props.dropIndicator();
          if (indicator?.kind === "project" && indicator.id === props.group.key) {
            props.setDropIndicator(null);
          }
        }}
        onDrop={(event) => {
          const payload = props.dragPayload();
          if (!payload) {
            props.clearDragState();
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          const position = computeInsertPosition(event);
          props.clearDragState();
          if (payload.kind === "project" && payload.id !== props.group.key) {
            if (props.getSectionFilter("projects").sort !== "manual") {
              props.updateSectionFilter("projects", { sort: "manual" });
            }
            battenStore.reorderProjects(
              props.allProjectKeys(),
              payload.id,
              props.group.key,
              position,
            );
          } else if (payload.kind === "thread" && payload.groupKey !== props.group.key) {
            if (props.getSectionFilter("projects").sort !== "manual") {
              props.updateSectionFilter("projects", { sort: "manual" });
            }
            void battenStore.moveThreadToGroup(
              payload.id,
              props.group.directory,
              props.group.key,
              groupThreadIds(),
            );
          }
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          battenStore.setState("contextMenu", {
            kind: "project",
            x: event.clientX,
            y: event.clientY,
            projectKey: props.group.key,
            projectDirectory: props.group.directory,
            projectLabel: props.group.label,
            isGeneral: false,
          });
        }}
        class={`group relative w-full rounded-control flex items-center justify-between transition-colors ${
          isProjectDragging() ? "opacity-40" : ""
        } ${
          isThreadDropTarget() ? "bg-surface-hover/70" : "hover:bg-surface-hover"
        }`}
      >
        <Show when={projectDropSide() === "before"}>
          <span
            aria-hidden="true"
            class="pointer-events-none absolute inset-x-1.5 top-0 h-[2px] rounded-pill bg-fg/70 z-10"
          />
        </Show>
        <Show when={projectDropSide() === "after"}>
          <span
            aria-hidden="true"
            class="pointer-events-none absolute inset-x-1.5 bottom-0 h-[2px] rounded-pill bg-fg/70 z-10"
          />
        </Show>
        <button
          type="button"
          aria-expanded={!props.isCollapsed}
          onClick={(event) => {
            if (event.detail > 0) {
              event.currentTarget.blur();
            }
            props.onToggleCollapse(props.group.key);
          }}
          class="flex-1 min-w-0 px-2 py-1.5 flex items-center gap-2 text-[12.5px] font-normal text-left transition-colors text-muted group-hover:text-fg"
        >
          <Show
            when={!props.isCollapsed}
            fallback={
              <FolderIcon class="w-3.5 h-3.5 text-muted/80 group-hover:text-muted transition-colors shrink-0" />
            }
          >
            <FolderOpenIcon class="w-3.5 h-3.5 text-muted/80 group-hover:text-muted transition-colors shrink-0" />
          </Show>
          <span class="truncate" title={props.group.label}>
            {props.group.label}
          </span>
          <Show when={isProjectPinned()}>
            <PinIcon class="w-3 h-3 text-subtle shrink-0" />
          </Show>
        </button>

        <Show when={isThreadDropTarget()}>
          <span class="text-[11px] font-medium text-fg pr-2 whitespace-nowrap shrink-0 max-w-[130px] truncate">
            Move to {props.group.label}
          </span>
        </Show>

        <Show when={props.isCollapsed && !isThreadDropTarget()}>
          <span
            class={`font-mono text-[11px] text-muted pr-2 shrink-0 ${
              isProjectMenuOpen()
                ? "hidden"
                : "group-hover:hidden group-focus-within:hidden"
            }`}
          >
            {props.group.threads.length}
          </span>
        </Show>

        <div
          class={`items-center gap-0.5 pr-1 shrink-0 ${
            isThreadDropTarget()
              ? "hidden"
              : isProjectMenuOpen()
                ? "flex"
                : "hidden group-hover:flex group-focus-within:flex"
          }`}
        >
          <button
            type="button"
            aria-label={`Project options for ${props.group.label}`}
            title="Project options"
            onClick={(event) => {
              event.stopPropagation();
              const rect = event.currentTarget.getBoundingClientRect();
              battenStore.setState("contextMenu", {
                kind: "project",
                x: rect.right + 4,
                y: rect.top,
                anchorRect: {
                  top: rect.top,
                  bottom: rect.bottom,
                  left: rect.left,
                  right: rect.right,
                },
                projectKey: props.group.key,
                projectDirectory: props.group.directory,
                projectLabel: props.group.label,
                isGeneral: false,
              });
            }}
            class="w-6 h-6 rounded-pill text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
          >
            <MoreVerticalIcon class="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            aria-label={`New thread in ${props.group.label}`}
            title="New thread in project"
            onClick={(event) => {
              event.stopPropagation();
              battenStore.openNewThread(props.group.directory);
            }}
            class="w-6 h-6 rounded-pill text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
          >
            <PlusIcon class="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <Show when={!props.isCollapsed}>
        <div class="flex flex-col gap-0.5">
          <For each={props.group.threads}>
            {(thread) => (
              <SidebarThreadRow
                thread={thread}
                indented={true}
                projectLabel={props.group.label}
                isGeneral={false}
                groupKey={props.group.key}
                targetDirectory={props.group.directory}
                groupThreadIds={groupThreadIds()}
                nowMs={props.nowMs}
                isExpanded={Boolean(props.expandedThreads()[thread.id])}
                onToggleBranches={props.onToggleBranches}
                dragPayload={props.dragPayload}
                setDragPayload={props.setDragPayload}
                dropIndicator={props.dropIndicator}
                setDropIndicator={props.setDropIndicator}
                clearDragState={props.clearDragState}
                getSectionFilter={props.getSectionFilter}
                updateSectionFilter={props.updateSectionFilter}
              />
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}
