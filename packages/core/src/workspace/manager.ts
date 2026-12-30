import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { WorkspaceMode } from "@batten/protocol";
import type { TraceBus } from "../trace-bus";
import { detectGitRepoRoot } from "./git-ship";
import {
  type AcquireWorkspaceInput,
  type MergeWorktreeResult,
  type ReleaseResult,
  type SnapshotCaptureResult,
  type SnapshotManifest,
  type UndoFileResult,
  type UndoResult,
  WORKTREE_DIR_ENTRY,
  WORKTREE_DIR_NAME,
  type WorkspaceLease,
  type WorkspaceManagerOptions,
  decoder,
  safeRealpath,
} from "./types";

function ensureWorktreeGitExclude(repoRoot: string): void {
  const commonDirResult = Bun.spawnSync(
    ["git", "-C", repoRoot, "rev-parse", "--git-common-dir"],
    { stdout: "pipe", stderr: "pipe" },
  );
  if (commonDirResult.exitCode !== 0) {
    return;
  }
  const rawCommonDir = decoder.decode(commonDirResult.stdout).trim();
  if (!rawCommonDir) {
    return;
  }
  const gitCommonDir = isAbsolute(rawCommonDir)
    ? rawCommonDir
    : resolve(repoRoot, rawCommonDir);
  const infoDir = join(gitCommonDir, "info");
  const excludePath = join(infoDir, "exclude");
  mkdirSync(infoDir, { recursive: true });
  const existing = existsSync(excludePath) ? readFileSync(excludePath, "utf8") : "";
  const lines = existing.split(/\r?\n/).map((line) => line.trim());
  const rootedWorktreeEntry = `/${WORKTREE_DIR_ENTRY}`;
  if (
    lines.includes(WORKTREE_DIR_ENTRY) ||
    lines.includes(WORKTREE_DIR_NAME) ||
    lines.includes(rootedWorktreeEntry)
  ) {
    return;
  }
  const separator = existing.length === 0 || existing.endsWith("\n") ? "" : "\n";
  writeFileSync(excludePath, `${existing}${separator}${WORKTREE_DIR_ENTRY}\n`, "utf8");
}

function sanitizeThreadSlug(threadId: string): string {
  const cleaned = threadId
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return cleaned.length > 0 ? cleaned : "thread";
}

function resolveContainedRelativePath(rootDirectory: string, candidatePath: string): {
  absolutePath: string;
  relativePath: string;
} {
  const canonicalRoot = safeRealpath(rootDirectory);
  const resolvedTarget = isAbsolute(candidatePath)
    ? resolve(candidatePath)
    : resolve(canonicalRoot, candidatePath);
  const canonicalTarget = safeRealpath(resolvedTarget);
  const rel = relative(canonicalRoot, canonicalTarget);
  if (rel === "" || rel === ".." || rel.startsWith("..\\") || rel.startsWith("../") || isAbsolute(rel)) {
    throw new Error(`Snapshot target escapes workspace root: ${candidatePath}`);
  }
  return {
    absolutePath: canonicalTarget,
    relativePath: rel.replaceAll("\\", "/"),
  };
}

function readManifest(manifestPath: string): SnapshotManifest {
  if (!existsSync(manifestPath)) {
    return { entries: {} };
  }
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as Partial<SnapshotManifest>;
    if (parsed && parsed.entries && typeof parsed.entries === "object") {
      return { entries: parsed.entries };
    }
  } catch {
    // Recreate unreadable manifest cleanly.
  }
  return { entries: {} };
}

function writeManifest(manifestPath: string, manifest: SnapshotManifest): void {
  mkdirSync(dirname(manifestPath), { recursive: true });
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf8");
}

export class WorkspaceManager {
  private readonly dataDirectory: string;
  private readonly traceBus: TraceBus | null;
  private readonly leases = new Map<string, WorkspaceLease>();

  constructor(options: WorkspaceManagerOptions = {}) {
    this.dataDirectory = options.dataDirectory ?? join(homedir(), ".batten");
    this.traceBus = options.traceBus ?? null;
  }

  private emitWorkspaceTrace(
    threadId: string,
    outcome: string,
    detail: string,
    durationMs: number,
    error?: string,
  ): void {
    this.traceBus?.emit({
      kind: "workspace_op",
      threadId,
      outcome,
      detail,
      durationMs,
      error,
    });
  }

