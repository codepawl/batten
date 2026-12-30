import type {
  ExtensionsResponse,
  LearningEntryItem,
  LearningLedgerItem,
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
  labelX: number;
  labelY: number;
}

export interface MemoryGraphColumnHeader {
  x: number;
  label: string;
}

export interface MemoryGraphModel {
  viewBoxWidth: number;
  viewBoxHeight: number;
  columns: MemoryGraphColumnHeader[];
  nodes: MemoryGraphNode[];
  edges: MemoryGraphEdge[];
}

export interface MemoryGraphInput {
  memoryState: MemoryStateResponse | null;
  entries: LearningEntryItem[];
  ledger: LearningLedgerItem[];
  skillLedger: SkillLedgerItem[];
  extensions: ExtensionsResponse | null;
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
  const dx = Math.max(36, Math.abs(endX - startX) * 0.45);
  const c1x = goingRight ? startX + dx : startX - dx;
  const c2x = goingRight ? endX - dx : endX + dx;
  return {
    path: `M ${startX} ${startY} C ${c1x} ${startY}, ${c2x} ${endY}, ${endX} ${endY}`,
    labelX: (startX + endX) / 2,
    labelY: (startY + endY) / 2,
  };
}

function connectNodes(
  nodeMap: Map<MemoryGraphNodeId, MemoryGraphNode>,
  id: string,
  from: MemoryGraphNodeId,
  to: MemoryGraphNodeId,
  tone: MemoryGraphNodeTone,
  options?: { label?: string; dashed?: boolean },
): MemoryGraphEdge | null {
  const fromNode = nodeMap.get(from);
  const toNode = nodeMap.get(to);
  if (!fromNode || !toNode) {
    return null;
  }
  const geom = computeCubicBezierPath(fromNode, toNode);
  return {
    id,
    from,
    to,
    tone,
    label: options?.label,
    dashed: options?.dashed,
    path: geom.path,
    labelX: geom.labelX,
    labelY: geom.labelY,
  };
}

function truncateLabel(text: string, maxLen: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxLen) {
    return trimmed;
  }
  return `${trimmed.slice(0, Math.max(1, maxLen - 3))}...`;
}

function projectBaseLabel(projectKey: string): string {
  if (!projectKey || projectKey === "global") {
    return "Global";
  }
  const normalized = projectKey.replaceAll("\\", "/").replace(/\/+$/, "");
  const parts = normalized.split("/").filter(Boolean);
  return parts.pop() ?? projectKey;
}

