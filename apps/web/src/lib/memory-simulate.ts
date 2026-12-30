import {
  estimateCharsToTokens,
  type MemoryGraphInput,
  type MemoryGraphModel,
  type MemoryGraphNodeId,
} from "./memory-graph-types";
import type { LearningEntryItem } from "./types";

const MAX_RECALLED_LESSONS = 3;

export interface SimulatedStep {
  stage: 1 | 2 | 3 | 4;
  nodeId: MemoryGraphNodeId;
  label: string;
  status: "cached" | "matched" | "skipped";
  detail: string;
  tokens: number;
}

export interface MemorySimulationResult {
  prompt: string;
  activeNodeIds: MemoryGraphNodeId[];
  activeEdgeIds: string[];
  skippedNodeIds: MemoryGraphNodeId[];
  nodeStages: Partial<Record<MemoryGraphNodeId, number>>;
  matchedEntries: LearningEntryItem[];
  candidateMatches: LearningEntryItem[];
  matchedSkills: string[];
  matchedTools: string[];
  estimatedTokens: number;
  steps: SimulatedStep[];
}

export function tokenizeSimulationPrompt(prompt: string): string[] {
  const raw = prompt.toLowerCase().match(/[\p{L}\p{N}_-]+/gu) ?? [];
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const part of raw) {
    const cleaned = part.replace(/^[-_]+|[-_]+$/g, "");
    if (cleaned.length < 2) {
      continue;
    }
    if (!seen.has(cleaned)) {
      seen.add(cleaned);
      tokens.push(cleaned);
    }
    for (const sub of cleaned.split(/[-_]+/)) {
      if (sub.length >= 2 && !seen.has(sub)) {
        seen.add(sub);
        tokens.push(sub);
      }
    }
  }
  return tokens;
}

function scoreEntryMatch(entry: LearningEntryItem, tokens: readonly string[], promptLower: string): number {
  const sig = entry.failureSignature.toLowerCase();
  const title = entry.title.toLowerCase();
  const content = entry.content.toLowerCase();
  let score = 0;

  if (sig && promptLower.includes(sig)) {
    score += 100;
  }
  for (const token of tokens) {
    if (sig && sig.includes(token)) {
      score += 20;
    }
    if (title.includes(token)) {
      score += 12;
    } else if (content.includes(token)) {
      score += 6;
    }
  }
  if (score <= 0) {
    return 0;
  }
  return score + (entry.helpfulCount - entry.harmfulCount) * 2;
}

export function buildSimulationSuggestions(input: MemoryGraphInput): string[] {
  const suggestions: string[] = [];
  const pushUnique = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || suggestions.some((item) => item.toLowerCase() === trimmed.toLowerCase())) {
      return;
    }
    if (suggestions.length < 3) {
      suggestions.push(trimmed);
    }
  };

  const firstActive = input.entries.find((entry) => entry.status === "active");
  const firstSkill = Array.from(new Set(input.skillLedger.map((item) => item.slug)))[0];
  const firstTool = input.extensions?.tools[0];

  if (firstActive && firstSkill) {
    pushUnique(`${firstActive.title} and ${firstSkill.replaceAll("-", " ")}`);
  } else if (firstActive) {
    pushUnique(firstActive.title);
  }
  if (firstSkill) {
    pushUnique(`Run ${firstSkill.replaceAll("-", " ")} workflow`);
  }
  if (firstTool) {
    pushUnique(`Use ${firstTool.name} tool`);
  }

  pushUnique("Fix failing typecheck after schema edit");
  pushUnique("Check API health endpoint");
  pushUnique("Summarize project rules");
  return suggestions.slice(0, 3);
}

