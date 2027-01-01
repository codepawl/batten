import { randomUUID } from "node:crypto";
import type {
  SwarmPreset,
  SwarmRunRecord,
  SwarmWorkerRecord,
} from "@batten/protocol";

export interface SwarmPlannedTask {
  role: string;
  title: string;
  prompt: string;
  ownedPaths: string[];
}

export interface SwarmWorktreeHandle {
  worktreeThreadId: string;
  worktreePath: string;
  branchName: string | null;
}

export interface SwarmWorkerDiffSummary {
  diffFilesCount: number;
  additions: number;
  deletions: number;
  patchText: string;
}

export interface SwarmVerifyOutcome {
  passed: boolean;
  summary: string;
}

export interface SwarmVerifierOutcome {
  verdict: "pass" | "warn" | "fail";
  summary: string;
  blockedWorkerIds?: string[];
}

export interface RunCrossVendorSwarmInput {
  id?: string;
  threadId: string;
  branchId: string;
  goal: string;
  preset: SwarmPreset;
  plannerProviderId: string;
  plannerModel: string;
  workerProviderId: string;
  workerModel: string;
  verifierProviderId: string;
  verifierModel: string;
  maxParallelWorkers?: number;
  preplannedTasks?: SwarmPlannedTask[];
  signal?: AbortSignal;
  onUpdate?: (snapshot: SwarmRunRecord) => void;
  runPlanner?: (input: {
    goal: string;
    maxWorkers: number;
    providerId: string;
    model: string;
    signal?: AbortSignal;
  }) => Promise<{ rawText: string; costUsd?: number }>;
  createWorktree: (workerId: string) => Promise<SwarmWorktreeHandle>;
  runWorker: (input: {
    workerId: string;
    task: SwarmPlannedTask;
    worktreeDirectory: string;
    providerId: string;
    model: string;
    signal?: AbortSignal;
  }) => Promise<{ summary: string; costUsd?: number }>;
  inspectDiff: (worktreeDirectory: string) => Promise<SwarmWorkerDiffSummary>;
  runVerify: (worktreeDirectory: string) => Promise<SwarmVerifyOutcome>;
  runVerifier: (input: {
    goal: string;
    workers: SwarmWorkerRecord[];
    combinedDiff: string;
    providerId: string;
    model: string;
    signal?: AbortSignal;
  }) => Promise<SwarmVerifierOutcome & { costUsd?: number }>;
  mergeWorktree: (worktreeThreadId: string) => Promise<void>;
  releaseWorktree: (worktreeThreadId: string) => Promise<void>;
}

function cloneRunRecord(record: SwarmRunRecord): SwarmRunRecord {
  return {
    ...record,
    workers: record.workers.map((worker) => ({ ...worker, ownedPaths: [...worker.ownedPaths] })),
    mergedBranches: [...record.mergedBranches],
    blockedBranches: [...record.blockedBranches],
  };
}

function buildFallbackTasks(fallbackGoal: string, maxWorkers: number): SwarmPlannedTask[] {
  const safeMax = Math.max(1, maxWorkers);
  if (safeMax === 1) {
    return [{ role: "builder", title: "Implement goal", prompt: fallbackGoal, ownedPaths: [] }];
  }
  return [
    { role: "core-worker", title: "Core implementation", prompt: `Handle the primary implementation changes for: ${fallbackGoal}`, ownedPaths: [] },
    { role: "verify-worker", title: "Tests and edge cases", prompt: `Add targeted verification, tests, or edge-case fixes for: ${fallbackGoal}`, ownedPaths: [] },
  ].slice(0, safeMax);
}

function extractJsonSlice(rawText: string): string | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(rawText);
  if (fenced?.[1]) {
    return fenced[1].trim();
  }
  const objectStart = rawText.indexOf("{");
  const objectEnd = rawText.lastIndexOf("}");
  if (objectStart >= 0 && objectEnd > objectStart) {
    return rawText.slice(objectStart, objectEnd + 1);
  }
  const arrayStart = rawText.indexOf("[");
  const arrayEnd = rawText.lastIndexOf("]");
  if (arrayStart >= 0 && arrayEnd > arrayStart) {
    return rawText.slice(arrayStart, arrayEnd + 1);
  }
  return null;
}

