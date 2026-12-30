import type { LearningEntryItem } from "./types";
import {
  buildGroupFrame,
  computeCubicBezierPath,
  computePortBezierPath,
  connectPorts,
  distributePortYs,
  estimateCharsToTokens,
  projectBaseLabel,
  truncateLabel,
  type MemoryGraphEdge,
  type MemoryGraphGroup,
  type MemoryGraphInput,
  type MemoryGraphModel,
  type MemoryGraphNode,
  type MemoryGraphNodeId,
  type MemoryGraphNodeTone,
  type PromptXRaySection,
} from "./memory-graph-types";

export {
  buildGroupFrame,
  computeCubicBezierPath,
  computePortBezierPath,
  distributePortYs,
  estimateCharsToTokens,
  type MemoryGraphColumnHeader,
  type MemoryGraphEdge,
  type MemoryGraphGroup,
  type MemoryGraphInput,
  type MemoryGraphMode,
  type MemoryGraphModel,
  type MemoryGraphNode,
  type MemoryGraphNodeId,
  type MemoryGraphNodeTone,
  type PromptXRaySection,
} from "./memory-graph-types";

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
  const healthCounts = input.healthReport?.countsByKind;
  const activeWarnCount = healthCounts
    ? healthCounts.conflict + healthCounts.stale_reference + healthCounts.stale_age
    : 0;
  const totalHealthIssues = input.healthReport?.issueCount ?? 0;

  const nodes: MemoryGraphNode[] = [
    {
      id: "learning-candidates",
      title: "Pending",
      subtitle: "2 verified runs to promote",
      metric: `${candidateCount} waiting`,
      badge: candidateCount > 0 ? "Queue" : "Idle",
      tone: candidateCount > 0 ? "warn" : "neutral",
      x: 18,
      y: 130,
      width: 186,
      height: 68,
      kind: "learning",
    },
    {
      id: "autodream",
      title: "AutoDream",
      subtitle: "Every 10 turns or manual",
      metric:
        totalHealthIssues > 0
          ? `${archivedCount} archived, ${totalHealthIssues} issues`
          : `${archivedCount} archived, ${input.ledger.length} ${input.ledger.length === 1 ? "event" : "events"}`,
      badge: "Auto",
      tone: totalHealthIssues > 0 ? "warn" : "neutral",
      x: 18,
      y: 218,
      width: 186,
      height: 68,
      kind: "automation",
    },
    {
      id: "frozen-memory",
      title: "MEMORY.md",
      subtitle: "Project rules and facts",
      metric: `${memoryChars} / ${memoryLimit} chars`,
      badge: "Cached",
      tone: "info",
      x: 296,
      y: 46,
      width: 232,
      height: 58,
      kind: "memory",
    },
    {
      id: "frozen-user",
      title: "USER.md",
      subtitle: "Preferences and style",
      metric: `${userChars} / ${userLimit} chars`,
      badge: "Cached",
      tone: "info",
      x: 296,
      y: 116,
      width: 232,
      height: 58,
      kind: "memory",
    },
    {
      id: "learning-active",
      title: "Active Lessons",
      subtitle: "Recalled in turn reminder",
      metric: activeWarnCount > 0 ? `${activeCount} active, ${activeWarnCount} warn` : `${activeCount} active`,
      badge: activeWarnCount > 0 ? `${activeWarnCount} warn` : "Injected",
      tone: activeWarnCount > 0 ? "warn" : activeCount > 0 ? "ok" : "neutral",
      x: 296,
      y: 186,
      width: 232,
      height: 58,
      kind: "learning",
    },
    {
      id: "skills",
      title: "Skills",
      subtitle: "On-demand SKILL.md",
      metric: `${skillPatchCount} patch ${skillPatchCount === 1 ? "log" : "logs"}`,
      badge: "Ledger",
      tone: skillPatchCount > 0 ? "ok" : "neutral",
      x: 296,
      y: 256,
      width: 232,
      height: 58,
      kind: "skill",
    },
    {
      id: "extensions",
      title: "Extensions",
      subtitle: extTrusted ? "Trusted .ts tools" : "Global .ts tools only",
      metric: `${extToolCount} ${extToolCount === 1 ? "tool" : "tools"}`,
      badge: extTrusted ? "Trusted" : "Untrusted",
      tone: extTrusted ? "ok" : "neutral",
      x: 296,
      y: 326,
      width: 232,
      height: 58,
      kind: "extension",
    },
    {
      id: "prompt-assembly",
      title: "Next Turn",
      subtitle: "Live context X-Ray",
      metric: `~${cachedTokens} tok cached`,
      badge: `${activeCount} ${activeCount === 1 ? "rule" : "rules"}`,
      tone: "ok",
      x: 642,
      y: 124,
      width: 220,
      height: 182,
      kind: "output",
    },
  ];

  const nodeMap = new Map(nodes.map((node) => [node.id, node]));
  const activeNode = nodeMap.get("learning-active")!;
  const activeInPorts = distributePortYs(activeNode.y, activeNode.height, 2, 16);
  const promptNode = nodeMap.get("prompt-assembly")!;
  const promptInPorts = distributePortYs(promptNode.y, promptNode.height, 5, 22);

  const rawEdges = [
    connectPorts(nodeMap, "cand-to-active", "learning-candidates", "learning-active", "warn", {
      endY: activeInPorts[0],
      dashed: true,
    }),
    connectPorts(nodeMap, "dream-to-active", "autodream", "learning-active", "neutral", {
      endY: activeInPorts[1],
      dashed: true,
    }),
    connectPorts(nodeMap, "mem-to-prompt", "frozen-memory", "prompt-assembly", "info", {
      endY: promptInPorts[0],
    }),
    connectPorts(nodeMap, "user-to-prompt", "frozen-user", "prompt-assembly", "info", {
      endY: promptInPorts[1],
    }),
    connectPorts(nodeMap, "active-to-prompt", "learning-active", "prompt-assembly", "ok", {
      endY: promptInPorts[2],
    }),
    connectPorts(nodeMap, "skills-to-prompt", "skills", "prompt-assembly", "ok", {
      endY: promptInPorts[3],
      dashed: true,
    }),
    connectPorts(nodeMap, "ext-to-prompt", "extensions", "prompt-assembly", "neutral", {
      endY: promptInPorts[4],
      dashed: true,
    }),
  ];

  const groups = [
    buildGroupFrame(
      "curation",
      "Curation",
      nodes.filter((n) => n.id === "learning-candidates" || n.id === "autodream"),
    ),
    buildGroupFrame(
      "layers",
      "Context Layers",
      nodes.filter((n) =>
        n.id === "frozen-memory" ||
        n.id === "frozen-user" ||
        n.id === "learning-active" ||
        n.id === "skills" ||
        n.id === "extensions",
      ),
    ),
    buildGroupFrame(
      "output",
      "Turn Output",
      nodes.filter((n) => n.id === "prompt-assembly"),
    ),
  ].filter((group): group is MemoryGraphGroup => group !== null);

  return {
    viewBoxWidth: 888,
    viewBoxHeight: 410,
    columns: [
      { x: 111, label: "Curation" },
      { x: 412, label: "Context Layers" },
      { x: 752, label: "Turn Output" },
    ],
    groups,
    nodes,
    edges: rawEdges.filter((edge): edge is MemoryGraphEdge => edge !== null),
  };
}

