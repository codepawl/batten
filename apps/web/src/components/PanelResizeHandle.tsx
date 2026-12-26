import { createSignal, onCleanup, Show } from "solid-js";
import {
  clampPanelWidth,
  evaluatePanelDrag,
  getPanelBounds,
  type PanelSide,
} from "../lib/panel-resize";
import { battenStore } from "../state/store";
import { ChevronLeftIcon, ChevronRightIcon } from "./Icons";

interface PanelResizeHandleProps {
  side: PanelSide;
  class?: string;
}

export function PanelResizeHandle(props: PanelResizeHandleProps) {
  const [dragging, setDragging] = createSignal(false);
  const [pointerY, setPointerY] = createSignal<number | null>(null);
  let startX = 0;
  let startWidth = 0;
  let activePointerId: number | null = null;
  let collapseArmed = false;

  const bounds = () => getPanelBounds(props.side);
  const currentWidth = () =>
    props.side === "left" ? battenStore.state.sidebarWidth : battenStore.state.inspectorWidth;
  const otherWidth = () => {
    if (props.side === "left") {
      return battenStore.state.inspectorOpen &&
        battenStore.state.view === "thread" &&
        Boolean(battenStore.state.activeThreadId)
        ? battenStore.state.inspectorWidth
        : 0;
    }
    return battenStore.state.sidebarOpen ? battenStore.state.sidebarWidth : 0;
  };
  const willCollapse = () =>
    props.side === "left"
      ? battenStore.state.sidebarWillCollapse
      : battenStore.state.inspectorWillCollapse;

  const setWillCollapse = (next: boolean) => {
    if (props.side === "left") {
      battenStore.setState("sidebarWillCollapse", next);
    } else {
      battenStore.setState("inspectorWillCollapse", next);
    }
  };

  const applyWidth = (width: number, persist = false) => {
    if (props.side === "left") {
      battenStore.setSidebarWidth(width, persist);
    } else {
      battenStore.setInspectorWidth(width, persist);
    }
  };

  const resetWidth = () => {
    if (props.side === "left") {
      battenStore.resetSidebarWidth();
    } else {
      battenStore.resetInspectorWidth();
    }
  };

  const clearDragState = () => {
    setDragging(false);
    setPointerY(null);
    activePointerId = null;
    if (typeof document !== "undefined") {
      delete document.documentElement.dataset.panelResizing;
    }
  };

  const updatePointerY = (element: HTMLDivElement, clientY: number) => {
    const rect = element.getBoundingClientRect();
    if (rect.height <= 40) {
      setPointerY(Math.round(rect.height / 2));
      return;
    }
    const clamped = Math.max(20, Math.min(rect.height - 20, clientY - rect.top));
    setPointerY(Math.round(clamped));
  };

  const finishDrag = (commit: boolean) => {
    const shouldCollapse = commit && collapseArmed;
    const widthToCommit = startWidth;
    collapseArmed = false;
    setWillCollapse(false);
    clearDragState();
    if (!commit) {
      return;
    }
    if (shouldCollapse) {
      if (widthToCommit >= bounds().minWidth) {
        applyWidth(widthToCommit, true);
      }
      if (props.side === "left") {
        battenStore.setState("sidebarOpen", false);
        try {
          localStorage.setItem("batten-sidebar", "closed");
        } catch {
          // Ignore storage error.
        }
      } else {
        battenStore.setState("inspectorOpen", false);
      }
      return;
    }
    applyWidth(currentWidth(), true);
  };

  const handlePointerDown = (event: PointerEvent) => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    startX = event.clientX;
    startWidth = currentWidth();
    collapseArmed = false;
    activePointerId = event.pointerId;
    setDragging(true);
    setWillCollapse(false);
    if (typeof document !== "undefined") {
      document.documentElement.dataset.panelResizing = "true";
    }
    const target = event.currentTarget as HTMLDivElement;
    updatePointerY(target, event.clientY);
    try {
      target.setPointerCapture(event.pointerId);
    } catch {
      // Ignore pointer capture failures in synthetic tests.
    }
  };

  const handlePointerMove = (event: PointerEvent) => {
    if (!dragging() || (activePointerId !== null && event.pointerId !== activePointerId)) {
      return;
    }
    updatePointerY(event.currentTarget as HTMLDivElement, event.clientY);
    const deltaX = event.clientX - startX;
    const rawWidth = props.side === "left" ? startWidth + deltaX : startWidth - deltaX;
    const viewportWidth = typeof window !== "undefined" ? window.innerWidth : 1440;
    const evaluated = evaluatePanelDrag(props.side, rawWidth, viewportWidth, otherWidth());
    collapseArmed = evaluated.willCollapse;
    setWillCollapse(evaluated.willCollapse);
    if (!evaluated.willCollapse) {
      applyWidth(evaluated.width, false);
    } else {
      applyWidth(bounds().minWidth, false);
    }
  };

  const handlePointerUp = (event: PointerEvent) => {
    if (!dragging() || (activePointerId !== null && event.pointerId !== activePointerId)) {
      return;
    }
    const target = event.currentTarget as HTMLDivElement;
    try {
      if (target.hasPointerCapture(event.pointerId)) {
        target.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Ignore pointer capture release errors.
    }
    finishDrag(true);
  };

  const handlePointerCancel = () => {
    if (!dragging()) {
      return;
    }
    finishDrag(false);
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    const step = event.shiftKey ? 48 : 16;
    const viewportWidth = typeof window !== "undefined" ? window.innerWidth : 1440;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      const direction = event.key === "ArrowRight" ? 1 : -1;
      const delta = props.side === "left" ? direction * step : -direction * step;
      const next = clampPanelWidth(
        props.side,
        currentWidth() + delta,
        viewportWidth,
        otherWidth(),
      );
      setWillCollapse(false);
      applyWidth(next, true);
      return;
    }
    if (event.key === "Home" || event.key === "Enter") {
      event.preventDefault();
      resetWidth();
    }
  };

  onCleanup(() => {
    setWillCollapse(false);
    clearDragState();
  });

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={props.side === "left" ? "Resize sidebar" : "Resize inspector"}
      aria-valuemin={bounds().minWidth}
      aria-valuemax={bounds().maxWidth}
      aria-valuenow={currentWidth()}
      tabIndex={0}
      data-resize-side={props.side}
      title={
        props.side === "left"
          ? "Drag to resize sidebar (double-click to reset)"
          : "Drag to resize inspector (double-click to reset)"
      }
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onDblClick={() => resetWidth()}
      onKeyDown={handleKeyDown}
      class={`group relative -mx-[11px] w-3 shrink-0 cursor-col-resize items-center justify-center focus-visible:outline focus-visible:outline-2 focus-visible:outline-fg/40 focus-visible:outline-offset-[-1px] rounded-control z-10 touch-none ${
        props.class ?? "flex"
      }`}
    >
      <span
        aria-hidden="true"
        class={`w-[2px] h-full rounded-pill transition-colors ${
          willCollapse()
            ? "bg-fg/65"
            : dragging()
              ? "bg-fg/55"
              : "bg-transparent group-hover:bg-fg/20 group-focus-visible:bg-fg/35"
        }`}
      />
      <Show when={willCollapse()}>
        <span
          aria-hidden="true"
          data-collapse-arrow={props.side}
          style={{ top: pointerY() !== null ? `${pointerY()}px` : "50%" }}
          class={`pointer-events-none absolute -translate-y-1/2 text-fg/80 inline-flex items-center justify-center ${
            props.side === "left" ? "left-3.5" : "right-3.5"
          }`}
        >
          <Show
            when={props.side === "left"}
            fallback={<ChevronRightIcon class="w-3.5 h-3.5" />}
          >
            <ChevronLeftIcon class="w-3.5 h-3.5" />
          </Show>
        </span>
      </Show>
    </div>
  );
}
