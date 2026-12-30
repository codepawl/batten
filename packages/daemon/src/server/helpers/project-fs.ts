import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import {
  detectGitRepoRoot,
  listBattenPlaybooks,
  resolveConfiguredShellArgs,
} from "@batten/core";
import type { AppSettings } from "@batten/protocol";
import { MAX_INSTALLED_SKILLS } from "../http-utils";
import type { ProjectInspection } from "../types";

export const MAX_KNOWN_PROJECTS = 24;

export const SKIPPED_FILE_DIRS = new Set([
  ".git",
  "node_modules",
  "target",
  "dist",
  ".worktrees",
  ".next",
]);

export function resolveCanonicalPath(targetPath: string): string {
  const absolute = resolve(targetPath);
  const trailingParts: string[] = [];
  let current = absolute;
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) {
      return absolute;
    }
    trailingParts.unshift(basename(current));
    current = parent;
  }
  try {
    return join(realpathSync(current), ...trailingParts);
  } catch {
    return absolute;
  }
}

export function normalizeProjectPathKey(targetPath: string): string {
  const resolvedPath = resolveCanonicalPath(targetPath);
  return process.platform === "win32" ? resolvedPath.toLowerCase() : resolvedPath;
}

export function stripWorktreeSuffix(directory: string): string {
  const trimmed = directory.trim();
  if (!trimmed) {
    return trimmed;
  }
  const match = /^(.*?)[\\/]\.worktrees[\\/]batten-[^\\/]+(?:[\\/].*)?$/i.exec(trimmed);
  if (match && match[1]) {
    return match[1];
  }
  return trimmed;
}

