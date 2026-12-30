import { createMemo, For, Show } from "solid-js";
import {
  BATTEN_THREAD_MIME,
  serializeDraggedSession,
} from "../../lib/session-dnd";
import type { DropInsertPosition, SidebarFilterState } from "../../lib/sidebar-list";
import type { ThreadRecord } from "../../lib/types";
import { battenStore } from "../../state/store";
import { ArchiveIcon, MoreVerticalIcon, PinIcon, WorktreeIcon } from "../Icons";
import { ProviderLogo, resolveModelBrand, type ProviderBrand } from "../ProviderLogo";
import type { SidebarFilterSection } from "./SidebarFilterPopover";

export const GENERAL_GROUP_KEY = "__general__";

export interface DragPayload {
  kind: "thread" | "project";
  id: string;
  groupKey: string;
}

export interface DropIndicator {
  kind: "thread" | "project" | "group";
  id: string;
  position: DropInsertPosition;
}

export type ThreadRowStatus = "running" | "error" | "attention" | "done" | "idle";

export function formatRelativeTime(iso: string, nowMs: number): string {
  const parsedMs = Date.parse(iso);
  if (!Number.isFinite(parsedMs)) {
    return "";
  }
  const elapsedSeconds = Math.max(0, Math.floor((nowMs - parsedMs) / 1000));
  if (elapsedSeconds < 60) {
    return "now";
  }
  const minutesAgo = Math.floor(elapsedSeconds / 60);
  if (minutesAgo < 60) {
    return `${minutesAgo}m`;
  }
  const hoursAgo = Math.floor(minutesAgo / 60);
  if (hoursAgo < 24) {
    return `${hoursAgo}h`;
  }
  const daysAgo = Math.floor(hoursAgo / 24);
  if (daysAgo < 7) {
    return `${daysAgo}d`;
  }
  const weeksAgo = Math.floor(daysAgo / 7);
  return `${weeksAgo}w`;
}

export function computeInsertPosition(event: DragEvent): DropInsertPosition {
  const currentTarget = event.currentTarget as HTMLElement | null;
  if (!currentTarget) {
    return "before";
  }
  const rect = currentTarget.getBoundingClientRect();
  return event.clientY < rect.top + rect.height / 2 ? "before" : "after";
}

export function getThreadStatus(threadId: string): ThreadRowStatus {
  if (battenStore.state.pendingApprovals.some((entry) => entry.threadId === threadId)) {
    return "attention";
  }
  if (
    battenStore.state.streamingTurn?.threadId === threadId ||
    battenStore.state.runningThreadIds[threadId]
  ) {
    return "running";
  }
  if (battenStore.state.threadStatusById[threadId] === "error") {
    return "error";
  }
  if (battenStore.state.threadStatusById[threadId] === "done") {
    return "done";
  }
  return "idle";
}

export function runningThreadBrand(threadId: string): ProviderBrand {
  const live = battenStore.state.streamingTurn;
  const activeProfileId =
    live?.threadId === threadId ? live.profileId : battenStore.state.selectedProfileId;
  const activeModel =
    live?.threadId === threadId ? live.model : battenStore.state.selectedModel;
  const matchedProfile = (battenStore.state.providers?.profiles ?? []).find(
    (entry) => entry.id === activeProfileId,
  );
  return resolveModelBrand(activeModel, matchedProfile, activeProfileId);
}