export function buildSystemFlowGraph(input: MemoryGraphInput): MemoryGraphModel {
  const memoryChars = input.memoryState?.memoryText.trim().length ?? 0;
  const memoryLimit = input.memoryState?.memoryCharLimit ?? 2200;
  const userChars = input.memoryState?.userText.trim().length ?? 0;
  const userLimit = input.memoryState?.userCharLimit ?? 1375;

  const activeCount = input.entries.filter((e) => e.status === "active").length;
  const candidateCount = input.entries.filter((e) => e.status === "candidate").length;
  const archivedCount = input.entries.filter((e) => e.status === "archived").length;
  const skillPatchCount = input.skillLedger.length;
  const extToolCount = input.extensions?.tools.length ?? 0;
  const extTrusted = Boolean(input.extensions?.projectTrusted);
  const cachedTokens = estimateCharsToTokens(memoryChars + userChars);

  const w = 176;
  const h = 74;
  const nodes: MemoryGraphNode[] = [
    {
      id: "frozen-memory",
      title: "MEMORY.md",
      subtitle: "Project rules and facts",
      metric: `${memoryChars} / ${memoryLimit} chars`,
      badge: "Cached",
      tone: "info",
      x: 18,
      y: 78,
      width: w,
      height: h,
      kind: "memory",
    },
    {
      id: "frozen-user",
      title: "USER.md",
      subtitle: "Preferences and style",
      metric: `${userChars} / ${userLimit} chars`,
      badge: "Cached",
      tone: "info",
      x: 18,
      y: 196,
      width: w,
      height: h,
      kind: "memory",
    },
    {
      id: "learning-candidates",
      title: "Pending",
      subtitle: "2 verified runs to promote",
      metric: `${candidateCount} waiting`,
      badge: candidateCount > 0 ? "Queue" : "Idle",
      tone: candidateCount > 0 ? "warn" : "neutral",
      x: 242,
      y: 44,
      width: w,
      height: h,
      kind: "learning",
    },
    {
      id: "learning-active",
      title: "Active Lessons",
      subtitle: "Recalled in turn reminder",
      metric: `${activeCount} active`,
      badge: "Injected",
      tone: activeCount > 0 ? "ok" : "neutral",
      x: 242,
      y: 142,
      width: w,
      height: h,
      kind: "learning",
    },
    {
      id: "autodream",
      title: "AutoDream",
      subtitle: "Every 10 turns or manual",
      metric: `${archivedCount} archived, ${input.ledger.length} ${input.ledger.length === 1 ? "event" : "events"}`,
      badge: "Auto",
      tone: "neutral",
      x: 242,
      y: 240,
      width: w,
      height: h,
      kind: "automation",
    },
    {
      id: "skills",
      title: "Skills",
      subtitle: "On-demand SKILL.md",
      metric: `${skillPatchCount} patch ${skillPatchCount === 1 ? "log" : "logs"}`,
      badge: "Ledger",
      tone: skillPatchCount > 0 ? "ok" : "neutral",
      x: 466,
      y: 78,
      width: w,
      height: h,
      kind: "skill",
    },
    {
      id: "extensions",
      title: "Extensions",
      subtitle: extTrusted ? "Trusted .ts tools" : "Global .ts tools only",
      metric: `${extToolCount} ${extToolCount === 1 ? "tool" : "tools"}`,
      badge: extTrusted ? "Trusted" : "Untrusted",
      tone: extTrusted ? "ok" : "neutral",
      x: 466,
      y: 196,
      width: w,
      height: h,
      kind: "extension",
    },
    {
      id: "prompt-assembly",
      title: "Next Turn",
      subtitle: "Live context X-Ray",
      metric: `~${cachedTokens} tok cached`,
      badge: `${activeCount} ${activeCount === 1 ? "rule" : "rules"}`,
      tone: "ok",
      x: 686,
      y: 132,
      width: 176,
      height: 92,
      kind: "output",
    },
  ];

  const nodeMap = new Map(nodes.map((node) => [node.id, node]));
  const rawEdges = [
    connectNodes(nodeMap, "mem-to-prompt", "frozen-memory", "prompt-assembly", "info"),
    connectNodes(nodeMap, "user-to-prompt", "frozen-user", "prompt-assembly", "info"),
    connectNodes(nodeMap, "cand-to-active", "learning-candidates", "learning-active", "warn", {
      dashed: true,
    }),
    connectNodes(nodeMap, "dream-to-active", "autodream", "learning-active", "neutral", {
      dashed: true,
    }),
    connectNodes(nodeMap, "active-to-prompt", "learning-active", "prompt-assembly", "ok"),
    connectNodes(nodeMap, "skills-to-prompt", "skills", "prompt-assembly", "ok", {
      dashed: true,
    }),
    connectNodes(nodeMap, "ext-to-prompt", "extensions", "prompt-assembly", "neutral", {
      dashed: true,
    }),
  ];

  return {
    viewBoxWidth: 880,
    viewBoxHeight: 344,
    columns: [
      { x: 106, label: "Session Start" },
      { x: 330, label: "Per-Turn Learning" },
      { x: 554, label: "On-Demand" },
      { x: 774, label: "Turn Output" },
    ],
    nodes,
    edges: rawEdges.filter((edge): edge is MemoryGraphEdge => edge !== null),
  };
}

