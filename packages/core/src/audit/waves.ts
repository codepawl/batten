import type { AuditFindingRecord, AuditPriority } from "@batten/protocol";
import type { SwarmPlannedTask } from "../swarm-orchestrator";

export interface PartitionFindingsIntoWavesOptions {
  maxParallelWorkers?: number;
}

export interface AuditPlannedWaveTask {
  role: string;
  findingIds: string[];
  findings: AuditFindingRecord[];
  priority: AuditPriority;
  ownedPaths: string[];
  task: SwarmPlannedTask;
}

export interface AuditPlannedWave {
  waveIndex: number;
  findingIds: string[];
  ownedPaths: string[];
  tasks: AuditPlannedWaveTask[];
  preplannedTasks: SwarmPlannedTask[];
}

const PRIORITY_RANK: Record<AuditPriority, number> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

function normalizeOwnedPath(raw: string): string {
  return raw.trim().replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "");
}

function ownedPathsOverlap(pathA: string, pathB: string): boolean {
  const a = normalizeOwnedPath(pathA).toLowerCase();
  const b = normalizeOwnedPath(pathB).toLowerCase();
  if (!a || !b) return false;
  if (a === b || a === "." || b === ".") return true;
  return a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

function anyOwnedPathSetOverlaps(setA: string[], setB: string[]): boolean {
  for (const a of setA) {
    for (const b of setB) {
      if (ownedPathsOverlap(a, b)) return true;
    }
  }
  return false;
}

function higherPriority(a: AuditPriority, b: AuditPriority): AuditPriority {
  return PRIORITY_RANK[a] <= PRIORITY_RANK[b] ? a : b;
}

function buildTaskPrompt(findings: AuditFindingRecord[], ownedPaths: string[]): string {
  const header = `Remediate the following ${findings.length} audit finding(s) strictly within ownedPaths (${ownedPaths.join(", ")}):`;
  const lines = findings.map((f) => {
    const snippetBlock = f.snippet ? `\n  Snippet:\n  ${f.snippet.replace(/\n/g, "\n  ")}` : "";
    return `- [${f.id}] (${f.priority}, ${f.lens}) ${f.file}:${f.line} - ${f.title}\n  Details: ${f.description}${snippetBlock}`;
  });
  return `${header}\n\n${lines.join("\n\n")}`;
}

export function partitionFindingsIntoWaves(
  findings: AuditFindingRecord[],
  options: PartitionFindingsIntoWavesOptions = {},
): AuditPlannedWave[] {
  const maxParallelWorkers = Math.max(1, Math.min(8, Math.trunc(options.maxParallelWorkers ?? 3)));
  const actionable = findings.filter(
    (f) => f.selected && (f.status === "open" || f.status === "reopened"),
  );
  if (actionable.length === 0) {
    return [];
  }

  const normalizedFindings = actionable.map((finding) => {
    const paths = new Set<string>();
    for (const p of finding.ownedPaths) {
      const norm = normalizeOwnedPath(p);
      if (norm) paths.add(norm);
    }
    const primaryFile = normalizeOwnedPath(finding.file);
    if (primaryFile) paths.add(primaryFile);
    return {
      finding,
      ownedPaths: Array.from(paths).sort(),
    };
  });

  // Union-Find over findings whose ownedPaths overlap so every group is mutually disjoint.
  const parent = normalizedFindings.map((_, idx) => idx);
  const find = (idx: number): number => {
    let cur = idx;
    while (parent[cur] !== cur) {
      parent[cur] = parent[parent[cur]!]!;
      cur = parent[cur]!;
    }
    return cur;
  };
  const union = (a: number, b: number) => {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA !== rootB) parent[rootB] = rootA;
  };

  for (let i = 0; i < normalizedFindings.length; i += 1) {
    for (let j = i + 1; j < normalizedFindings.length; j += 1) {
      if (
        anyOwnedPathSetOverlaps(
          normalizedFindings[i]!.ownedPaths,
          normalizedFindings[j]!.ownedPaths,
        )
      ) {
        union(i, j);
      }
    }
  }

  const groupsMap = new Map<
    number,
    { findings: AuditFindingRecord[]; ownedPaths: Set<string>; priority: AuditPriority }
  >();

  for (let i = 0; i < normalizedFindings.length; i += 1) {
    const root = find(i);
    const item = normalizedFindings[i]!;
    const existing = groupsMap.get(root);
    if (!existing) {
      groupsMap.set(root, {
        findings: [item.finding],
        ownedPaths: new Set(item.ownedPaths),
        priority: item.finding.priority,
      });
    } else {
      existing.findings.push(item.finding);
      for (const p of item.ownedPaths) existing.ownedPaths.add(p);
      existing.priority = higherPriority(existing.priority, item.finding.priority);
    }
  }

  const sortedGroups = Array.from(groupsMap.values()).map((group) => {
    group.findings.sort((a, b) => {
      const pDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
      if (pDiff !== 0) return pDiff;
      if (a.file !== b.file) return a.file < b.file ? -1 : 1;
      if (a.line !== b.line) return a.line - b.line;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    return {
      findings: group.findings,
      ownedPaths: Array.from(group.ownedPaths).sort(),
      priority: group.priority,
    };
  });

  sortedGroups.sort((a, b) => {
    const pDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
    if (pDiff !== 0) return pDiff;
    const pathA = a.ownedPaths[0] ?? "";
    const pathB = b.ownedPaths[0] ?? "";
    if (pathA !== pathB) return pathA < pathB ? -1 : 1;
    const idA = a.findings[0]?.id ?? "";
    const idB = b.findings[0]?.id ?? "";
    return idA < idB ? -1 : idA > idB ? 1 : 0;
  });

  const waves: AuditPlannedWave[] = [];
  for (let start = 0; start < sortedGroups.length; start += maxParallelWorkers) {
    const waveIndex = waves.length;
    const slice = sortedGroups.slice(start, start + maxParallelWorkers);
    const tasks: AuditPlannedWaveTask[] = [];
    const preplannedTasks: SwarmPlannedTask[] = [];
    const waveFindingIds: string[] = [];
    const waveOwnedPaths = new Set<string>();

    for (let taskIndex = 0; taskIndex < slice.length; taskIndex += 1) {
      const group = slice[taskIndex]!;
      const role = `wave-${waveIndex}-task-${taskIndex}`;
      const findingIds = group.findings.map((f) => f.id);
      const title =
        group.findings.length === 1
          ? `[${group.priority}] ${group.findings[0]!.title}`
          : `[${group.priority}] Fix ${group.findings.length} findings in ${group.ownedPaths[0] ?? "workspace"}`;
      const task: SwarmPlannedTask = {
        role,
        title,
        prompt: buildTaskPrompt(group.findings, group.ownedPaths),
        ownedPaths: [...group.ownedPaths],
      };
      tasks.push({
        role,
        findingIds,
        findings: group.findings,
        priority: group.priority,
        ownedPaths: [...group.ownedPaths],
        task,
      });
      preplannedTasks.push(task);
      waveFindingIds.push(...findingIds);
      for (const p of group.ownedPaths) waveOwnedPaths.add(p);
    }

    waves.push({
      waveIndex,
      findingIds: waveFindingIds,
      ownedPaths: Array.from(waveOwnedPaths).sort(),
      tasks,
      preplannedTasks,
    });
  }

  return waves;
}
