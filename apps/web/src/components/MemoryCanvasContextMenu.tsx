import { createEffect, type JSX, onCleanup, Show } from "solid-js";
import type { MemoryGraphNode, MemoryGraphNodeId } from "../lib/memory-graph";
import { EditIcon, PlusIcon, SparkleIcon, UndoIcon } from "./Icons";

export interface MemoryCanvasContextMenuProps {
  x: number;
  y: number;
  viewportWidth: number;
  viewportHeight: number;
  targetNode: MemoryGraphNode | null;
  hasCustomLayout: boolean;
  dreaming: boolean;
  onClose: () => void;
  onInspectNode: (id: MemoryGraphNodeId) => void;
  onFocusNode: (node: MemoryGraphNode) => void;
  onFitView: () => void;
  onResetZoom: () => void;
  onResetLayout: () => void;
  onAddRule: () => void;
  onRunDream: () => void;
}

function MenuItem(props: {
  label: string;
  icon?: () => JSX.Element;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={props.disabled}
      onClick={() => props.onClick()}
      class="w-full px-2.5 py-1.5 rounded-control text-left text-[12.5px] text-fg hover:bg-surface-2 disabled:opacity-50 flex items-center gap-2 transition-colors"
    >
      <span class="w-4 h-4 flex items-center justify-center text-muted shrink-0">
        {props.icon ? props.icon() : null}
      </span>
      <span class="truncate">{props.label}</span>
    </button>
  );
}

export function MemoryCanvasContextMenu(props: MemoryCanvasContextMenuProps) {
  let menuRef: HTMLDivElement | undefined;

  const clampedLeft = () => Math.max(8, Math.min(props.x, Math.max(8, props.viewportWidth - 204)));
  const clampedTop = () => Math.max(8, Math.min(props.y, Math.max(8, props.viewportHeight - 216)));

  const showDreamForNode = () =>
    !props.targetNode ||
    props.targetNode.id === "autodream" ||
    props.targetNode.id === "learning-candidates";

  createEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    const onPointerDown = (event: PointerEvent) => {
      if (menuRef && event.target instanceof Node && menuRef.contains(event.target)) {
        return;
      }
      props.onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        props.onClose();
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    onCleanup(() => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    });
  });

  const run = (fn: () => void) => {
    props.onClose();
    fn();
  };

  return (
    <div
      ref={menuRef}
      role="menu"
      data-canvas-menu="true"
      aria-label={props.targetNode ? `${props.targetNode.title} actions` : "Canvas actions"}
      style={{ left: `${clampedLeft()}px`, top: `${clampedTop()}px` }}
      onContextMenu={(event) => event.preventDefault()}
      class="absolute z-40 w-[196px] rounded-card border border-line bg-surface/95 backdrop-blur-sm shadow-glass p-1.5 flex flex-col gap-0.5 text-fg batten-fade-in"
    >
      <div class="px-2.5 pt-1 pb-1.5 text-[10.5px] font-medium text-subtle truncate">
        {props.targetNode ? props.targetNode.title : "Canvas"}
      </div>

      <Show when={props.targetNode}>
        {(node) => (
          <>
            <MenuItem
              label="Inspect & edit"
              icon={() => <EditIcon class="w-3.5 h-3.5" />}
              onClick={() => run(() => props.onInspectNode(node().id))}
            />
            <MenuItem
              label="Focus node"
              icon={() => (
                <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="3" />
                  <path d="M12 2v4M12 18v4M2 12h4M18 12h4" />
                </svg>
              )}
              onClick={() => run(() => props.onFocusNode(node()))}
            />
          </>
        )}
      </Show>

      <Show when={!props.targetNode}>
        <MenuItem
          label="Fit to view"
          icon={() => (
            <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
            </svg>
          )}
          onClick={() => run(() => props.onFitView())}
        />
        <MenuItem
          label="Reset zoom (100%)"
          onClick={() => run(() => props.onResetZoom())}
        />
      </Show>

      <MenuItem
        label="Add new rule"
        icon={() => <PlusIcon class="w-3.5 h-3.5" />}
        onClick={() => run(() => props.onAddRule())}
      />

      <Show when={showDreamForNode()}>
        <MenuItem
          label={props.dreaming ? "AutoDream running..." : "Run AutoDream"}
          disabled={props.dreaming}
          icon={() => <SparkleIcon class="w-3.5 h-3.5" />}
          onClick={() => run(() => props.onRunDream())}
        />
      </Show>

      <Show when={props.hasCustomLayout}>
        <MenuItem
          label="Reset node layout"
          icon={() => <UndoIcon class="w-3.5 h-3.5" />}
          onClick={() => run(() => props.onResetLayout())}
        />
      </Show>
    </div>
  );
}