export function simulateMemoryTurn(
  prompt: string,
  input: MemoryGraphInput,
  model: MemoryGraphModel,
): MemorySimulationResult {
  const trimmedPrompt = prompt.trim();
  const promptLower = trimmedPrompt.toLowerCase();
  const tokens = tokenizeSimulationPrompt(trimmedPrompt);
  const nodeIds = new Set(model.nodes.map((node) => node.id));
  const activeSet = new Set<MemoryGraphNodeId>();
  const nodeStages: Partial<Record<MemoryGraphNodeId, number>> = {};
  const steps: SimulatedStep[] = [];

  const markNode = (id: MemoryGraphNodeId, stage: 1 | 2 | 3 | 4) => {
    if (!nodeIds.has(id)) {
      return;
    }
    activeSet.add(id);
    if (nodeStages[id] === undefined || stage < nodeStages[id]!) {
      nodeStages[id] = stage;
    }
  };

  const memoryChars = input.memoryState?.memoryText.trim().length ?? 0;
  const userChars = input.memoryState?.userText.trim().length ?? 0;
  const memoryTokens = estimateCharsToTokens(memoryChars);
  const userTokens = estimateCharsToTokens(userChars);

  if (memoryChars > 0) {
    markNode("frozen-memory", 1);
  }
  if (userChars > 0) {
    markNode("frozen-user", 1);
  }
  const cachedTokens = memoryTokens + userTokens;
  steps.push({
    stage: 1,
    nodeId: memoryChars > 0 ? "frozen-memory" : "frozen-user",
    label: "Cached prefix",
    status: cachedTokens > 0 ? "cached" : "skipped",
    detail:
      cachedTokens > 0
        ? `MEMORY.md (${memoryTokens}) + USER.md (${userTokens}) loaded from session cache.`
        : "Both MEMORY.md and USER.md are empty.",
    tokens: cachedTokens,
  });

  const activeEntries = input.entries.filter((entry) => entry.status === "active");
  const candidateEntries = input.entries.filter((entry) => entry.status === "candidate");

  const scoredActive = activeEntries
    .map((entry) => ({ entry, score: scoreEntryMatch(entry, tokens, promptLower) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_RECALLED_LESSONS);

  const matchedEntries = scoredActive.map((item) => item.entry);
  const candidateMatches = candidateEntries.filter(
    (entry) => scoreEntryMatch(entry, tokens, promptLower) > 0,
  );

  const recalledChars = matchedEntries.reduce(
    (sum, entry) => sum + entry.title.length + entry.content.length + 4,
    0,
  );
  const recalledTokens = estimateCharsToTokens(recalledChars);

  if (matchedEntries.length > 0) {
    markNode("learning-active", 2);
    for (const entry of matchedEntries) {
      markNode(`entry:${entry.id}`, 2);
      markNode(`project:${entry.projectKey || "global"}`, 2);
    }
  }
  steps.push({
    stage: 2,
    nodeId: matchedEntries[0] && nodeIds.has(`entry:${matchedEntries[0].id}`)
      ? `entry:${matchedEntries[0].id}`
      : "learning-active",
    label: "Lessons",
    status: matchedEntries.length > 0 ? "matched" : "skipped",
    detail:
      matchedEntries.length > 0
        ? `${matchedEntries.length} active lesson(s) injected into <batten-reminder>.`
        : "No active lessons matched this prompt.",
    tokens: recalledTokens,
  });

  const uniqueSlugs = Array.from(new Set(input.skillLedger.map((item) => item.slug)));
  const matchedSkills = uniqueSlugs.filter((slug) => {
    const slugTokens = tokenizeSimulationPrompt(slug);
    const latest = input.skillLedger.find((item) => item.slug === slug);
    const body = (latest?.nextContent ?? "").toLowerCase();
    return tokens.some(
      (token) =>
        slug.toLowerCase().includes(token) ||
        slugTokens.includes(token) ||
        (token.length >= 4 && body.includes(token)),
    );
  });

  const tools = input.extensions?.tools ?? [];
  const matchedTools = tools
    .filter((tool) => {
      const name = tool.name.toLowerCase();
      const desc = tool.description.toLowerCase();
      return tokens.some((token) => name.includes(token) || (token.length >= 3 && desc.includes(token)));
    })
    .map((tool) => tool.name);

  if (matchedSkills.length > 0) {
    markNode("skills", 3);
    for (const slug of matchedSkills) {
      markNode(`skill:${slug}`, 3);
    }
  }
  if (matchedTools.length > 0) {
    markNode("extensions", 3);
  }
  const onDemandTokens = (matchedSkills.length + matchedTools.length) * 24;
  steps.push({
    stage: 3,
    nodeId:
      matchedSkills[0] && nodeIds.has(`skill:${matchedSkills[0]}`)
        ? `skill:${matchedSkills[0]}`
        : matchedSkills.length > 0
          ? "skills"
          : "extensions",
    label: "On-demand",
    status: matchedSkills.length > 0 || matchedTools.length > 0 ? "matched" : "skipped",
    detail:
      matchedSkills.length > 0 || matchedTools.length > 0
        ? `Matched ${matchedSkills.length} skill(s) and ${matchedTools.length} tool(s).`
        : "No skills or extension tools triggered.",
    tokens: onDemandTokens,
  });

  markNode("prompt-assembly", 4);
  const estimatedTokens = cachedTokens + recalledTokens + onDemandTokens;
  steps.push({
    stage: 4,
    nodeId: "prompt-assembly",
    label: "Next Turn",
    status: "matched",
    detail: `Assembled ~${estimatedTokens} tok for the next model call.`,
    tokens: estimatedTokens,
  });

  const activeEdgeIds = model.edges
    .filter((edge) => activeSet.has(edge.from) && activeSet.has(edge.to))
    .map((edge) => edge.id);

  const activeNodeIds = Array.from(activeSet);
  const skippedNodeIds = model.nodes
    .filter((node) => !activeSet.has(node.id))
    .map((node) => node.id);

  return {
    prompt: trimmedPrompt,
    activeNodeIds,
    activeEdgeIds,
    skippedNodeIds,
    nodeStages,
    matchedEntries,
    candidateMatches,
    matchedSkills,
    matchedTools,
    estimatedTokens,
    steps,
  };
}
