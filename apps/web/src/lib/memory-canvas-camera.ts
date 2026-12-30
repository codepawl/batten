import {
  computePortBezierPath,
  type MemoryGraphEdge,
  type MemoryGraphGroup,
  type MemoryGraphModel,
  type MemoryGraphNode,
} from "./memory-graph-types";

export interface CanvasCamera {
  x: number;
  y: number;
  scale: number;
}

export interface NodeOffset {
  dx: number;
  dy: number;
}

export type NodeOffsetMap = Record<string, NodeOffset>;

export interface ContentBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

export const MIN_CANVAS_SCALE = 0.45;
export const MAX_CANVAS_SCALE = 2.2;
export const FIT_MAX_SCALE = 1.1;

export function clampScale(scale: number): number {
  if (!Number.isFinite(scale)) {
    return 1;
  }
  return Math.min(MAX_CANVAS_SCALE, Math.max(MIN_CANVAS_SCALE, scale));
}

export function computeContentBounds(
  nodes: readonly MemoryGraphNode[],
  includeColumnHeaderRoomOrGroups: boolean | readonly MemoryGraphGroup[] = true,
): ContentBounds {
  if (nodes.length === 0) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const node of nodes) {
    if (node.x < minX) minX = node.x;
    if (node.y < minY) minY = node.y;
    if (node.x + node.width > maxX) maxX = node.x + node.width;
    if (node.y + node.height > maxY) maxY = node.y + node.height;
  }
  if (Array.isArray(includeColumnHeaderRoomOrGroups)) {
    for (const group of includeColumnHeaderRoomOrGroups) {
      if (group.x < minX) minX = group.x;
      if (group.y < minY) minY = group.y;
      if (group.x + group.width > maxX) maxX = group.x + group.width;
      if (group.y + group.height > maxY) maxY = group.y + group.height;
    }
  } else if (includeColumnHeaderRoomOrGroups) {
    minY = Math.min(8, minY);
  }
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  };
}

export function fitGraphToViewport(
  viewportWidth: number,
  viewportHeight: number,
  nodes: readonly MemoryGraphNode[],
  padding = 28,
  includeColumnHeaderRoomOrGroups: boolean | readonly MemoryGraphGroup[] = true,
): CanvasCamera {
  const bounds = computeContentBounds(nodes, includeColumnHeaderRoomOrGroups);
  if (
    viewportWidth <= 0 ||
    viewportHeight <= 0 ||
    bounds.width <= 0 ||
    bounds.height <= 0
  ) {
    return { x: 0, y: 0, scale: 1 };
  }
  const availableW = Math.max(1, viewportWidth - padding * 2);
  const availableH = Math.max(1, viewportHeight - padding * 2);
  const rawScale = Math.min(availableW / bounds.width, availableH / bounds.height);
  let scale = Math.min(FIT_MAX_SCALE, Math.max(MIN_CANVAS_SCALE, rawScale));
  if (Math.abs(scale - 1) <= 0.04 && availableW >= bounds.width && availableH >= bounds.height) {
    scale = 1;
  }
  const scaledW = bounds.width * scale;
  const scaledH = bounds.height * scale;
  const x = (viewportWidth - scaledW) / 2 - bounds.minX * scale;
  const y = (viewportHeight - scaledH) / 2 - bounds.minY * scale;
  return {
    x: Math.round(x),
    y: Math.round(y),
    scale: Number(scale.toFixed(4)),
  };
}

export function zoomCameraAtPoint(
  camera: CanvasCamera,
  nextScale: number,
  pointerX: number,
  pointerY: number,
): CanvasCamera {
  const scale = clampScale(nextScale);
  const worldX = (pointerX - camera.x) / camera.scale;
  const worldY = (pointerY - camera.y) / camera.scale;
  return {
    x: Number((pointerX - worldX * scale).toFixed(2)),
    y: Number((pointerY - worldY * scale).toFixed(2)),
    scale: Number(scale.toFixed(4)),
  };
}

export function focusNodeInViewport(
  node: Pick<MemoryGraphNode, "x" | "y" | "width" | "height">,
  viewportWidth: number,
  viewportHeight: number,
  targetScale = 1.05,
): CanvasCamera {
  const scale = clampScale(targetScale);
  const centerX = node.x + node.width / 2;
  const centerY = node.y + node.height / 2;
  return {
    x: Number((viewportWidth / 2 - centerX * scale).toFixed(2)),
    y: Number((viewportHeight / 2 - centerY * scale).toFixed(2)),
    scale: Number(scale.toFixed(4)),
  };
}

