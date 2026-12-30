import { createEffect, createMemo, createSignal, onCleanup, onMount, untrack } from "solid-js";
import {
  applyNodeOffsets,
  type CanvasCamera,
  clampScale,
  fitGraphToViewport,
  focusNodeInViewport,
  type NodeOffset,
  type NodeOffsetMap,
  zoomCameraAtPoint,
} from "../lib/memory-canvas-camera";
import type {
  MemoryGraphMode,
  MemoryGraphModel,
  MemoryGraphNode,
  MemoryGraphNodeId,
} from "../lib/memory-graph";

type DragSession =
  | {
      kind: "pan";
      pointerId: number;
      button: number;
      startX: number;
      startY: number;
      startCamX: number;
      startCamY: number;
      moved: boolean;
      captured: boolean;
    }
  | {
      kind: "node";
      pointerId: number;
      nodeId: MemoryGraphNodeId;
      startX: number;
      startY: number;
      origOffset: NodeOffset;
      moved: boolean;
      captured: boolean;
    };

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

export function useMemoryCanvasInteractions(options: {
  mode: () => MemoryGraphMode;
  model: () => MemoryGraphModel;
}) {
  let viewportRef: HTMLDivElement | undefined;
  let activeDrag: DragSession | null = null;
  let suppressNextClick = false;
  let suppressNextContextMenu = false;

  const [camera, setCamera] = createSignal<CanvasCamera>({ x: 0, y: 0, scale: 1 });
  const [viewportSize, setViewportSize] = createSignal({ width: 0, height: 0 });
  const [userMovedCamera, setUserMovedCamera] = createSignal(false);
  const [spacePressed, setSpacePressed] = createSignal(false);
  const [dragMode, setDragMode] = createSignal<"none" | "pan" | "node">("none");
  const [offsetsByMode, setOffsetsByMode] = createSignal<Record<MemoryGraphMode, NodeOffsetMap>>({
    flow: {},
    knowledge: {},
  });
  const [contextMenu, setContextMenu] = createSignal<{
    x: number;
    y: number;
    node: MemoryGraphNode | null;
  } | null>(null);

  const currentOffsets = createMemo(() => offsetsByMode()[options.mode()]);
  const hasCustomLayout = createMemo(() => Object.keys(currentOffsets()).length > 0);
  const positionedModel = createMemo(() => applyNodeOffsets(options.model(), currentOffsets()));

  const fitToView = () => {
    const size = viewportSize();
    if (size.width <= 0 || size.height <= 0) {
      return;
    }
    setUserMovedCamera(false);
    const current = positionedModel();
    setCamera(fitGraphToViewport(size.width, size.height, current.nodes, 28, current.groups));
  };

  const resetZoomTo100 = () => {
    const size = viewportSize();
    if (size.width <= 0 || size.height <= 0) {
      setCamera({ x: 0, y: 0, scale: 1 });
      return;
    }
    setUserMovedCamera(true);
    setCamera((prev) => zoomCameraAtPoint(prev, 1, size.width / 2, size.height / 2));
  };

  const zoomByFactor = (factor: number) => {
    const size = viewportSize();
    setUserMovedCamera(true);
    setCamera((prev) =>
      zoomCameraAtPoint(prev, clampScale(prev.scale * factor), size.width / 2, size.height / 2),
    );
  };

  const focusNode = (node: MemoryGraphNode) => {
    const size = viewportSize();
    setUserMovedCamera(true);
    setCamera(focusNodeInViewport(node, size.width, size.height, 1.05));
  };

  const resetLayout = () => {
    const mode = options.mode();
    setOffsetsByMode((prev) => ({ ...prev, [mode]: {} }));
    const size = viewportSize();
    if (size.width > 0 && size.height > 0) {
      setUserMovedCamera(false);
      const base = options.model();
      setCamera(fitGraphToViewport(size.width, size.height, base.nodes, 28, base.groups));
    }
  };

  let lastMode: MemoryGraphMode = options.mode();
  let lastViewportWidth = 0;
  let lastViewportHeight = 0;
  createEffect(() => {
    const mode = options.mode();
    const size = viewportSize();
    if (size.width <= 0 || size.height <= 0) {
      return;
    }
    const modeChanged = mode !== lastMode;
    const widthDelta = Math.abs(size.width - lastViewportWidth);
    const sizeChanged = size.width !== lastViewportWidth || size.height !== lastViewportHeight;
    const majorResize = lastViewportWidth > 0 && widthDelta >= 120;
    lastMode = mode;
    lastViewportWidth = size.width;
    lastViewportHeight = size.height;
    if (modeChanged || majorResize || (sizeChanged && !untrack(userMovedCamera))) {
      if (modeChanged || majorResize) {
        setUserMovedCamera(false);
      }
      const current = untrack(positionedModel);
      setCamera(fitGraphToViewport(size.width, size.height, current.nodes, 28, current.groups));
    }
  });

  const handleWheel = (event: WheelEvent) => {
    if (!viewportRef) {
      return;
    }
    event.preventDefault();
    setContextMenu(null);
    setUserMovedCamera(true);
    const horizontalSwipe = !event.ctrlKey && Math.abs(event.deltaX) > Math.abs(event.deltaY);
    if (horizontalSwipe || event.shiftKey) {
      setCamera((prev) => ({
        ...prev,
        x: Number((prev.x - event.deltaX).toFixed(2)),
        y: Number((prev.y - event.deltaY).toFixed(2)),
      }));
      return;
    }
    const rect = viewportRef.getBoundingClientRect();
    const pointerX = event.clientX - rect.left;
    const pointerY = event.clientY - rect.top;
    const clampedDeltaY = Math.max(-180, Math.min(180, event.deltaY));
    const factor = Math.exp(-clampedDeltaY * (event.ctrlKey ? 0.006 : 0.0018));
    setCamera((prev) => zoomCameraAtPoint(prev, prev.scale * factor, pointerX, pointerY));
  };

  onMount(() => {
    if (!viewportRef) {
      return;
    }
    const measure = () => {
      if (!viewportRef) return;
      const rect = viewportRef.getBoundingClientRect();
      setViewportSize({ width: Math.round(rect.width), height: Math.round(rect.height) });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewportRef);
    viewportRef.addEventListener("wheel", handleWheel, { passive: false });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code === "Space" && !isEditableTarget(event.target)) {
        setSpacePressed(true);
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === "Space") {
        setSpacePressed(false);
      }
    };
    const onWindowBlur = () => setSpacePressed(false);

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onWindowBlur);

    onCleanup(() => {
      observer.disconnect();
      viewportRef?.removeEventListener("wheel", handleWheel);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onWindowBlur);
    });
  });

  const handlePointerDown = (event: PointerEvent) => {
    if (!viewportRef) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('[data-canvas-hud="true"]') || target?.closest('[data-canvas-menu="true"]')) {
      return;
    }
    setContextMenu(null);

    if (event.button === 1 || (event.button === 0 && (spacePressed() || !target?.closest("[data-graph-node]")))) {
      if (event.button === 1) {
        event.preventDefault();
      }
      const cam = camera();
      activeDrag = {
        kind: "pan",
        pointerId: event.pointerId,
        button: event.button,
        startX: event.clientX,
        startY: event.clientY,
        startCamX: cam.x,
        startCamY: cam.y,
        moved: false,
        captured: true,
      };
      viewportRef.setPointerCapture(event.pointerId);
      setDragMode("pan");
      return;
    }

    if (event.button === 2) {
      const cam = camera();
      activeDrag = {
        kind: "pan",
        pointerId: event.pointerId,
        button: 2,
        startX: event.clientX,
        startY: event.clientY,
        startCamX: cam.x,
        startCamY: cam.y,
        moved: false,
        captured: false,
      };
      return;
    }

    if (event.button !== 0) return;

    const nodeEl = target?.closest("[data-graph-node]");
    const nodeId = nodeEl?.getAttribute("data-graph-node") as MemoryGraphNodeId | null;
    if (!nodeId) return;
    const existing = currentOffsets()[nodeId] ?? { dx: 0, dy: 0 };
    activeDrag = {
      kind: "node",
      pointerId: event.pointerId,
      nodeId,
      startX: event.clientX,
      startY: event.clientY,
      origOffset: { dx: existing.dx, dy: existing.dy },
      moved: false,
      captured: false,
    };
  };

  const handlePointerMove = (event: PointerEvent) => {
    const drag = activeDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;

    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    const distance = Math.hypot(dx, dy);

    if (drag.kind === "pan") {
      const threshold = drag.button === 2 ? 5 : 2;
      if (!drag.moved && distance <= threshold) return;
      if (!drag.moved) {
        drag.moved = true;
        if (!drag.captured && viewportRef) {
          viewportRef.setPointerCapture(event.pointerId);
          drag.captured = true;
        }
        setDragMode("pan");
      }
      if (drag.button === 2) {
        suppressNextContextMenu = true;
      }
      setUserMovedCamera(true);
      setCamera((prev) => ({
        ...prev,
        x: Number((drag.startCamX + dx).toFixed(2)),
        y: Number((drag.startCamY + dy).toFixed(2)),
      }));
      return;
    }

    if (!drag.moved && distance <= 4) return;
    if (!drag.moved) {
      drag.moved = true;
      if (!drag.captured && viewportRef) {
        viewportRef.setPointerCapture(event.pointerId);
        drag.captured = true;
      }
      setDragMode("node");
    }
    const scale = camera().scale || 1;
    const mode = options.mode();
    setOffsetsByMode((prev) => ({
      ...prev,
      [mode]: {
        ...prev[mode],
        [drag.nodeId]: {
          dx: Number((drag.origOffset.dx + dx / scale).toFixed(1)),
          dy: Number((drag.origOffset.dy + dy / scale).toFixed(1)),
        },
      },
    }));
  };

  const finishPointer = (event: PointerEvent) => {
    const drag = activeDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (drag.captured && viewportRef?.hasPointerCapture(event.pointerId)) {
      viewportRef.releasePointerCapture(event.pointerId);
    }
    if (drag.kind === "node" && drag.moved) {
      suppressNextClick = true;
      window.setTimeout(() => {
        suppressNextClick = false;
      }, 0);
    }
    activeDrag = null;
    setDragMode("none");
  };

  const handleContextMenu = (event: MouseEvent) => {
    if (!viewportRef) return;
    event.preventDefault();
    if (suppressNextContextMenu) {
      suppressNextContextMenu = false;
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('[data-canvas-hud="true"]')) return;
    const nodeEl = target?.closest("[data-graph-node]");
    const nodeId = nodeEl?.getAttribute("data-graph-node") as MemoryGraphNodeId | null;
    const node = nodeId
      ? (positionedModel().nodes.find((item) => item.id === nodeId) ?? null)
      : null;
    const rect = viewportRef.getBoundingClientRect();
    setContextMenu({
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
      node,
    });
  };

  const handleDoubleClick = (event: MouseEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    if (
      target?.closest("[data-graph-node]") ||
      target?.closest('[data-canvas-hud="true"]') ||
      target?.closest('[data-canvas-menu="true"]')
    ) {
      return;
    }
    fitToView();
  };

  const consumeSuppressedClick = () => {
    if (!suppressNextClick) {
      return false;
    }
    suppressNextClick = false;
    return true;
  };

  return {
    setViewportRef: (el: HTMLDivElement | undefined) => {
      viewportRef = el;
    },
    camera,
    viewportSize,
    dragMode,
    hasCustomLayout,
    positionedModel,
    contextMenu,
    setContextMenu,
    fitToView,
    resetZoomTo100,
    zoomByFactor,
    focusNode,
    resetLayout,
    handlePointerDown,
    handlePointerMove,
    finishPointer,
    handleContextMenu,
    handleDoubleClick,
    consumeSuppressedClick,
  };
}
