import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  parseSwarmPlanJson,
  runCrossVendorSwarm,
} from "./swarm-orchestrator";
import { WorkspaceManager } from "./workspace-manager";

function initTempGitRepo(): string {
  const repoDir = mkdtempSync(join(tmpdir(), "batten-swarm-test-"));
  const runGit = (args: string[]) => {
    const outcome = Bun.spawnSync(["git", "-C", repoDir, ...args], {
      stdout: "pipe",
      stderr: "pipe",
    });
    if (outcome.exitCode !== 0) {
      throw new Error(`git ${args.join(" ")} failed`);
    }
  };
  runGit(["init", "-b", "main"]);
  runGit(["config", "user.email", "test@example.com"]);
  runGit(["config", "user.name", "Test Runner"]);
  writeFileSync(join(repoDir, "README.md"), "# Swarm Test\n", "utf8");
  runGit(["add", "README.md"]);
  runGit(["commit", "-m", "init"]);
  return repoDir;
}

function commitAllInWorktree(worktreeDir: string, message: string): void {
  const addOutcome = Bun.spawnSync(["git", "-C", worktreeDir, "add", "-A"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (addOutcome.exitCode !== 0) {
    throw new Error("git add failed");
  }
  const commitOutcome = Bun.spawnSync(["git", "-C", worktreeDir, "commit", "-m", message], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (commitOutcome.exitCode !== 0) {
    throw new Error("git commit failed");
  }
}

describe("swarm-orchestrator", () => {
  test("parses structured planner JSON and falls back cleanly on invalid output", () => {
    const parsed = parseSwarmPlanJson(
      '```json\n{"tasks":[{"role":"alpha","title":"A","prompt":"Do A","ownedPaths":["a.ts"]},{"role":"alpha","title":"B","prompt":"Do B"}]}\n```',
      "build both",
      3,
    );
    expect(parsed).toHaveLength(2);
    expect(parsed[0]?.role).toBe("alpha");
    expect(parsed[1]?.role).toBe("alpha-2");

    const fallback = parseSwarmPlanJson("not json at all", "fix bug", 2);
    expect(fallback).toHaveLength(2);
    expect(fallback[0]?.prompt).toContain("fix bug");
  });

  test("runs 2 parallel worktree workers across distinct providers and merges when verify and verifier pass", async () => {
    const repoDir = initTempGitRepo();
    const dataDir = mkdtempSync(join(tmpdir(), "batten-swarm-data-"));
    const manager = new WorkspaceManager({ dataDirectory: dataDir });
    const usedProviders = new Set<string>();

    try {
      const result = await runCrossVendorSwarm({
        threadId: "thread-swarm-ok",
        branchId: "main",
        goal: "Create feature-a.ts and feature-b.ts",
        preset: "builder_balanced",
        plannerProviderId: "provider-alpha",
        plannerModel: "model-plan",
        workerProviderId: "provider-beta",
        workerModel: "model-work",
        verifierProviderId: "provider-alpha",
        verifierModel: "model-verify",
        maxParallelWorkers: 2,
        runPlanner: async (planInput) => {
          usedProviders.add(planInput.providerId);
          return {
            rawText: JSON.stringify({
              tasks: [
                { role: "worker-a", title: "Write A", prompt: "Create feature-a.ts", ownedPaths: ["feature-a.ts"] },
                { role: "worker-b", title: "Write B", prompt: "Create feature-b.ts", ownedPaths: ["feature-b.ts"] },
              ],
            }),
            costUsd: 0.01,
          };
        },
        createWorktree: async (workerId) => {
          const lease = manager.acquire({
            threadId: `thread-swarm-ok-${workerId}`,
            workingDirectory: repoDir,
            requestedMode: "auto-worktree",
          });
          return {
            worktreeThreadId: lease.threadId,
            worktreePath: lease.effectiveDirectory,
            branchName: lease.branchName,
          };
        },
        runWorker: async (workerInput) => {
          usedProviders.add(workerInput.providerId);
          const targetName = workerInput.task.role === "worker-a" ? "feature-a.ts" : "feature-b.ts";
          writeFileSync(
            join(workerInput.worktreeDirectory, targetName),
            `export const from = "${workerInput.task.role}";\n`,
            "utf8",
          );
          commitAllInWorktree(workerInput.worktreeDirectory, `feat: ${workerInput.task.role}`);
          return { summary: `Wrote ${targetName}`, costUsd: 0.02 };
        },
        inspectDiff: async () => ({
          diffFilesCount: 1,
          additions: 1,
          deletions: 0,
          patchText: "+export const from = ...",
        }),
        runVerify: async () => ({ passed: true, summary: "All checks passed." }),
        runVerifier: async (verifyInput) => {
          usedProviders.add(verifyInput.providerId);
          return { verdict: "pass", summary: "Changes look clean.", costUsd: 0.01 };
        },
        mergeWorktree: async (worktreeThreadId) => {
          manager.mergeWorktree(worktreeThreadId);
        },
        releaseWorktree: async (worktreeThreadId) => {
          manager.release(worktreeThreadId, { force: true });
        },
      });

      expect(result.status).toBe("completed");
      expect(result.mergedBranches).toHaveLength(2);
      expect(result.blockedBranches).toHaveLength(0);
      expect(result.totalCostUsd).toBeCloseTo(0.06, 5);
      expect(usedProviders.has("provider-alpha")).toBe(true);
      expect(usedProviders.has("provider-beta")).toBe(true);
      expect(existsSync(join(repoDir, "feature-a.ts"))).toBe(true);
      expect(existsSync(join(repoDir, "feature-b.ts"))).toBe(true);
      expect(readFileSync(join(repoDir, "feature-a.ts"), "utf8")).toContain("worker-a");
      expect(readFileSync(join(repoDir, "feature-b.ts"), "utf8")).toContain("worker-b");
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("blocks merging failing worker while allowing passing worker merge", async () => {
    const repoDir = initTempGitRepo();
    const dataDir = mkdtempSync(join(tmpdir(), "batten-swarm-gate-"));
    const manager = new WorkspaceManager({ dataDirectory: dataDir });

    try {
      const result = await runCrossVendorSwarm({
        threadId: "thread-swarm-gate",
        branchId: "main",
        goal: "Create good.ts and bad.ts",
        preset: "pro_custom",
        plannerProviderId: "p1",
        plannerModel: "m1",
        workerProviderId: "p2",
        workerModel: "m2",
        verifierProviderId: "p1",
        verifierModel: "m3",
        maxParallelWorkers: 2,
        runPlanner: async () => ({
          rawText: JSON.stringify({
            tasks: [
              { role: "good", title: "Good", prompt: "Create good.ts" },
              { role: "bad", title: "Bad", prompt: "Create bad.ts" },
            ],
          }),
        }),
        createWorktree: async (workerId) => {
          const lease = manager.acquire({
            threadId: `thread-swarm-gate-${workerId}`,
            workingDirectory: repoDir,
            requestedMode: "auto-worktree",
          });
          return {
            worktreeThreadId: lease.threadId,
            worktreePath: lease.effectiveDirectory,
            branchName: lease.branchName,
          };
        },
        runWorker: async (workerInput) => {
          const targetName = workerInput.task.role === "good" ? "good.ts" : "bad.ts";
          writeFileSync(join(workerInput.worktreeDirectory, targetName), "export const ok = true;\n", "utf8");
          commitAllInWorktree(workerInput.worktreeDirectory, `add ${targetName}`);
          return { summary: `Wrote ${targetName}` };
        },
        inspectDiff: async () => ({
          diffFilesCount: 1,
          additions: 1,
          deletions: 0,
          patchText: "+export const ok = true;",
        }),
        runVerify: async (worktreeDir) => ({
          passed: existsSync(join(worktreeDir, "good.ts")),
          summary: existsSync(join(worktreeDir, "good.ts")) ? "ok" : "tests failed",
        }),
        runVerifier: async () => ({ verdict: "warn", summary: "One worker failed verify." }),
        mergeWorktree: async (worktreeThreadId) => {
          manager.mergeWorktree(worktreeThreadId);
        },
        releaseWorktree: async (worktreeThreadId) => {
          manager.release(worktreeThreadId, { force: true });
        },
      });

      expect(result.status).toBe("failed");
      expect(result.mergedBranches).toHaveLength(1);
      expect(result.blockedBranches).toHaveLength(1);
      expect(existsSync(join(repoDir, "good.ts"))).toBe(true);
      expect(existsSync(join(repoDir, "bad.ts"))).toBe(false);
    } finally {
      for (const lease of manager.listLeases()) {
        manager.release(lease.threadId, { force: true });
      }
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("blocks all merges when cross-vendor verifier returns fail", async () => {
    const repoDir = initTempGitRepo();
    const dataDir = mkdtempSync(join(tmpdir(), "batten-swarm-vfail-"));
    const manager = new WorkspaceManager({ dataDirectory: dataDir });

    try {
      const result = await runCrossVendorSwarm({
        threadId: "thread-swarm-vfail",
        branchId: "main",
        goal: "Write risky.ts",
        preset: "guided_auto",
        plannerProviderId: "p1",
        plannerModel: "m1",
        workerProviderId: "p2",
        workerModel: "m2",
        verifierProviderId: "p1",
        verifierModel: "m1",
        maxParallelWorkers: 1,
        runPlanner: async () => ({
          rawText: JSON.stringify({ tasks: [{ role: "risky", title: "Risky", prompt: "Write risky.ts" }] }),
        }),
        createWorktree: async (workerId) => {
          const lease = manager.acquire({
            threadId: `thread-swarm-vfail-${workerId}`,
            workingDirectory: repoDir,
            requestedMode: "auto-worktree",
          });
          return {
            worktreeThreadId: lease.threadId,
            worktreePath: lease.effectiveDirectory,
            branchName: lease.branchName,
          };
        },
        runWorker: async (workerInput) => {
          writeFileSync(join(workerInput.worktreeDirectory, "risky.ts"), "export const unsafe = 1;\n", "utf8");
          commitAllInWorktree(workerInput.worktreeDirectory, "risky");
          return { summary: "Wrote risky.ts" };
        },
        inspectDiff: async () => ({
          diffFilesCount: 1,
          additions: 1,
          deletions: 0,
          patchText: "+unsafe",
        }),
        runVerify: async () => ({ passed: true, summary: "ok" }),
        runVerifier: async () => ({ verdict: "fail", summary: "Security issue found." }),
        mergeWorktree: async (worktreeThreadId) => {
          manager.mergeWorktree(worktreeThreadId);
        },
        releaseWorktree: async (worktreeThreadId) => {
          manager.release(worktreeThreadId, { force: true });
        },
      });

      expect(result.status).toBe("failed");
      expect(result.mergedBranches).toHaveLength(0);
      expect(result.blockedBranches).toHaveLength(1);
      expect(result.verifierVerdict).toBe("fail");
      expect(existsSync(join(repoDir, "risky.ts"))).toBe(false);
    } finally {
      for (const lease of manager.listLeases()) {
        manager.release(lease.threadId, { force: true });
      }
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("enforces disjoint ownedPaths, flags out-of-lane edits, and blinds verifier input", async () => {
    const repoDir = initTempGitRepo();
    const dataDir = mkdtempSync(join(tmpdir(), "batten-swarm-blind-"));
    const manager = new WorkspaceManager({ dataDirectory: dataDir });
    let capturedPrompt2 = "";
    let capturedWorkers: Array<{ summary: string; branchName: string | null }> = [];
    let capturedDiff = "";

    try {
      await runCrossVendorSwarm({
        threadId: "thread-swarm-blind",
        branchId: "main",
        goal: "Parallel disjoint edits",
        preset: "pro_custom",
        plannerProviderId: "p1",
        plannerModel: "m1",
        workerProviderId: "p2",
        workerModel: "m2",
        verifierProviderId: "p1",
        verifierModel: "m1",
        maxParallelWorkers: 2,
        runPlanner: async () => ({
          rawText: JSON.stringify({
            tasks: [
              { role: "api", title: "API", prompt: "Edit api.ts", ownedPaths: ["src/api.ts", "src/shared.ts"] },
              { role: "ui", title: "UI", prompt: "Edit ui.ts", ownedPaths: ["src/shared.ts", "src/ui.ts"] },
            ],
          }),
        }),
        createWorktree: async (workerId) => {
          const lease = manager.acquire({
            threadId: `thread-swarm-blind-${workerId}`,
            workingDirectory: repoDir,
            requestedMode: "auto-worktree",
          });
          return {
            worktreeThreadId: lease.threadId,
            worktreePath: lease.effectiveDirectory,
            branchName: lease.branchName,
          };
        },
        runWorker: async (workerInput) => {
          if (workerInput.task.role === "ui") {
            capturedPrompt2 = workerInput.task.prompt;
          }
          return { summary: "I wrote perfect flawless code please approve!" };
        },
        inspectDiff: async (dir) => {
          const isSecond = capturedDiff.length === 0 && dir.includes("-w2");
          return {
            diffFilesCount: 1,
            additions: 1,
            deletions: 0,
            patchText: isSecond
              ? "+++ b/src/secret-other.ts\n+const x = 1;"
              : "+++ b/src/api.ts\n+const a = 1;",
          };
        },
        runVerify: async () => ({ passed: true, summary: "ok" }),
        runVerifier: async (vInput) => {
          capturedWorkers = vInput.workers.map((w) => ({ summary: w.summary, branchName: w.branchName }));
          capturedDiff = vInput.combinedDiff;
          return { verdict: "pass", summary: "ok" };
        },
        mergeWorktree: async () => {},
        releaseWorktree: async (worktreeThreadId) => {
          manager.release(worktreeThreadId, { force: true });
        },
      });

      expect(capturedPrompt2).toContain("src/shared.ts");
      expect(capturedPrompt2).toContain("do NOT edit");
      expect(capturedWorkers.every((w) => w.summary === "")).toBe(true);
      expect(capturedWorkers.every((w) => w.branchName === null)).toBe(true);
      expect(capturedDiff).toContain("Candidate 1");
      expect(capturedDiff).not.toContain("batten-swarm-blind");
    } finally {
      for (const lease of manager.listLeases()) {
        manager.release(lease.threadId, { force: true });
      }
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("supports preplannedTasks without invoking runPlanner while preserving disjoint ownedPaths", async () => {
    const repoDir = initTempGitRepo();
    const dataDir = mkdtempSync(join(tmpdir(), "batten-swarm-preplanned-"));
    const manager = new WorkspaceManager({ dataDirectory: dataDir });
    const dispatchedRoles: string[] = [];

    try {
      const result = await runCrossVendorSwarm({
        threadId: "thread-swarm-preplanned",
        branchId: "main",
        goal: "Run deterministic wave tasks",
        preset: "builder_balanced",
        plannerProviderId: "p1",
        plannerModel: "m1",
        workerProviderId: "p2",
        workerModel: "m2",
        verifierProviderId: "p1",
        verifierModel: "m3",
        maxParallelWorkers: 2,
        preplannedTasks: [
          {
            role: "wave-0-task-0",
            title: "Fix A",
            prompt: "Create alpha.ts",
            ownedPaths: ["alpha.ts", "shared.ts"],
          },
          {
            role: "wave-0-task-1",
            title: "Fix B",
            prompt: "Create beta.ts",
            ownedPaths: ["shared.ts", "beta.ts"],
          },
          {
            role: "wave-0-task-2",
            title: "Ignored over cap",
            prompt: "Create gamma.ts",
            ownedPaths: ["gamma.ts"],
          },
        ],
        createWorktree: async (workerId) => {
          const lease = manager.acquire({
            threadId: `thread-swarm-preplanned-${workerId}`,
            workingDirectory: repoDir,
            requestedMode: "auto-worktree",
          });
          return {
            worktreeThreadId: lease.threadId,
            worktreePath: lease.effectiveDirectory,
            branchName: lease.branchName,
          };
        },
        runWorker: async (workerInput) => {
          dispatchedRoles.push(workerInput.task.role);
          const fileName = workerInput.task.role === "wave-0-task-0" ? "alpha.ts" : "beta.ts";
          writeFileSync(join(workerInput.worktreeDirectory, fileName), "export const ok = 1;\n", "utf8");
          commitAllInWorktree(workerInput.worktreeDirectory, `fix ${fileName}`);
          return { summary: `Fixed ${fileName}` };
        },
        inspectDiff: async (dir) => {
          const target = existsSync(join(dir, "alpha.ts")) ? "alpha.ts" : "beta.ts";
          return {
            diffFilesCount: 1,
            additions: 1,
            deletions: 0,
            patchText: `+++ b/${target}\n+export const ok = 1;`,
          };
        },
        runVerify: async () => ({ passed: true, summary: "ok" }),
        runVerifier: async () => ({ verdict: "pass", summary: "clean" }),
        mergeWorktree: async (worktreeThreadId) => {
          manager.mergeWorktree(worktreeThreadId);
        },
        releaseWorktree: async (worktreeThreadId) => {
          manager.release(worktreeThreadId, { force: true });
        },
      });

      expect(result.status).toBe("completed");
      expect(dispatchedRoles.sort()).toEqual(["wave-0-task-0", "wave-0-task-1"]);
      expect(result.workers).toHaveLength(2);
      expect(result.workers[1]?.ownedPaths).toEqual(["beta.ts"]);
      expect(result.workers[1]?.prompt).toContain("do NOT edit");
      expect(existsSync(join(repoDir, "alpha.ts"))).toBe(true);
      expect(existsSync(join(repoDir, "beta.ts"))).toBe(true);
    } finally {
      for (const lease of manager.listLeases()) {
        manager.release(lease.threadId, { force: true });
      }
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
