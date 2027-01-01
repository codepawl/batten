import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import {
  canMoveTab,
  isFileTabId,
  NEW_TAB_ID,
  tabKindFromId,
} from "../../lib/inspector-tabs";
import type { InspectorTab } from "../../lib/types";
import { basenameOfPath, battenStore } from "../../state/store";
import { FileTypeIcon } from "../FileTypeIcon";
import {
  ActivityIcon,
  ChecklistIcon,
  CloseIcon,
  DiffIcon,
  FileIcon,
  LayersIcon,
  PinIcon,
  PlusIcon,
  ShieldAlertIcon,
  SubagentIcon,
  TerminalIcon,
} from "../Icons";

export function InspectorTabBar(props: {
  visibleTabIds: string[];
  isDiffInitialLoading: boolean;
  fileCount: number;
  auditFindingCount: number;
  escalatedWidgetCount: number;
}) {
  let tabStripRef: HTMLDivElement | undefined;
  const [stripFadeLeft, setStripFadeLeft] = createSignal(false);
  const [stripFadeRight, setStripFadeRight] = createSignal(false);
  const [draggingTabId, setDraggingTabId] = createSignal<string | null>(null);
  const [tabDropIndicator, setTabDropIndicator] = createSignal<{
    tabId: string;
    position: "before" | "after";
  } | null>(null);

  const clearTabDragState = () => {
    setDraggingTabId(null);
    setTabDropIndicator(null);
  };

  const computeHorizontalInsertPosition = (event: DragEvent): "before" | "after" => {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    return event.clientX < rect.left + rect.width / 2 ? "before" : "after";
  };

  const updateTabStripFades = () => {
    const strip = tabStripRef;
    if (!strip) {
      setStripFadeLeft(false);
      setStripFadeRight(false);
      return;
    }
    setStripFadeLeft(strip.scrollLeft > 2);
    setStripFadeRight(strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 2);
  };

  const describeInspectorTab = (
    tabId: string,
  ): {
    id: string;
    kind: InspectorTab;
    label: string;
    title: string;
    filePath?: string;
    pinned: boolean;
  } => {
    const kind = tabKindFromId(tabId);
    const pinned = battenStore.state.pinnedInspectorTabIds.includes(tabId);
    if (kind === "file") {
      const view = battenStore.state.openFileViews[tabId];
      const filePath = view?.fullPath || view?.path || tabId.slice("file:".length);
      const label = view?.name || basenameOfPath(filePath) || "File";
      return { id: tabId, kind, label, title: filePath, filePath, pinned };
    }
    switch (kind) {
      case "diff":
        return {
          id: tabId,
          kind,
          label: props.isDiffInitialLoading ? "Diff" : `Diff (${props.fileCount})`,
          title: "View file changes and checks",
          pinned,
        };
      case "audit":
        return {
          id: tabId,
          kind,
          label:
            props.auditFindingCount > 0
              ? `Audit (${props.auditFindingCount})`
              : "Audit",
          title: "View whole-repo audit ledger and batch remediation",
          pinned,
        };
      case "trace":
        return {
          id: tabId,
          kind,
          label: "Trace",
          title: "View daemon trace and latency events",
          pinned,
        };
      case "tasks":
        return {
          id: tabId,
          kind,
          label:
            battenStore.state.threadTasks.length > 0
              ? `Tasks (${battenStore.state.threadTasks.length})`
              : "Tasks",
          title: "View thread tasks and goal ledger",
          pinned,
        };
      case "widget":
        return {
          id: tabId,
          kind,
          label:
            props.escalatedWidgetCount > 1
              ? `Widget (${props.escalatedWidgetCount})`
              : "Widget",
          title: "View escalated interactive widgets",
          pinned,
        };
      case "subagents":
        return {
          id: tabId,
          kind,
          label: "Subagents",
          title: "View subagent runs",
          pinned,
        };
      case "artifact":
        return {
          id: tabId,
          kind,
          label: "Artifact",
          title: "View structured artifact",
          pinned,
        };
      case "background":
        return {
          id: tabId,
          kind,
          label: "Live",
          title: "View live background turns and terminals",
          pinned,
        };
      case "terminal":
        return {
          id: tabId,
          kind,
          label: "Terminal",
          title: "Interactive workspace terminal",
          pinned,
        };
      case "new-tab":
      default:
        return {
          id: tabId,
          kind: "new-tab",
          label: "New Tab",
          title: "New workbench tab",
          pinned: false,
        };
    }
  };

  createEffect(() => {
    const activeId = battenStore.state.activeInspectorTabId;
    void props.visibleTabIds;
    queueMicrotask(() => {
      const strip = tabStripRef;
      if (!strip) {
        return;
      }
      const activeTabElement = strip.querySelector<HTMLElement>(
        `[data-inspector-tab-id="${CSS.escape(activeId)}"]`,
      );
      if (activeTabElement) {
        activeTabElement.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
      updateTabStripFades();
    });
  });

  return (
    <div
      role="tablist"
      aria-label="Inspector views"
      onContextMenu={(event) => {
        if ((event.target as HTMLElement | null)?.closest('[role="tab"]')) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        battenStore.openInspectorTabContextMenu({
          x: event.clientX,
          y: event.clientY,
          emptyStrip: true,
        });
      }}
      class="px-2 sm:px-2.5 pt-1.5 bg-surface-2/40 flex items-center gap-1 text-[12px] shrink-0"
    >
      <div
        ref={tabStripRef}
        onScroll={updateTabStripFades}
        data-fade-left={stripFadeLeft() ? "true" : "false"}
        data-fade-right={stripFadeRight() ? "true" : "false"}
        class="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto batten-scroll-strip"
      >
        <For each={props.visibleTabIds}>
          {(tabId) => {
            const meta = createMemo(() => describeInspectorTab(tabId));
            const isActive = () => battenStore.state.activeInspectorTabId === tabId;
            const handleContextMenu = (event: MouseEvent) => {
              event.preventDefault();
              event.stopPropagation();
              const ordered = props.visibleTabIds;
              const pinnedList = battenStore.state.pinnedInspectorTabIds;
              const currentIndex = ordered.indexOf(tabId);
              const canCloseOthers = ordered.some(
                (id) => id !== tabId && !pinnedList.includes(id),
              );
              const canCloseRight =
                currentIndex >= 0 &&
                ordered.slice(currentIndex + 1).some((id) => !pinnedList.includes(id));
              battenStore.openInspectorTabContextMenu({
                x: event.clientX,
                y: event.clientY,
                tabId,
                tabKind: meta().kind,
                tabLabel: meta().label,
                tabPinned: meta().pinned,
                tabFilePath: meta().filePath,
                canCloseOthers,
                canCloseRight,
                canMoveLeft: canMoveTab(ordered, tabId, pinnedList, -1),
                canMoveRight: canMoveTab(ordered, tabId, pinnedList, 1),
              });
            };

            const isDragging = () => draggingTabId() === tabId;
            const dropSide = () => {
              const indicator = tabDropIndicator();
              return indicator && indicator.tabId === tabId ? indicator.position : null;
            };
            const canDragTab = tabId !== NEW_TAB_ID;

            return (
              <div
                role="tab"
                tabindex={isActive() ? 0 : -1}
                aria-selected={isActive()}
                data-inspector-tab-id={tabId}
                data-inspector-tab-pinned={meta().pinned ? "true" : "false"}
                draggable={canDragTab}
                title={meta().title}
                onDragStart={(event) => {
                  if (!canDragTab) {
                    event.preventDefault();
                    return;
                  }
                  setDraggingTabId(tabId);
                  event.dataTransfer?.setData("text/plain", tabId);
                  if (event.dataTransfer) {
                    event.dataTransfer.effectAllowed = "move";
                  }
                }}
                onDragEnd={clearTabDragState}
                onDragOver={(event) => {
                  const sourceId = draggingTabId();
                  if (!sourceId || sourceId === tabId || !canDragTab) {
                    return;
                  }
                  const pinnedSet = new Set(battenStore.state.pinnedInspectorTabIds);
                  if (pinnedSet.has(sourceId) !== pinnedSet.has(tabId)) {
                    return;
                  }
                  event.preventDefault();
                  if (event.dataTransfer) {
                    event.dataTransfer.dropEffect = "move";
                  }
                  setTabDropIndicator({
                    tabId,
                    position: computeHorizontalInsertPosition(event),
                  });
                }}
                onDragLeave={(event) => {
                  const related = event.relatedTarget as Node | null;
                  if (related && event.currentTarget.contains(related)) {
                    return;
                  }
                  const indicator = tabDropIndicator();
                  if (indicator?.tabId === tabId) {
                    setTabDropIndicator(null);
                  }
                }}
                onDrop={(event) => {
                  const sourceId = draggingTabId();
                  if (!sourceId || sourceId === tabId || !canDragTab) {
                    clearTabDragState();
                    return;
                  }
                  event.preventDefault();
                  event.stopPropagation();
                  const position = computeHorizontalInsertPosition(event);
                  const ordered = props.visibleTabIds;
                  clearTabDragState();
                  battenStore.reorderInspectorTab(sourceId, tabId, position, ordered);
                  queueMicrotask(updateTabStripFades);
                }}
                onClick={() => battenStore.selectInspectorTab(tabId)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    battenStore.selectInspectorTab(tabId);
                  }
                }}
                onMouseDown={(event) => {
                  if (event.button === 1) {
                    event.preventDefault();
                  }
                }}
                onAuxClick={(event) => {
                  if (event.button === 1) {
                    event.preventDefault();
                    event.stopPropagation();
                    battenStore.closeInspectorTab(tabId, props.visibleTabIds);
                  }
                }}
                onContextMenu={handleContextMenu}
                class={`group relative px-1.5 pt-2 pb-2 flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 border-b-2 cursor-pointer select-none rounded-t-[6px] focus-visible:outline-none focus-visible:bg-surface-hover/70 ${
                  isDragging() ? "opacity-40" : ""
                } ${
                  isActive()
                    ? "border-fg font-medium text-fg"
                    : "border-transparent text-muted hover:text-fg"
                }`}
              >
                <Show when={dropSide() === "before"}>
                  <span
                    aria-hidden="true"
                    class="pointer-events-none absolute inset-y-1.5 left-0 w-[2px] rounded-pill bg-fg/70 z-10"
                  />
                </Show>
                <Show when={dropSide() === "after"}>
                  <span
                    aria-hidden="true"
                    class="pointer-events-none absolute inset-y-1.5 right-0 w-[2px] rounded-pill bg-fg/70 z-10"
                  />
                </Show>
                <Show when={meta().kind === "diff"}>
                  <DiffIcon class="w-3.5 h-3.5 shrink-0" />
                </Show>
                <Show when={meta().kind === "audit"}>
                  <ShieldAlertIcon class="w-3.5 h-3.5 shrink-0" />
                </Show>
                <Show when={meta().kind === "trace"}>
                  <ActivityIcon class="w-3.5 h-3.5 shrink-0" />
                </Show>
                <Show when={meta().kind === "tasks"}>
                  <ChecklistIcon class="w-3.5 h-3.5 shrink-0" />
                </Show>
                <Show when={meta().kind === "widget"}>
                  <LayersIcon class="w-3.5 h-3.5 shrink-0" />
                </Show>
                <Show when={meta().kind === "subagents"}>
                  <SubagentIcon class="w-3.5 h-3.5 shrink-0 text-info" />
                </Show>
                <Show when={meta().kind === "file"}>
                  <FileTypeIcon path={meta().filePath || meta().label} class="w-3.5 h-3.5 shrink-0" />
                </Show>
                <Show when={meta().kind === "artifact"}>
                  <FileIcon class="w-3.5 h-3.5 shrink-0 text-info" />
                </Show>
                <Show when={meta().kind === "background"}>
                  <LayersIcon class="w-3.5 h-3.5 shrink-0" />
                </Show>
                <Show when={meta().kind === "terminal"}>
                  <TerminalIcon class="w-3.5 h-3.5 shrink-0" />
                </Show>
                <Show when={meta().kind === "new-tab"}>
                  <PlusIcon class="w-3.5 h-3.5 shrink-0" />
                </Show>
                <span class={isFileTabId(tabId) ? "max-w-[100px] truncate" : ""}>
                  {meta().label}
                </span>
                <Show
                  when={!meta().pinned}
                  fallback={
                    <PinIcon class="w-3 h-3 text-fg/70 shrink-0 ml-0.5" />
                  }
                >
                  <button
                    type="button"
                    aria-label={`Close ${meta().label}`}
                    title="Close tab"
                    onClick={(event) => {
                      event.stopPropagation();
                      battenStore.closeInspectorTab(tabId, props.visibleTabIds);
                    }}
                    class={`w-4 h-4 ml-0.5 rounded-[4px] flex items-center justify-center shrink-0 transition-opacity duration-150 hover:bg-surface-hover text-muted hover:text-fg cursor-pointer ${
                      isActive()
                        ? "opacity-75 hover:opacity-100"
                        : "opacity-0 group-hover:opacity-75 group-focus-within:opacity-75 hover:!opacity-100"
                    }`}
                  >
                    <CloseIcon class="w-3 h-3 shrink-0" />
                  </button>
                </Show>
              </div>
            );
          }}
        </For>
      </div>
      <button
        type="button"
        aria-label="New workbench tab"
        title="New tab (Ctrl+T)"
        onClick={() => battenStore.openInspectorNewTab()}
        class={`ml-0.5 w-7 h-7 rounded-pill flex items-center justify-center shrink-0 transition-colors ${
          battenStore.state.activeInspectorTabId === NEW_TAB_ID
            ? "bg-surface-hover text-fg"
            : "text-muted hover:text-fg hover:bg-surface-2"
        }`}
      >
        <PlusIcon class="w-3.5 h-3.5" />
      </button>
      <button
        type="button"
        aria-label="Close inspector"
        title="Close inspector"
        onClick={() => battenStore.setState("inspectorOpen", false)}
        class="md:hidden w-7 h-7 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors shrink-0"
      >
        <CloseIcon class="w-3.5 h-3.5" />
      </button>
    </div>
  );
}