export function buildKnowledgeMapGraph(input: MemoryGraphInput): MemoryGraphModel {
  const visibleEntries = input.entries.slice(0, 12);
  const projectKeys = Array.from(
    new Set(visibleEntries.map((entry) => entry.projectKey || "global")),
  ).slice(0, 4);
  const uniqueSkillSlugs = Array.from(
    new Set(input.skillLedger.map((item) => item.slug)),
  ).slice(0, 5);

  const memoryChars = input.memoryState?.memoryText.trim().length ?? 0;
  const userChars = input.memoryState?.userText.trim().length ?? 0;

  const nodes: MemoryGraphNode[] = [
    {
      id: "frozen-memory",
      title: "MEMORY.md",
      subtitle: "Global frozen notes",
      metric: `${memoryChars} chars`,
      badge: "Frozen",
      tone: "info",
      x: 18,
      y: 78,
      width: 176,
      height: 68,
      kind: "memory",
    },
    {
      id: "frozen-user",
      title: "USER.md",
      subtitle: "User preferences",
      metric: `${userChars} chars`,
      badge: "Frozen",
      tone: "info",
      x: 18,
      y: 174,
      width: 176,
      height: 68,
      kind: "memory",
    },
  ];

  const rowHeight = 64;
  const projectGap = 14;
  const projectStartY = 64;
  projectKeys.forEach((key, index) => {
    const count = visibleEntries.filter((e) => (e.projectKey || "global") === key).length;
    nodes.push({
      id: `project:${key}`,
      title: truncateLabel(projectBaseLabel(key), 20),
      subtitle: key === "global" ? "All workspaces" : "Workspace scope",
      metric: `${count} ${count === 1 ? "lesson" : "lessons"}`,
      tone: "neutral",
      x: 224,
      y: projectStartY + index * (rowHeight + projectGap),
      width: 152,
      height: 60,
      kind: "project",
    });
  });

  const entryRowH = 56;
  const entryGap = 12;
  const maxEntriesCol = Math.max(1, visibleEntries.length);
  const entriesTotalH = maxEntriesCol * entryRowH + (maxEntriesCol - 1) * entryGap;
  const viewBoxHeight = Math.max(364, entriesTotalH + 120);
  const entriesStartY = 62;
  visibleEntries.forEach((entry, index) => {
    const tone: MemoryGraphNodeTone =
      entry.status === "active"
        ? "ok"
        : entry.status === "candidate"
          ? "warn"
          : "neutral";
    nodes.push({
      id: `entry:${entry.id}`,
      title: truncateLabel(entry.title, 34),
      subtitle: entry.kind,
      metric: `+${entry.helpfulCount} -${entry.harmfulCount}`,
      badge: entry.status,
      tone,
      x: 412,
      y: entriesStartY + index * (entryRowH + entryGap),
      width: 280,
      height: entryRowH,
      kind: "entry",
    });
  });

  const rightStartY = 64;
  nodes.push({
    id: "prompt-assembly",
    title: "Next Turn",
    subtitle: "Context X-Ray",
    metric: `${input.entries.filter((e) => e.status === "active").length} active`,
    badge: "Output",
    tone: "ok",
    x: 734,
    y: rightStartY,
    width: 168,
    height: 70,
    kind: "output",
  });

  uniqueSkillSlugs.forEach((slug, index) => {
    const latest = input.skillLedger.find((item) => item.slug === slug);
    nodes.push({
      id: `skill:${slug}`,
      title: truncateLabel(slug, 20),
      subtitle: "SKILL.md",
      metric: latest?.action ?? "tracked",
      tone: "info",
      x: 734,
      y: rightStartY + 96 + index * 66,
      width: 168,
      height: 54,
      kind: "skill",
    });
  });

  const nodeMap = new Map(nodes.map((node) => [node.id, node]));
  const edges: MemoryGraphEdge[] = [];
  const pushEdge = (edge: MemoryGraphEdge | null) => {
    if (edge) {
      edges.push(edge);
    }
  };

  // Route long frozen -> Next Turn bypass links along a clean top/bottom rail so they never cross middle cards.
  const memNode = nodeMap.get("frozen-memory");
  const userNode = nodeMap.get("frozen-user");
  const outNode = nodeMap.get("prompt-assembly");
  if (memNode && outNode) {
    const sx = memNode.x + memNode.width / 2;
    const sy = memNode.y;
    const ex = outNode.x + outNode.width / 2;
    const ey = outNode.y;
    const railY = 34;
    pushEdge({
      id: "km-mem-out",
      from: "frozen-memory",
      to: "prompt-assembly",
      tone: "info",
      path: `M ${sx} ${sy} C ${sx} ${railY}, ${ex} ${railY}, ${ex} ${ey}`,
      labelX: (sx + ex) / 2,
      labelY: railY,
    });
  }
  if (userNode && outNode) {
    const sx = userNode.x + userNode.width / 2;
    const sy = userNode.y + userNode.height;
    const ex = outNode.x + outNode.width / 2;
    const ey = outNode.y + outNode.height;
    const bottomRailY = viewBoxHeight - 18;
    pushEdge({
      id: "km-user-out",
      from: "frozen-user",
      to: "prompt-assembly",
      tone: "info",
      path: `M ${sx} ${sy} C ${sx} ${bottomRailY}, ${ex + 18} ${bottomRailY}, ${outNode.x + outNode.width - 18} ${ey}`,
      labelX: (sx + ex) / 2,
      labelY: bottomRailY,
    });
  }

  for (const entry of visibleEntries) {
    const projId: MemoryGraphNodeId = `project:${entry.projectKey || "global"}`;
    const entryId: MemoryGraphNodeId = `entry:${entry.id}`;
    const tone: MemoryGraphNodeTone =
      entry.status === "active" ? "ok" : entry.status === "candidate" ? "warn" : "neutral";
    pushEdge(connectNodes(nodeMap, `km-proj-${entry.id}`, projId, entryId, tone));
    if (entry.status === "active") {
      pushEdge(connectNodes(nodeMap, `km-out-${entry.id}`, entryId, "prompt-assembly", "ok"));
    }
  }

  for (const slug of uniqueSkillSlugs) {
    pushEdge(
      connectNodes(nodeMap, `km-skill-${slug}`, `skill:${slug}`, "prompt-assembly", "info", {
        dashed: true,
      }),
    );
  }

  return {
    viewBoxWidth: 920,
    viewBoxHeight,
    columns: [
      { x: 106, label: "Frozen" },
      { x: 300, label: "Workspaces" },
      { x: 552, label: "Lessons" },
      { x: 818, label: "Output & Skills" },
    ],
    nodes,
    edges,
  };
}

