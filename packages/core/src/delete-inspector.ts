import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";
import type { AutoApprovalStrictness } from "@batten/protocol";

export const RECONSTRUCTIBLE_CACHE_DIR_NAMES = new Set([
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".astro",
  ".turbo",
  "target",
  "coverage",
  ".vite",
  ".parcel-cache",
  ".cache",
  ".venv",
  "venv",
  "out",
  "tmp",
  ".tmp",
  ".tox",
  ".nox",
]);

const DELETE_HEAD_PATTERN = /^(?:remove-item|rm|ri|del|erase|rmdir|rd|unlink)\s+(.+)$/i;
const RECURSIVE_FLAG_PATTERN =
  /(?:^|\s)(?:-recurse|-r|-rf|-fr|\/s|--recursive)(?=\s|$)/i;
const GIT_METADATA_PATTERN = /(?:^|[\\/])\.git(?:[\\/]|$)/i;
const SENSITIVE_MARKERS = [
  ".ssh/",
  ".ssh\\",
  "id_rsa",
  "id_ed25519",
  "credentials.json",
  ".aws/credentials",
  ".aws\\credentials",
  ".gnupg/",
  ".gnupg\\",
  ".npmrc",
  "secrets.env",
  ".secrets.key",
  "daemon.token",
  "/etc/shadow",
  "c:\\windows\\system32",
];

const MAX_COUNTED_FILES = 201;
const decoder = new TextDecoder();

export type DeleteInspectionResult =
  | { kind: "not_delete" }
  | {
      kind: "allow";
      reason: string;
      category:
        | "reconstructible_cache"
        | "missing_target"
        | "gitignored"
        | "git_clean"
        | "single_file";
    }
  | {
      kind: "deny_and_continue";
      rule: "broad_wildcard_delete";
      reason: string;
    }
  | {
      kind: "ask_user";
      rule: "destructive_command" | "sensitive_path";
      reason: string;
    };

function hasUnsafeCommandSubstitution(command: string): boolean {
  if (command.includes("$(")) {
    return true;
  }
  const withoutSafePsEscapes = command.replace(/"((?:[^"`$\r\n]|`[nrt])*)"/g, (quoted) =>
    quoted.replace(/`[nrt]/g, ""),
  );
  return withoutSafePsEscapes.includes("`");
}