export function parseSwarmPlanJson(
  rawText: string,
  fallbackGoal: string,
  maxWorkers: number,
): SwarmPlannedTask[] {
  const capped = Math.max(1, Math.min(8, Math.trunc(maxWorkers)));
  const candidate = extractJsonSlice(rawText);
  if (!candidate) {
    return buildFallbackTasks(fallbackGoal, capped);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    return buildFallbackTasks(fallbackGoal, capped);
  }
  const rawList = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as { tasks?: unknown }).tasks)
      ? (parsed as { tasks: unknown[] }).tasks
      : [];
  if (rawList.length === 0) {
    return buildFallbackTasks(fallbackGoal, capped);
  }

  const seenRoles = new Set<string>();
  const normalized: SwarmPlannedTask[] = [];
  for (let index = 0; index < rawList.length && normalized.length < capped; index += 1) {
    const entry = rawList[index];
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const record = entry as Record<string, unknown>;
    const rawPrompt = typeof record["prompt"] === "string" ? record["prompt"].trim() : "";
    const rawTitle = typeof record["title"] === "string" ? record["title"].trim() : "";
    const rawRole = typeof record["role"] === "string" ? record["role"].trim() : "";
    if (!rawPrompt && !rawTitle) {
      continue;
    }
    let role = (rawRole || `worker-${index + 1}`)
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    if (!role) {
      role = `worker-${index + 1}`;
    }
    if (seenRoles.has(role)) {
      role = `${role}-${index + 1}`;
    }
    seenRoles.add(role);
    const ownedPaths = Array.isArray(record["ownedPaths"])
      ? record["ownedPaths"].filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      : [];
    normalized.push({
      role,
      title: rawTitle || `Worker ${index + 1}`,
      prompt: rawPrompt || `${rawTitle}: ${fallbackGoal}`,
      ownedPaths,
    });
  }

  return normalized.length > 0 ? normalized : buildFallbackTasks(fallbackGoal, capped);
}

export function parseSwarmVerifierJson(rawText: string): SwarmVerifierOutcome {
  const candidate = extractJsonSlice(rawText);
  if (candidate) {
    try {
      const parsed = JSON.parse(candidate) as Record<string, unknown>;
      const rawVerdict = String(parsed["verdict"] ?? "").toLowerCase();
      const verdict: "pass" | "warn" | "fail" =
        rawVerdict === "fail" ? "fail" : rawVerdict === "warn" ? "warn" : "pass";
      const summary =
        typeof parsed["summary"] === "string" && parsed["summary"].trim().length > 0
          ? parsed["summary"].trim()
          : `Verifier verdict: ${verdict}.`;
      const blockedWorkerIds = Array.isArray(parsed["blockedWorkerIds"])
        ? parsed["blockedWorkerIds"].filter(
            (item): item is string => typeof item === "string" && item.trim().length > 0,
          )
        : undefined;
      return { verdict, summary, blockedWorkerIds };
    } catch {
      // Fall through to plain text verdict heuristic.
    }
  }
  const lower = rawText.toLowerCase();
  const verdict: "pass" | "warn" | "fail" = lower.includes("verdict: fail")
    ? "fail"
    : lower.includes("verdict: warn")
      ? "warn"
      : "pass";
  return {
    verdict,
    summary: rawText.trim().slice(0, 600) || `Verifier verdict: ${verdict}.`,
  };
}

function normalizePathToken(raw: string): string {
  return raw.trim().replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "").toLowerCase();
}

