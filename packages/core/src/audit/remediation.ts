import { resolve } from "node:path";
import type {
  AuditFindingRecord,
  AuditFindingStatus,
  AuditSnapshot,
  AuditWaveCriticVerdict,
  AuditWaveRecord,
  StaticCheckFinding,
  SwarmPreset,
  SwarmRunRecord,
} from "@batten/protocol";
import {
  runCrossVendorCritic,
  type CriticExecutionAdapter,
  type CriticReviewResult,
} from "../critic-review";
import {
  runCrossVendorSwarm,
  type RunCrossVendorSwarmInput,
} from "../swarm-orchestrator";
import type { TraceBus } from "../trace-bus";
import { runVerifyGate } from "../verify-gate";
import { collectRepoInventoryFallback } from "./inventory";
import { runStaticAuditChecks } from "./static-checks";
import { partitionFindingsIntoWaves } from "./waves";

export interface AuditFindingTransitionUpdate {
  findingId: string;
  status: AuditFindingStatus;
  swarmId?: string | null;
  waveIndex?: number | null;
  reopenedReason?: string | null;
}

export interface RunAuditRemediationWavesInput {
  runId: string;
  threadId: string;
  branchId: string;
  workingDirectory: string;
  findings: AuditFindingRecord[];
  preset?: SwarmPreset;
  plannerProviderId: string;
  plannerModel: string;
  workerProviderId: string;
  workerModel: string;
  verifierProviderId: string;
  verifierModel: string;
  maxParallelWorkers?: number;
  baselineStaticFindings?: StaticCheckFinding[];
  signal?: AbortSignal;
  createWorktree: RunCrossVendorSwarmInput["createWorktree"];
  runWorker: RunCrossVendorSwarmInput["runWorker"];
  inspectDiff: RunCrossVendorSwarmInput["inspectDiff"];
  mergeWorktree: RunCrossVendorSwarmInput["mergeWorktree"];
  releaseWorktree: RunCrossVendorSwarmInput["releaseWorktree"];
  runVerify?: RunCrossVendorSwarmInput["runVerify"];
  criticAdapter?: CriticExecutionAdapter;
  runCritic?: (input: {
    goal: string;
    combinedDiff: string;
    verifyOutput: string;
    workingDirectory: string;
  }) => Promise<CriticReviewResult>;
  runPostSnapshot?: (workingDirectory: string) => Promise<AuditSnapshot>;
  onFindingsTransition?: (updates: AuditFindingTransitionUpdate[]) => void | Promise<void>;
  onWaveUpdate?: (wave: AuditWaveRecord, waves: AuditWaveRecord[]) => void | Promise<void>;
  onSwarmUpdate?: (swarm: SwarmRunRecord, waveIndex: number) => void;
  traceBus?: TraceBus | null;
}

export interface RunAuditRemediationWavesResult {
  status: "completed" | "failed" | "cancelled";
  waves: AuditWaveRecord[];
  findings: AuditFindingRecord[];
  postSnapshot: AuditSnapshot | null;
  totalCostUsd: number;
}

function normalizePath(raw: string): string {
  return raw.trim().replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "").toLowerCase();
}

function pathMatchesOwned(candidatePath: string | null | undefined, ownedPaths: string[]): boolean {
  if (!candidatePath) return false;
  const norm = normalizePath(candidatePath);
  if (!norm) return false;
  return ownedPaths.some((ownedRaw) => {
    const owned = normalizePath(ownedRaw);
    if (!owned) return false;
    return norm === owned || owned === "." || norm.startsWith(`${owned}/`) || owned.startsWith(`${norm}/`);
  });
}

function staticFindingSignature(sf: StaticCheckFinding): string {
  return `${sf.tool}\0${normalizePath(sf.file ?? "")}\0${sf.code ?? ""}\0${sf.message.trim()}`;
}

