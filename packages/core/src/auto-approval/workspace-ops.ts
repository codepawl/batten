import { isAbsolute, resolve } from "node:path";
import {
  isInsideWorkspace,
  normalizePlatformPath,
  resolveRealPathOrAncestor,
  resolveTargetAgainstBase,
  touchesSensitivePath,
} from "../shared/path-containment";
import {
  hasUnsafeCommandSubstitution,
  hasUnsafeRedirectionOutsideQuotes,
  splitCommaPathsPreservingQuotes,
  splitShellArgsPreservingQuotes,
  unquoteShellToken,
} from "../shared/shell-tokens";
import {
  GIT_METADATA_PATH_PATTERN,
  RECURSIVE_DELETE_FLAG_PATTERN,
  SAFE_CD_HEAD_PATTERN,
  SAFE_DELETE_HEAD_PATTERN,
  SAFE_FILE_OP_HEAD_PATTERN,
} from "./tool-sets";
import type { WorkspaceContainmentContext } from "./types";

export function tryResolveSafeCdTarget(
  segment: string,
  workspaceContext?: WorkspaceContainmentContext,
): string | null {
  const workingDirectory = workspaceContext?.workingDirectory?.trim() ?? "";
  if (workingDirectory.length === 0) {
    return null;
  }
  const trimmed = segment.trim();
  const match = SAFE_CD_HEAD_PATTERN.exec(trimmed);
  if (!match?.[1]) {
    return null;
  }
  if (hasUnsafeCommandSubstitution(trimmed) || hasUnsafeRedirectionOutsideQuotes(trimmed)) {
    return null;
  }
  const tokens = splitShellArgsPreservingQuotes(match[1].trim());
  const pathTokens: string[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    const lowered = token.toLowerCase();
    if (lowered === "-path" || lowered === "-literalpath" || lowered === "/d") {
      continue;
    }
    if (lowered.startsWith("-")) {
      return null;
    }
    pathTokens.push(unquoteShellToken(token));
  }
  if (pathTokens.length !== 1 || !pathTokens[0]) {
    return null;
  }
  const baseDirectory = workspaceContext?.effectiveWorkingDirectory ?? workingDirectory;
  const resolvedTarget = resolveTargetAgainstBase(pathTokens[0], baseDirectory);
  if (
    !isInsideWorkspace(
      resolvedTarget,
      workingDirectory,
      workspaceContext?.additionalDirectories ?? [],
    )
  ) {
    return null;
  }
  return resolvedTarget;
}

