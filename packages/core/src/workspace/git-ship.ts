import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { formatSecretLeakMessage, scanGitRepoForSecretLeaks } from "../secret-leak-gate";
import { detectGitRepoRoot as findGitRepoRoot } from "../shared/git-root";
import { collectLiveDiff } from "./live-diff";
import {
  type GitCommitResult,
  type GitPullRequestResult,
  type GitShipStatus,
  decoder,
  isWorktreeMetadataPath,
  safeRealpath,
} from "./types";

export async function execCommandAsync(
  args: string[],
  options?: { cwd?: string },
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(args, {
    cwd: options?.cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
}

export function detectGitRepoRoot(directory: string): string | null {
  const resolved = resolve(directory);
  if (!existsSync(resolved)) {
    return null;
  }
  const topLevel = findGitRepoRoot(resolved);
  return topLevel ? safeRealpath(topLevel) : null;
}

export async function getGitShipStatus(workingDirectory: string): Promise<GitShipStatus> {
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
  const [branchResult, statusResult, revList, remoteResult, symRef] = await Promise.all([
    execCommandAsync(["git", "-C", repoRoot, "rev-parse", "--abbrev-ref", "HEAD"]),
    execCommandAsync(["git", "-C", repoRoot, "status", "--porcelain"]),
    execCommandAsync(["git", "-C", repoRoot, "rev-list", "--left-right", "--count", "@{u}...HEAD"]),
    execCommandAsync(["git", "-C", repoRoot, "remote", "get-url", "origin"]),
    execCommandAsync(["git", "-C", repoRoot, "symbolic-ref", "--short", "refs/remotes/origin/HEAD"]),
  ]);
  const branch = branchResult.stdout.trim() || null;
  const changedLines = statusResult.stdout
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
  if (revList.exitCode === 0) {
    const parts = revList.stdout.trim().split(/\s+/);
    behind = Number.parseInt(parts[0] ?? "0", 10) || 0;
    ahead = Number.parseInt(parts[1] ?? "0", 10) || 0;
  }

  const remoteUrl = remoteResult.exitCode === 0 ? remoteResult.stdout.trim() || null : null;
  const baseBranch =
    symRef.exitCode === 0 ? symRef.stdout.trim().replace(/^origin\//, "") || null : "main";

  const ghBinary = Bun.which("gh");
  let ghAvailable = false;
  if (ghBinary && remoteUrl) {
    const ghAuth = await execCommandAsync([ghBinary, "auth", "status"]);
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

export async function pushAndCreatePullRequest(
  workingDirectory: string,
  input: { title?: string; body?: string; draft?: boolean; baseBranch?: string; createPr?: boolean },
): Promise<GitPullRequestResult> {
  const repoRoot = detectGitRepoRoot(workingDirectory);
  if (!repoRoot) {
    return { pushed: false, prUrl: null, branch: null, error: "Not a Git repository." };
  }
  const branchResult = await execCommandAsync(
    ["git", "-C", repoRoot, "rev-parse", "--abbrev-ref", "HEAD"],
  );
  const branch = branchResult.stdout.trim() || null;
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
  const pushResult = await execCommandAsync(["git", "-C", repoRoot, "push", "-u", "origin", branch]);
  if (pushResult.exitCode !== 0) {
    return {
      pushed: false,
      prUrl: null,
      branch,
      error: pushResult.stderr.trim() || "git push failed.",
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
  const prResult = await execCommandAsync(prArgs, { cwd: repoRoot });
  if (prResult.exitCode !== 0) {
    return {
      pushed: true,
      prUrl: null,
      branch,
      error: prResult.stderr.trim() || "gh pr create failed.",
    };
  }
  const prUrl = prResult.stdout.trim().split(/\r?\n/).pop() ?? null;
  return { pushed: true, prUrl, branch };
}
