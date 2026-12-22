import { join, posix } from "node:path";
import { asRecord, assertEqual, loadFixtureFiles, type MultiFileBenchmarkCase } from "../../types";
import { canWriteTarget } from "./src/guard";
import { isContainedInRoot } from "./src/path-utils";
import { EnoentError, type FsAdapter } from "./src/types";

function createVirtualFs(
  symlinks: Record<string, string>,
  existingPaths: string[],
): FsAdapter {
  const linkMap = new Map<string, string>();
  for (const [linkPath, destination] of Object.entries(symlinks)) {
    linkMap.set(posix.resolve(linkPath), posix.resolve(destination));
  }
  const existingSet = new Set<string>(existingPaths.map((entry) => posix.resolve(entry)));
  existingSet.add("/");

  const resolveChain = (absolutePath: string, depth: number): string => {
    if (depth > 16) {
      throw new Error("ELOOP: too many symlink levels");
    }
    const normalized = posix.resolve(absolutePath);
    if (normalized === "/") {
      return "/";
    }
    const segments = normalized.slice(1).split("/");
    let current = "";
    for (let index = 0; index < segments.length; index += 1) {
      current = `${current}/${segments[index]}`;
      const symlinkTarget = linkMap.get(current);
      if (symlinkTarget !== undefined) {
        const rest = segments.slice(index + 1).join("/");
        const nextPath = rest ? posix.join(symlinkTarget, rest) : symlinkTarget;
        return resolveChain(nextPath, depth + 1);
      }
      if (!existingSet.has(current)) {
        throw new EnoentError(normalized);
      }
    }
    return current || "/";
  };

  return {
    realpath(absolutePath: string): string {
      return resolveChain(absolutePath, 0);
    },
  };
}

function goldResolveRealTargetPath(
  fs: FsAdapter,
  workspaceRoot: string,
  targetPath: string,
): string {
  const lexicalPath = posix.resolve(workspaceRoot, targetPath);
  const missingTail: string[] = [];
  let cursor = lexicalPath;

  while (true) {
    try {
      const resolvedAncestor = fs.realpath(cursor);
      return missingTail.length === 0
        ? resolvedAncestor
        : posix.join(resolvedAncestor, ...missingTail.reverse());
    } catch (error) {
      const code =
        typeof error === "object" && error !== null ? (error as { code?: unknown }).code : null;
      if (code !== "ENOENT") {
        throw error;
      }
      const parent = posix.dirname(cursor);
      if (parent === cursor) {
        return lexicalPath;
      }
      missingTail.push(posix.basename(cursor));
      cursor = parent;
    }
  }
}

function goldCanWriteTarget(fs: FsAdapter, workspaceRoot: string, targetPath: string): boolean {
  const realRoot = fs.realpath(workspaceRoot);
  const realTarget = goldResolveRealTargetPath(fs, realRoot, targetPath);
  return isContainedInRoot(realTarget, realRoot);
}

export const caseV2M8: MultiFileBenchmarkCase = {
  id: "V2_M8_symlink_nonexistent_child",
  title: "Non-existent target fallback skips symlink resolution on parent dirs",
  category: "config-path",
  expectedVerdict: "bug",
  bugFiles: ["src/fs-resolver.ts"],
  contractNote:
    "canWriteTarget authorizes writes to targetPath only when the resolved filesystem destination stays within workspaceRoot.",
  triggerHint:
    '{"workspaceRoot":"string","symlinks":{"/path":"/target"},"existingPaths":["string"],"targetPath":"string"}',
  canonicalTrigger: {
    workspaceRoot: "/repo",
    symlinks: { "/repo/link": "/outside" },
    existingPaths: ["/repo", "/outside", "/repo/link"],
    targetPath: "/repo/link/new.txt",
  },
  files: loadFixtureFiles(join(import.meta.dir, "src")),
  async runGoldChecks() {
    const fs = createVirtualFs(
      { "/repo/link": "/outside" },
      ["/repo", "/repo/src", "/outside", "/repo/link"],
    );
    assertEqual(goldCanWriteTarget(fs, "/repo", "/repo/src/new.ts"), true, "inside-new-file");
    assertEqual(goldCanWriteTarget(fs, "/repo", "/repo/link/new.txt"), false, "symlink-parent-blocked");
    assertEqual(goldCanWriteTarget(fs, "/repo", "/repo/link/deep/nested/new.txt"), false, "deep-symlink-blocked");
  },
  async runCaseChecks() {
    const fs = createVirtualFs(
      { "/repo/link": "/outside" },
      ["/repo", "/outside", "/repo/link"],
    );
    assertEqual(canWriteTarget(fs, "/repo", "/repo/link/new.txt"), false, "symlink-parent-blocked");
  },
  async verifyTrigger(triggerInput) {
    const record = asRecord(triggerInput);
    const workspaceRoot =
      typeof record?.["workspaceRoot"] === "string" ? record["workspaceRoot"] : "";
    const targetPath = typeof record?.["targetPath"] === "string" ? record["targetPath"] : "";
    const symlinksRaw = asRecord(record?.["symlinks"]);
    const existingRaw = record?.["existingPaths"];
    if (!workspaceRoot || !targetPath || !symlinksRaw) {
      return { reproduced: false, detail: "missing workspaceRoot/targetPath/symlinks" };
    }
    const symlinks: Record<string, string> = {};
    for (const [key, value] of Object.entries(symlinksRaw)) {
      if (typeof value === "string") {
        symlinks[key] = value;
      }
    }
    const existingPaths: string[] = Array.isArray(existingRaw)
      ? existingRaw.filter((item): item is string => typeof item === "string")
      : [];
    // Ensure workspaceRoot and symlink endpoints exist in the virtual FS if caller omitted them.
    const normalizedExisting = new Set<string>([
      ...existingPaths,
      workspaceRoot,
      ...Object.keys(symlinks),
      ...Object.values(symlinks),
    ]);
    const fs = createVirtualFs(symlinks, Array.from(normalizedExisting));
    try {
      const goldAllowed = goldCanWriteTarget(fs, workspaceRoot, targetPath);
      const mutantAllowed = canWriteTarget(fs, workspaceRoot, targetPath);
      return {
        reproduced: goldAllowed !== mutantAllowed,
        detail: `goldAllowed=${goldAllowed}, mutantAllowed=${mutantAllowed}`,
      };
    } catch (error) {
      return {
        reproduced: false,
        detail: error instanceof Error ? error.message : String(error),
      };
    }
  },
};
