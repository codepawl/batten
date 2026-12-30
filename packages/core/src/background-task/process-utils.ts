import {
  DEFAULT_MAX_CONCURRENT,
  MAX_CONCURRENT,
  MAX_WATCH_PATTERN_LENGTH,
  MIN_CONCURRENT,
  type BackgroundTaskSnapshot,
} from "./types";

export function clampMaxConcurrent(rawLimit: number): number {
  if (!Number.isFinite(rawLimit)) {
    return DEFAULT_MAX_CONCURRENT;
  }
  return Math.max(MIN_CONCURRENT, Math.min(MAX_CONCURRENT, Math.trunc(rawLimit)));
}

export function compileWatchPattern(rawPattern: string | undefined): RegExp | null {
  if (typeof rawPattern !== "string") {
    return null;
  }
  const trimmed = rawPattern.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.length > MAX_WATCH_PATTERN_LENGTH) {
    throw new Error(`watchPattern exceeds maximum length of ${MAX_WATCH_PATTERN_LENGTH} characters.`);
  }
  try {
    return new RegExp(trimmed);
  } catch (error) {
    throw new Error(
      `Invalid watchPattern regex '${trimmed}': ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function collectPosixDescendantPids(rootPid: number): number[] {
  const visited = new Set<number>([rootPid]);
  const ordered: number[] = [];
  const queue: number[] = [rootPid];
  while (queue.length > 0 && ordered.length < 128) {
    const currentPid = queue.shift()!;
    try {
      const scan = Bun.spawnSync(["pgrep", "-P", String(currentPid)], {
        stdout: "pipe",
        stderr: "ignore",
      });
      if (scan.exitCode !== 0 || !scan.stdout) {
        continue;
      }
      const text = new TextDecoder().decode(scan.stdout);
      for (const rawLine of text.split(/\r?\n/)) {
        const childPid = Number.parseInt(rawLine.trim(), 10);
        if (Number.isInteger(childPid) && childPid > 0 && !visited.has(childPid)) {
          visited.add(childPid);
          ordered.push(childPid);
          queue.push(childPid);
        }
      }
    } catch {
      break;
    }
  }
  return ordered;
}

export function killProcessTree(subprocess: Bun.Subprocess<"pipe", "pipe", "pipe"> | null): void {
  if (!subprocess) {
    return;
  }
  const processId = subprocess.pid;
  if (typeof processId === "number" && processId > 0) {
    if (process.platform === "win32") {
      try {
        Bun.spawnSync(["taskkill", "/T", "/F", "/PID", String(processId)], {
          stdout: "ignore",
          stderr: "ignore",
        });
      } catch {
        // Fall through to subprocess.kill().
      }
    } else {
      const descendants = collectPosixDescendantPids(processId);
      for (let index = descendants.length - 1; index >= 0; index -= 1) {
        try {
          process.kill(descendants[index]!, "SIGKILL");
        } catch {
          // Child may have already exited.
        }
      }
      try {
        process.kill(-processId, "SIGKILL");
      } catch {
        // Process group may not exist or already exited.
      }
    }
  }
  try {
    subprocess.kill(process.platform === "win32" ? undefined : "SIGKILL");
  } catch {
    // Process may already have exited.
  }
}

export function cloneSnapshot(snapshot: BackgroundTaskSnapshot): BackgroundTaskSnapshot {
  return {
    ...snapshot,
    logTail: [...snapshot.logTail],
  };
}