function rerouteMovedEdge(
  edge: MemoryGraphEdge,
  origFrom: MemoryGraphNode,
  origTo: MemoryGraphNode,
  from: MemoryGraphNode,
  to: MemoryGraphNode,
): MemoryGraphEdge {
  const fromCenterX = from.x + from.width / 2;
  const toCenterX = to.x + to.width / 2;
  const horizontalOverlap =
    Math.min(from.x + from.width, to.x + to.width) - Math.max(from.x, to.x);
  const useVertical = horizontalOverlap > Math.min(from.width, to.width) * 0.45;

  if (useVertical) {
    const goingDown = to.y >= from.y;
    const startX = Number((from.x + from.width / 2).toFixed(1));
    const endX = Number((to.x + to.width / 2).toFixed(1));
    const startY = Number((goingDown ? from.y + from.height : from.y).toFixed(1));
    const endY = Number((goingDown ? to.y : to.y + to.height).toFixed(1));
    const dy = Math.max(28, Math.abs(endY - startY) * 0.46);
    const c1y = Number((goingDown ? startY + dy : startY - dy).toFixed(1));
    const c2y = Number((goingDown ? endY - dy : endY + dy).toFixed(1));
    return {
      ...edge,
      startX,
      startY,
      endX,
      endY,
      path: `M ${startX} ${startY} C ${startX} ${c1y}, ${endX} ${c2y}, ${endX} ${endY}`,
      labelX: (startX + endX) / 2,
      labelY: (startY + endY) / 2,
    };
  }

  const fromPortRatio = (edge.startY - origFrom.y) / Math.max(1, origFrom.height);
  const toPortRatio = (edge.endY - origTo.y) / Math.max(1, origTo.height);
  const goingRight = toCenterX >= fromCenterX;
  const startX = Number((goingRight ? from.x + from.width : from.x).toFixed(1));
  const endX = Number((goingRight ? to.x : to.x + to.width).toFixed(1));
  const startY = Number((from.y + fromPortRatio * from.height).toFixed(1));
  const endY = Number((to.y + toPortRatio * to.height).toFixed(1));
  const geom = computePortBezierPath(startX, startY, endX, endY);
  return {
    ...edge,
    startX,
    startY,
    endX,
    endY,
    path: geom.path,
    labelX: geom.labelX,
    labelY: geom.labelY,
  };
}

export function applyNodeOffsets(
  model: MemoryGraphModel,
  offsets: NodeOffsetMap,
): MemoryGraphModel {
  const offsetKeys = Object.keys(offsets);
  if (offsetKeys.length === 0) {
    return model;
  }

  const origNodeMap = new Map<string, MemoryGraphNode>();
  const movedNodeMap = new Map<string, MemoryGraphNode>();
  const nodes: MemoryGraphNode[] = [];

  for (const node of model.nodes) {
    origNodeMap.set(node.id, node);
    const offset = offsets[node.id];
    const hasOffset = Boolean(offset && (offset.dx !== 0 || offset.dy !== 0));
    const shifted = hasOffset
      ? {
          ...node,
          x: Number((node.x + offset!.dx).toFixed(1)),
          y: Number((node.y + offset!.dy).toFixed(1)),
        }
      : node;
    movedNodeMap.set(node.id, shifted);
    nodes.push(shifted);
  }

  const edges = model.edges.map((edge) => {
    const fromOffset = offsets[edge.from];
    const toOffset = offsets[edge.to];
    const moved =
      (fromOffset && (fromOffset.dx !== 0 || fromOffset.dy !== 0)) ||
      (toOffset && (toOffset.dx !== 0 || toOffset.dy !== 0));
    if (!moved) {
      return edge;
    }
    const origFrom = origNodeMap.get(edge.from);
    const origTo = origNodeMap.get(edge.to);
    const from = movedNodeMap.get(edge.from);
    const to = movedNodeMap.get(edge.to);
    if (!origFrom || !origTo || !from || !to) {
      return edge;
    }
    return rerouteMovedEdge(edge, origFrom, origTo, from, to);
  });

  return {
    ...model,
    nodes,
    edges,
  };
}

export function computeDotGridStyle(camera: CanvasCamera): Record<string, string> {
  const spacing = Math.max(8, 18 * camera.scale);
  return {
    "background-image":
      "radial-gradient(color-mix(in srgb, var(--line) 55%, transparent) 1px, transparent 1px)",
    "background-size": `${spacing.toFixed(2)}px ${spacing.toFixed(2)}px`,
    "background-position": `${camera.x.toFixed(1)}px ${camera.y.toFixed(1)}px`,
  };
}