  private createWorktree(
    threadId: string,
    repoRoot: string,
    resolvedWorkingDir: string,
  ): { worktreePath: string; branchName: string; effectiveDirectory: string } {
    const headCheck = Bun.spawnSync(["git", "-C", repoRoot, "rev-parse", "--verify", "HEAD"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    if (headCheck.exitCode !== 0) {
      throw new Error("Cannot create auto-worktree: repository has no commits (unborn HEAD).");
    }

    ensureWorktreeGitExclude(repoRoot);

    const slug = `${sanitizeThreadSlug(threadId)}-${randomUUID().slice(0, 6)}`;
    const worktreesRoot = join(repoRoot, ".worktrees");
    mkdirSync(worktreesRoot, { recursive: true });
    const worktreePath = join(worktreesRoot, `batten-${slug}`);
    const branchName = `batten/${slug}`;

    const addResult = Bun.spawnSync(
      ["git", "-C", repoRoot, "worktree", "add", "-b", branchName, worktreePath, "HEAD"],
      { stdout: "pipe", stderr: "pipe" },
    );
    if (addResult.exitCode !== 0) {
      const stderrText = decoder.decode(addResult.stderr).trim();
      throw new Error(`Failed to create git worktree: ${stderrText || `exit ${addResult.exitCode}`}`);
    }

    const relativeSubdir = relative(repoRoot, resolvedWorkingDir);
    const effectiveDirectory =
      relativeSubdir && relativeSubdir !== "." && !relativeSubdir.startsWith("..")
        ? join(worktreePath, relativeSubdir)
        : worktreePath;

    return { worktreePath, branchName, effectiveDirectory };
  }

  acquire(input: AcquireWorkspaceInput): WorkspaceLease {
    const startedAt = performance.now();
    const existingLease = this.leases.get(input.threadId);
    if (existingLease) {
      return existingLease;
    }

    const resolvedDir = safeRealpath(input.workingDirectory);
    if (!existsSync(resolvedDir)) {
      throw new Error(`Working directory does not exist: ${input.workingDirectory}`);
    }

    const repoRoot = detectGitRepoRoot(resolvedDir);
    const requestedMode = input.requestedMode;
    let mode: WorkspaceMode;
    let effectiveDirectory = resolvedDir;
    let worktreePath: string | null = null;
    let branchName: string | null = null;
    let undoDir: string | null = null;

    if (!repoRoot) {
      if (requestedMode === "auto-worktree") {
        throw new Error("auto-worktree requires a Git repository.");
      }
      if (requestedMode === "direct") {
        mode = "direct";
      } else {
        mode = "undo-snapshot";
        undoDir = join(this.dataDirectory, "undo", sanitizeThreadSlug(input.threadId));
      }
    } else if (requestedMode === "undo-snapshot") {
      mode = "undo-snapshot";
      undoDir = join(this.dataDirectory, "undo", sanitizeThreadSlug(input.threadId));
    } else if (requestedMode === "auto-worktree") {
      mode = "auto-worktree";
      const created = this.createWorktree(input.threadId, repoRoot, resolvedDir);
      worktreePath = created.worktreePath;
      branchName = created.branchName;
      effectiveDirectory = created.effectiveDirectory;
    } else {
      mode = "direct";
    }

    const lease: WorkspaceLease = {
      threadId: input.threadId,
      mode,
      originalDirectory: resolvedDir,
      effectiveDirectory,
      repoRoot,
      worktreePath,
      branchName,
      undoDir,
      snapshotCount: 0,
      createdAt: new Date().toISOString(),
    };
    this.leases.set(input.threadId, lease);

    this.emitWorkspaceTrace(
      input.threadId,
      "ok",
      `acquire:${mode}`,
      Number((performance.now() - startedAt).toFixed(3)),
    );
    return lease;
  }

  captureFileSnapshot(threadId: string, filePath: string): SnapshotCaptureResult {
    const lease = this.leases.get(threadId);
    if (!lease || lease.mode !== "undo-snapshot" || !lease.undoDir) {
      return { captured: false, snapshotPath: null, existed: false };
    }

    const { absolutePath, relativePath } = resolveContainedRelativePath(
      lease.effectiveDirectory,
      filePath,
    );
    const manifestPath = join(lease.undoDir, "manifest.json");
    const manifest = readManifest(manifestPath);
    const existingEntry = manifest.entries[relativePath];
    if (existingEntry) {
      return {
        captured: false,
        snapshotPath: existingEntry.backupFile,
        existed: existingEntry.existed,
      };
    }

    const fileExists = existsSync(absolutePath);
    let backupFile: string | null = null;
    if (fileExists) {
      const filesDir = join(lease.undoDir, "files");
      mkdirSync(filesDir, { recursive: true });
      backupFile = join(filesDir, `${randomUUID()}.bak`);
      copyFileSync(absolutePath, backupFile);
    }

    manifest.entries[relativePath] = {
      relativePath,
      existed: fileExists,
      backupFile,
      capturedAt: new Date().toISOString(),
    };
    writeManifest(manifestPath, manifest);
    lease.snapshotCount = Object.keys(manifest.entries).length;

    return {
      captured: true,
      snapshotPath: backupFile,
      existed: fileExists,
    };
  }

  undo(threadId: string): UndoResult {
    const startedAt = performance.now();
    const lease = this.leases.get(threadId);
    if (!lease || lease.mode !== "undo-snapshot" || !lease.undoDir) {
      throw new Error(`Thread '${threadId}' does not have an active undo-snapshot workspace.`);
    }

    const manifestPath = join(lease.undoDir, "manifest.json");
    const manifest = readManifest(manifestPath);
    const restored: string[] = [];
    const deleted: string[] = [];

    for (const entry of Object.values(manifest.entries)) {
      const destinationPath = resolve(lease.effectiveDirectory, entry.relativePath);
      if (entry.existed && entry.backupFile && existsSync(entry.backupFile)) {
        mkdirSync(dirname(destinationPath), { recursive: true });
        copyFileSync(entry.backupFile, destinationPath);
        restored.push(entry.relativePath);
      } else if (!entry.existed && existsSync(destinationPath)) {
        unlinkSync(destinationPath);
        deleted.push(entry.relativePath);
      }
    }

    rmSync(lease.undoDir, { recursive: true, force: true });
    lease.snapshotCount = 0;

    this.emitWorkspaceTrace(
      threadId,
      "ok",
      `undo:restored=${restored.length},deleted=${deleted.length}`,
      Number((performance.now() - startedAt).toFixed(3)),
    );
    return { restored, deleted };
  }

  undoFile(threadId: string, filePath: string, fallbackWorkingDirectory?: string): UndoFileResult {
    const startedAt = performance.now();
    const lease = this.leases.get(threadId);
    const rootDirectory = lease?.effectiveDirectory ?? fallbackWorkingDirectory;
    if (!rootDirectory) {
      throw new Error(`Thread '${threadId}' has no active workspace directory.`);
    }

    if (lease && lease.mode === "undo-snapshot" && lease.undoDir) {
      const { relativePath } = resolveContainedRelativePath(rootDirectory, filePath);
      const manifestPath = join(lease.undoDir, "manifest.json");
      const manifest = readManifest(manifestPath);
      const entry = manifest.entries[relativePath];
      if (entry) {
        const destinationPath = resolve(rootDirectory, entry.relativePath);
        let action: UndoFileResult["action"] = "snapshot";
        if (entry.existed && entry.backupFile && existsSync(entry.backupFile)) {
          mkdirSync(dirname(destinationPath), { recursive: true });
          copyFileSync(entry.backupFile, destinationPath);
        } else if (!entry.existed && existsSync(destinationPath)) {
          unlinkSync(destinationPath);
          action = "deleted";
        }
        delete manifest.entries[relativePath];
        writeManifest(manifestPath, manifest);
        lease.snapshotCount = Object.keys(manifest.entries).length;
        this.emitWorkspaceTrace(
          threadId,
          "ok",
          `undo-file:${action}:${relativePath}`,
          Number((performance.now() - startedAt).toFixed(3)),
        );
        return { restored: true, action };
      }
    }

    const gitTargetRoot =
      lease?.mode === "auto-worktree"
        ? lease.effectiveDirectory
        : (lease?.repoRoot ?? detectGitRepoRoot(rootDirectory));
    if (!gitTargetRoot) {
      throw new Error(`No snapshot or Git history found to undo '${filePath}'.`);
    }
    const { relativePath } = resolveContainedRelativePath(gitTargetRoot, filePath);
    const checkoutResult = Bun.spawnSync(
      ["git", "-C", gitTargetRoot, "checkout", "--", relativePath],
      { stdout: "pipe", stderr: "pipe" },
    );
    if (checkoutResult.exitCode !== 0) {
      const stderrText = decoder.decode(checkoutResult.stderr).trim();
      throw new Error(stderrText || `Failed to revert '${relativePath}'.`);
    }
    this.emitWorkspaceTrace(
      threadId,
      "ok",
      `undo-file:git_checkout:${relativePath}`,
      Number((performance.now() - startedAt).toFixed(3)),
    );
    return { restored: true, action: "git_checkout" };
  }

  mergeWorktree(threadId: string): MergeWorktreeResult {
    const startedAt = performance.now();
    const lease = this.leases.get(threadId);
    if (!lease || lease.mode !== "auto-worktree" || !lease.repoRoot || !lease.worktreePath || !lease.branchName) {
      throw new Error(`Thread '${threadId}' does not have an active worktree to merge.`);
    }

    const statusResult = Bun.spawnSync(
      ["git", "-C", lease.worktreePath, "status", "--porcelain"],
      { stdout: "pipe", stderr: "pipe" },
    );
    if (decoder.decode(statusResult.stdout).trim().length > 0) {
      throw new Error("Worktree has uncommitted changes. Commit or discard them before merging.");
    }

    const targetBranchResult = Bun.spawnSync(
      ["git", "-C", lease.repoRoot, "rev-parse", "--abbrev-ref", "HEAD"],
      { stdout: "pipe", stderr: "pipe" },
    );
    const targetBranch = decoder.decode(targetBranchResult.stdout).trim() || null;

    const mergeResult = Bun.spawnSync(
      ["git", "-C", lease.repoRoot, "merge", "--no-edit", lease.branchName],
      { stdout: "pipe", stderr: "pipe" },
    );
    if (mergeResult.exitCode !== 0) {
      const stderrText = decoder.decode(mergeResult.stderr).trim();
      throw new Error(stderrText || `Failed to merge branch '${lease.branchName}'.`);
    }

    const mergeMessage = decoder.decode(mergeResult.stdout).trim() || `Merged ${lease.branchName}`;
    this.release(threadId, { force: true });
    this.emitWorkspaceTrace(
      threadId,
      "ok",
      `merge-worktree:${targetBranch ?? "HEAD"}`,
      Number((performance.now() - startedAt).toFixed(3)),
    );
    return { merged: true, targetBranch, message: mergeMessage };
  }

  discardWorktree(threadId: string): ReleaseResult {
    const lease = this.leases.get(threadId);
    if (!lease || lease.mode !== "auto-worktree") {
      throw new Error(`Thread '${threadId}' does not have an active worktree to discard.`);
    }
    return this.release(threadId, { force: true });
  }

  getLease(threadId: string): WorkspaceLease | undefined {
    return this.leases.get(threadId);
  }

  listLeases(): WorkspaceLease[] {
    return Array.from(this.leases.values());
  }

  release(threadId: string, options: { force?: boolean } = {}): ReleaseResult {
    const startedAt = performance.now();
    const lease = this.leases.get(threadId);
    if (!lease) {
      return { released: false, removedWorktree: false, dirtySkipped: false };
    }

    let removedWorktree = false;
    let dirtySkipped = false;

    if (lease.mode === "auto-worktree" && lease.repoRoot && lease.worktreePath && existsSync(lease.worktreePath)) {
      const statusResult = Bun.spawnSync(
        ["git", "-C", lease.worktreePath, "status", "--porcelain"],
        { stdout: "pipe", stderr: "pipe" },
      );
      const isDirty = decoder.decode(statusResult.stdout).trim().length > 0;
      if (isDirty && !options.force) {
        dirtySkipped = true;
      } else {
        const removeArgs = ["git", "-C", lease.repoRoot, "worktree", "remove"];
        if (options.force) {
          removeArgs.push("--force");
        }
        removeArgs.push(lease.worktreePath);
        const removeResult = Bun.spawnSync(removeArgs, { stdout: "pipe", stderr: "pipe" });
        if (removeResult.exitCode === 0) {
          removedWorktree = true;
          if (lease.branchName) {
            const deleteFlag = options.force ? "-D" : "-d";
            Bun.spawnSync(["git", "-C", lease.repoRoot, "branch", deleteFlag, lease.branchName], {
              stdout: "pipe",
              stderr: "pipe",
            });
          }
        }
      }
    }

    this.leases.delete(threadId);
    this.emitWorkspaceTrace(
      threadId,
      dirtySkipped ? "dirty_skipped" : "ok",
      `release:${lease.mode}`,
      Number((performance.now() - startedAt).toFixed(3)),
    );
    return { released: true, removedWorktree, dirtySkipped };
  }
}
