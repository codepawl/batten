import { existsSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import type { WorkspaceMode } from "@batten/protocol";
import type { TraceBus } from "../trace-bus";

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

export const WORKTREE_DIR_NAME = ".worktrees";
export const WORKTREE_DIR_ENTRY = `${WORKTREE_DIR_NAME}/`;

export function isWorktreeMetadataPath(filePath: string): boolean {
  return (
    filePath === WORKTREE_DIR_NAME ||
    filePath === WORKTREE_DIR_ENTRY ||
    filePath.startsWith(WORKTREE_DIR_ENTRY)
  );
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

export interface LiveDiffFile {
  filePath: string;
  status: "modified" | "added" | "deleted" | "untracked" | "renamed";
  additions: number;
  deletions: number;
  patch: string;
  truncated: boolean;
}

export interface LiveDiffReport {
  isGitRepo: boolean;
  repoRoot: string | null;
  files: LiveDiffFile[];
  totalAdditions: number;
  totalDeletions: number;
}

export interface UndoFileResult {
  restored: boolean;
  action: "snapshot" | "git_checkout" | "deleted";
}

export interface MergeWorktreeResult {
  merged: boolean;
  targetBranch: string | null;
  message: string;
}

export interface GitShipStatus {
  isGitRepo: boolean;
  repoRoot: string | null;
  branch: string | null;
  baseBranch: string | null;
  ahead: number;
  behind: number;
  changedCount: number;
  ghAvailable: boolean;
  remoteUrl: string | null;
}

export interface GitCommitResult {
  committed: boolean;
  sha: string | null;
  branch: string | null;
  message: string;
}

export interface GitPullRequestResult {
  pushed: boolean;
  prUrl: string | null;
  branch: string | null;
  error?: string;
}

export interface TurnSnapshotResult {
  ref: string;
  mode: "git-tree" | "dir";
  createdAt: string;
}

export interface SnapshotManifestEntry {
  relativePath: string;
  existed: boolean;
  backupFile: string | null;
  capturedAt: string;
}

export interface SnapshotManifest {
  entries: Record<string, SnapshotManifestEntry>;
}

export const decoder = new TextDecoder();

export function safeRealpath(targetPath: string): string {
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
