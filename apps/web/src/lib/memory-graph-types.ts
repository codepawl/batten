import type {
  ExtensionsResponse,
  LearningEntryItem,
  LearningLedgerItem,
  MemoryHealthReport,
  MemoryStateResponse,
  SkillLedgerItem,
} from "./types";

export type MemoryGraphMode = "flow" | "knowledge";

export type MemoryGraphNodeTone = "neutral" | "ok" | "info" | "warn" | "bad";

export type MemoryGraphNodeId =
  | "frozen-memory"
  | "frozen-user"
  | "learning-candidates"
  | "learning-active"
  | "autodream"
  | "skills"
  | "extensions"
  | "prompt-assembly"
  | `entry:${string}`
  | `skill:${string}`
  | `project:${string}`;

export interface MemoryGraphNode {
  id: MemoryGraphNodeId;
  columnLabel?: string;
  title: string;
  subtitle: string;
  metric: string;
  badge?: string;
  tone: MemoryGraphNodeTone;
  x: number;
  y: number;
  width: number;
  height: number;
  kind: "memory" | "learning" | "automation" | "skill" | "extension" | "output" | "entry" | "project";
}

export interface MemoryGraphEdge {
  id: string;
  from: MemoryGraphNodeId;
  to: MemoryGraphNodeId;
  label?: string;
  dashed?: boolean;
  tone: MemoryGraphNodeTone;
  path: string;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  labelX: number;
  labelY: number;
}

export interface MemoryGraphColumnHeader {
  x: number;
  label: string;
}

export interface MemoryGraphGroup {
  id: string;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MemoryGraphModel {
  viewBoxWidth: number;
  viewBoxHeight: number;
  columns: MemoryGraphColumnHeader[];
  groups: MemoryGraphGroup[];
  nodes: MemoryGraphNode[];
  edges: MemoryGraphEdge[];
}

export function buildGroupFrame(
  id: string,
  label: string,
  nodes: readonly MemoryGraphNode[],
  padX = 12,
  padTop = 30,
  padBottom = 12,
): MemoryGraphGroup | null {
  if (nodes.length === 0) {
    return null;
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
  return {
    id,
    label,
    x: Number((minX - padX).toFixed(1)),
    y: Number((minY - padTop).toFixed(1)),
    width: Number((maxX - minX + padX * 2).toFixed(1)),
    height: Number((maxY - minY + padTop + padBottom).toFixed(1)),
  };
}

export interface MemoryGraphInput {
  memoryState: MemoryStateResponse | null;
  entries: LearningEntryItem[];
  ledger: LearningLedgerItem[];
  skillLedger: SkillLedgerItem[];
  extensions: ExtensionsResponse | null;
  healthReport?: MemoryHealthReport | null;
}

export interface PromptXRaySection {
  id: string;
  label: string;
  layer: string;
  tokens: number;
  summary: string;
  preview: string;
  targetNodeId: MemoryGraphNodeId;
  tone: MemoryGraphNodeTone;
}

export function estimateCharsToTokens(chars: number): number {
  if (chars <= 0) {
    return 0;
  }
  return Math.max(1, Math.ceil(chars / 4));
}

export function distributePortYs(
  nodeY: number,
  nodeHeight: number,
  count: number,
  inset = 18,
): number[] {
  if (count <= 0) {
    return [];
  }
  if (count === 1) {
    return [Math.round(nodeY + nodeHeight / 2)];
  }
  const safeInset = Math.min(inset, Math.floor(nodeHeight / 3));
  const minY = nodeY + safeInset;
  const maxY = nodeY + nodeHeight - safeInset;
  const step = (maxY - minY) / (count - 1);
  return Array.from({ length: count }, (_, idx) => Number((minY + idx * step).toFixed(1)));
}

export function computePortBezierPath(
  startX: number,
  startY: number,
  endX: number,
  endY: number,
): { path: string; labelX: number; labelY: number } {
  const dx = Math.max(36, Math.abs(endX - startX) * 0.46);
  const c1x = Number((startX + dx).toFixed(1));
  const c2x = Number((endX - dx).toFixed(1));
  return {
    path: `M ${startX} ${startY} C ${c1x} ${startY}, ${c2x} ${endY}, ${endX} ${endY}`,
    labelX: (startX + endX) / 2,
    labelY: (startY + endY) / 2,
  };
}

export function computeCubicBezierPath(
  from: Pick<MemoryGraphNode, "x" | "y" | "width" | "height">,
  to: Pick<MemoryGraphNode, "x" | "y" | "width" | "height">,
): { path: string; labelX: number; labelY: number } {
  const sameColumn = Math.abs(from.x - to.x) < 10;
  if (sameColumn) {
    const startX = from.x + from.width / 2;
    const endX = to.x + to.width / 2;
    const goingDown = to.y >= from.y;
    const startY = goingDown ? from.y + from.height : from.y;
    const endY = goingDown ? to.y : to.y + to.height;
    const midY = (startY + endY) / 2;
    return {
      path: `M ${startX} ${startY} C ${startX} ${midY}, ${endX} ${midY}, ${endX} ${endY}`,
      labelX: startX,
      labelY: midY,
    };
  }
  const goingRight = to.x >= from.x;
  const startX = goingRight ? from.x + from.width : from.x;
  const startY = from.y + from.height / 2;
  const endX = goingRight ? to.x : to.x + to.width;
  const endY = to.y + to.height / 2;
  return computePortBezierPath(startX, startY, endX, endY);
}

export function connectPorts(
  nodeMap: Map<MemoryGraphNodeId, MemoryGraphNode>,
  id: string,
  from: MemoryGraphNodeId,
  to: MemoryGraphNodeId,
  tone: MemoryGraphNodeTone,
  options?: {
    startY?: number;
    endY?: number;
    label?: string;
    dashed?: boolean;
  },
): MemoryGraphEdge | null {
  const fromNode = nodeMap.get(from);
  const toNode = nodeMap.get(to);
  if (!fromNode || !toNode) {
    return null;
  }
  const startX = fromNode.x + fromNode.width;
  const startY = options?.startY ?? Number((fromNode.y + fromNode.height / 2).toFixed(1));
  const endX = toNode.x;
  const endY = options?.endY ?? Number((toNode.y + toNode.height / 2).toFixed(1));
  const geom = computePortBezierPath(startX, startY, endX, endY);
  return {
    id,
    from,
    to,
    tone,
    label: options?.label,
    dashed: options?.dashed,
    path: geom.path,
    startX,
    startY,
    endX,
    endY,
    labelX: geom.labelX,
    labelY: geom.labelY,
  };
}

export function truncateLabel(text: string, maxLen: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxLen) {
    return trimmed;
  }
  return `${trimmed.slice(0, Math.max(1, maxLen - 3))}...`;
}

export function projectBaseLabel(projectKey: string): string {
  if (!projectKey || projectKey === "global") {
    return "Global";
  }
  const normalized = projectKey.replaceAll("\\", "/").replace(/\/+$/, "");
  const parts = normalized.split("/").filter(Boolean);
  return parts.pop() ?? projectKey;
}