async function defaultPostSnapshot(
  workingDirectory: string,
  traceBus?: TraceBus | null,
  threadId?: string,
  branchId?: string,
): Promise<AuditSnapshot> {
  const rootDir = resolve(workingDirectory);
  const inventory = collectRepoInventoryFallback(rootDir);
  const staticChecks = await runStaticAuditChecks(rootDir, {
    inventory,
    traceBus,
    threadId,
    branchId,
  });
  return {
    capturedAt: new Date().toISOString(),
    workingDirectory: rootDir.replaceAll("\\", "/"),
    source: "fallback",
    inventory,
    staticChecks,
  };
}

export async function runAuditRemediationWaves(
  input: RunAuditRemediationWavesInput,
): Promise<RunAuditRemediationWavesResult> {
  const findingMap = new Map<string, AuditFindingRecord>(
    input.findings.map((f) => [f.id, { ...f, ownedPaths: [...f.ownedPaths], lenses: [...f.lenses], reportedBy: [...f.reportedBy] }]),
  );
  const plannedWaves = partitionFindingsIntoWaves(input.findings, {
    maxParallelWorkers: input.maxParallelWorkers,
  });

  if (plannedWaves.length === 0) {
    return {
      status: "completed",
      waves: [],
      findings: Array.from(findingMap.values()),
      postSnapshot: null,
      totalCostUsd: 0,
    };
  }

  const waves: AuditWaveRecord[] = plannedWaves.map((pw) => ({
    waveIndex: pw.waveIndex,
    status: "queued",
    swarmId: null,
    findingIds: [...pw.findingIds],
    ownedPaths: [...pw.ownedPaths],
    verifiedIds: [],
    reopenedIds: [],
    verifyPassed: null,
    criticVerdict: null,
    summary: `Queued (${pw.tasks.length} task(s), ${pw.findingIds.length} finding(s))`,
  }));

  const applyTransitions = async (updates: AuditFindingTransitionUpdate[]) => {
    if (updates.length === 0) return;
    const nowIso = new Date().toISOString();
    for (const u of updates) {
      const rec = findingMap.get(u.findingId);
      if (!rec) continue;
      rec.status = u.status;
      if (u.swarmId !== undefined) rec.swarmId = u.swarmId;
      if (u.waveIndex !== undefined) rec.waveIndex = u.waveIndex;
      if (u.reopenedReason !== undefined) rec.reopenedReason = u.reopenedReason;
      rec.updatedAt = nowIso;
    }
    await input.onFindingsTransition?.(updates);
  };

  let totalCostUsd = 0;
  let wasCancelled = false;

  for (const pw of plannedWaves) {
    const wave = waves[pw.waveIndex]!;
    if (input.signal?.aborted) {
      wasCancelled = true;
      wave.status = "failed";
      wave.summary = "Cancelled before wave execution.";
      await input.onWaveUpdate?.({ ...wave }, waves.map((w) => ({ ...w })));
      break;
    }

    const swarmId = `swarm-${input.runId}-w${pw.waveIndex}`;
    const roleToFindingIds = new Map<string, string[]>(
      pw.tasks.map((t) => [t.role, [...t.findingIds]]),
    );

    wave.status = "running";
    wave.swarmId = swarmId;
    wave.summary = `Running ${pw.tasks.length} worker(s)`;
    await applyTransitions(
      pw.findingIds.map((findingId) => ({
        findingId,
        status: "fixing",
        swarmId,
        waveIndex: pw.waveIndex,
        reopenedReason: null,
      })),
    );
    await input.onWaveUpdate?.({ ...wave }, waves.map((w) => ({ ...w })));

    let lastCriticVerdict: AuditWaveCriticVerdict | null = null;
    const waveGoal = `Remediate audit wave ${pw.waveIndex + 1} (${pw.findingIds.length} findings)`;

    const runVerify =
      input.runVerify ??
      (async (worktreeDirectory: string) => {
        const report = await runVerifyGate({
          workingDirectory: worktreeDirectory,
          autoDetect: true,
          traceBus: input.traceBus,
          threadId: input.threadId,
          branchId: input.branchId,
        });
        const summary =
          report.commandOutcomes.map((c) => c.summary).join("; ") ||
          (report.passed ? "VerifyGate passed." : "VerifyGate failed.");
        return { passed: report.passed, summary };
      });

    const runVerifier: RunCrossVendorSwarmInput["runVerifier"] = async (vInput) => {
      wave.status = "verifying";
      await input.onWaveUpdate?.({ ...wave }, waves.map((w) => ({ ...w })));

      const eligibleWorkers = vInput.workers.filter(
        (w) => w.verifyPassed === true && w.diffFilesCount > 0,
      );
      if (eligibleWorkers.length === 0 || vInput.combinedDiff.trim().length === 0) {
        lastCriticVerdict = "skipped";
        return { verdict: "pass", summary: "No verified diffs to review." };
      }

      const verifyOutput = vInput.workers
        .map((w) => `${w.role}: ${w.verifySummary}`)
        .filter((line) => line.trim().length > 0)
        .join("\n");

      let criticResult: CriticReviewResult;
      if (input.runCritic) {
        criticResult = await input.runCritic({
          goal: vInput.goal,
          combinedDiff: vInput.combinedDiff,
          verifyOutput,
          workingDirectory: input.workingDirectory,
        });
      } else if (input.criticAdapter) {
        criticResult = await runCrossVendorCritic({
          workingDirectory: input.workingDirectory,
          goal: vInput.goal,
          adapter: input.criticAdapter,
          profileId: vInput.providerId,
          model: vInput.model,
          diffOverride: vInput.combinedDiff,
          verifyOutput,
          traceBus: input.traceBus,
          threadId: input.threadId,
          branchId: input.branchId,
        });
      } else {
        lastCriticVerdict = "skipped";
        return { verdict: "pass", summary: "No critic adapter configured; skipped." };
      }

      lastCriticVerdict = criticResult.verdict;
      if (criticResult.verdict === "clean" || criticResult.verdict === "skipped") {
        return { verdict: "pass", summary: criticResult.summary };
      }
      if (criticResult.verdict === "error") {
        return {
          verdict: "fail",
          summary: criticResult.error || criticResult.summary || "Critic execution error.",
        };
      }

      // criticResult.verdict === "bug"
      const blockedWorkerIds = new Set<string>();
      for (const cf of criticResult.findings) {
        if (!cf.file) continue;
        for (const worker of vInput.workers) {
          if (pathMatchesOwned(cf.file, worker.ownedPaths)) {
            blockedWorkerIds.add(worker.id);
          }
        }
      }
      if (blockedWorkerIds.size > 0) {
        return {
          verdict: "warn",
          summary: criticResult.summary,
          blockedWorkerIds: Array.from(blockedWorkerIds),
        };
      }
      return {
        verdict: "fail",
        summary: criticResult.summary,
      };
    };

    const swarmResult = await runCrossVendorSwarm({
      id: swarmId,
      threadId: input.threadId,
      branchId: input.branchId,
      goal: waveGoal,
      preset: input.preset ?? "builder_balanced",
      plannerProviderId: input.plannerProviderId,
      plannerModel: input.plannerModel,
      workerProviderId: input.workerProviderId,
      workerModel: input.workerModel,
      verifierProviderId: input.verifierProviderId,
      verifierModel: input.verifierModel,
      maxParallelWorkers: pw.preplannedTasks.length,
      preplannedTasks: pw.preplannedTasks,
      signal: input.signal,
      onUpdate: (snap) => input.onSwarmUpdate?.(snap, pw.waveIndex),
      createWorktree: input.createWorktree,
      runWorker: input.runWorker,
      inspectDiff: input.inspectDiff,
      runVerify,
      runVerifier,
      mergeWorktree: input.mergeWorktree,
      releaseWorktree: input.releaseWorktree,
    });

    totalCostUsd = Number((totalCostUsd + swarmResult.totalCostUsd).toFixed(6));

    const transitions: AuditFindingTransitionUpdate[] = [];
    for (const worker of swarmResult.workers) {
      const fids = roleToFindingIds.get(worker.role) ?? [];
      if (worker.status === "merged") {
        wave.verifiedIds.push(...fids);
        for (const findingId of fids) {
          transitions.push({
            findingId,
            status: "verified",
            swarmId,
            waveIndex: pw.waveIndex,
            reopenedReason: null,
          });
        }
      } else {
        const reason =
          worker.error ||
          (worker.diffFilesCount === 0
            ? "No changes produced by worker."
            : worker.verifySummary || `Worker ended with status ${worker.status}.`);
        wave.reopenedIds.push(...fids);
        for (const findingId of fids) {
          transitions.push({
            findingId,
            status: "reopened",
            swarmId,
            waveIndex: pw.waveIndex,
            reopenedReason: reason,
          });
        }
      }
    }

    await applyTransitions(transitions);

    wave.verifyPassed =
      swarmResult.workers.length > 0 && swarmResult.workers.every((w) => w.verifyPassed === true);
    wave.criticVerdict = lastCriticVerdict;
    if (swarmResult.status === "cancelled") {
      wasCancelled = true;
      wave.status = "failed";
      wave.summary = "Wave cancelled.";
      await input.onWaveUpdate?.({ ...wave }, waves.map((w) => ({ ...w })));
      break;
    }

    wave.status =
      swarmResult.status === "completed" && wave.reopenedIds.length === 0 ? "completed" : "failed";
    wave.summary = `Verified ${wave.verifiedIds.length}, reopened ${wave.reopenedIds.length}`;
    await input.onWaveUpdate?.({ ...wave }, waves.map((w) => ({ ...w })));
  }

  let postSnapshot: AuditSnapshot | null = null;
  if (!wasCancelled) {
    postSnapshot = input.runPostSnapshot
      ? await input.runPostSnapshot(input.workingDirectory)
      : await defaultPostSnapshot(
          input.workingDirectory,
          input.traceBus,
          input.threadId,
          input.branchId,
        );

    const baselineSignatures = new Set(
      (input.baselineStaticFindings ?? []).map(staticFindingSignature),
    );
    const postStaticFindings = postSnapshot.staticChecks.findings;
    const reopenUpdates: AuditFindingTransitionUpdate[] = [];
    const reopenedSet = new Set<string>();

    for (const finding of findingMap.values()) {
      if (finding.status !== "verified") continue;
      const findingFile = normalizePath(finding.file);

      const stillFailingOrRegressed = postStaticFindings.some((sf) => {
        if (sf.severity === "info") return false;
        const sfFile = normalizePath(sf.file ?? "");
        const sig = staticFindingSignature(sf);
        const sameSpot =
          sfFile === findingFile &&
          (sf.line === null || Math.abs(sf.line - finding.line) <= 3) &&
          (finding.source !== "ai_worker" ||
            sf.severity === "error" ||
            !baselineSignatures.has(sig));
        if (sameSpot) return true;

        const isNewRegression =
          sf.severity === "error" &&
          !baselineSignatures.has(sig) &&
          pathMatchesOwned(sf.file, finding.ownedPaths);
        return isNewRegression;
      });

      if (stillFailingOrRegressed) {
        reopenedSet.add(finding.id);
        reopenUpdates.push({
          findingId: finding.id,
          status: "reopened",
          reopenedReason: "Still failing in final deterministic verification snapshot",
        });
      }
    }

    if (reopenUpdates.length > 0) {
      await applyTransitions(reopenUpdates);
      for (const wave of waves) {
        const moved = wave.verifiedIds.filter((id) => reopenedSet.has(id));
        if (moved.length > 0) {
          wave.verifiedIds = wave.verifiedIds.filter((id) => !reopenedSet.has(id));
          for (const id of moved) {
            if (!wave.reopenedIds.includes(id)) wave.reopenedIds.push(id);
          }
          wave.status = "failed";
          wave.summary = `Verified ${wave.verifiedIds.length}, reopened ${wave.reopenedIds.length} (post-snapshot)`;
        }
      }
    }
  }

  const allFindings = Array.from(findingMap.values());
  const anyReopenedOrFailed =
    waves.some((w) => w.status === "failed" || w.reopenedIds.length > 0) ||
    allFindings.some((f) => f.status === "reopened");

  return {
    status: wasCancelled ? "cancelled" : anyReopenedOrFailed ? "failed" : "completed",
    waves,
    findings: allFindings,
    postSnapshot,
    totalCostUsd,
  };
}
