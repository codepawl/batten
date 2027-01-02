import { lstatSync, readdirSync, rmSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { detectGitRepoRoot } from "@batten/core";
import type { AuditInventory } from "@batten/protocol";

const NON_GIT_SKIP_DIRS = new Set([
  ".git",
  ".batten",
  "node_modules",
  "dist",
  "target",
  ".next",
  ".worktrees",
]);

export interface WorkspaceBaseline {
  isGitRepo: boolean;
  repoRoot: string | null;
  gitStatus: Map<string, string>;
  fileStats: Map<string, string>;
}

function statSignature(absPath: string): string | null {
  try {
    const st = lstatSync(absPath);
    return st.isDirectory() ? null : `${st.size}:${Math.trunc(st.mtimeMs)}`;
  } catch {
    return null;
  }
}

function captureGitStatusMap(repoRoot: string): Map<string, string> {
  const result = new Map<string, string>();
  const proc = Bun.spawnSync(["git", "-C", repoRoot, "status", "--porcelain", "-uall"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) return result;
  for (const rawLine of new TextDecoder().decode(proc.stdout).split(/\r?\n/)) {
    if (rawLine.length < 4) continue;
    const statusCode = rawLine.slice(0, 2);
    let relPath = rawLine.slice(3).trim();
    const renameArrow = relPath.indexOf(" -> ");
    if (renameArrow >= 0) relPath = relPath.slice(renameArrow + 4).trim();
    relPath = relPath.replace(/^"|"$/g, "").replaceAll("\\", "/");
    if (relPath) result.set(relPath, statusCode);
  }
  return result;
}

function walkWorkspaceStatMap(rootDir: string, maxFiles = 5000): Map<string, string> {
  const resolvedRoot = resolve(rootDir);
  const stats = new Map<string, string>();
  const stack = [resolvedRoot];
  let visited = 0;

  while (stack.length > 0 && visited < maxFiles) {
    const current = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (visited >= maxFiles) break;
      const absPath = join(current, entry.name);
      if (entry.isDirectory()) {
        if (!NON_GIT_SKIP_DIRS.has(entry.name)) stack.push(absPath);
        continue;
      }
      if (!entry.isFile() && !entry.isSymbolicLink()) continue;
      const sig = statSignature(absPath);
      if (sig) {
        stats.set(relative(resolvedRoot, absPath).replaceAll("\\", "/"), sig);
        visited += 1;
      }
    }
  }
  return stats;
}

export function captureWorkspaceBaseline(
  workingDirectory: string,
  inventory: AuditInventory,
): WorkspaceBaseline {
  const resolvedDir = resolve(workingDirectory);
  const repoRoot = detectGitRepoRoot(resolvedDir);
  if (repoRoot) {
    const gitStatus = captureGitStatusMap(repoRoot);
    const fileStats = new Map<string, string>();
    for (const file of inventory.files) {
      const abs = resolve(resolvedDir, file.path);
      const sig = statSignature(abs);
      if (sig) fileStats.set(relative(repoRoot, abs).replaceAll("\\", "/"), sig);
    }
    for (const rel of gitStatus.keys()) {
      const sig = statSignature(resolve(repoRoot, rel));
      if (sig) fileStats.set(rel, sig);
    }
    return { isGitRepo: true, repoRoot, gitStatus, fileStats };
  }
  return {
    isGitRepo: false,
    repoRoot: null,
    gitStatus: new Map(),
    fileStats: walkWorkspaceStatMap(resolvedDir),
  };
}

export function checkAndRevertWorkspaceMutations(
  workingDirectory: string,
  baseline: WorkspaceBaseline,
): boolean {
  const resolvedDir = resolve(workingDirectory);
  if (baseline.isGitRepo && baseline.repoRoot) {
    const repoRoot = baseline.repoRoot;
    const currentStatus = captureGitStatusMap(repoRoot);
    const mutated = new Set<string>();
    for (const [relPath, statusCode] of currentStatus) {
      const currentSig = statSignature(resolve(repoRoot, relPath));
      if (
        baseline.gitStatus.get(relPath) !== statusCode ||
        currentSig !== baseline.fileStats.get(relPath)
      ) {
        mutated.add(relPath);
      }
    }
    for (const [relPath, baseSig] of baseline.fileStats) {
      if (!mutated.has(relPath) && statSignature(resolve(repoRoot, relPath)) !== baseSig) {
        mutated.add(relPath);
      }
    }
    if (mutated.size === 0) return false;
    for (const relPath of mutated) {
      if (baseline.gitStatus.has(relPath)) continue;
      if (currentStatus.get(relPath) === "??") {
        try {
          rmSync(resolve(repoRoot, relPath), { recursive: true, force: true });
        } catch {
          // Best-effort cleanup of newly created untracked file.
        }
      } else {
        Bun.spawnSync(["git", "-C", repoRoot, "checkout", "--", relPath], {
          stdout: "pipe",
          stderr: "pipe",
        });
      }
    }
    return true;
  }

  const currentStats = walkWorkspaceStatMap(resolvedDir);
  const mutated: string[] = [];
  for (const [relPath, sig] of currentStats) {
    if (baseline.fileStats.get(relPath) !== sig) mutated.push(relPath);
  }
  for (const relPath of baseline.fileStats.keys()) {
    if (!currentStats.has(relPath)) mutated.push(relPath);
  }
  for (const relPath of mutated) {
    if (!baseline.fileStats.has(relPath)) {
      try {
        rmSync(resolve(resolvedDir, relPath), { recursive: true, force: true });
      } catch {
        // Best-effort cleanup.
      }
    }
  }
  return mutated.length > 0;
}
