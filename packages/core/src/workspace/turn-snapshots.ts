import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, rmdirSync, rmSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { detectGitRepoRoot } from "./git-ship";
import { type TurnSnapshotResult, decoder } from "./types";

const MAX_SNAPSHOT_UNTRACKED_FILES = 2_500;

export function captureTurnSnapshot(
  workingDirectory: string,
  threadId: string,
  snapshotRoot?: string,
): TurnSnapshotResult | null {
  const repoRoot = detectGitRepoRoot(workingDirectory);
  if (!repoRoot) {
    return null;
  }
  const safeThreadId = threadId.replace(/[^a-zA-Z0-9_-]/g, "_") || "thread";
  const baseDir = snapshotRoot ?? join(homedir(), ".batten", "tmp", "snapshots", safeThreadId);
  const createdAt = new Date().toISOString();

  const untrackedCheck = Bun.spawnSync(
    ["git", "-C", repoRoot, "ls-files", "--others", "--exclude-standard"],
    { stdout: "pipe", stderr: "pipe" },
  );
  const untrackedLines = decoder
    .decode(untrackedCheck.stdout)
    .split(/\r?\n/)
    .filter((line) => line.length > 0);
  if (untrackedLines.length > MAX_SNAPSHOT_UNTRACKED_FILES) {
    return null;
  }

  mkdirSync(baseDir, { recursive: true });
  const tempIndexPath = join(baseDir, `index-${randomUUID()}`);
  const realIndexPath = join(repoRoot, ".git", "index");
  try {
    if (existsSync(realIndexPath)) {
      copyFileSync(realIndexPath, tempIndexPath);
    }
    const envWithTempIndex = { ...process.env, GIT_INDEX_FILE: tempIndexPath };
    const addResult = Bun.spawnSync(["git", "-C", repoRoot, "add", "-A"], {
      env: envWithTempIndex,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (addResult.exitCode === 0) {
      const treeResult = Bun.spawnSync(["git", "-C", repoRoot, "write-tree"], {
        env: envWithTempIndex,
        stdout: "pipe",
        stderr: "pipe",
      });
      const treeSha = decoder.decode(treeResult.stdout).trim();
      if (treeResult.exitCode === 0 && /^[0-9a-f]{40}$/i.test(treeSha)) {
        return {
          ref: `git-tree:${treeSha}`,
          mode: "git-tree",
          createdAt,
        };
      }
    }
  } catch {
    // Fall through to lightweight null if temp index fails.
  } finally {
    try {
      if (existsSync(tempIndexPath)) {
        unlinkSync(tempIndexPath);
      }
    } catch {
      // Ignore temp index cleanup failure.
    }
    try {
      rmdirSync(baseDir);
    } catch {
      // Keep directory if non-empty or concurrently in use.
    }
  }
  return null;
}

export function restoreTurnSnapshot(
  workingDirectory: string,
  ref: string,
  snapshotRoot?: string,
): { restored: boolean; message: string } {
  if (!ref.startsWith("git-tree:")) {
    return { restored: false, message: "Unsupported snapshot reference." };
  }
  const treeSha = ref.slice("git-tree:".length).trim();
  if (!/^[0-9a-f]{40}$/i.test(treeSha)) {
    return { restored: false, message: "Invalid git tree SHA." };
  }
  const repoRoot = detectGitRepoRoot(workingDirectory);
  if (!repoRoot) {
    return { restored: false, message: "Not a Git repository." };
  }
  const baseDir = snapshotRoot ?? join(homedir(), ".batten", "tmp", "snapshots", "restore");
  mkdirSync(baseDir, { recursive: true });
  const tempIndexPath = join(baseDir, `restore-${randomUUID()}`);
  try {
    const envWithTempIndex = { ...process.env, GIT_INDEX_FILE: tempIndexPath };
    const readTree = Bun.spawnSync(["git", "-C", repoRoot, "read-tree", treeSha], {
      env: envWithTempIndex,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (readTree.exitCode !== 0) {
      return { restored: false, message: decoder.decode(readTree.stderr).trim() || "git read-tree failed." };
    }
    const checkout = Bun.spawnSync(
      ["git", "-C", repoRoot, "checkout-index", "-a", "-f"],
      { env: envWithTempIndex, stdout: "pipe", stderr: "pipe" },
    );
    if (checkout.exitCode !== 0) {
      return { restored: false, message: decoder.decode(checkout.stderr).trim() || "git checkout-index failed." };
    }
    const snapshotFilesResult = Bun.spawnSync(
      ["git", "-C", repoRoot, "ls-tree", "-r", "--name-only", treeSha],
      { stdout: "pipe", stderr: "pipe" },
    );
    const snapshotFiles = new Set(
      decoder
        .decode(snapshotFilesResult.stdout)
        .split(/\r?\n/)
        .filter((line) => line.length > 0),
    );
    const currentUntracked = Bun.spawnSync(
      ["git", "-C", repoRoot, "ls-files", "--others", "--exclude-standard"],
      { stdout: "pipe", stderr: "pipe" },
    );
    for (const relPath of decoder.decode(currentUntracked.stdout).split(/\r?\n/)) {
      const trimmed = relPath.trim();
      if (!trimmed || snapshotFiles.has(trimmed)) {
        continue;
      }
      const fullPath = resolve(repoRoot, trimmed);
      if (existsSync(fullPath)) {
        rmSync(fullPath, { force: true });
      }
    }
    return { restored: true, message: `Restored snapshot ${treeSha.slice(0, 8)}.` };
  } catch (restoreError) {
    return {
      restored: false,
      message: restoreError instanceof Error ? restoreError.message : String(restoreError),
    };
  } finally {
    try {
      if (existsSync(tempIndexPath)) {
        unlinkSync(tempIndexPath);
      }
    } catch {
      // Ignore temp index cleanup failure.
    }
    try {
      rmdirSync(baseDir);
    } catch {
      // Keep directory if non-empty or concurrently in use.
    }
  }
}