function enforceDisjointOwnedPaths(tasks: SwarmPlannedTask[]): SwarmPlannedTask[] {
  const claimed = new Set<string>();
  return tasks.map((task) => {
    const kept: string[] = [];
    const removed: string[] = [];
    for (const rawPath of task.ownedPaths) {
      const normalized = normalizePathToken(rawPath);
      if (!normalized) {
        continue;
      }
      if (claimed.has(normalized)) {
        removed.push(rawPath);
      } else {
        claimed.add(normalized);
        kept.push(rawPath);
      }
    }
    const prompt =
      removed.length > 0
        ? `${task.prompt}\n\nNote: do NOT edit these paths owned by another worker: ${removed.join(", ")}.`
        : task.prompt;
    return { ...task, ownedPaths: kept, prompt };
  });
}

function extractPatchedFilePaths(patchText: string): string[] {
  const files = new Set<string>();
  for (const line of patchText.split(/\r?\n/)) {
    if (line.startsWith("+++ b/")) {
      const rel = line.slice("+++ b/".length).trim();
      if (rel && rel !== "/dev/null") {
        files.add(rel);
      }
    }
  }
  return Array.from(files);
}

function findOutOfLanePaths(patchedPaths: string[], ownedPaths: string[]): string[] {
  if (ownedPaths.length === 0 || patchedPaths.length === 0) {
    return [];
  }
  const normalizedOwned = ownedPaths.map(normalizePathToken);
  return patchedPaths.filter((patched) => {
    const normalized = normalizePathToken(patched);
    return !normalizedOwned.some(
      (owned) => normalized === owned || normalized.startsWith(`${owned}/`),
    );
  });
}

function buildAnonymizedCombinedDiff(
  chunks: Array<{ candidateLabel: string; patchText: string; laneNote: string }>,
  totalBudget = 24_000,
): string {
  if (chunks.length === 0) {
    return "";
  }
  const perWorkerBudget = Math.max(1_500, Math.floor(totalBudget / chunks.length));
  return chunks
    .map((chunk) => {
      const body =
        chunk.patchText.length > perWorkerBudget
          ? `${chunk.patchText.slice(0, perWorkerBudget)}\n... [truncated]`
          : chunk.patchText;
      return `### ${chunk.candidateLabel}${chunk.laneNote}\n${body}`;
    })
    .join("\n\n");
}

