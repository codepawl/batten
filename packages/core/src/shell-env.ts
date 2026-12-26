import { existsSync } from "node:fs";
import { delimiter, dirname } from "node:path";
import type { DefaultShell } from "@batten/protocol";
import { isWindowsStoreAliasStub, resolveExecutablePath } from "./provider-loader";

export interface ShellOptionDescriptor {
  id: DefaultShell;
  label: string;
  executable: string;
  available: boolean;
}

const WINDOWS_GIT_BASH_PATHS = [
  "C:\\Program Files\\Git\\bin\\bash.exe",
  "C:\\Program Files (x86)\\Git\\bin\\bash.exe",
];

function findWindowsGitBash(): string | null {
  for (const candidate of WINDOWS_GIT_BASH_PATHS) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return resolveExecutablePath("bash");
}

export function resolveConfiguredShellPrefix(
  defaultShell: DefaultShell,
  platform: NodeJS.Platform = process.platform,
): string[] {
  if (platform === "win32") {
    switch (defaultShell) {
      case "pwsh": {
        const executable = resolveExecutablePath("pwsh") ?? "pwsh.exe";
        return [executable, "-NoProfile", "-Command"];
      }
      case "git-bash": {
        const executable = findWindowsGitBash() ?? "bash.exe";
        return [executable, "-lc"];
      }
      case "cmd":
        return ["cmd.exe", "/d", "/s", "/c"];
      case "powershell":
      case "auto":
      default:
        return ["powershell.exe", "-NoProfile", "-Command"];
    }
  }

  switch (defaultShell) {
    case "zsh": {
      const executable = resolveExecutablePath("zsh") ?? "/bin/zsh";
      return [executable, "-lc"];
    }
    case "bash": {
      const executable = resolveExecutablePath("bash") ?? "/bin/bash";
      return [executable, "-lc"];
    }
    case "sh":
      return ["/bin/sh", "-lc"];
    case "auto":
    default: {
      const fallbackShell = process.env["SHELL"]?.trim() || "/bin/sh";
      return [fallbackShell, "-lc"];
    }
  }
}

export function resolveConfiguredShellArgs(
  command: string,
  defaultShell: DefaultShell,
  platform: NodeJS.Platform = process.platform,
): string[] {
  return [...resolveConfiguredShellPrefix(defaultShell, platform), command];
}

export function listAvailableShells(
  platform: NodeJS.Platform = process.platform,
): ShellOptionDescriptor[] {
  if (platform === "win32") {
    const pwshPath = resolveExecutablePath("pwsh");
    const gitBashPath = findWindowsGitBash();
    const powershellPath = resolveExecutablePath("powershell.exe") ?? "powershell.exe";
    return [
      {
        id: "auto",
        label: "Auto (PowerShell)",
        executable: powershellPath,
        available: true,
      },
      {
        id: "powershell",
        label: "Windows PowerShell",
        executable: powershellPath,
        available: Boolean(resolveExecutablePath("powershell.exe")),
      },
      {
        id: "pwsh",
        label: "PowerShell 7 (pwsh)",
        executable: pwshPath ?? "pwsh.exe",
        available: Boolean(pwshPath),
      },
      {
        id: "git-bash",
        label: "Git Bash",
        executable: gitBashPath ?? "bash.exe",
        available: Boolean(gitBashPath),
      },
      {
        id: "cmd",
        label: "Command Prompt (cmd)",
        executable: "cmd.exe",
        available: true,
      },
    ];
  }

  const autoShell = process.env["SHELL"]?.trim() || "/bin/sh";
  const zshPath = resolveExecutablePath("zsh");
  const bashPath = resolveExecutablePath("bash");
  return [
    {
      id: "auto",
      label: `Auto (${autoShell})`,
      executable: autoShell,
      available: true,
    },
    {
      id: "zsh",
      label: "Zsh",
      executable: zshPath ?? "/bin/zsh",
      available: Boolean(zshPath),
    },
    {
      id: "bash",
      label: "Bash",
      executable: bashPath ?? "/bin/bash",
      available: Boolean(bashPath),
    },
    {
      id: "sh",
      label: "POSIX sh",
      executable: "/bin/sh",
      available: existsSync("/bin/sh"),
    },
  ];
}

export function resolveToolPath(
  name: string,
  toolPathOverrides: Record<string, string> = {},
): { path: string | null; detectedPath: string | null; overridePath: string | null; available: boolean } {
  const detectedPath = resolveExecutablePath(name);
  const rawOverride = toolPathOverrides[name]?.trim() ?? "";
  if (rawOverride.length > 0) {
    return {
      path: rawOverride,
      detectedPath,
      overridePath: rawOverride,
      available: existsSync(rawOverride) && !isWindowsStoreAliasStub(rawOverride),
    };
  }
  return {
    path: detectedPath,
    detectedPath,
    overridePath: null,
    available: Boolean(detectedPath),
  };
}

export function buildToolOverrideEnv(
  baseEnv: NodeJS.ProcessEnv | Record<string, string | undefined>,
  toolPathOverrides: Record<string, string> = {},
  customEnvVars: Record<string, string> = {},
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (typeof value === "string") {
      merged[key] = value;
    }
  }

  for (const [rawKey, rawValue] of Object.entries(customEnvVars)) {
    const key = rawKey.trim();
    if (key.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      merged[key] = rawValue;
    }
  }

  const prependDirs: string[] = [];
  const seen = new Set<string>();
  for (const rawPath of Object.values(toolPathOverrides)) {
    const trimmed = rawPath.trim();
    if (trimmed.length === 0 || !existsSync(trimmed)) {
      continue;
    }
    const dir = dirname(trimmed);
    const key = platform === "win32" ? dir.toLowerCase() : dir;
    if (!seen.has(key)) {
      seen.add(key);
      prependDirs.push(dir);
    }
  }

  if (prependDirs.length > 0) {
    const pathKey =
      Object.keys(merged).find((entry) => entry.toLowerCase() === "path") ??
      (platform === "win32" ? "Path" : "PATH");
    const existingPath = merged[pathKey] ?? "";
    const sep = platform === "win32" ? ";" : delimiter;
    merged[pathKey] = existingPath
      ? `${prependDirs.join(sep)}${sep}${existingPath}`
      : prependDirs.join(sep);
  }

  return merged;
}
