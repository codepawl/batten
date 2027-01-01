import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TraceBus } from "./trace-bus";
import {
  captureTurnSnapshot,
  collectLiveDiff,
  collectLiveDiffAsync,
  invalidateLiveDiffCache,
  WORKTREE_DIR_NAME,
  WorkspaceManager,
} from "./workspace-manager";

function initTempGitRepo(): string {
  const repoDir = mkdtempSync(join(tmpdir(), "batten-ws-git-"));
  const runGit = (args: string[]) => {
    const result = Bun.spawnSync(["git", "-C", repoDir, ...args], {
      stdout: "pipe",
      stderr: "pipe",
    });
    if (result.exitCode !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(result.stderr)}`);
    }
  };
  runGit(["init"]);
  runGit(["config", "user.email", "test@example.com"]);
  runGit(["config", "user.name", "Test User"]);
  writeFileSync(join(repoDir, "README.md"), "# demo\n", "utf8");
  runGit(["add", "README.md"]);
  runGit(["commit", "-m", "init"]);
  return repoDir;
}

describe("WorkspaceManager", () => {
  test("defaults Git threads to direct, requires explicit auto-worktree, and excludes .worktrees in git info/exclude", () => {
    const repoDir = initTempGitRepo();
    const dataDir = mkdtempSync(join(tmpdir(), "batten-ws-data-"));
    const traceBus = new TraceBus();
    const manager = new WorkspaceManager({ dataDirectory: dataDir, traceBus });
    try {
      const firstLease = manager.acquire({ threadId: "thread-one", workingDirectory: repoDir });
      expect(firstLease.mode).toBe("direct");
      expect(firstLease.worktreePath).toBeNull();

      // Second concurrent thread without requestedMode also defaults to direct (Q1).
      const secondDirect = manager.acquire({ threadId: "thread-two-direct", workingDirectory: repoDir });
      expect(secondDirect.mode).toBe("direct");
      expect(secondDirect.worktreePath).toBeNull();

      // Explicit auto-worktree creates isolated worktree and idempotently adds the worktree dir to .git/info/exclude.
      const worktreeExcludeEntry = `${WORKTREE_DIR_NAME}/`;
      const secondLease = manager.acquire({
        threadId: "thread-two",
        workingDirectory: repoDir,
        requestedMode: "auto-worktree",
      });
      expect(secondLease.mode).toBe("auto-worktree");
      expect(secondLease.worktreePath).not.toBeNull();
      expect(existsSync(secondLease.effectiveDirectory)).toBe(true);

      const excludePath = join(repoDir, ".git", "info", "exclude");
      expect(existsSync(excludePath)).toBe(true);
      const excludeContent = readFileSync(excludePath, "utf8");
      expect(excludeContent).toContain(worktreeExcludeEntry);

      const porcelainStatus = new TextDecoder().decode(
        Bun.spawnSync(["git", "-C", repoDir, "status", "--porcelain"], { stdout: "pipe" }).stdout,
      );
      expect(porcelainStatus).not.toContain(".worktrees");

      // Dirty worktree must be preserved on non-force release.
      writeFileSync(join(secondLease.effectiveDirectory, "dirty.txt"), "keep me", "utf8");
      const dirtyRelease = manager.release("thread-two");
      expect(dirtyRelease.dirtySkipped).toBe(true);
      expect(existsSync(secondLease.effectiveDirectory)).toBe(true);

      // Clean up via git worktree remove --force directly.
      Bun.spawnSync(["git", "-C", repoDir, "worktree", "remove", "--force", secondLease.worktreePath!]);

      // Explicit auto-worktree again does not duplicate the worktree dir in .git/info/exclude.
      const thirdLease = manager.acquire({
        threadId: "thread-three",
        workingDirectory: repoDir,
        requestedMode: "auto-worktree",
      });
      expect(thirdLease.mode).toBe("auto-worktree");
      const excludeAfterSecond = readFileSync(excludePath, "utf8")
        .split(/\r?\n/)
        .filter((line) => line.trim() === worktreeExcludeEntry);
      expect(excludeAfterSecond).toHaveLength(1);

      const forcedRelease = manager.release("thread-three", { force: true });
      expect(forcedRelease.removedWorktree).toBe(true);
      expect(existsSync(thirdLease.worktreePath!)).toBe(false);
      manager.release("thread-two-direct");
      manager.release("thread-one");
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("handles non-Git undo-snapshot mode, double-capture preservation, undo, and traversal guard", () => {
    const projectDir = mkdtempSync(join(tmpdir(), "batten-ws-nongit-"));
    const dataDir = mkdtempSync(join(tmpdir(), "batten-ws-data-"));
    const manager = new WorkspaceManager({ dataDirectory: dataDir });
    try {
      const existingFile = join(projectDir, "notes.txt");
      const newFile = join(projectDir, "sub", "created.txt");
      writeFileSync(existingFile, "original-v1", "utf8");

      const lease = manager.acquire({ threadId: "non-git-1", workingDirectory: projectDir });
      expect(lease.mode).toBe("undo-snapshot");

      expect(() =>
        manager.captureFileSnapshot("non-git-1", join(projectDir, "..", "escape.txt")),
      ).toThrow("escapes workspace root");

      const firstCapture = manager.captureFileSnapshot("non-git-1", existingFile);
      expect(firstCapture.captured).toBe(true);
      expect(firstCapture.existed).toBe(true);

      // Edit file twice and recapture -> original-v1 must stay preserved.
      writeFileSync(existingFile, "edited-v2", "utf8");
      const duplicateCapture = manager.captureFileSnapshot("non-git-1", existingFile);
      expect(duplicateCapture.captured).toBe(false);

      const newCapture = manager.captureFileSnapshot("non-git-1", newFile);
      expect(newCapture.captured).toBe(true);
      expect(newCapture.existed).toBe(false);
      mkdirSync(join(projectDir, "sub"), { recursive: true });
      writeFileSync(newFile, "brand-new", "utf8");

      const undone = manager.undo("non-git-1");
      expect(undone.restored).toEqual(["notes.txt"]);
      expect(undone.deleted).toEqual(["sub/created.txt"]);
      expect(readFileSync(existingFile, "utf8")).toBe("original-v1");
      expect(existsSync(newFile)).toBe(false);
      expect(manager.getLease("non-git-1")?.snapshotCount).toBe(0);
    } finally {
      rmSync(projectDir, { recursive: true, force: true });
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("collects live git diffs and supports single-file undo across snapshot and git modes", () => {
    const repoDir = initTempGitRepo();
    const dataDir = mkdtempSync(join(tmpdir(), "batten-ws-diff-"));
    const manager = new WorkspaceManager({ dataDirectory: dataDir });
    try {
      const lease = manager.acquire({ threadId: "git-diff-1", workingDirectory: repoDir });
      expect(lease.mode).toBe("direct");

      writeFileSync(join(repoDir, "README.md"), "# demo\nline-two\n", "utf8");
      writeFileSync(join(repoDir, "extra.txt"), "hello\nworld\n", "utf8");
      mkdirSync(join(repoDir, ".worktrees", "batten-thread-nested"), { recursive: true });
      writeFileSync(join(repoDir, ".worktrees", "batten-thread-nested", "temp.txt"), "ignored\n", "utf8");

      const report = collectLiveDiff(repoDir);
      expect(report.isGitRepo).toBe(true);
      expect(report.files.length).toBe(2);
      expect(report.files.some((entry) => entry.filePath.includes(".worktrees"))).toBe(false);
      expect(report.totalAdditions).toBeGreaterThanOrEqual(3);

      const reverted = manager.undoFile("git-diff-1", "README.md");
      expect(reverted.action).toBe("git_checkout");
      expect(readFileSync(join(repoDir, "README.md"), "utf8").replaceAll("\r\n", "\n")).toBe("# demo\n");

      const wtLease = manager.acquire({
        threadId: "git-diff-wt",
        workingDirectory: repoDir,
        requestedMode: "auto-worktree",
      });
      expect(wtLease.mode).toBe("auto-worktree");
      writeFileSync(join(repoDir, "README.md"), "# main dirty\n", "utf8");
      writeFileSync(join(wtLease.effectiveDirectory, "README.md"), "# worktree dirty\n", "utf8");
      const wtReverted = manager.undoFile("git-diff-wt", "README.md");
      expect(wtReverted.action).toBe("git_checkout");
      expect(readFileSync(join(wtLease.effectiveDirectory, "README.md"), "utf8").replaceAll("\r\n", "\n")).toBe("# demo\n");
      expect(readFileSync(join(repoDir, "README.md"), "utf8").replaceAll("\r\n", "\n")).toBe("# main dirty\n");
      manager.discardWorktree("git-diff-wt");

      manager.release("git-diff-1");
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("merges clean committed worktree and discards dirty worktree", () => {
    const repoDir = initTempGitRepo();
    const dataDir = mkdtempSync(join(tmpdir(), "batten-ws-merge-"));
    const manager = new WorkspaceManager({ dataDirectory: dataDir });
    try {
      const firstLease = manager.acquire({ threadId: "t1", workingDirectory: repoDir });
      const worktreeLease = manager.acquire({
        threadId: "t2",
        workingDirectory: repoDir,
        requestedMode: "auto-worktree",
      });
      expect(firstLease.mode).toBe("direct");
      expect(worktreeLease.mode).toBe("auto-worktree");

      writeFileSync(join(worktreeLease.effectiveDirectory, "feature.txt"), "shipped\n", "utf8");
      Bun.spawnSync(["git", "-C", worktreeLease.effectiveDirectory, "add", "feature.txt"]);
      Bun.spawnSync(["git", "-C", worktreeLease.effectiveDirectory, "commit", "-m", "feat"]);

      const merged = manager.mergeWorktree("t2");
      expect(merged.merged).toBe(true);
      expect(existsSync(join(repoDir, "feature.txt"))).toBe(true);

      const discardLease = manager.acquire({
        threadId: "t3",
        workingDirectory: repoDir,
        requestedMode: "auto-worktree",
      });
      writeFileSync(join(discardLease.effectiveDirectory, "scratch.txt"), "drop me\n", "utf8");
      const discarded = manager.discardWorktree("t3");
      expect(discarded.removedWorktree).toBe(true);
      expect(existsSync(join(repoDir, "scratch.txt"))).toBe(false);

      manager.release("t1");
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("collectLiveDiffAsync matches collectLiveDiff and respects invalidateLiveDiffCache", async () => {
    const repoDir = initTempGitRepo();
    try {
      writeFileSync(join(repoDir, "README.md"), "# updated\n", "utf8");
      writeFileSync(join(repoDir, "notes.txt"), "hello world\n", "utf8");

      const syncReport = collectLiveDiff(repoDir);
      const asyncReport = await collectLiveDiffAsync(repoDir);
      expect(asyncReport.isGitRepo).toBe(true);
      expect(asyncReport.totalAdditions).toBe(syncReport.totalAdditions);
      expect(asyncReport.totalDeletions).toBe(syncReport.totalDeletions);
      expect(asyncReport.files.map((file) => file.filePath)).toEqual(
        syncReport.files.map((file) => file.filePath),
      );

      // Modify file while cache is warm -> should return cached result until invalidated
      writeFileSync(join(repoDir, "extra.txt"), "new file\n", "utf8");
      const cachedReport = await collectLiveDiffAsync(repoDir);
      expect(cachedReport.files.some((file) => file.filePath === "extra.txt")).toBe(false);

      invalidateLiveDiffCache(repoDir);
      const freshReport = await collectLiveDiffAsync(repoDir);
      expect(freshReport.files.some((file) => file.filePath === "extra.txt")).toBe(true);
    } finally {
      invalidateLiveDiffCache(repoDir);
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  test("captureTurnSnapshot leaves no empty snapshot dir on non-git or git repos", () => {
    const nonGitDir = mkdtempSync(join(tmpdir(), "batten-ws-nongit-"));
    const repoDir = initTempGitRepo();
    const snapParent = mkdtempSync(join(tmpdir(), "batten-ws-snaproot-"));
    const nonGitSnapDir = join(snapParent, "non-git-thread");
    const gitSnapDir = join(snapParent, "git-thread");
    try {
      const nonGitSnap = captureTurnSnapshot(nonGitDir, "t-nongit", nonGitSnapDir);
      expect(nonGitSnap).toBeNull();
      expect(existsSync(nonGitSnapDir)).toBe(false);

      const gitSnap = captureTurnSnapshot(repoDir, "t-git", gitSnapDir);
      expect(gitSnap?.ref).toMatch(/^git-tree:[0-9a-f]{40}$/);
      expect(existsSync(gitSnapDir)).toBe(false);
    } finally {
      rmSync(nonGitDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(snapParent, { recursive: true, force: true });
    }
  });
});
