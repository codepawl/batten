import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { WorkspaceMode } from "@batten/protocol";
import { formatSecretLeakMessage, scanGitRepoForSecretLeaks } from "./secret-leak-gate";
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

export const WORKTREE_DIR_NAME = ".worktrees";
const WORKTREE_DIR_ENTRY = `${WORKTREE_DIR_NAME}/`;

function isWorktreeMetadataPath(filePath: string): boolean {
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

const MAX_DIFF_FILE_BYTES = 65_536;
const MAX_SNAPSHOT_UNTRACKED_FILES = 2_500;

function countPatchLines(patch: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of patch.split(/\r?\n/)) {
    if (line.startsWith("+") && !line.startsWith("+++")) {
      additions += 1;
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      deletions += 1;
    }
  }
  return { additions, deletions };
}

function truncatePatch(rawPatch: string): { patch: string; truncated: boolean } {
  const encoded = new TextEncoder().encode(rawPatch);
  if (encoded.byteLength <= MAX_DIFF_FILE_BYTES) {
    return { patch: rawPatch, truncated: false };
  }
  const sliced = decoder.decode(encoded.slice(0, MAX_DIFF_FILE_BYTES));
  return { patch: `${sliced}\n... [truncated]`, truncated: true };
}

function parseGitUnifiedDiffByFile(rawDiff: string): Map<string, string> {
  const patches = new Map<string, string>();
  const sections = rawDiff.split(/^diff --git /m);
  for (const section of sections) {
    if (!section.trim()) {
      continue;
    }
    const firstNewline = section.indexOf("\n");
    const headerLine = firstNewline >= 0 ? section.slice(0, firstNewline) : section;
    const match = /^a\/(.+?)\s+b\/(.+)$/.exec(headerLine.trim());
    const filePath = match?.[2]?.trim();
    if (filePath) {
      patches.set(filePath, `diff --git ${section}`.trimEnd());
    }
  }
  return patches;
}

function mapPorcelainStatus(code: string): LiveDiffFile["status"] {
  if (code === "??") {
    return "untracked";
  }
  if (code.includes("A")) {
    return "added";
  }
  if (code.includes("D")) {
    return "deleted";
  }
  if (code.includes("R")) {
    return "renamed";
  }
  return "modified";
}

