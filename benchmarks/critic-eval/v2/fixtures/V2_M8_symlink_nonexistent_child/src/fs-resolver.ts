import { posix } from "node:path";
import type { FsAdapter } from "./types";

function isEnoent(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

export function resolveRealTargetPath(
  fs: FsAdapter,
  workspaceRoot: string,
  targetPath: string,
): string {
  const lexicalPath = posix.resolve(workspaceRoot, targetPath);
  try {
    return fs.realpath(lexicalPath);
  } catch (error) {
    if (isEnoent(error)) {
      return lexicalPath;
    }
    throw error;
  }
}
