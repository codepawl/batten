import { describe, expect, test } from "bun:test";
import {
  buildKnowledgeMapGraph,
  buildPromptXRay,
  buildSystemFlowGraph,
  computeCubicBezierPath,
  type MemoryGraphInput,
} from "./memory-graph";

const BASE_INPUT: MemoryGraphInput = {
  memoryState: {
    memoryText: "Always run bun test before committing.",
    userText: "Reply concisely.",
    memoryCharLimit: 2200,
    userCharLimit: 1375,
    memoryPath: "/tmp/MEMORY.md",
    userPath: "/tmp/USER.md",
  },
  entries: [
    {
      id: "e1",
      projectKey: "/repo/batten",
      kind: "rule",
      failureSignature: "sig:ts",
      title: "Run typecheck after schema edits",
      content: "Verify base, web, and desktop tsconfigs.",
      provenance: "user",
      helpfulCount: 3,
      harmfulCount: 0,
      sessionIds: ["s1"],
      status: "active",
      createdAt: "2026-12-29T00:00:00.000Z",
      updatedAt: "2026-12-30T00:00:00.000Z",
      lastUsedAt: "2026-12-30T00:00:00.000Z",
    },
    {
      id: "e2",
      projectKey: "/repo/batten",
      kind: "episode",
      failureSignature: "sig:test",
      title: "Increase timeout on cold sqlite init",
      content: "Set timeoutMs=15000.",
      provenance: "verified_run",
      helpfulCount: 1,
      harmfulCount: 0,
      sessionIds: ["s2"],
      status: "candidate",
      createdAt: "2026-12-29T00:00:00.000Z",
      updatedAt: "2026-12-30T00:00:00.000Z",
      lastUsedAt: "2026-12-30T00:00:00.000Z",
    },
  ],
  ledger: [
    {
      id: "ldg-1",
      entryId: "e1",
      action: "create",
      beforeJson: null,
      afterJson: "{}",
      reason: "Created by user",
      createdAt: "2026-12-29T00:00:00.000Z",
    },
  ],
  skillLedger: [
    {
      id: "skl-1",
      slug: "verify-api",
      scope: "project",
      filePath: "/repo/batten/.batten/skills/verify-api/SKILL.md",
      action: "patch",
      previousContent: "old",
      nextContent: "new",
      nextHash: "abc",
      createdAt: "2026-12-29T00:00:00.000Z",
    },
  ],
  extensions: {
    projectTrusted: true,
    tools: [{ name: "ping_api", description: "Check endpoint", sourcePath: "/ext/ping.ts" }],
    errors: [],
  },
};

function assertNoNodeOverlap(nodes: Array<{ id: string; x: number; y: number; width: number; height: number }>) {
  for (let i = 0; i < nodes.length; i += 1) {
    for (let j = i + 1; j < nodes.length; j += 1) {
      const a = nodes[i]!;
      const b = nodes[j]!;
      const overlaps =
        a.x < b.x + b.width &&
        a.x + a.width > b.x &&
        a.y < b.y + b.height &&
        a.y + a.height > b.y;
      expect(overlaps).toBe(false);
    }
  }
}

function assertSpacedPorts(edges: Array<{ to: string; startX: number; endX: number; endY: number }>) {
  const byTarget = new Map<string, number[]>();
  for (const edge of edges) {
    expect(edge.endX).toBeGreaterThan(edge.startX);
    const list = byTarget.get(edge.to) ?? [];
    list.push(edge.endY);
    byTarget.set(edge.to, list);
  }
  for (const [, ys] of byTarget) {
    const sorted = [...ys].sort((a, b) => a - b);
    for (let i = 1; i < sorted.length; i += 1) {
      expect(sorted[i]! - sorted[i - 1]!).toBeGreaterThanOrEqual(12);
    }
  }
}

describe("memory-graph layout engine", () => {
  test("builds valid bounded system flow graph with planar spaced ports", () => {
    const graph = buildSystemFlowGraph(BASE_INPUT);
    expect(graph.nodes).toHaveLength(8);
    expect(graph.edges.length).toBeGreaterThanOrEqual(7);
    const ids = new Set(graph.nodes.map((n) => n.id));
    for (const node of graph.nodes) {
      expect(node.x).toBeGreaterThanOrEqual(0);
      expect(node.y).toBeGreaterThanOrEqual(0);
      expect(node.x + node.width).toBeLessThanOrEqual(graph.viewBoxWidth);
      expect(node.y + node.height).toBeLessThanOrEqual(graph.viewBoxHeight);
    }
    assertNoNodeOverlap(graph.nodes);
    assertSpacedPorts(graph.edges);
    expect(graph.groups.map((g) => g.id)).toEqual(["curation", "layers", "output"]);
    const pendingNode = graph.nodes.find((n) => n.id === "learning-candidates")!;
    const curationGroup = graph.groups.find((g) => g.id === "curation")!;
    expect(pendingNode.y - curationGroup.y).toBeLessThanOrEqual(34);
    for (const group of graph.groups) {
      expect(group.x).toBeGreaterThanOrEqual(0);
      expect(group.y).toBeGreaterThanOrEqual(0);
      expect(group.x + group.width).toBeLessThanOrEqual(graph.viewBoxWidth);
      expect(group.y + group.height).toBeLessThanOrEqual(graph.viewBoxHeight);
    }
    for (const edge of graph.edges) {
      expect(ids.has(edge.from)).toBe(true);
      expect(ids.has(edge.to)).toBe(true);
      expect(edge.path.startsWith("M ")).toBe(true);
      expect(edge.path).toContain(" C ");
    }
  });

  test("builds planar knowledge map with non-overlapping nodes and spaced ports", () => {
    const populated = buildKnowledgeMapGraph(BASE_INPUT);
    const ids = new Set(populated.nodes.map((n) => n.id));
    expect(ids.has("entry:e1")).toBe(true);
    expect(ids.has("entry:e2")).toBe(true);
    expect(ids.has("skill:verify-api")).toBe(true);
    assertNoNodeOverlap(populated.nodes);
    assertSpacedPorts(populated.edges);
    expect(populated.edges.some((e) => e.from === "entry:e1" && e.to === "prompt-assembly")).toBe(
      true,
    );
    expect(populated.edges.some((e) => e.from === "entry:e2" && e.to === "prompt-assembly")).toBe(
      false,
    );

    const empty = buildKnowledgeMapGraph({
      memoryState: null,
      entries: [],
      ledger: [],
      skillLedger: [],
      extensions: null,
    });
    expect(empty.nodes.map((n) => n.id)).toEqual([
      "frozen-memory",
      "frozen-user",
      "prompt-assembly",
    ]);
  });

  test("computes same-column cubic bezier curves and prompt X-Ray token estimates", () => {
    const curve = computeCubicBezierPath(
      { x: 200, y: 40, width: 160, height: 60 },
      { x: 200, y: 140, width: 160, height: 60 },
    );
    expect(curve.path).toContain("M 280 100 C 280 120, 280 120, 280 140");

    const xray = buildPromptXRay(BASE_INPUT);
    expect(xray).toHaveLength(3);
    expect(xray[0]!.tokens).toBeGreaterThan(0);
    expect(xray[1]!.tokens).toBeGreaterThan(0);
    expect(xray[2]!.tokens).toBe(48);
  });
});
