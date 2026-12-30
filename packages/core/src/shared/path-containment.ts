import { existsSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";

export const SENSITIVE_PATH_MARKERS = [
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
] as const;

export const EXEMPT_DOTENV_NAMES = new Set([
  ".env.example",
  ".env.sample",
  ".env.template",
  ".env.dist",
]);

export function normalizePlatformPath(rawPath: string, baseDirectory?: string): string {
  // Strip ACP/URI-style leading slash on Windows drive paths ("/C:/repo/file.ts" -> "C:/repo/file.ts").
  let cleaned = rawPath.replace(/^\/([a-zA-Z]:[\\/])/, "$1");
  // Resolve drive-less Windows rooted path ("\repo\file.ts") against the workspace drive when available.
  if (baseDirectory && /^[\\/]/.test(cleaned) && !/^[a-zA-Z]:/.test(cleaned)) {
    const driveMatch = /^([a-zA-Z]:)/.exec(baseDirectory);
    if (driveMatch && driveMatch[1]) {
      cleaned = `${driveMatch[1]}${cleaned}`;
    }
  }
  return cleaned;
}

export function resolveRealPathOrAncestor(targetPath: string): string {
  let current = normalize(resolve(targetPath));
  const trailingSegments: string[] = [];

  for (let depth = 0; depth < 64; depth += 1) {
    if (existsSync(current)) {
      try {
        const realBase = realpathSync(current);
        return trailingSegments.length > 0
          ? join(realBase, ...trailingSegments.reverse())
          : realBase;
      } catch {
        return trailingSegments.length > 0
          ? join(current, ...trailingSegments.reverse())
          : current;
      }
    }
    const parent = dirname(current);
    if (parent === current) {
      break;
    }
    const baseSegment = current.slice(parent.length).replace(/^[\\/]+/, "");
    if (baseSegment.length > 0) {
      trailingSegments.push(baseSegment);
    }
    current = parent;
  }

  return normalize(resolve(targetPath));
}

export function isInsideSingleRoot(targetPath: string, rootDirectory: string): boolean {
  const cleanedRoot = normalizePlatformPath(rootDirectory);
  const cleanedTarget = normalizePlatformPath(targetPath, cleanedRoot);
  const resolvedRoot = resolveRealPathOrAncestor(cleanedRoot);
  const absoluteTarget = isAbsolute(cleanedTarget)
    ? cleanedTarget
    : resolve(resolvedRoot, cleanedTarget);
  const resolvedTarget = resolveRealPathOrAncestor(absoluteTarget);

  const compareRoot =
    process.platform === "win32" ? resolvedRoot.toLowerCase() : resolvedRoot;
  const compareTarget =
    process.platform === "win32" ? resolvedTarget.toLowerCase() : resolvedTarget;

  const relativePath = relative(compareRoot, compareTarget);
  if (relativePath === "") {
    return true;
  }
  if (isAbsolute(relativePath)) {
    return false;
  }
  return (
    relativePath !== ".." &&
    !relativePath.startsWith(`..${sep}`) &&
    !relativePath.startsWith("../") &&
    !relativePath.startsWith("..\\")
  );
}

export function isInsideWorkspace(
  targetPath: string,
  workingDirectory: string,
  additionalDirectories: string[] = [],
): boolean {
  const roots = [workingDirectory, ...additionalDirectories].filter(
    (entry) => entry.length > 0,
  );
  return roots.some((rootDirectory) => isInsideSingleRoot(targetPath, rootDirectory));
}

export function isDotEnvSecretFile(baseName: string): boolean {
  const lowered = baseName.toLowerCase();
  if (lowered === ".env") {
    return true;
  }
  return lowered.startsWith(".env.") && !EXEMPT_DOTENV_NAMES.has(lowered);
}

export function touchesSensitivePath(command: string, targetPaths: string[]): string | null {
  const candidates = [command, ...targetPaths].filter((entry) => entry.length > 0);
  for (const candidate of candidates) {
    const lowered = candidate.toLowerCase();
    for (const marker of SENSITIVE_PATH_MARKERS) {
      if (lowered.includes(marker)) {
        return `Touches sensitive path matching '${marker}'.`;
      }
    }
    const tokens = lowered.split(/[\s"'=,;|&><]+/);
    for (const token of tokens) {
      const baseName = token.split(/[/\\]/).pop() ?? token;
      if (isDotEnvSecretFile(baseName)) {
        return "Touches a .env secret file. Require explicit approval.";
      }
    }
  }
  return null;
}

export function resolveTargetAgainstBase(rawTarget: string, baseDirectory: string): string {
  const cleaned = normalizePlatformPath(rawTarget, baseDirectory);
  return isAbsolute(cleaned) ? resolve(cleaned) : resolve(baseDirectory, cleaned);
}
