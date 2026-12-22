import { posix } from "node:path";

export function canonicalizePosixPath(inputPath: string): string {
  if (inputPath.includes("\0")) {
    throw new Error("Path contains NUL byte");
  }
  const resolved = posix.resolve(inputPath);
  if (resolved.length > 1 && resolved.endsWith("/")) {
    return resolved.replace(/\/+$/, "");
  }
  return resolved;
}

export function buildDirectoryPrefix(canonicalRoot: string): string {
  return canonicalRoot === "/" ? "/" : `${canonicalRoot}/`;
}