export function buildPromptXRay(input: MemoryGraphInput): PromptXRaySection[] {
  const memoryText = input.memoryState?.memoryText.trim() ?? "";
  const userText = input.memoryState?.userText.trim() ?? "";
  const activeEntries = input.entries.filter((entry) => entry.status === "active");
  const reminderLines = activeEntries
    .slice(0, 3)
    .map((entry) => `- ${entry.title}: ${entry.content}`)
    .join("\n");
  const skillCount = new Set(input.skillLedger.map((item) => item.slug)).size;
  const extCount = input.extensions?.tools.length ?? 0;

  return [
    {
      id: "layer-frozen",
      label: "MEMORY.md + USER.md",
      layer: "Layer 1: Static Cached Prefix",
      tokens: estimateCharsToTokens(memoryText.length + userText.length),
      summary: "Loaded once when a session starts so KV prompt caching never invalidates mid-turn.",
      preview:
        memoryText || userText
          ? [memoryText ? `MEMORY.md: ${truncateLabel(memoryText, 120)}` : "", userText ? `USER.md: ${truncateLabel(userText, 120)}` : ""]
              .filter(Boolean)
              .join("\n")
          : "Empty. Click MEMORY.md or USER.md in the graph to add persistent rules.",
      targetNodeId: "frozen-memory",
      tone: "info",
    },
    {
      id: "layer-learning",
      label: "Verified Lessons",
      layer: "Layer 2: Per-Turn Reminder",
      tokens: estimateCharsToTokens(reminderLines.length),
      summary:
        activeEntries.length > 0
          ? `${activeEntries.length} active lesson(s). Up to 3 top matches inject into <batten-reminder>.`
          : "No active lessons yet. Verified fixes promote automatically after 2 distinct sessions.",
      preview: reminderLines || "No active lessons recalled yet.",
      targetNodeId: "learning-active",
      tone: activeEntries.length > 0 ? "ok" : "neutral",
    },
    {
      id: "layer-ondemand",
      label: "Skills & Extensions",
      layer: "Layer 3: On-Demand Tools",
      tokens: (skillCount + extCount) * 24,
      summary: `${skillCount} tracked skill(s) and ${extCount} extension tool(s) load only when matched or called.`,
      preview:
        skillCount > 0 || extCount > 0
          ? `Skills: ${skillCount} tracked, Extensions: ${extCount} loaded (${input.extensions?.projectTrusted ? "trusted" : "untrusted"})`
          : "Zero extra prefix bloat until you add a skill or extension.",
      targetNodeId: skillCount > 0 ? "skills" : "extensions",
      tone: extCount > 0 || skillCount > 0 ? "ok" : "neutral",
    },
  ];
}
