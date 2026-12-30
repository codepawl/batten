import { describe, expect, test } from "bun:test";
import { buildKnowledgeMapGraph, buildSystemFlowGraph, type MemoryGraphInput } from "./memory-graph";
import {
  buildSimulationSuggestions,
  simulateMemoryTurn,
  tokenizeSimulationPrompt,
} from "./memory-simulate";

const SAMPLE_INPUT: MemoryGraphInput = {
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
      id: "a1",
      projectKey: "/repo/batten",
      kind: "rule",
      failureSignature: "sig:typecheck",
      title: "Run typecheck after schema edits",
      content: "Check base, web, and desktop tsconfigs.",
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
      id: "a2",
      projectKey: "/repo/batten",
      kind: "rule",
      failureSignature: "sig:schema-1",
      title: "Schema migration rule 1",
      content: "Run schema test 1.",
      provenance: "user",
      helpfulCount: 2,
      harmfulCount: 0,
      sessionIds: ["s1"],
      status: "active",
      createdAt: "2026-12-29T00:00:00.000Z",
      updatedAt: "2026-12-30T00:00:00.000Z",
      lastUsedAt: "2026-12-30T00:00:00.000Z",
    },
    {
      id: "a3",
      projectKey: "/repo/batten",
      kind: "rule",
      failureSignature: "sig:schema-2",
      title: "Schema validation rule 2",
      content: "Run schema test 2.",
      provenance: "user",
      helpfulCount: 2,
      harmfulCount: 0,
      sessionIds: ["s1"],
      status: "active",
      createdAt: "2026-12-29T00:00:00.000Z",
      updatedAt: "2026-12-30T00:00:00.000Z",
      lastUsedAt: "2026-12-30T00:00:00.000Z",
    },
    {
      id: "a4",
      projectKey: "/repo/batten",
      kind: "rule",
      failureSignature: "sig:schema-3",
      title: "Schema docs rule 3",
      content: "Run schema test 3.",
      provenance: "user",
      helpfulCount: 1,
      harmfulCount: 0,
      sessionIds: ["s1"],
      status: "active",
      createdAt: "2026-12-29T00:00:00.000Z",
      updatedAt: "2026-12-30T00:00:00.000Z",
      lastUsedAt: "2026-12-30T00:00:00.000Z",
    },
    {
      id: "c1",
      projectKey: "/repo/batten",
      kind: "episode",
      failureSignature: "sig:schema-cand",
      title: "Candidate schema note",
      content: "Needs a second verified session.",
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
  ledger: [],
  skillLedger: [
    {
      id: "skl-1",
      slug: "verify-api",
      scope: "project",
      filePath: "/repo/batten/.batten/skills/verify-api/SKILL.md",
      action: "patch",
      previousContent: "old",
      nextContent: "Run curl /health and verify HTTP 200.",
      nextHash: "abc",
      createdAt: "2026-12-29T00:00:00.000Z",
    },
  ],
  extensions: {
    projectTrusted: true,
    tools: [{ name: "ping_api", description: "Check endpoint latency", sourcePath: "/ext/ping.ts" }],
    errors: [],
  },
};

describe("memory-simulate", () => {
  test("tokenizes Unicode and hyphenated identifiers cleanly", () => {
    const tokens = tokenizeSimulationPrompt("Sửa lỗi verify-api và typecheck!");
    expect(tokens).toContain("verify-api");
    expect(tokens).toContain("verify");
    expect(tokens).toContain("api");
    expect(tokens).toContain("typecheck");
    expect(tokens).toContain("lỗi");
  });

  test("caps active lesson recall at top 3 and excludes candidates from injection", () => {
    const flow = buildSystemFlowGraph(SAMPLE_INPUT);
    const result = simulateMemoryTurn("run typecheck after schema edits and verify api", SAMPLE_INPUT, flow);

    expect(result.matchedEntries).toHaveLength(3);
    expect(result.matchedEntries[0]?.id).toBe("a1");
    expect(result.candidateMatches.map((entry) => entry.id)).toEqual(["c1"]);
    expect(result.matchedSkills).toEqual(["verify-api"]);
    expect(result.matchedTools).toEqual(["ping_api"]);
    expect(result.activeNodeIds).toContain("frozen-memory");
    expect(result.activeNodeIds).toContain("frozen-user");
    expect(result.activeNodeIds).toContain("learning-active");
    expect(result.activeNodeIds).toContain("skills");
    expect(result.activeNodeIds).toContain("extensions");
    expect(result.activeNodeIds).toContain("prompt-assembly");
    expect(result.skippedNodeIds).toContain("autodream");
    expect(result.skippedNodeIds).toContain("learning-candidates");
    expect(result.activeEdgeIds).toContain("mem-to-prompt");
    expect(result.activeEdgeIds).toContain("active-to-prompt");
    expect(result.activeEdgeIds).toContain("skills-to-prompt");
    expect(result.activeEdgeIds).toContain("ext-to-prompt");
    expect(result.activeEdgeIds).not.toContain("dream-to-active");
  });

  test("keeps lessons/skills skipped on unmatched prompt while keeping cached prefix active", () => {
    const flow = buildSystemFlowGraph(SAMPLE_INPUT);
    const result = simulateMemoryTurn("hello there", SAMPLE_INPUT, flow);

    expect(result.matchedEntries).toHaveLength(0);
    expect(result.matchedSkills).toHaveLength(0);
    expect(result.matchedTools).toHaveLength(0);
    expect(result.activeNodeIds).toContain("frozen-memory");
    expect(result.activeNodeIds).toContain("frozen-user");
    expect(result.activeNodeIds).toContain("prompt-assembly");
    expect(result.skippedNodeIds).toContain("learning-active");
    expect(result.skippedNodeIds).toContain("skills");
    expect(result.steps[1]?.status).toBe("skipped");
    expect(result.steps[1]?.tokens).toBe(0);
  });

  test("lights matching entries, skills, and workspace node in Knowledge Map", () => {
    const km = buildKnowledgeMapGraph(SAMPLE_INPUT);
    const result = simulateMemoryTurn("typecheck verify api", SAMPLE_INPUT, km);

    expect(result.activeNodeIds).toContain("entry:a1");
    expect(result.activeNodeIds).toContain("project:/repo/batten");
    expect(result.activeNodeIds).toContain("skill:verify-api");
    expect(result.activeNodeIds).toContain("prompt-assembly");
    expect(result.skippedNodeIds).toContain("entry:c1");
    expect(buildSimulationSuggestions(SAMPLE_INPUT).length).toBeGreaterThanOrEqual(2);
  });
});