export function buildKnowledgeMapGraph(input: MemoryGraphInput): MemoryGraphModel {
  const projectOrder: string[] = [];
  const entriesByProject = new Map<string, LearningEntryItem[]>();
  for (const entry of input.entries.slice(0, 10)) {
    const key = entry.projectKey || "global";
    const list = entriesByProject.get(key) ?? [];
    if (list.length === 0) {
      projectOrder.push(key);
    }
    list.push(entry);
    entriesByProject.set(key, list);
  }
  const visibleEntries = projectOrder.flatMap((key) => entriesByProject.get(key) ?? []);
  const uniqueSkillSlugs = Array.from(
    new Set(input.skillLedger.map((item) => item.slug)),
  ).slice(0, 4);

  const memoryChars = input.memoryState?.memoryText.trim().length ?? 0;
  const userChars = input.memoryState?.userText.trim().length ?? 0;

  const col2X = 270;
  const col2W = 340;
  const rowH = 54;
  const rowGap = 10;
  let cursorY = 46;
  const nodes: MemoryGraphNode[] = [
    {
      id: "frozen-memory",
      title: "MEMORY.md",
      subtitle: "Global frozen notes",
      metric: `${memoryChars} chars`,
      badge: "Frozen",
      tone: "info",
      x: col2X,
      y: cursorY,
      width: col2W,
      height: rowH,
      kind: "memory",
    },
    {
      id: "frozen-user",
      title: "USER.md",
      subtitle: "User preferences",
      metric: `${userChars} chars`,
      badge: "Frozen",
      tone: "info",
      x: col2X,
      y: cursorY + rowH + rowGap,
      width: col2W,
      height: rowH,
      kind: "memory",
    },
  ];
  cursorY += (rowH + rowGap) * 2;

  const entryNodesByProject = new Map<string, MemoryGraphNode[]>();
  for (const entry of visibleEntries) {
    const key = entry.projectKey || "global";
    const tone: MemoryGraphNodeTone =
      entry.status === "active" ? "ok" : entry.status === "candidate" ? "warn" : "neutral";
    const node: MemoryGraphNode = {
      id: `entry:${entry.id}`,
      title: truncateLabel(entry.title, 34),
      subtitle: `${entry.kind} (${entry.provenance})`,
      metric: `+${entry.helpfulCount} -${entry.harmfulCount}`,
      badge: entry.status,
      tone,
      x: col2X,
      y: cursorY,
      width: col2W,
      height: rowH,
      kind: "entry",
    };
    nodes.push(node);
    const group = entryNodesByProject.get(key) ?? [];
    group.push(node);
    entryNodesByProject.set(key, group);
    cursorY += rowH + rowGap;
  }

  for (const slug of uniqueSkillSlugs) {
    const latest = input.skillLedger.find((item) => item.slug === slug);
    nodes.push({
      id: `skill:${slug}`,
      title: truncateLabel(slug, 28),
      subtitle: "SKILL.md playbook",
      metric: latest?.action ?? "tracked",
      badge: "Skill",
      tone: "info",
      x: col2X,
      y: cursorY,
      width: col2W,
      height: rowH,
      kind: "skill",
    });
    cursorY += rowH + rowGap;
  }

  const totalCol2Bottom = cursorY - rowGap;
  const viewBoxHeight = Math.max(320, totalCol2Bottom + 28);

  let minProjY = 46;
  const projHeight = 56;
  const projGap = 12;
  for (const key of projectOrder) {
    const owned = entryNodesByProject.get(key) ?? [];
    if (owned.length === 0) continue;
    const first = owned[0]!;
    const last = owned[owned.length - 1]!;
    const centerY = (first.y + last.y + last.height) / 2 - projHeight / 2;
    const y = Math.max(minProjY, Math.round(centerY));
    minProjY = y + projHeight + projGap;
    nodes.push({
      id: `project:${key}`,
      title: truncateLabel(projectBaseLabel(key), 20),
      subtitle: key === "global" ? "All workspaces" : "Workspace scope",
      metric: `${owned.length} ${owned.length === 1 ? "lesson" : "lessons"}`,
      tone: "neutral",
      x: 18,
      y,
      width: 178,
      height: projHeight,
      kind: "project",
    });
  }

  const outputSources: Array<{ id: MemoryGraphNodeId; tone: MemoryGraphNodeTone; dashed?: boolean }> = [
    { id: "frozen-memory", tone: "info" },
    { id: "frozen-user", tone: "info" },
    ...visibleEntries
      .filter((entry) => entry.status === "active")
      .map((entry) => ({ id: `entry:${entry.id}` as MemoryGraphNodeId, tone: "ok" as MemoryGraphNodeTone })),
    ...uniqueSkillSlugs.map((slug) => ({
      id: `skill:${slug}` as MemoryGraphNodeId,
      tone: "info" as MemoryGraphNodeTone,
      dashed: true,
    })),
  ];

  const outHeight = Math.min(
    viewBoxHeight - 80,
    Math.max(150, outputSources.length * 28 + 32),
  );
  const outY = Math.round((46 + totalCol2Bottom - outHeight) / 2);
  nodes.push({
    id: "prompt-assembly",
    title: "Next Turn",
    subtitle: "Context X-Ray",
    metric: `${input.entries.filter((e) => e.status === "active").length} active`,
    badge: "Output",
    tone: "ok",
    x: 706,
    y: Math.max(46, outY),
    width: 196,
    height: outHeight,
    kind: "output",
  });

  const nodeMap = new Map(nodes.map((node) => [node.id, node]));
  const edges: MemoryGraphEdge[] = [];
  const pushEdge = (edge: MemoryGraphEdge | null) => {
    if (edge) edges.push(edge);
  };

  for (const key of projectOrder) {
    const projNode = nodeMap.get(`project:${key}`);
    const owned = entryNodesByProject.get(key) ?? [];
    if (!projNode || owned.length === 0) continue;
    const outPorts = distributePortYs(projNode.y, projNode.height, owned.length, 14);
    owned.forEach((entryNode, idx) => {
      const tone: MemoryGraphNodeTone =
        entryNode.tone === "ok" ? "ok" : entryNode.tone === "warn" ? "warn" : "neutral";
      pushEdge(
        connectPorts(nodeMap, `km-proj-${entryNode.id}`, projNode.id, entryNode.id, tone, {
          startY: outPorts[idx],
        }),
      );
    });
  }

  const promptNode = nodeMap.get("prompt-assembly")!;
  const orderedSources = outputSources
    .filter((src) => nodeMap.has(src.id))
    .sort((a, b) => nodeMap.get(a.id)!.y - nodeMap.get(b.id)!.y);
  const inPorts = distributePortYs(promptNode.y, promptNode.height, orderedSources.length, 20);
  orderedSources.forEach((src, idx) => {
    pushEdge(
      connectPorts(nodeMap, `km-out-${src.id}`, src.id, "prompt-assembly", src.tone, {
        endY: inPorts[idx],
        dashed: src.dashed,
      }),
    );
  });

  const groups = [
    buildGroupFrame(
      "workspaces",
      "Workspaces",
      nodes.filter((n) => n.kind === "project"),
    ),
    buildGroupFrame(
      "knowledge",
      "Memory & Lessons",
      nodes.filter((n) => n.kind !== "project" && n.kind !== "output"),
    ),
    buildGroupFrame(
      "output",
      "Turn Output",
      nodes.filter((n) => n.id === "prompt-assembly"),
    ),
  ].filter((group): group is MemoryGraphGroup => group !== null);

  return {
    viewBoxWidth: 926,
    viewBoxHeight: Math.max(viewBoxHeight, promptNode.y + promptNode.height + 28),
    columns: [
      { x: 107, label: "Workspaces" },
      { x: 440, label: "Memory & Lessons" },
      { x: 804, label: "Turn Output" },
    ],
    groups,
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