export function inspectProjectDirectory(directory: string): ProjectInspection {
  const resolvedDirectory = resolve(directory);
  const displayDirectory = stripWorktreeSuffix(resolvedDirectory);
  const projectName = basename(displayDirectory) || displayDirectory;
  try {
    if (!existsSync(resolvedDirectory) || !statSync(resolvedDirectory).isDirectory()) {
      return {
        exists: false,
        directory: resolvedDirectory,
        name: projectName,
        isGitRepo: false,
        repoRoot: null,
        branch: null,
        canWorktree: false,
      };
    }
  } catch {
    return {
      exists: false,
      directory: resolvedDirectory,
      name: projectName,
      isGitRepo: false,
      repoRoot: null,
      branch: null,
      canWorktree: false,
    };
  }

  const repoRoot = detectGitRepoRoot(resolvedDirectory);
  if (!repoRoot) {
    return {
      exists: true,
      directory: resolvedDirectory,
      name: projectName,
      isGitRepo: false,
      repoRoot: null,
      branch: null,
      canWorktree: false,
    };
  }

  const headCheck = Bun.spawnSync(["git", "-C", repoRoot, "rev-parse", "--verify", "HEAD"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const canWorktree = headCheck.exitCode === 0;
  let branch: string | null = null;
  if (canWorktree) {
    const branchResult = Bun.spawnSync(
      ["git", "-C", repoRoot, "rev-parse", "--abbrev-ref", "HEAD"],
      { stdout: "pipe", stderr: "pipe" },
    );
    const branchText = new TextDecoder().decode(branchResult.stdout).trim();
    if (branchResult.exitCode === 0 && branchText === "HEAD") {
      const shortResult = Bun.spawnSync(
        ["git", "-C", repoRoot, "rev-parse", "--short", "HEAD"],
        { stdout: "pipe", stderr: "pipe" },
      );
      const shortText = new TextDecoder().decode(shortResult.stdout).trim();
      branch = shortResult.exitCode === 0 && shortText ? shortText : "HEAD";
    } else if (branchResult.exitCode === 0 && branchText) {
      branch = branchText;
    } else {
      branch = "HEAD";
    }
  } else {
    branch = "unborn";
  }

  return {
    exists: true,
    directory: resolvedDirectory,
    name: projectName,
    isGitRepo: true,
    repoRoot,
    branch,
    canWorktree,
  };
}

export function listWorkspaceEntries(
  rootDirectory: string,
  query: string,
  maxResults = 40,
): Array<{ path: string; name: string; kind: "file" | "folder" }> {
  const canonicalRoot = resolve(rootDirectory);
  if (!existsSync(canonicalRoot)) {
    return [];
  }
  const normalizedQuery = query.trim().toLowerCase();
  const collected: Array<{ path: string; name: string; kind: "file" | "folder"; score: number }> = [];
  const stack: string[] = [canonicalRoot];
  let visited = 0;

  while (stack.length > 0 && visited < 4000) {
    const currentDirectory = stack.pop() as string;
    let directoryEntries;
    try {
      directoryEntries = readdirSync(currentDirectory, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of directoryEntries) {
      visited += 1;
      if (visited >= 4000) {
        break;
      }
      if (entry.isDirectory()) {
        if (SKIPPED_FILE_DIRS.has(entry.name)) {
          continue;
        }
        const fullDirectoryPath = join(currentDirectory, entry.name);
        stack.push(fullDirectoryPath);
        const relativePath = relative(canonicalRoot, fullDirectoryPath).replaceAll("\\", "/");
        const loweredName = entry.name.toLowerCase();
        const loweredPath = relativePath.toLowerCase();
        if (!normalizedQuery || loweredPath.includes(normalizedQuery)) {
          const score = !normalizedQuery
            ? 2
            : loweredName === normalizedQuery
              ? 0
              : loweredName.startsWith(normalizedQuery)
                ? 1
                : loweredPath.includes(normalizedQuery)
                  ? 3
                  : 4;
          collected.push({ path: relativePath, name: entry.name, kind: "folder", score });
        }
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      const relativePath = relative(canonicalRoot, join(currentDirectory, entry.name)).replaceAll(
        "\\",
        "/",
      );
      const loweredName = entry.name.toLowerCase();
      const loweredPath = relativePath.toLowerCase();
      if (!normalizedQuery || loweredPath.includes(normalizedQuery)) {
        const score = !normalizedQuery
          ? 3
          : loweredName === normalizedQuery
            ? 0
            : loweredName.startsWith(normalizedQuery)
              ? 1
              : loweredPath.includes(normalizedQuery)
                ? 3
                : 4;
        collected.push({ path: relativePath, name: entry.name, kind: "file", score });
      }
    }
  }

  return collected
    .sort((left, right) => {
      if (left.score !== right.score) {
        return left.score - right.score;
      }
      if (left.kind !== right.kind) {
        return left.kind === "folder" ? -1 : 1;
      }
      return left.path.localeCompare(right.path);
    })
    .slice(0, maxResults)
    .map(({ path: entryPath, name, kind }) => ({ path: entryPath, name, kind }));
}

export function listInstalledSkills(
  projectDirectory?: string,
): Array<{
  name: string;
  description: string;
  icon?: string;
  source: "Workspace" | "Global" | "Builtin";
  estimatedTokens: number;
}> {
  return listBattenPlaybooks({
    projectDir: projectDirectory && projectDirectory.trim() ? projectDirectory.trim() : undefined,
  })
    .map((entry) => ({
      name: entry.name,
      description: entry.description,
      ...(entry.icon ? { icon: entry.icon } : {}),
      source: (entry.source === "project"
        ? "Workspace"
        : entry.source === "global"
          ? "Global"
          : "Builtin") as "Workspace" | "Global" | "Builtin",
      estimatedTokens: entry.estimatedTokens,
    }))
    .slice(0, MAX_INSTALLED_SKILLS);
}

export function listWorkspaceFiles(
  rootDirectory: string,
  query: string,
  maxResults = 80,
): string[] {
  const canonicalRoot = resolve(rootDirectory);
  if (!existsSync(canonicalRoot)) {
    return [];
  }
  const normalizedQuery = query.trim().toLowerCase();
  const matches: string[] = [];
  const stack: string[] = [canonicalRoot];
  let visited = 0;

  while (stack.length > 0 && matches.length < maxResults && visited < 4000) {
    const currentDir = stack.pop() as string;
    let entries;
    try {
      entries = readdirSync(currentDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      visited += 1;
      if (visited >= 4000 || matches.length >= maxResults) {
        break;
      }
      if (entry.isDirectory()) {
        if (!SKIPPED_FILE_DIRS.has(entry.name)) {
          stack.push(join(currentDir, entry.name));
        }
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      const relativePath = relative(canonicalRoot, join(currentDir, entry.name)).replaceAll(
        "\\",
        "/",
      );
      if (!normalizedQuery || relativePath.toLowerCase().includes(normalizedQuery)) {
        matches.push(relativePath);
      }
    }
  }
  return matches.sort();
}

export function isFileMutationTool(toolName: string): boolean {
  const lowered = toolName.toLowerCase();
  return (
    lowered === "edit" ||
    lowered === "write" ||
    lowered === "patch" ||
    lowered === "apply_patch" ||
    lowered === "edit_file" ||
    lowered === "write_file" ||
    lowered.includes("file_change")
  );
}

export function buildShellArgs(
  command: string,
  defaultShell: AppSettings["defaultShell"] = "auto",
): string[] {
  return resolveConfiguredShellArgs(command, defaultShell);
}

export function spawnDetachedExternal(
  target: "folder" | "terminal",
  directory: string,
  defaultShell: AppSettings["defaultShell"] = "auto",
): void {
  if (process.platform === "win32") {
    if (target === "folder") {
      Bun.spawn(["explorer.exe", directory], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      }).unref();
    } else {
      const terminalArgs =
        defaultShell === "cmd"
          ? ["cmd.exe", "/c", "start", "", "cmd.exe", "/K", `cd /d "${directory}"`]
          : defaultShell === "pwsh"
            ? ["cmd.exe", "/c", "start", "", "pwsh.exe", "-NoExit", "-WorkingDirectory", directory]
            : ["cmd.exe", "/c", "start", "", "powershell.exe", "-NoExit", "-WorkingDirectory", directory];
      Bun.spawn(terminalArgs, {
        cwd: directory,
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      }).unref();
    }
    return;
  }
  if (process.platform === "darwin") {
    const args = target === "folder" ? ["open", directory] : ["open", "-a", "Terminal", directory];
    Bun.spawn(args, { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).unref();
    return;
  }
  const args = target === "folder" ? ["xdg-open", directory] : ["x-terminal-emulator"];
  Bun.spawn(args, {
    cwd: directory,
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  }).unref();
}

export async function pickFolderNative(initialDirectory?: string): Promise<string | null> {
  const validInitial =
    initialDirectory && existsSync(initialDirectory) ? resolve(initialDirectory) : undefined;

  if (process.platform === "win32") {
    const shellExecutable = Bun.which("pwsh") ?? "powershell.exe";
    const script = [
      "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
      "Add-Type -AssemblyName System.Windows.Forms",
      "Add-Type -AssemblyName System.Drawing",
      "$dialog = New-Object System.Windows.Forms.FolderBrowserDialog",
      "$dialog.Description = 'Choose project folder'",
      "$dialog.ShowNewFolderButton = $true",
      "if ($dialog.PSObject.Properties['UseDescriptionForTitle']) { $dialog.UseDescriptionForTitle = $true }",
      "if ($dialog.PSObject.Properties['AutoUpgradeEnabled']) { $dialog.AutoUpgradeEnabled = $true }",
      "if ($env:BATTEN_PICK_DIR -and (Test-Path -LiteralPath $env:BATTEN_PICK_DIR)) { if ($dialog.PSObject.Properties['InitialDirectory']) { $dialog.InitialDirectory = $env:BATTEN_PICK_DIR } else { $dialog.SelectedPath = $env:BATTEN_PICK_DIR } }",
      "$owner = New-Object System.Windows.Forms.Form",
      "$owner.TopMost = $true",
      "$owner.Opacity = 0",
      "$owner.ShowInTaskbar = $false",
      "$owner.StartPosition = 'Manual'",
      "$owner.Location = New-Object System.Drawing.Point(-32000, -32000)",
      "$owner.Size = New-Object System.Drawing.Size(1, 1)",
      "$owner.Show()",
      "$owner.Activate()",
      "try { if ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Write($dialog.SelectedPath) } } finally { $owner.Dispose(); $dialog.Dispose() }",
    ].join("; ");
    const env = validInitial
      ? { ...process.env, BATTEN_PICK_DIR: validInitial }
      : { ...process.env };
    const subprocess = Bun.spawn(
      [shellExecutable, "-NoProfile", "-STA", "-Command", script],
      { stdin: "ignore", stdout: "pipe", stderr: "pipe", env },
    );
    const [stdoutText, stderrText, exitCode] = await Promise.all([
      new Response(subprocess.stdout).text(),
      new Response(subprocess.stderr).text(),
      subprocess.exited,
    ]);
    if (exitCode !== 0) {
      throw new Error(stderrText.trim() || `Folder picker exited with code ${exitCode}`);
    }
    const selected = stdoutText.trim();
    return selected.length > 0 ? selected : null;
  }

  if (process.platform === "darwin") {
    const script = [
      "on run argv",
      "  try",
      "    if (count of argv) > 0 then",
      "      set startDir to POSIX file (item 1 of argv)",
      '      return POSIX path of (choose folder with prompt "Choose project folder" default location startDir)',
      "    else",
      '      return POSIX path of (choose folder with prompt "Choose project folder")',
      "    end if",
      "  on error number -128",
      '    return ""',
      "  end try",
      "end run",
    ].join("\n");
    const commandArgs = validInitial
      ? ["osascript", "-e", script, validInitial]
      : ["osascript", "-e", script];
    const subprocess = Bun.spawn(commandArgs, {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdoutText, stderrText, exitCode] = await Promise.all([
      new Response(subprocess.stdout).text(),
      new Response(subprocess.stderr).text(),
      subprocess.exited,
    ]);
    if (exitCode !== 0) {
      throw new Error(stderrText.trim() || `Folder picker exited with code ${exitCode}`);
    }
    const selected = stdoutText.trim().replace(/\/+$/, "");
    return selected.length > 0 ? selected : null;
  }

  const zenityArgs = [
    "zenity",
    "--file-selection",
    "--directory",
    "--title=Choose project folder",
    ...(validInitial ? [`--filename=${validInitial}/`] : []),
  ];
  try {
    const subprocess = Bun.spawn(zenityArgs, {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdoutText, stderrText, exitCode] = await Promise.all([
      new Response(subprocess.stdout).text(),
      new Response(subprocess.stderr).text(),
      subprocess.exited,
    ]);
    if (exitCode === 1) {
      return null;
    }
    if (exitCode !== 0) {
      throw new Error(stderrText.trim() || `zenity exited with code ${exitCode}`);
    }
    const selected = stdoutText.trim();
    return selected.length > 0 ? selected : null;
  } catch (zenityError) {
    const message = zenityError instanceof Error ? zenityError.message : String(zenityError);
    if (!message.includes("ENOENT") && !message.includes("not found")) {
      throw zenityError;
    }
  }

  const kdialogArgs = ["kdialog", "--getexistingdirectory", validInitial ?? homedir()];
  const fallbackProcess = Bun.spawn(kdialogArgs, {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [fallbackOut, fallbackErr, fallbackCode] = await Promise.all([
    new Response(fallbackProcess.stdout).text(),
    new Response(fallbackProcess.stderr).text(),
    fallbackProcess.exited,
  ]);
  if (fallbackCode === 1) {
    return null;
  }
  if (fallbackCode !== 0) {
    throw new Error(fallbackErr.trim() || `kdialog exited with code ${fallbackCode}`);
  }
  const selected = fallbackOut.trim();
  return selected.length > 0 ? selected : null;
}