export function collectLiveDiff(workingDirectory: string): LiveDiffReport {
  const repoRoot = detectGitRepoRoot(workingDirectory);
  if (!repoRoot) {
    return {
      isGitRepo: false,
      repoRoot: null,
      files: [],
      totalAdditions: 0,
      totalDeletions: 0,
    };
  }

  const statusResult = Bun.spawnSync(["git", "-C", repoRoot, "status", "--porcelain"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  let diffResult = Bun.spawnSync(["git", "-C", repoRoot, "diff", "--diff-algorithm=histogram", "HEAD"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (diffResult.exitCode !== 0) {
    diffResult = Bun.spawnSync(["git", "-C", repoRoot, "diff", "--diff-algorithm=histogram"], {
      stdout: "pipe",
      stderr: "pipe",
    });
  }
  const diffMap = parseGitUnifiedDiffByFile(decoder.decode(diffResult.stdout));
  const files: LiveDiffFile[] = [];
  let totalAdditions = 0;
  let totalDeletions = 0;

  for (const rawLine of decoder.decode(statusResult.stdout).split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (line.length < 4) {
      continue;
    }
    const statusCode = line.slice(0, 2);
    const rawPath = line.slice(3).trim();
    const renamedParts = rawPath.split(" -> ");
    const filePath = (renamedParts[renamedParts.length - 1] ?? rawPath).replaceAll("\\", "/");
    if (isWorktreeMetadataPath(filePath) || filePath.endsWith("/")) {
      continue;
    }
    const status = mapPorcelainStatus(statusCode);
    let rawPatch = diffMap.get(filePath) ?? "";

    if (status === "untracked" && !rawPatch) {
      const fullPath = resolve(repoRoot, filePath);
      if (existsSync(fullPath)) {
        try {
          if (statSync(fullPath).isDirectory()) {
            continue;
          }
          const content = readFileSync(fullPath, "utf8");
          const synthetic = content
            .split(/\r?\n/)
            .map((entry) => `+${entry}`)
            .join("\n");
          rawPatch = `diff --git a/${filePath} b/${filePath}\nnew file\n--- /dev/null\n+++ b/${filePath}\n@@ -0,0 +1,${content.split(/\r?\n/).length} @@\n${synthetic}`;
        } catch {
          rawPatch = `@@ untracked binary or unreadable file: ${filePath} @@`;
        }
      }
    }

    const { patch, truncated } = truncatePatch(rawPatch);
    const counts = countPatchLines(patch);
    totalAdditions += counts.additions;
    totalDeletions += counts.deletions;
    files.push({
      filePath,
      status,
      additions: counts.additions,
      deletions: counts.deletions,
      patch,
      truncated,
    });
  }

  return {
    isGitRepo: true,
    repoRoot,
    files,
    totalAdditions,
    totalDeletions,
  };
}

const LIVE_DIFF_CACHE_TTL_MS = 2_000;
const liveDiffCache = new Map<string, { report: LiveDiffReport; cachedAtMs: number; repoKey: string }>();
const liveDiffInflight = new Map<string, Promise<LiveDiffReport>>();

function normalizeDiffCacheKey(targetPath: string): string {
  const resolved = resolve(targetPath);
  let canonical = resolved;
  try {
    canonical = existsSync(resolved) ? realpathSync.native(resolved) : safeRealpath(resolved);
  } catch {
    canonical = safeRealpath(resolved);
  }
  return canonical.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
}

export function invalidateLiveDiffCache(workingDirectory?: string): void {
  if (!workingDirectory) {
    liveDiffCache.clear();
    return;
  }
  const normalizedTarget = normalizeDiffCacheKey(workingDirectory);
  const resolvedTarget = resolve(workingDirectory).replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  const matchesTarget = (key: string): boolean =>
    key === normalizedTarget ||
    normalizedTarget.startsWith(`${key}/`) ||
    key.startsWith(`${normalizedTarget}/`) ||
    key === resolvedTarget ||
    resolvedTarget.startsWith(`${key}/`) ||
    key.startsWith(`${resolvedTarget}/`);

  for (const [key, entry] of liveDiffCache.entries()) {
    if (matchesTarget(key) || matchesTarget(entry.repoKey)) {
      liveDiffCache.delete(key);
    }
  }
}

async function runGitTextAsync(args: string[]): Promise<{ exitCode: number; stdout: string }> {
  const subprocess = Bun.spawn(args, {
    stdout: "pipe",
    stderr: "ignore",
  });
  const [stdout, exitCode] = await Promise.all([
    new Response(subprocess.stdout).text(),
    subprocess.exited,
  ]);
  return { exitCode, stdout };
}

function buildLiveDiffReportFromOutputs(
  repoRoot: string,
  statusStdout: string,
  diffStdout: string,
): LiveDiffReport {
  const diffMap = parseGitUnifiedDiffByFile(diffStdout);
  const files: LiveDiffFile[] = [];
  let totalAdditions = 0;
  let totalDeletions = 0;

  for (const rawLine of statusStdout.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (line.length < 4) {
      continue;
    }
    const statusCode = line.slice(0, 2);
    const rawPath = line.slice(3).trim();
    const renamedParts = rawPath.split(" -> ");
    const filePath = (renamedParts[renamedParts.length - 1] ?? rawPath).replaceAll("\\", "/");
    if (isWorktreeMetadataPath(filePath) || filePath.endsWith("/")) {
      continue;
    }
    const status = mapPorcelainStatus(statusCode);
    let rawPatch = diffMap.get(filePath) ?? "";

    if (status === "untracked" && !rawPatch) {
      const fullPath = resolve(repoRoot, filePath);
      if (existsSync(fullPath)) {
        try {
          if (statSync(fullPath).isDirectory()) {
            continue;
          }
          const content = readFileSync(fullPath, "utf8");
          const contentLines = content.split(/\r?\n/);
          const synthetic = contentLines.map((entry) => `+${entry}`).join("\n");
          rawPatch = `diff --git a/${filePath} b/${filePath}\nnew file\n--- /dev/null\n+++ b/${filePath}\n@@ -0,0 +1,${contentLines.length} @@\n${synthetic}`;
        } catch {
          rawPatch = `@@ untracked binary or unreadable file: ${filePath} @@`;
        }
      }
    }

    const { patch, truncated } = truncatePatch(rawPatch);
    const counts = countPatchLines(patch);
    totalAdditions += counts.additions;
    totalDeletions += counts.deletions;
    files.push({
      filePath,
      status,
      additions: counts.additions,
      deletions: counts.deletions,
      patch,
      truncated,
    });
  }

  return {
    isGitRepo: true,
    repoRoot,
    files,
    totalAdditions,
    totalDeletions,
  };
}

export async function collectLiveDiffAsync(workingDirectory: string): Promise<LiveDiffReport> {
  const normalizedTarget = normalizeDiffCacheKey(workingDirectory);
  const now = Date.now();
  const cachedDirect = liveDiffCache.get(normalizedTarget);
  if (cachedDirect && now - cachedDirect.cachedAtMs < LIVE_DIFF_CACHE_TTL_MS) {
    return cachedDirect.report;
  }

  const inflightDirect = liveDiffInflight.get(normalizedTarget);
  if (inflightDirect) {
    return await inflightDirect;
  }

  const work = (async (): Promise<LiveDiffReport> => {
    if (!existsSync(workingDirectory)) {
      return {
        isGitRepo: false,
        repoRoot: null,
        files: [],
        totalAdditions: 0,
        totalDeletions: 0,
      };
    }
    const topLevel = await runGitTextAsync(["git", "-C", workingDirectory, "rev-parse", "--show-toplevel"]);
    if (topLevel.exitCode !== 0) {
      return {
        isGitRepo: false,
        repoRoot: null,
        files: [],
        totalAdditions: 0,
        totalDeletions: 0,
      };
    }
    const repoRoot = topLevel.stdout.trim();
    if (!repoRoot) {
      return {
        isGitRepo: false,
        repoRoot: null,
        files: [],
        totalAdditions: 0,
        totalDeletions: 0,
      };
    }

    const repoKey = normalizeDiffCacheKey(repoRoot);
    const cachedRepo = liveDiffCache.get(repoKey);
    if (cachedRepo && Date.now() - cachedRepo.cachedAtMs < LIVE_DIFF_CACHE_TTL_MS) {
      liveDiffCache.set(normalizedTarget, cachedRepo);
      return cachedRepo.report;
    }

    const [statusResult, initialDiffResult] = await Promise.all([
      runGitTextAsync(["git", "-C", repoRoot, "status", "--porcelain"]),
      runGitTextAsync(["git", "-C", repoRoot, "diff", "--diff-algorithm=histogram", "HEAD"]),
    ]);
    let diffStdout = initialDiffResult.stdout;
    if (initialDiffResult.exitCode !== 0) {
      const fallbackDiff = await runGitTextAsync(["git", "-C", repoRoot, "diff", "--diff-algorithm=histogram"]);
      diffStdout = fallbackDiff.stdout;
    }

    const report = buildLiveDiffReportFromOutputs(repoRoot, statusResult.stdout, diffStdout);
    const entry = { report, cachedAtMs: Date.now(), repoKey };
    liveDiffCache.set(repoKey, entry);
    liveDiffCache.set(normalizedTarget, entry);
    return report;
  })();

  liveDiffInflight.set(normalizedTarget, work);
  try {
    return await work;
  } finally {
    liveDiffInflight.delete(normalizedTarget);
  }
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

export function getGitShipStatus(workingDirectory: string): GitShipStatus {
  const repoRoot = detectGitRepoRoot(workingDirectory);
  if (!repoRoot) {
    return {
      isGitRepo: false,
      repoRoot: null,
      branch: null,
      baseBranch: null,
      ahead: 0,
      behind: 0,
      changedCount: 0,
      ghAvailable: false,
      remoteUrl: null,
    };
  }
  const branchResult = Bun.spawnSync(
    ["git", "-C", repoRoot, "rev-parse", "--abbrev-ref", "HEAD"],
    { stdout: "pipe", stderr: "pipe" },
  );
  const branch = decoder.decode(branchResult.stdout).trim() || null;

  const statusResult = Bun.spawnSync(
    ["git", "-C", repoRoot, "status", "--porcelain"],
    { stdout: "pipe", stderr: "pipe" },
  );
  const changedLines = decoder
    .decode(statusResult.stdout)
    .split(/\r?\n/)
    .filter((line) => {
      if (line.trim().length === 0 || line.length < 4) {
        return false;
      }
      const rawPath = line.slice(3).trim();
      const renamedParts = rawPath.split(" -> ");
      const filePath = (renamedParts[renamedParts.length - 1] ?? rawPath).replaceAll("\\", "/");
      return !isWorktreeMetadataPath(filePath);
    });

  let ahead = 0;
  let behind = 0;
  const revList = Bun.spawnSync(
    ["git", "-C", repoRoot, "rev-list", "--left-right", "--count", "@{u}...HEAD"],
    { stdout: "pipe", stderr: "pipe" },
  );
  if (revList.exitCode === 0) {
    const parts = decoder.decode(revList.stdout).trim().split(/\s+/);
    behind = Number.parseInt(parts[0] ?? "0", 10) || 0;
    ahead = Number.parseInt(parts[1] ?? "0", 10) || 0;
  }

  const remoteResult = Bun.spawnSync(
    ["git", "-C", repoRoot, "remote", "get-url", "origin"],
    { stdout: "pipe", stderr: "pipe" },
  );
  const remoteUrl = remoteResult.exitCode === 0
    ? decoder.decode(remoteResult.stdout).trim() || null
    : null;

  let baseBranch: string | null = null;
  const symRef = Bun.spawnSync(
    ["git", "-C", repoRoot, "symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
    { stdout: "pipe", stderr: "pipe" },
  );
  if (symRef.exitCode === 0) {
    baseBranch = decoder.decode(symRef.stdout).trim().replace(/^origin\//, "") || null;
  } else {
    baseBranch = "main";
  }

  const ghBinary = Bun.which("gh");
  let ghAvailable = false;
  if (ghBinary && remoteUrl) {
    const ghAuth = Bun.spawnSync([ghBinary, "auth", "status"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    ghAvailable = ghAuth.exitCode === 0;
  }

  return {
    isGitRepo: true,
    repoRoot,
    branch,
    baseBranch,
    ahead,
    behind,
    changedCount: changedLines.length,
    ghAvailable,
    remoteUrl,
  };
}

export function suggestCommitMessage(workingDirectory: string): string {
  const diff = collectLiveDiff(workingDirectory);
  if (diff.files.length === 0) {
    return "chore: update workspace";
  }
  const names = diff.files.slice(0, 3).map((entry) => {
    const segments = entry.filePath.replace(/\\/g, "/").split("/");
    return segments[segments.length - 1] ?? entry.filePath;
  });
  const suffix = diff.files.length > 3 ? ` and ${diff.files.length - 3} more` : "";
  return `feat: update ${names.join(", ")}${suffix}`;
}

export function revertDiffHunk(
  workingDirectory: string,
  filePath: string,
  hunkPatch: string,
): { reverted: boolean; message: string } {
  const repoRoot = detectGitRepoRoot(workingDirectory);
  if (!repoRoot) {
    return { reverted: false, message: "Not a Git repository." };
  }
  const normalizedPath = filePath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalizedPath || normalizedPath.includes("..")) {
    return { reverted: false, message: "Invalid file path." };
  }
  const trimmedHunk = hunkPatch.trimEnd();
  if (!trimmedHunk.startsWith("@@")) {
    return { reverted: false, message: "Hunk patch must start with @@ header." };
  }
  const unifiedPatch = [
    `diff --git a/${normalizedPath} b/${normalizedPath}`,
    `--- a/${normalizedPath}`,
    `+++ b/${normalizedPath}`,
    trimmedHunk,
    "",
  ].join("\n");
  const applyResult = Bun.spawnSync(
    ["git", "-C", repoRoot, "apply", "--reverse", "--unidiff-zero", "-"],
    {
      stdin: new TextEncoder().encode(unifiedPatch),
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  if (applyResult.exitCode !== 0) {
    const stderrText = decoder.decode(applyResult.stderr).trim();
    return { reverted: false, message: stderrText || "Failed to revert hunk." };
  }
  return { reverted: true, message: `Reverted hunk in ${normalizedPath}.` };
}

export function commitWorkspaceChanges(
  workingDirectory: string,
  input: { message: string; files?: string[] },
): GitCommitResult {
  const repoRoot = detectGitRepoRoot(workingDirectory);
  if (!repoRoot) {
    throw new Error("Not a Git repository.");
  }
  const trimmedMessage = input.message.trim();
  if (!trimmedMessage) {
    throw new Error("Commit message cannot be empty.");
  }
  if (input.files && input.files.length > 0) {
    const safeFiles = input.files.filter(
      (filePath) => filePath.trim().length > 0 && !filePath.includes(".."),
    );
    const addResult = Bun.spawnSync(["git", "-C", repoRoot, "add", "--", ...safeFiles], {
      stdout: "pipe",
      stderr: "pipe",
    });
    if (addResult.exitCode !== 0) {
      throw new Error(decoder.decode(addResult.stderr).trim() || "git add failed.");
    }
  } else {
    const addAll = Bun.spawnSync(["git", "-C", repoRoot, "add", "-A"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    if (addAll.exitCode !== 0) {
      throw new Error(decoder.decode(addAll.stderr).trim() || "git add -A failed.");
    }
  }
  const stagedSecretScan = scanGitRepoForSecretLeaks(repoRoot, "staged");
  if (!stagedSecretScan.safe) {
    // Unstage flagged files without deleting them from the user's disk.
    for (const finding of stagedSecretScan.findings) {
      if (finding.filePath && !finding.filePath.startsWith("<")) {
        Bun.spawnSync(["git", "-C", repoRoot, "reset", "-q", "HEAD", "--", finding.filePath], {
          stdout: "pipe",
          stderr: "pipe",
        });
      }
    }
    throw new Error(formatSecretLeakMessage(stagedSecretScan.findings));
  }
  const commitResult = Bun.spawnSync(
    ["git", "-C", repoRoot, "commit", "-m", trimmedMessage],
    { stdout: "pipe", stderr: "pipe" },
  );
  if (commitResult.exitCode !== 0) {
    const stderrText = decoder.decode(commitResult.stderr).trim();
    const stdoutText = decoder.decode(commitResult.stdout).trim();
    throw new Error(stderrText || stdoutText || "git commit failed.");
  }
  const shaResult = Bun.spawnSync(["git", "-C", repoRoot, "rev-parse", "--short", "HEAD"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const branchResult = Bun.spawnSync(
    ["git", "-C", repoRoot, "rev-parse", "--abbrev-ref", "HEAD"],
    { stdout: "pipe", stderr: "pipe" },
  );
  return {
    committed: true,
    sha: decoder.decode(shaResult.stdout).trim() || null,
    branch: decoder.decode(branchResult.stdout).trim() || null,
    message: trimmedMessage,
  };
}

export function pushAndCreatePullRequest(
  workingDirectory: string,
  input: { title?: string; body?: string; draft?: boolean; baseBranch?: string; createPr?: boolean },
): GitPullRequestResult {
  const repoRoot = detectGitRepoRoot(workingDirectory);
  if (!repoRoot) {
    return { pushed: false, prUrl: null, branch: null, error: "Not a Git repository." };
  }
  const branchResult = Bun.spawnSync(
    ["git", "-C", repoRoot, "rev-parse", "--abbrev-ref", "HEAD"],
    { stdout: "pipe", stderr: "pipe" },
  );
  const branch = decoder.decode(branchResult.stdout).trim() || null;
  if (!branch || branch === "HEAD") {
    return { pushed: false, prUrl: null, branch: null, error: "Detached HEAD cannot be pushed." };
  }
  const outgoingSecretScan = scanGitRepoForSecretLeaks(repoRoot, "outgoing");
  if (!outgoingSecretScan.safe) {
    return {
      pushed: false,
      prUrl: null,
      branch,
      error: formatSecretLeakMessage(outgoingSecretScan.findings),
    };
  }
  const pushResult = Bun.spawnSync(["git", "-C", repoRoot, "push", "-u", "origin", branch], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (pushResult.exitCode !== 0) {
    return {
      pushed: false,
      prUrl: null,
      branch,
      error: decoder.decode(pushResult.stderr).trim() || "git push failed.",
    };
  }
  if (input.createPr === false) {
    return { pushed: true, prUrl: null, branch };
  }
  const ghBinary = Bun.which("gh");
  if (!ghBinary) {
    return {
      pushed: true,
      prUrl: null,
      branch,
      error: "GitHub CLI (gh) is not installed; branch pushed without creating PR.",
    };
  }
  const prArgs = [ghBinary, "pr", "create", "--title", input.title?.trim() || branch, "--body", input.body?.trim() || ""];
  if (input.draft) {
    prArgs.push("--draft");
  }
  if (input.baseBranch?.trim()) {
    prArgs.push("--base", input.baseBranch.trim());
  }
  const prResult = Bun.spawnSync(prArgs, {
    cwd: repoRoot,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (prResult.exitCode !== 0) {
    return {
      pushed: true,
      prUrl: null,
      branch,
      error: decoder.decode(prResult.stderr).trim() || "gh pr create failed.",
    };
  }
  const prUrl = decoder.decode(prResult.stdout).trim().split(/\r?\n/).pop() ?? null;
  return { pushed: true, prUrl, branch };
}

export function captureTurnSnapshot(
  workingDirectory: string,
  threadId: string,
  snapshotRoot?: string,
): TurnSnapshotResult | null {
  const repoRoot = detectGitRepoRoot(workingDirectory);
  const safeThreadId = threadId.replace(/[^a-zA-Z0-9_-]/g, "_") || "thread";
  const baseDir = snapshotRoot ?? join(homedir(), ".batten", "tmp", "snapshots", safeThreadId);
  mkdirSync(baseDir, { recursive: true });
  const createdAt = new Date().toISOString();

  if (repoRoot) {
    const untrackedCheck = Bun.spawnSync(
      ["git", "-C", repoRoot, "ls-files", "--others", "--exclude-standard"],
      { stdout: "pipe", stderr: "pipe" },
    );
    const untrackedLines = decoder
      .decode(untrackedCheck.stdout)
      .split(/\r?\n/)
      .filter((line) => line.length > 0);
    if (untrackedLines.length <= MAX_SNAPSHOT_UNTRACKED_FILES) {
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
      }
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
  }
}
