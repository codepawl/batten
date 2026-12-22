import { posix } from "node:path";

export function isContainedInRoot(resolvedTarget: string, resolvedRoot: string): boolean {
  const normalizedRoot = posix.resolve(resolvedRoot);
  const normalizedTarget = posix.resolve(normalizedRoot, resolvedTarget);
  const relativePath = posix.relative(normalizedRoot, normalizedTarget);
  if (relativePath === "") {
    return true;
  }
  return relativePath !== ".." && !relativePath.startsWith("../") && !posix.isAbsolute(relativePath);
}
