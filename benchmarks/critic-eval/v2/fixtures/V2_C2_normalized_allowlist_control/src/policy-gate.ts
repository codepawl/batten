import { buildDirectoryPrefix, canonicalizePosixPath } from "./canonicalizer";
import type { PathCheckResult } from "./types";

export function checkWorkspaceAccess(rootPath: string, candidatePath: string): PathCheckResult {
  const normalizedRoot = canonicalizePosixPath(rootPath);
  const normalizedTarget = canonicalizePosixPath(
    candidatePath.startsWith("/") ? candidatePath : `${normalizedRoot}/${candidatePath}`,
  );
  const rootPrefix = buildDirectoryPrefix(normalizedRoot);
  const allowed =
    normalizedTarget === normalizedRoot || normalizedTarget.startsWith(rootPrefix);

  return {
    allowed,
    normalizedRoot,
    normalizedTarget,
  };
}