function hasUnsafeRedirectionOutsideQuotes(segment: string): boolean {
  let inSingle = false;
  let inDouble = false;
  for (let index = 0; index < segment.length; index += 1) {
    const character = segment[index]!;
    if (character === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (character === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (!inSingle && !inDouble && (character === ">" || character === "<")) {
      return true;
    }
  }
  return false;
}

function unquoteToken(rawToken: string): string {
  const trimmed = rawToken.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function splitArgsPreservingQuotes(rawArgs: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  for (let index = 0; index < rawArgs.length; index += 1) {
    const character = rawArgs[index]!;
    if (character === "'" && !inDouble) {
      inSingle = !inSingle;
      current += character;
      continue;
    }
    if (character === '"' && !inSingle) {
      inDouble = !inDouble;
      current += character;
      continue;
    }
    if (/\s/.test(character) && !inSingle && !inDouble) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += character;
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

function splitCommaPathsPreservingQuotes(rawToken: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  for (let index = 0; index < rawToken.length; index += 1) {
    const character = rawToken[index]!;
    if (character === "'" && !inDouble) {
      inSingle = !inSingle;
      current += character;
      continue;
    }
    if (character === '"' && !inSingle) {
      inDouble = !inDouble;
      current += character;
      continue;
    }
    if (character === "," && !inSingle && !inDouble) {
      const cleaned = unquoteToken(current);
      if (cleaned.length > 0) {
        parts.push(cleaned);
      }
      current = "";
      continue;
    }
    current += character;
  }
  const trailing = unquoteToken(current);
  if (trailing.length > 0) {
    parts.push(trailing);
  }
  return parts;
}

function normalizeDrivePath(rawPath: string): string {
  const converted = rawPath.replace(/^\/([a-zA-Z]:[\\/])/, "$1");
  const resolved = normalize(resolve(converted));
  return resolved.replace(/^([a-z]):\\/, (_, drive: string) => `${drive.toUpperCase()}:\\`);
}

function realpathCrossPlatform(filePath: string): string {
  if (typeof realpathSync.native === "function") {
    return realpathSync.native(filePath);
  }
  return realpathSync(filePath);
}

function canonicalizeExistingPath(filePath: string): string {
  const normalized = normalizeDrivePath(filePath);
  const missingSegments: string[] = [];
  let cursor = normalized;

  while (!existsSync(cursor)) {
    const parent = dirname(cursor);
    if (parent === cursor) {
      return normalized;
    }
    missingSegments.unshift(basename(cursor));
    cursor = parent;
  }

  try {
    const resolvedBase = normalizeDrivePath(realpathCrossPlatform(cursor));
    if (missingSegments.length === 0) {
      return resolvedBase;
    }
    return normalizeDrivePath(join(resolvedBase, ...missingSegments));
  } catch {
    return normalized;
  }
}

function compareKey(filePath: string): string {
  const canonical = canonicalizeExistingPath(filePath);
  return process.platform === "win32" ? canonical.toLowerCase() : canonical;
}

function isInsideRoot(targetPath: string, rootPath: string): boolean {
  const rel = relative(compareKey(rootPath), compareKey(targetPath));
  if (rel === "") {
    return true;
  }
  if (isAbsolute(rel)) {
    return false;
  }
  return (
    rel !== ".." &&
    !rel.startsWith(`..${sep}`) &&
    !rel.startsWith("../") &&
    !rel.startsWith("..\\")
  );
}

function findContainingRoot(targetPath: string, roots: readonly string[]): string | null {
  for (const root of roots) {
    if (isInsideRoot(targetPath, root)) {
      return root;
    }
  }
  return null;
}

function matchesSensitiveTarget(rawPath: string): boolean {
  const lowered = rawPath.toLowerCase();
  if (SENSITIVE_MARKERS.some((marker) => lowered.includes(marker))) {
    return true;
  }
  const baseName = basename(lowered.replaceAll("\\", "/"));
  return (
    baseName === ".env" ||
    (baseName.startsWith(".env.") && baseName !== ".env.example")
  );
}

function isReconstructibleCachePath(resolvedTarget: string, containingRoot: string): boolean {
  const baseName = basename(resolvedTarget).toLowerCase();
  if (RECONSTRUCTIBLE_CACHE_DIR_NAMES.has(baseName) || baseName.endsWith(".egg-info")) {
    return true;
  }
  const rel = relative(compareKey(containingRoot), compareKey(resolvedTarget));
  if (!rel || isAbsolute(rel)) {
    return false;
  }
  const segments = rel.split(/[\\/]+/).filter((part) => part.length > 0);
  return segments.some((part) => {
    const lowered = part.toLowerCase();
    return RECONSTRUCTIBLE_CACHE_DIR_NAMES.has(lowered) || lowered.endsWith(".egg-info");
  });
}

function countFilesBounded(targetPath: string): number {
  let count = 0;
  const stack: string[] = [targetPath];
  while (stack.length > 0 && count < MAX_COUNTED_FILES) {
    const current = stack.pop()!;
    let stats;
    try {
      stats = statSync(current);
    } catch {
      continue;
    }
    if (stats.isFile() || stats.isSymbolicLink()) {
      count += 1;
      continue;
    }
    if (stats.isDirectory()) {
      let entries;
      try {
        entries = readdirSync(current, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (count >= MAX_COUNTED_FILES) {
          break;
        }
        if (entry.isDirectory()) {
          stack.push(join(current, entry.name));
        } else {
          count += 1;
        }
      }
    }
  }
  return count;
}

function formatCountLabel(count: number): string {
  return count >= MAX_COUNTED_FILES ? "200+" : String(count);
}

function runGitRead(repoRoot: string, args: string[]): { exitCode: number; stdout: string } {
  try {
    const result = Bun.spawnSync(["git", "-C", repoRoot, ...args], {
      stdout: "pipe",
      stderr: "pipe",
      timeout: 3_000,
    });
    return {
      exitCode: result.exitCode ?? -1,
      stdout: decoder.decode(result.stdout),
    };
  } catch {
    return { exitCode: -1, stdout: "" };
  }
}

export function inspectDeleteSegment(
  segment: string,
  options: {
    workingDirectory: string;
    effectiveWorkingDirectory?: string;
    additionalDirectories?: string[];
    strictness: AutoApprovalStrictness;
  },
): DeleteInspectionResult {
  const trimmed = segment.trim();
  const match = DELETE_HEAD_PATTERN.exec(trimmed);
  if (!match?.[1]) {
    return { kind: "not_delete" };
  }

  const rawArgs = match[1].trim();
  const isRecursive = RECURSIVE_FLAG_PATTERN.test(rawArgs);

  if (hasUnsafeCommandSubstitution(trimmed) || hasUnsafeRedirectionOutsideQuotes(trimmed)) {
    return {
      kind: "ask_user",
      rule: "destructive_command",
      reason: "Delete command with dynamic substitution or redirection requires explicit approval.",
    };
  }

  const tokens = splitArgsPreservingQuotes(rawArgs);
  const targetPaths: string[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    const lowered = token.toLowerCase();
    if (lowered === "-erroraction" || lowered === "-ea" || lowered === "-warningaction") {
      index += 1;
      continue;
    }
    if (
      lowered === "-recurse" ||
      lowered === "--recursive" ||
      lowered === "-force" ||
      lowered === "-r" ||
      lowered === "-f" ||
      lowered === "-rf" ||
      lowered === "-fr" ||
      lowered === "-path" ||
      lowered === "-literalpath" ||
      lowered === "--" ||
      lowered === "/s" ||
      lowered === "/f" ||
      lowered === "/q"
    ) {
      continue;
    }
    if (lowered.startsWith("-")) {
      return {
        kind: "ask_user",
        rule: "destructive_command",
        reason: `Delete command with flag '${token}' requires explicit approval.`,
      };
    }
    for (const part of splitCommaPathsPreservingQuotes(token)) {
      targetPaths.push(part);
    }
  }

  if (targetPaths.length === 0) {
    return {
      kind: "ask_user",
      rule: "destructive_command",
      reason: "Delete command missing explicit targets requires approval.",
    };
  }

  for (const target of targetPaths) {
    if (target.includes("$") || /%[^%]+%/.test(target)) {
      return {
        kind: "ask_user",
        rule: "destructive_command",
        reason: `Delete target '${target}' uses shell variable expansion and requires explicit approval.`,
      };
    }
  }

  for (const target of targetPaths) {
    if (/[*?[\]]/.test(target)) {
      if (isRecursive || target === "*" || target === "*.*" || target.endsWith("/*") || target.endsWith("\\*")) {
        return {
          kind: "deny_and_continue",
          rule: "broad_wildcard_delete",
          reason:
            "Avoid broad wildcard deletes. Name the specific file or directory to delete instead.",
        };
      }
      return {
        kind: "ask_user",
        rule: "destructive_command",
        reason: `Wildcard delete ('${target}') requires explicit approval.`,
      };
    }
  }

  const workingDirectory = options.workingDirectory.trim();
  const baseDirectory = (options.effectiveWorkingDirectory ?? workingDirectory).trim();
  const roots = [workingDirectory, ...(options.additionalDirectories ?? [])]
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  if (roots.length === 0) {
    return {
      kind: "ask_user",
      rule: "destructive_command",
      reason: "Delete command without a known workspace root requires explicit approval.",
    };
  }

  let cachedGitRoot: string | null | undefined;
  const resolveGitRoot = (): string | null => {
    if (cachedGitRoot !== undefined) {
      return cachedGitRoot;
    }
    if (!existsSync(workingDirectory)) {
      cachedGitRoot = null;
      return null;
    }
    const probe = runGitRead(workingDirectory, ["rev-parse", "--show-toplevel"]);
    cachedGitRoot =
      probe.exitCode === 0 && probe.stdout.trim()
        ? canonicalizeExistingPath(probe.stdout.trim())
        : null;
    return cachedGitRoot;
  };

  let overallCategory:
    | "reconstructible_cache"
    | "missing_target"
    | "gitignored"
    | "git_clean"
    | "single_file" = "missing_target";

  for (const rawTarget of targetPaths) {
    if (GIT_METADATA_PATTERN.test(rawTarget)) {
      return {
        kind: "ask_user",
        rule: "destructive_command",
        reason: "Deleting .git metadata requires explicit approval.",
      };
    }
    if (matchesSensitiveTarget(rawTarget)) {
      return {
        kind: "ask_user",
        rule: "sensitive_path",
        reason: "Deleting sensitive credential file requires explicit approval.",
      };
    }

    const cleaned = rawTarget.replace(/^\/([a-zA-Z]:[\\/])/, "$1");
    const resolvedTarget = isAbsolute(cleaned)
      ? normalize(resolve(cleaned))
      : normalize(resolve(baseDirectory, cleaned));

    const containingRoot = findContainingRoot(resolvedTarget, roots);
    if (!containingRoot) {
      return {
        kind: "ask_user",
        rule: "destructive_command",
        reason: `Delete targets a path outside the workspace: ${rawTarget}`,
      };
    }
    if (compareKey(resolvedTarget) === compareKey(containingRoot)) {
      return {
        kind: "ask_user",
        rule: "destructive_command",
        reason: "Refusing to auto-delete the workspace root directory.",
      };
    }
    if (GIT_METADATA_PATTERN.test(resolvedTarget)) {
      return {
        kind: "ask_user",
        rule: "destructive_command",
        reason: "Deleting .git metadata requires explicit approval.",
      };
    }
    if (matchesSensitiveTarget(resolvedTarget)) {
      return {
        kind: "ask_user",
        rule: "sensitive_path",
        reason: "Deleting sensitive credential file requires explicit approval.",
      };
    }

    const relativeDisplay =
      relative(canonicalizeExistingPath(containingRoot), canonicalizeExistingPath(resolvedTarget)).replaceAll("\\", "/") ||
      rawTarget;
    if (isReconstructibleCachePath(resolvedTarget, containingRoot)) {
      if (options.strictness === "cautious") {
        return {
          kind: "ask_user",
          rule: "destructive_command",
          reason: `Will delete reconstructible cache/build directory '${relativeDisplay}'.`,
        };
      }
      overallCategory = "reconstructible_cache";
      continue;
    }

    if (!existsSync(resolvedTarget)) {
      if (!isRecursive && options.strictness !== "cautious") {
        continue;
      }
      return {
        kind: "ask_user",
        rule: "destructive_command",
        reason: `Recursive delete target '${relativeDisplay}' requires explicit approval.`,
      };
    }

    let stats;
    try {
      stats = statSync(resolvedTarget);
    } catch {
      return {
        kind: "ask_user",
        rule: "destructive_command",
        reason: `Unable to inspect delete target '${relativeDisplay}'.`,
      };
    }

    if (!isRecursive && stats.isFile()) {
      if (options.strictness === "autonomous") {
        overallCategory = "single_file";
        continue;
      }
      return {
        kind: "ask_user",
        rule: "destructive_command",
        reason: `Will delete file '${relativeDisplay}'.`,
      };
    }

    const fileCount = countFilesBounded(resolvedTarget);
    const countLabel = formatCountLabel(fileCount);
    const gitRoot = resolveGitRoot();
    if (gitRoot && isInsideRoot(resolvedTarget, gitRoot)) {
      const canonicalTarget = canonicalizeExistingPath(resolvedTarget);
      const relativeToRepo = relative(gitRoot, canonicalTarget).replaceAll("\\", "/");
      const ignoreCheck = runGitRead(gitRoot, ["check-ignore", "--quiet", "--", relativeToRepo]);
      if (ignoreCheck.exitCode === 0 && options.strictness === "autonomous") {
        overallCategory = "gitignored";
        continue;
      }
      const statusResult = runGitRead(gitRoot, [
        "status",
        "--porcelain",
        "--untracked-files=all",
        "--",
        relativeToRepo,
      ]);
      const trackedResult = runGitRead(gitRoot, ["ls-files", "--", relativeToRepo]);
      const dirtyLines = statusResult.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      const hasTrackedFiles = trackedResult.stdout.trim().length > 0;
      if (
        dirtyLines.length === 0 &&
        hasTrackedFiles &&
        options.strictness === "autonomous"
      ) {
        overallCategory = "git_clean";
        continue;
      }
      if (dirtyLines.length > 0) {
        return {
          kind: "ask_user",
          rule: "destructive_command",
          reason: `Will delete ${countLabel} file(s) in '${relativeDisplay}' (${dirtyLines.length} uncommitted/untracked, not safely recoverable via git).`,
        };
      }
    }

    return {
      kind: "ask_user",
      rule: "destructive_command",
      reason: `Will permanently delete ${countLabel} file(s) in '${relativeDisplay}' (not a git repo).`,
    };
  }

  return {
    kind: "allow",
    category: overallCategory,
    reason:
      overallCategory === "reconstructible_cache"
        ? "Deletes only reconstructible cache/build output inside the workspace."
        : overallCategory === "gitignored"
          ? "Deletes only gitignored artifacts inside the workspace."
          : overallCategory === "git_clean"
            ? "Deletes clean git-tracked files recoverable from HEAD."
            : overallCategory === "single_file"
              ? "Deletes specific file(s) inside the workspace."
              : "Delete target does not exist (no-op).",
  };
}