export async function runCrossVendorSwarm(
  input: RunCrossVendorSwarmInput,
): Promise<SwarmRunRecord> {
  const maxParallelWorkers = Math.max(1, Math.min(8, Math.trunc(input.maxParallelWorkers ?? 3)));
  const nowIso = new Date().toISOString();
  const state: SwarmRunRecord = {
    id: input.id ?? `swarm-${randomUUID().slice(0, 8)}`,
    threadId: input.threadId,
    branchId: input.branchId,
    goal: input.goal,
    preset: input.preset,
    status: "planning",
    plannerProviderId: input.plannerProviderId,
    plannerModel: input.plannerModel,
    workerProviderId: input.workerProviderId,
    workerModel: input.workerModel,
    verifierProviderId: input.verifierProviderId,
    verifierModel: input.verifierModel,
    maxParallelWorkers,
    workers: [],
    mergedBranches: [],
    blockedBranches: [],
    totalCostUsd: 0,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const emitUpdate = () => {
    state.updatedAt = new Date().toISOString();
    input.onUpdate?.(cloneRunRecord(state));
  };

  const markCancelled = () => {
    state.status = "cancelled";
    state.completedAt = new Date().toISOString();
    for (const worker of state.workers) {
      if (worker.status === "queued" || worker.status === "running" || worker.status === "verifying") {
        worker.status = "cancelled";
      }
    }
    emitUpdate();
    return cloneRunRecord(state);
  };

  emitUpdate();

  if (input.signal?.aborted) {
    return markCancelled();
  }

  let plannedTasks: SwarmPlannedTask[];
  try {
    if (input.preplannedTasks && input.preplannedTasks.length > 0) {
      plannedTasks = enforceDisjointOwnedPaths(
        input.preplannedTasks.slice(0, maxParallelWorkers),
      );
    } else {
      if (!input.runPlanner) {
        throw new Error("Either preplannedTasks or runPlanner must be provided.");
      }
      const planOutcome = await input.runPlanner({
        goal: input.goal,
        maxWorkers: maxParallelWorkers,
        providerId: input.plannerProviderId,
        model: input.plannerModel,
        signal: input.signal,
      });
      state.totalCostUsd = Number((state.totalCostUsd + (planOutcome.costUsd ?? 0)).toFixed(6));
      plannedTasks = enforceDisjointOwnedPaths(
        parseSwarmPlanJson(planOutcome.rawText, input.goal, maxParallelWorkers),
      );
    }
  } catch (planError) {
    if (input.signal?.aborted) {
      return markCancelled();
    }
    state.status = "failed";
    state.error = planError instanceof Error ? planError.message : String(planError);
    state.completedAt = new Date().toISOString();
    emitUpdate();
    return cloneRunRecord(state);
  }

  if (input.signal?.aborted) {
    return markCancelled();
  }

  state.workers = plannedTasks.map((task, index) => {
    const workerId = `${state.id}-w${index + 1}`;
    return {
      id: workerId,
      role: task.role,
      title: task.title,
      prompt: task.prompt,
      ownedPaths: task.ownedPaths,
      providerId: input.workerProviderId,
      model: input.workerModel,
      worktreeThreadId: `${input.threadId}-${workerId}`,
      worktreePath: null,
      branchName: null,
      status: "queued",
      summary: "",
      verifyPassed: null,
      verifySummary: "",
      diffFilesCount: 0,
      additions: 0,
      deletions: 0,
      costUsd: 0,
      durationMs: 0,
      error: null,
    };
  });
  state.status = "running";
  emitUpdate();

  const patchChunks: Array<{ candidateLabel: string; patchText: string; laneNote: string }> = [];
  let cursor = 0;

  const executeWorkerSlot = async () => {
    while (true) {
      if (input.signal?.aborted) {
        return;
      }
      const currentIndex = cursor;
      cursor += 1;
      const worker = state.workers[currentIndex];
      const task = plannedTasks[currentIndex];
      if (!worker || !task) {
        return;
      }

      const startedAt = performance.now();
      worker.status = "running";
      emitUpdate();

      try {
        const worktree = await input.createWorktree(worker.id);
        worker.worktreeThreadId = worktree.worktreeThreadId;
        worker.worktreePath = worktree.worktreePath;
        worker.branchName = worktree.branchName;
        emitUpdate();

        if (input.signal?.aborted) {
          worker.status = "cancelled";
          emitUpdate();
          return;
        }

        const workerOutcome = await input.runWorker({
          workerId: worker.id,
          task,
          worktreeDirectory: worktree.worktreePath,
          providerId: worker.providerId,
          model: worker.model,
          signal: input.signal,
        });
        worker.summary = workerOutcome.summary;
        worker.costUsd = Number((workerOutcome.costUsd ?? 0).toFixed(6));
        state.totalCostUsd = Number((state.totalCostUsd + worker.costUsd).toFixed(6));

        if (input.signal?.aborted) {
          worker.status = "cancelled";
          emitUpdate();
          return;
        }

        worker.status = "verifying";
        emitUpdate();

        const diffSummary = await input.inspectDiff(worktree.worktreePath);
        worker.diffFilesCount = diffSummary.diffFilesCount;
        worker.additions = diffSummary.additions;
        worker.deletions = diffSummary.deletions;
        const patchedPaths = extractPatchedFilePaths(diffSummary.patchText);
        const outOfLane = findOutOfLanePaths(patchedPaths, worker.ownedPaths);
        const laneNote =
          outOfLane.length > 0 ? ` [out-of-lane: ${outOfLane.join(", ")}]` : "";
        if (diffSummary.patchText.trim().length > 0) {
          patchChunks.push({
            candidateLabel: `Candidate ${currentIndex + 1} (${worker.role})`,
            patchText: diffSummary.patchText,
            laneNote,
          });
        }

        const verifyOutcome = await input.runVerify(worktree.worktreePath);
        worker.verifyPassed = verifyOutcome.passed;
        worker.verifySummary =
          outOfLane.length > 0
            ? `${verifyOutcome.summary} | Out-of-lane edits: ${outOfLane.join(", ")}`
            : verifyOutcome.summary;
        worker.status = verifyOutcome.passed ? "passed" : "failed";
      } catch (workerError) {
        worker.status = input.signal?.aborted ? "cancelled" : "failed";
        worker.verifyPassed = false;
        worker.error = workerError instanceof Error ? workerError.message : String(workerError);
        worker.verifySummary = worker.error;
      } finally {
        worker.durationMs = Number((performance.now() - startedAt).toFixed(1));
        emitUpdate();
      }
    }
  };

  const laneCount = Math.min(maxParallelWorkers, state.workers.length);
  await Promise.all(Array.from({ length: laneCount }, () => executeWorkerSlot()));

  if (input.signal?.aborted) {
    return markCancelled();
  }

  state.status = "verifying";
  emitUpdate();

  const combinedDiff = buildAnonymizedCombinedDiff(patchChunks, 24_000);
  let verifierOutcome: SwarmVerifierOutcome;
  try {
    // Strip author self-summaries and branch metadata so verifier grades diff + checks blindly.
    const blindedWorkers = state.workers.map((worker) => ({
      ...worker,
      summary: "",
      branchName: null,
    }));
    const rawVerifier = await input.runVerifier({
      goal: input.goal,
      workers: blindedWorkers,
      combinedDiff,
      providerId: input.verifierProviderId,
      model: input.verifierModel,
      signal: input.signal,
    });
    state.totalCostUsd = Number((state.totalCostUsd + (rawVerifier.costUsd ?? 0)).toFixed(6));
    verifierOutcome = rawVerifier;
  } catch (verifierError) {
    if (input.signal?.aborted) {
      return markCancelled();
    }
    verifierOutcome = {
      verdict: "fail",
      summary: `Verifier failed: ${verifierError instanceof Error ? verifierError.message : String(verifierError)}`,
    };
  }

  state.verifierVerdict = verifierOutcome.verdict;
  state.verifierSummary = verifierOutcome.summary;
  state.status = "merging";
  emitUpdate();

  const blockedIdSet = new Set(verifierOutcome.blockedWorkerIds ?? []);

  for (const worker of state.workers) {
    const branchLabel = worker.branchName ?? worker.worktreeThreadId;
    if (verifierOutcome.verdict === "fail") {
      worker.status = "blocked";
      if (!worker.error) {
        worker.error = "Blocked by cross-vendor verifier verdict: fail.";
      }
      state.blockedBranches.push(branchLabel);
      continue;
    }
    if (!worker.verifyPassed || blockedIdSet.has(worker.id)) {
      worker.status = "blocked";
      if (!worker.error) {
        worker.error = worker.verifyPassed
          ? "Blocked by cross-vendor verifier."
          : "Blocked because VerifyGate failed.";
      }
      state.blockedBranches.push(branchLabel);
      continue;
    }
    if (worker.diffFilesCount === 0) {
      worker.status = "passed";
      await input.releaseWorktree(worker.worktreeThreadId).catch(() => {});
      continue;
    }
    try {
      await input.mergeWorktree(worker.worktreeThreadId);
      worker.status = "merged";
      state.mergedBranches.push(branchLabel);
      await input.releaseWorktree(worker.worktreeThreadId).catch(() => {});
    } catch (mergeError) {
      worker.status = "blocked";
      worker.error = mergeError instanceof Error ? mergeError.message : String(mergeError);
      state.blockedBranches.push(branchLabel);
    }
  }

  const allClean = state.blockedBranches.length === 0;
  state.status = allClean ? "completed" : "failed";
  state.completedAt = new Date().toISOString();
  emitUpdate();
  return cloneRunRecord(state);
}
