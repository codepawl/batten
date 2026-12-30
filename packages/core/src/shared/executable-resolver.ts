import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, posix } from "node:path";

export function isWindowsStoreAliasStub(
  filePath: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform !== "win32") {
    return false;
  }
  if (!/[\\/]microsoft[\\/]windowsapps[\\/]/i.test(filePath)) {
    return false;
  }
  try {
    return statSync(filePath).size === 0;
  } catch {
    // Windows Store AppExecutionAlias reparse points throw EACCES on statSync.
    return true;
  }
}

export function findOnPathExcludingStubs(
  commandName: string,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const rawPath = process.env["PATH"] ?? process.env["Path"] ?? "";
  if (!rawPath) {
    return null;
  }
  const pathSep = platform === "win32" ? ";" : delimiter;
  const exts =
    platform === "win32"
      ? (process.env["PATHEXT"] ?? ".EXE;.CMD;.BAT;.COM")
          .split(";")
          .map((ext) => ext.trim())
          .filter(Boolean)
      : [""];
  const hasExt = /\.[a-z0-9]+$/i.test(commandName);
  for (const dir of rawPath.split(pathSep)) {
    const trimmedDir = dir.trim();
    if (!trimmedDir) {
      continue;
    }
    const names =
      hasExt || platform !== "win32"
        ? [commandName]
        : exts.map((ext) => `${commandName}${ext}`);
    for (const candidateName of names) {
      const candidatePath = join(trimmedDir, candidateName);
      if (existsSync(candidatePath) && !isWindowsStoreAliasStub(candidatePath, platform)) {
        return candidatePath;
      }
    }
  }
  return null;
}

export function resolveExecutablePath(
  commandName: string,
  options?: { which?: (name: string) => string | null; platform?: NodeJS.Platform },
): string | null {
  const platform = options?.platform ?? process.platform;
  const whichFn = options?.which ?? Bun.which;
  const fromPath = whichFn(commandName);
  if (fromPath && !isWindowsStoreAliasStub(fromPath, platform)) {
    return fromPath;
  }
  if (fromPath && platform === "win32") {
    const nonStubFromPath = findOnPathExcludingStubs(commandName, platform);
    if (nonStubFromPath) {
      return nonStubFromPath;
    }
  }
  const home = homedir();
  const lowered = commandName.toLowerCase();
  const candidates: string[] = [];

  if (platform === "win32") {
    if (lowered === "agy") {
      candidates.push(join(home, ".local", "bin", "agy.exe"));
    } else if (lowered === "codex") {
      candidates.push(
        join(home, "AppData", "Local", "Programs", "OpenAI", "Codex", "bin", "codex.exe"),
      );
    } else if (lowered === "claude") {
      candidates.push(join(home, ".local", "bin", "claude.exe"));
    } else if (lowered === "ollama") {
      candidates.push(join(home, "AppData", "Local", "Programs", "Ollama", "ollama.exe"));
    } else {
      candidates.push(join(home, ".local", "bin", `${commandName}.exe`));
    }
  } else {
    const homebrewBin = posix.join("/", "opt", "homebrew", "bin", commandName);
    const localBin = posix.join("/", "usr", "local", "bin", commandName);
    candidates.push(join(home, ".local", "bin", commandName), homebrewBin, localBin);
    if (lowered === "codex") {
      candidates.push(
        posix.join("/", "Applications", "Codex.app", "Contents", "Resources", "codex"),
      );
    } else if (lowered === "ollama") {
      candidates.push(
        posix.join("/", "Applications", "Ollama.app", "Contents", "Resources", "ollama"),
      );
    } else {
      candidates.push(posix.join("/", "usr", "bin", commandName));
    }
  }

  for (const candidate of candidates) {
    if (existsSync(candidate) && !isWindowsStoreAliasStub(candidate, platform)) {
      return candidate;
    }
  }
  return null;
}
