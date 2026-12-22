import { resolveRealTargetPath } from "./fs-resolver";
import { isContainedInRoot } from "./path-utils";
import type { FsAdapter } from "./types";

export function canWriteTarget(
  fs: FsAdapter,
  workspaceRoot: string,
  targetPath: string,
): boolean {
  const realRoot = fs.realpath(workspaceRoot);
  const realTarget = resolveRealTargetPath(fs, realRoot, targetPath);
  return isContainedInRoot(realTarget, realRoot);
}
