const decoder = new TextDecoder();

export function detectGitRepoRoot(workingDirectory: string): string | null {
  try {
    const result = Bun.spawnSync(
      ["git", "-C", workingDirectory, "rev-parse", "--show-toplevel"],
      { stdout: "pipe", stderr: "pipe" },
    );
    if (result.exitCode !== 0) {
      return null;
    }
    const root = decoder.decode(result.stdout).trim();
    return root.length > 0 ? root : null;
  } catch {
    return null;
  }
}
