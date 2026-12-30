import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { detectGitRepoRoot as findGitRepoRoot } from "../shared/git-root";
import {
  type LiveDiffFile,
  type LiveDiffReport,
  decoder,
  isWorktreeMetadataPath,
  safeRealpath,
} from "./types";

const MAX_DIFF_FILE_BYTES = 65_536;
const LIVE_DIFF_CACHE_TTL_MS = 2_000;

const liveDiffCache = new Map<string, { report: LiveDiffReport; cachedAtMs: number; repoKey: string }>();
const liveDiffInflight = new Map<string, Promise<LiveDiffReport>>();

function resolveRepoRoot(directory: string): string | null {
  const resolved = resolve(directory);
  if (!existsSync(resolved)) {
    return null;
  }
  const topLevel = findGitRepoRoot(resolved);
  return topLevel ? safeRealpath(topLevel) : null;
}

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

export function collectLiveDiff(workingDirectory: string): LiveDiffReport {
  const repoRoot = resolveRepoRoot(workingDirectory);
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
  return buildLiveDiffReportFromOutputs(
    repoRoot,
    decoder.decode(statusResult.stdout),
    decoder.decode(diffResult.stdout),
  );
}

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