export function SidebarThreadRow(props: {
  thread: ThreadRecord;
  indented: boolean;
  projectLabel: string;
  isGeneral: boolean;
  groupKey: string;
  targetDirectory: string;
  groupThreadIds: readonly string[];
  nowMs: () => number;
  isExpanded: boolean;
  onToggleBranches: (threadId: string) => void;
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
  const branches = createMemo(() => battenStore.state.branchesByThread[props.thread.id] ?? []);
  const childBranches = createMemo(() =>
    branches().filter((branch) => branch.forkFromNodeId !== null),
  );
  const isActive = () =>
    battenStore.state.view === "thread" && battenStore.state.activeThreadId === props.thread.id;
  const status = createMemo(() => getThreadStatus(props.thread.id));
  const isThreadMenuOpen = () =>
    battenStore.state.contextMenu?.kind === "thread" &&
    battenStore.state.contextMenu?.threadId === props.thread.id;
  const isDragging = () =>
    props.dragPayload()?.kind === "thread" && props.dragPayload()?.id === props.thread.id;
  const dropSide = () => {
    const indicator = props.dropIndicator();
    if (!indicator || indicator.kind !== "thread" || indicator.id !== props.thread.id) {
      return null;
    }
    return indicator.position;
  };

  return (
    <>
      <div
        draggable={true}
        onDragStart={(event) => {
          const draggedSession = {
            threadId: props.thread.id,
            title: props.thread.title,
            workingDirectory: props.thread.workingDirectory,
            branchId: props.thread.activeBranchId,
          };
          props.setDragPayload({
            kind: "thread",
            id: props.thread.id,
            groupKey: props.groupKey,
          });
          battenStore.setState("draggingThread", draggedSession);
          event.dataTransfer?.setData("text/plain", props.thread.id);
          event.dataTransfer?.setData(
            BATTEN_THREAD_MIME,
            serializeDraggedSession(draggedSession),
          );
          if (event.dataTransfer) {
            event.dataTransfer.effectAllowed = "copyMove";
          }
        }}
        onDragEnd={props.clearDragState}
        onDragOver={(event) => {
          const payload = props.dragPayload();
          if (!payload || payload.kind !== "thread" || payload.id === props.thread.id) {
            return;
          }
          event.preventDefault();
          if (event.dataTransfer) {
            event.dataTransfer.dropEffect = "move";
          }
          if (payload.groupKey !== props.groupKey) {
            props.setDropIndicator({
              kind: "group",
              id: props.groupKey,
              position: computeInsertPosition(event),
            });
          } else {
            props.setDropIndicator({
              kind: "thread",
              id: props.thread.id,
              position: computeInsertPosition(event),
            });
          }
        }}
        onDragLeave={() => {
          const indicator = props.dropIndicator();
          if (indicator?.kind === "thread" && indicator.id === props.thread.id) {
            props.setDropIndicator(null);
          }
        }}
        onDrop={(event) => {
          const payload = props.dragPayload();
          if (!payload || payload.kind !== "thread" || payload.id === props.thread.id) {
            props.clearDragState();
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          const position = computeInsertPosition(event);
          props.clearDragState();
          const targetSection: SidebarFilterSection = props.isGeneral ? "conversations" : "projects";
          if (props.getSectionFilter(targetSection).sort !== "manual") {
            props.updateSectionFilter(targetSection, { sort: "manual" });
          }
          if (payload.groupKey === props.groupKey) {
            battenStore.reorderThreadsInGroup(
              props.groupKey,
              props.groupThreadIds,
              payload.id,
              props.thread.id,
              position,
            );
          } else {
            void battenStore.moveThreadToGroup(
              payload.id,
              props.targetDirectory,
              props.groupKey,
              props.groupThreadIds,
              props.thread.id,
              position,
            );
          }
        }}
        class={`group relative w-full rounded-control flex items-center justify-between transition-colors ${
          isDragging() ? "opacity-40" : ""
        } ${
          isActive()
            ? "bg-surface-hover text-fg font-medium"
            : "text-fg hover:bg-surface-hover"
        }`}
        onContextMenu={(event) => {
          event.preventDefault();
          battenStore.setState("contextMenu", {
            kind: "thread",
            x: event.clientX,
            y: event.clientY,
            threadId: props.thread.id,
            projectDirectory: props.thread.workingDirectory,
            projectLabel: props.projectLabel,
            isGeneral: props.isGeneral,
          });
        }}
      >
        <Show when={dropSide() === "before"}>
          <span
            aria-hidden="true"
            class="pointer-events-none absolute inset-x-1.5 top-0 h-[2px] rounded-pill bg-fg/70 z-10"
          />
        </Show>
        <Show when={dropSide() === "after"}>
          <span
            aria-hidden="true"
            class="pointer-events-none absolute inset-x-1.5 bottom-0 h-[2px] rounded-pill bg-fg/70 z-10"
          />
        </Show>
        <button
          type="button"
          onPointerDown={() => battenStore.prefetchThread(props.thread.id)}
          onPointerEnter={() => {
            const target = window.setTimeout(() => {
              battenStore.prefetchThread(props.thread.id);
            }, 80);
            const clear = () => window.clearTimeout(target);
            document.addEventListener("pointerup", clear, { once: true });
          }}
          onClick={(event) => {
            if (event.detail > 0) {
              event.currentTarget.blur();
            }
            void battenStore.openThread(props.thread.id);
          }}
          class={`flex-1 min-w-0 py-1.5 flex items-center justify-between gap-3 text-left text-[12.5px] ${
            props.indented ? "pl-[30px] pr-2.5" : "px-2"
          }`}
        >
          <span class="flex items-center gap-1.5 min-w-0">
            <span class="batten-truncate-baseline min-w-0" title={props.thread.title}>
              {props.thread.title}
            </span>
            <Show when={props.thread.workspaceMode === "auto-worktree"}>
              <span title="Isolated worktree" class="inline-flex shrink-0">
                <WorktreeIcon class="w-3 h-3 text-subtle shrink-0" />
              </span>
            </Show>
          </span>
          <span
            class={`items-center gap-1.5 shrink-0 ${
              isThreadMenuOpen()
                ? "hidden"
                : "flex group-hover:hidden group-focus-within:hidden"
            }`}
          >
            <Show when={props.thread.pinned}>
              <PinIcon class="w-3 h-3 text-subtle shrink-0" />
            </Show>
            <Show when={status() === "running"}>
              <span title="Running" class="inline-flex shrink-0">
                <ProviderLogo
                  brand={runningThreadBrand(props.thread.id)}
                  class="w-3.5 h-3.5 text-fg/80 shrink-0 batten-breath"
                />
              </span>
            </Show>
            <Show when={status() === "error"}>
              <span
                role="status"
                aria-label="Error"
                title="Last turn failed"
                class="w-2 h-2 rounded-pill bg-bad ring-2 ring-bad/20 shrink-0"
              />
            </Show>
            <Show when={status() === "attention" || status() === "done"}>
              <span
                role="status"
                aria-label={status() === "attention" ? "Needs approval" : "Completed"}
                title={status() === "attention" ? "Needs approval" : "Completed"}
                class="w-2 h-2 rounded-pill bg-warn ring-2 ring-warn/20 shrink-0"
              />
            </Show>
            <Show when={status() === "idle"}>
              <span class="font-mono text-[11px] text-muted tabular-nums">
                {formatRelativeTime(props.thread.updatedAt, props.nowMs())}
              </span>
            </Show>
          </span>
        </button>
        <div
          class={`items-center gap-0.5 pr-1 shrink-0 ${
            isThreadMenuOpen()
              ? "flex"
              : "hidden group-hover:flex group-focus-within:flex"
          }`}
        >
          <button
            type="button"
            aria-label={`Archive ${props.thread.title}`}
            title="Archive"
            onClick={(event) => {
              event.stopPropagation();
              void battenStore.handleThreadPatch(props.thread.id, {
                archived: true,
              });
            }}
            class="w-6 h-6 rounded-pill text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
          >
            <ArchiveIcon class="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            aria-label={`Thread options for ${props.thread.title}`}
            title="More options"
            onClick={(event) => {
              event.stopPropagation();
              const rect = event.currentTarget.getBoundingClientRect();
              battenStore.setState("contextMenu", {
                kind: "thread",
                x: rect.right + 4,
                y: rect.top,
                anchorRect: {
                  top: rect.top,
                  bottom: rect.bottom,
                  left: rect.left,
                  right: rect.right,
                },
                threadId: props.thread.id,
                projectDirectory: props.thread.workingDirectory,
                projectLabel: props.projectLabel,
                isGeneral: props.isGeneral,
              });
            }}
            class="w-6 h-6 rounded-pill text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
          >
            <MoreVerticalIcon class="w-3.5 h-3.5" />
          </button>
        </div>
        <Show when={childBranches().length > 0}>
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              props.onToggleBranches(props.thread.id);
            }}
            class="pr-2 py-1.5 text-[11px] text-muted hover:text-fg shrink-0"
          >
            {props.isExpanded ? `▾ ${childBranches().length}` : `▸ ${childBranches().length}`}
          </button>
        </Show>
      </div>
      <Show when={props.isExpanded}>
        <For each={childBranches()}>
          {(branch) => (
            <button
              type="button"
              onClick={() => void battenStore.handleSwitchBranch(props.thread.id, branch.id)}
              class={`w-full pr-2 py-1.5 rounded-control flex items-center gap-2 text-left text-[12px] transition-colors ${
                props.indented ? "pl-[44px]" : "pl-[22px]"
              } ${
                battenStore.state.activeBranchId === branch.id
                  ? "text-fg font-medium bg-surface-2"
                  : "text-muted hover:text-fg hover:bg-surface-hover"
              }`}
            >
              <span class="truncate" title={branch.label}>{branch.label}</span>
            </button>
          )}
        </For>
      </Show>
    </>
  );
}