function isSameNormalizedPath(leftPath: string, rightPath: string): boolean {
  const left = resolveRealPathOrAncestor(leftPath);
  const right = resolveRealPathOrAncestor(rightPath);
  return process.platform === "win32"
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

export function isSafeAutonomousWorkspaceDelete(
  segment: string,
  workspaceContext?: WorkspaceContainmentContext,
): boolean {
  const workingDirectory = workspaceContext?.workingDirectory?.trim() ?? "";
  if (workingDirectory.length === 0) {
    return false;
  }
  const trimmed = segment.trim();
  const match = SAFE_DELETE_HEAD_PATTERN.exec(trimmed);
  if (!match?.[1]) {
    return false;
  }
  if (
    RECURSIVE_DELETE_FLAG_PATTERN.test(match[1]) ||
    hasUnsafeCommandSubstitution(trimmed) ||
    hasUnsafeRedirectionOutsideQuotes(trimmed) ||
    touchesSensitivePath(trimmed, []) !== null
  ) {
    return false;
  }
  const tokens = splitShellArgsPreservingQuotes(match[1].trim());
  const targetPaths: string[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    const lowered = token.toLowerCase();
    if (lowered === "-erroraction" || lowered === "-ea" || lowered === "-warningaction") {
      index += 1;
      continue;
    }
    if (
      lowered === "-force" ||
      lowered === "-f" ||
      lowered === "-path" ||
      lowered === "-literalpath" ||
      lowered === "--" ||
      lowered === "/f" ||
      lowered === "/q"
    ) {
      continue;
    }
    if (lowered.startsWith("-")) {
      return false;
    }
    for (const part of splitCommaPathsPreservingQuotes(token)) {
      if (/[*?[\]]/.test(part) || GIT_METADATA_PATH_PATTERN.test(part)) {
        return false;
      }
      targetPaths.push(part);
    }
  }
  if (targetPaths.length === 0) {
    return false;
  }
  const baseDirectory = workspaceContext?.effectiveWorkingDirectory ?? workingDirectory;
  const allRoots = [workingDirectory, ...(workspaceContext?.additionalDirectories ?? [])].filter(
    (entry) => entry.length > 0,
  );
  for (const rawTarget of targetPaths) {
    const resolvedTarget = resolveTargetAgainstBase(rawTarget, baseDirectory);
    if (!isInsideWorkspace(resolvedTarget, workingDirectory, workspaceContext?.additionalDirectories ?? [])) {
      return false;
    }
    if (allRoots.some((root) => isSameNormalizedPath(resolvedTarget, root))) {
      return false;
    }
    if (GIT_METADATA_PATH_PATTERN.test(resolvedTarget) || touchesSensitivePath("", [resolvedTarget]) !== null) {
      return false;
    }
  }
  return true;
}

export function isSafeAutonomousWorkspaceFileOp(
  segment: string,
  workspaceContext?: WorkspaceContainmentContext,
): boolean {
  const workingDirectory = workspaceContext?.workingDirectory?.trim() ?? "";
  if (workingDirectory.length === 0) {
    return false;
  }
  const trimmed = segment.trim();
  const match = SAFE_FILE_OP_HEAD_PATTERN.exec(trimmed);
  if (!match?.[1]) {
    return false;
  }
  if (
    hasUnsafeCommandSubstitution(trimmed) ||
    hasUnsafeRedirectionOutsideQuotes(trimmed) ||
    touchesSensitivePath(trimmed, []) !== null
  ) {
    return false;
  }
  const tokens = splitShellArgsPreservingQuotes(match[1].trim());
  const baseDirectory = workspaceContext?.effectiveWorkingDirectory ?? workingDirectory;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    const lowered = token.toLowerCase();
    if (
      lowered === "-itemtype" ||
      lowered === "-type" ||
      lowered === "-name" ||
      lowered === "-value" ||
      lowered === "-newname" ||
      lowered === "-erroraction" ||
      lowered === "-ea"
    ) {
      index += 1;
      continue;
    }
    if (lowered.startsWith("-")) {
      continue;
    }
    for (const part of splitCommaPathsPreservingQuotes(token)) {
      if (GIT_METADATA_PATH_PATTERN.test(part)) {
        return false;
      }
      const looksLikePath =
        part.includes("/") || part.includes("\\") || part.startsWith(".") || isAbsolute(part);
      if (!looksLikePath) {
        continue;
      }
      const resolvedTarget = resolveTargetAgainstBase(part, baseDirectory);
      if (!isInsideWorkspace(resolvedTarget, workingDirectory, workspaceContext?.additionalDirectories ?? [])) {
        return false;
      }
    }
  }
  return true;
}

export function areDirectoriesInsideWorkspace(
  directories: readonly string[],
  context?: WorkspaceContainmentContext,
): boolean {
  if (directories.length === 0) {
    return true;
  }
  const workingDirectory = context?.workingDirectory?.trim() ?? "";
  if (workingDirectory.length === 0) {
    return true;
  }
  const additionalDirectories = context?.additionalDirectories ?? [];
  let currentDirectory = workingDirectory;
  for (const rawDirectory of directories) {
    const cleaned = unquoteShellToken(rawDirectory);
    if (cleaned.length === 0) {
      return false;
    }
    const normalized = normalizePlatformPath(cleaned, currentDirectory);
    const nextDirectory = isAbsolute(normalized)
      ? normalized
      : resolve(currentDirectory, normalized);
    if (!isInsideWorkspace(nextDirectory, workingDirectory, additionalDirectories)) {
      return false;
    }
    currentDirectory = nextDirectory;
  }
  return true;
}
