import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, normalize, relative, resolve } from "node:path";
import type { WorkspaceMode } from "@batten/protocol";
import type { TraceBus } from "./trace-bus";

export interface WorkspaceLease {
  threadId: string;
  mode: WorkspaceMode;
  originalDirectory: string;
  effectiveDirectory: string;
  repoRoot: string | null;
  worktreePath: string | null;
  branchName: string | null;
  undoDir: string | null;
  snapshotCount: number;
  createdAt: string;
}

export interface WorkspaceManagerOptions {
  dataDirectory?: string;
  traceBus?: TraceBus | null;
}

export interface AcquireWorkspaceInput {
  threadId: string;
  workingDirectory: string;
  requestedMode?: WorkspaceMode;
}

export interface SnapshotCaptureResult {
  captured: boolean;
  snapshotPath: string | null;
  existed: boolean;
}

export interface UndoResult {
  restored: string[];
  deleted: string[];
}

export interface ReleaseResult {
  released: boolean;
  removedWorktree: boolean;
  dirtySkipped: boolean;
}

interface SnapshotManifestEntry {
  relativePath: string;
  existed: boolean;
  backupFile: string | null;
  capturedAt: string;
}

interface SnapshotManifest {
  entries: Record<string, SnapshotManifestEntry>;
}

const decoder = new TextDecoder();

function safeRealpath(targetPath: string): string {
  const resolved = resolve(targetPath);
  const missingTail: string[] = [];
  let cursor = resolved;

  while (!existsSync(cursor)) {
    const parent = dirname(cursor);
    if (parent === cursor) {
      return resolved;
    }
    const baseName = relative(parent, cursor);
    if (baseName) {
      missingTail.push(baseName);
    }
    cursor = parent;
  }

  try {
    const realAncestor = realpathSync(cursor);
    return missingTail.length === 0 ? realAncestor : join(realAncestor, ...missingTail.reverse());
  } catch {
    return resolved;
  }
}

function normalizeComparisonKey(targetPath: string): string {
  const normalized = normalize(safeRealpath(targetPath));
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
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

export function detectGitRepoRoot(directory: string): string | null {
  const resolved = resolve(directory);
  if (!existsSync(resolved)) {
    return null;
  }
  const result = Bun.spawnSync(["git", "-C", resolved, "rev-parse", "--show-toplevel"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    return null;
  }
  const topLevel = decoder.decode(result.stdout).trim();
  if (!topLevel) {
    return null;
  }
  return safeRealpath(topLevel);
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

  private hasOtherActiveLeaseForRepo(threadId: string, repoRoot: string): boolean {
    const targetKey = normalizeComparisonKey(repoRoot);
    for (const [leaseThreadId, lease] of this.leases) {
      if (leaseThreadId === threadId || !lease.repoRoot) {
        continue;
      }
      if (normalizeComparisonKey(lease.repoRoot) === targetKey) {
        return true;
      }
    }
    return false;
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
    } else if (
      requestedMode === "auto-worktree" ||
      (!requestedMode && this.hasOtherActiveLeaseForRepo(input.threadId, repoRoot))
    ) {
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
