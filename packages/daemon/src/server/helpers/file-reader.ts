import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";

export const MAX_READ_FILE_BYTES = 262_144;

export const IMAGE_MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

export const BINARY_FILE_EXTS = new Set([
  ".pdf",
  ".zip",
  ".gz",
  ".tgz",
  ".7z",
  ".rar",
  ".exe",
  ".dmg",
  ".wasm",
  ".mp4",
  ".webm",
  ".mov",
  ".avi",
  ".mkv",
  ".mp3",
  ".wav",
  ".ogg",
  ".flac",
  ".m4a",
  ".sqlite",
  ".sqlite3",
  ".db",
]);

export const MARKDOWN_FILE_EXTS = new Set([".md", ".mdx", ".markdown"]);

export const BASENAME_SEARCH_SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".worktrees",
  "dist",
  "target",
  ".next",
]);

export function cleanRawFileReference(rawPath: string): string {
  let cleaned = rawPath.trim();
  if (!cleaned) {
    return "";
  }
  if (/^file:\/\//i.test(cleaned)) {
    cleaned = cleaned.replace(/^file:\/\/localhost\//i, "/").replace(/^file:\/\//i, "");
    const hashIndex = cleaned.indexOf("#");
    if (hashIndex >= 0) {
      cleaned = cleaned.slice(0, hashIndex);
    }
    const queryIndex = cleaned.indexOf("?");
    if (queryIndex >= 0) {
      cleaned = cleaned.slice(0, queryIndex);
    }
    try {
      cleaned = decodeURIComponent(cleaned);
    } catch {
      // Keep raw string when URI decoding fails.
    }
    if (/^\/[a-zA-Z]:[\\/]/.test(cleaned)) {
      cleaned = cleaned.slice(1);
    }
  } else {
    cleaned = cleaned.replace(/#L?\d+(?:-L?\d+)?$/i, "");
  }
  // Strip trailing :line or :line-end without corrupting Windows drive letters.
  const lineSuffixMatch = /:(\d+)(?:-\d+)?(?::\d+)?$/.exec(cleaned);
  if (lineSuffixMatch && lineSuffixMatch.index > 2) {
    cleaned = cleaned.slice(0, lineSuffixMatch.index);
  }
  if (cleaned === "~") {
    cleaned = homedir();
  } else if (cleaned.startsWith("~/") || cleaned.startsWith("~\\")) {
    cleaned = join(homedir(), cleaned.slice(2));
  }
  return cleaned.trim();
}

export function findFileByBasename(rootDir: string, targetName: string): string | null {
  const caseInsensitive = process.platform === "win32" || process.platform === "darwin";
  const needle = caseInsensitive ? targetName.toLowerCase() : targetName;
  const queue: Array<{ dir: string; depth: number }> = [{ dir: rootDir, depth: 0 }];
  let visitedEntries = 0;
  const MAX_DEPTH = 5;
  const MAX_ENTRIES = 500;

  while (queue.length > 0 && visitedEntries < MAX_ENTRIES) {
    const current = queue.shift()!;
    let entries;
    try {
      entries = readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      visitedEntries += 1;
      if (visitedEntries > MAX_ENTRIES) {
        break;
      }
      if (entry.isFile()) {
        const candidateName = caseInsensitive ? entry.name.toLowerCase() : entry.name;
        if (candidateName === needle) {
          return join(current.dir, entry.name);
        }
      } else if (
        entry.isDirectory() &&
        current.depth < MAX_DEPTH &&
        !BASENAME_SEARCH_SKIP_DIRS.has(entry.name)
      ) {
        queue.push({ dir: join(current.dir, entry.name), depth: current.depth + 1 });
      }
    }
  }
  return null;
}

export function resolveLocalFileTarget(
  rawPath: string,
  workingDirectory?: string | null,
): { resolvedPath: string; displayPath: string } | null {
  const cleaned = cleanRawFileReference(rawPath);
  if (!cleaned) {
    return null;
  }
  const hasRoot = Boolean(workingDirectory && existsSync(workingDirectory));
  const workspaceRoot = hasRoot ? realpathSync(resolve(workingDirectory!)) : null;

  let candidate: string | null = null;
  if (isAbsolute(cleaned) || /^[a-zA-Z]:[\\/]/.test(cleaned)) {
    const resolvedCandidate = resolve(cleaned);
    if (existsSync(resolvedCandidate)) {
      candidate = resolvedCandidate;
    }
  } else if (workspaceRoot) {
    const directCandidate = resolve(workspaceRoot, cleaned);
    if (existsSync(directCandidate)) {
      candidate = directCandidate;
    } else if (!cleaned.includes("/") && !cleaned.includes("\\")) {
      candidate = findFileByBasename(workspaceRoot, cleaned);
    }
  }
  if (!candidate) {
    return null;
  }
  let resolvedPath = candidate;
  try {
    resolvedPath = realpathSync(candidate);
  } catch {
    resolvedPath = resolve(candidate);
  }
  let displayPath = resolvedPath;
  if (workspaceRoot) {
    const rel = relative(workspaceRoot, resolvedPath);
    if (rel && !rel.startsWith("..") && !isAbsolute(rel)) {
      displayPath = rel.replaceAll("\\", "/");
    }
  }
  return { resolvedPath, displayPath };
}

export function readBoundedPrefix(filePath: string, sizeBytes: number, maxBytes: number): Buffer {
  const bytesToRead = Math.max(0, Math.min(sizeBytes, maxBytes));
  if (bytesToRead === 0) {
    return Buffer.alloc(0);
  }
  const fd = openSync(filePath, "r");
  try {
    const buffer = Buffer.allocUnsafe(bytesToRead);
    const bytesRead = readSync(fd, buffer, 0, bytesToRead, 0);
    return bytesRead === bytesToRead ? buffer : buffer.subarray(0, bytesRead);
  } finally {
    closeSync(fd);
  }
}

export function isPathWithinDirectory(targetPath: string, rootDir: string): boolean {
  let normRoot: string;
  let normTarget: string;
  try {
    normRoot = realpathSync(resolve(rootDir));
  } catch {
    normRoot = resolve(rootDir);
  }
  try {
    normTarget = realpathSync(resolve(targetPath));
  } catch {
    normTarget = resolve(targetPath);
  }
  const comparableRoot = process.platform === "win32" ? normRoot.toLowerCase() : normRoot;
  const comparableTarget = process.platform === "win32" ? normTarget.toLowerCase() : normTarget;
  if (comparableTarget === comparableRoot) {
    return true;
  }
  const rel = relative(comparableRoot, comparableTarget);
  return rel.length > 0 && !rel.startsWith("..") && !isAbsolute(rel);
}

export function buildFileReadPayload(resolvedPath: string, displayPath: string) {
  const stats = statSync(resolvedPath);
  const sizeBytes = stats.size;
  const mtimeMs = Math.round(stats.mtimeMs);
  const ext = extname(resolvedPath).toLowerCase();
  const name = basename(resolvedPath);
  const imageMime = IMAGE_MIME_BY_EXT[ext] ?? null;

  if (imageMime) {
    return {
      path: displayPath,
      fullPath: resolvedPath,
      name,
      content: "",
      truncated: false,
      sizeBytes,
      mtimeMs,
      isBinary: true,
      isImage: true,
      isMarkdown: false,
      mimeType: imageMime,
    };
  }
  if (BINARY_FILE_EXTS.has(ext)) {
    return {
      path: displayPath,
      fullPath: resolvedPath,
      name,
      content: "",
      truncated: false,
      sizeBytes,
      mtimeMs,
      isBinary: true,
      isImage: false,
      isMarkdown: false,
      mimeType: "application/octet-stream",
    };
  }

  const rawBytes = readBoundedPrefix(resolvedPath, sizeBytes, MAX_READ_FILE_BYTES);
  const isBinary = rawBytes.subarray(0, 8192).includes(0);
  if (isBinary) {
    return {
      path: displayPath,
      fullPath: resolvedPath,
      name,
      content: "",
      truncated: false,
      sizeBytes,
      mtimeMs,
      isBinary: true,
      isImage: false,
      isMarkdown: false,
      mimeType: "application/octet-stream",
    };
  }

  const isMarkdown = MARKDOWN_FILE_EXTS.has(ext);
  return {
    path: displayPath,
    fullPath: resolvedPath,
    name,
    content: rawBytes.toString("utf8"),
    truncated: sizeBytes > MAX_READ_FILE_BYTES,
    sizeBytes,
    mtimeMs,
    isBinary: false,
    isImage: false,
    isMarkdown,
    mimeType: isMarkdown ? "text/markdown; charset=utf-8" : "text/plain; charset=utf-8",
  };
}

export function spawnRevealOrOpenFile(targetPath: string, action: "reveal" | "open"): void {
  const isDirectory = existsSync(targetPath) && statSync(targetPath).isDirectory();
  if (process.platform === "win32") {
    const args =
      action === "reveal" && !isDirectory
        ? ["explorer.exe", `/select,${targetPath}`]
        : ["explorer.exe", targetPath];
    Bun.spawn(args, { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).unref();
    return;
  }
  if (process.platform === "darwin") {
    const args = action === "reveal" ? ["open", "-R", targetPath] : ["open", targetPath];
    Bun.spawn(args, { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).unref();
    return;
  }
  const openTarget = action === "reveal" && !isDirectory ? dirname(targetPath) : targetPath;
  Bun.spawn(["xdg-open", openTarget], {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  }).unref();
}
