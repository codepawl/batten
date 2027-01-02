import { getFileIconMeta, getFileTokenSvgSpec } from "./file-icons";

export interface ParsedFileLinkTarget {
  filePath: string;
  line: number | null;
  lineEnd: number | null;
  isDirectory?: boolean;
}

const DISALLOWED_PROTOCOL_RE = /^(?:https?:|mailto:|tel:|javascript:|data:|blob:|conversation:|ftp:)/i;
const WINDOWS_DRIVE_PATH_RE = /^[a-zA-Z]:[\\/]/;
const UNAMBIGUOUS_FILE_EXTENSIONS = new Set([
  "md",
  "mdx",
  "markdown",
  "txt",
  "log",
  "csv",
  "tsv",
  "rst",
  "org",
  "tex",
  "rtf",
  "json",
  "jsonc",
  "json5",
  "toml",
  "yaml",
  "yml",
  "ts",
  "tsx",
  "mts",
  "cts",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "css",
  "scss",
  "sass",
  "less",
  "html",
  "htm",
  "xml",
  "svg",
  "vue",
  "svelte",
  "astro",
  "rs",
  "py",
  "pyi",
  "ipynb",
  "go",
  "cpp",
  "cc",
  "cxx",
  "hpp",
  "c",
  "h",
  "cs",
  "java",
  "kt",
  "rb",
  "php",
  "lua",
  "swift",
  "zig",
  "sql",
  "prisma",
  "graphql",
  "gql",
  "sh",
  "bash",
  "zsh",
  "fish",
  "ps1",
  "psm1",
  "bat",
  "cmd",
  "ini",
  "cfg",
  "conf",
  "env",
  "properties",
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "avif",
  "bmp",
  "ico",
  "pdf",
  "zip",
  "tar",
  "gz",
  "tgz",
  "7z",
  "wasm",
  "sqlite",
  "sqlite3",
  "db",
  "lock",
  "lockb",
]);

const SPECIAL_FILE_BASENAMES = new Set([
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  "jsconfig.json",
  "bun.lock",
  "bun.lockb",
  "bunfig.toml",
  "pnpm-lock.yaml",
  "yarn.lock",
  "cargo.toml",
  "cargo.lock",
  "uv.lock",
  "poetry.lock",
  "dockerfile",
  "docker-compose.yml",
  "docker-compose.yaml",
  ".dockerignore",
  ".gitignore",
  ".gitattributes",
  ".gitmodules",
  ".editorconfig",
  ".env",
  ".env.local",
  ".env.example",
  "makefile",
  ".nvmrc",
  ".node-version",
]);

const DOMAIN_TLDS = new Set([
  "com",
  "org",
  "net",
  "io",
  "dev",
  "ai",
  "app",
  "co",
  "me",
  "edu",
  "gov",
  "info",
  "xyz",
  "local",
]);

const VERSION_OR_METRIC_RE = /^v?\d+(?:\.\d+)+(?:[a-z]+)?$/i;
const HEX_HASH_RE = /^[0-9a-f]{7,40}$/i;
const WHITESPACE_RE = /\s/;

function escapeHtmlText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeHtmlAttr(value: string): string {
  return escapeHtmlText(value).replaceAll('"', "&quot;");
}

function parseLineRangeFragment(fragment: string): { line: number | null; lineEnd: number | null } {
  const cleaned = fragment.trim().replace(/^#/, "");
  const match = /^L?(\d+)(?:-L?(\d+))?$/i.exec(cleaned);
  if (!match || !match[1]) {
    return { line: null, lineEnd: null };
  }
  const start = Number.parseInt(match[1], 10);
  const end = match[2] ? Number.parseInt(match[2], 10) : null;
  if (!Number.isFinite(start) || start <= 0) {
    return { line: null, lineEnd: null };
  }
  if (end !== null && (!Number.isFinite(end) || end < start)) {
    return { line: start, lineEnd: null };
  }
  return { line: start, lineEnd: end };
}

function stripTrailingColonLineRange(rawPath: string): {
  path: string;
  line: number | null;
  lineEnd: number | null;
} {
  // Match :10, :10-20, or :10:5 at the end without corrupting a Windows drive prefix (C:\ or C:/).
  const match = /:(\d+)(?:-(\d+))?(?::\d+)?$/.exec(rawPath);
  if (!match || match.index <= 2) {
    return { path: rawPath, line: null, lineEnd: null };
  }
  const start = Number.parseInt(match[1] ?? "", 10);
  const end = match[2] ? Number.parseInt(match[2], 10) : null;
  if (!Number.isFinite(start) || start <= 0) {
    return { path: rawPath, line: null, lineEnd: null };
  }
  return {
    path: rawPath.slice(0, match.index),
    line: start,
    lineEnd: end !== null && Number.isFinite(end) && end >= start ? end : null,
  };
}

function hasRecognizedFileName(filePath: string): boolean {
  const normalized = filePath.replaceAll("\\", "/").replace(/\/+$/, "");
  if (!normalized || normalized === "." || normalized === "..") {
    return false;
  }
  const baseName = normalized.split("/").pop() ?? normalized;
  const lowerBase = baseName.toLowerCase();
  if (SPECIAL_FILE_BASENAMES.has(lowerBase)) {
    return true;
  }
  if (lowerBase.endsWith(".d.ts") || lowerBase.startsWith(".env.")) {
    return true;
  }
  const dotIndex = lowerBase.lastIndexOf(".");
  if (dotIndex <= 0 || dotIndex === lowerBase.length - 1) {
    return false;
  }
  const ext = lowerBase.slice(dotIndex + 1);
  if (DOMAIN_TLDS.has(ext) && !normalized.includes("/")) {
    return false;
  }
  return UNAMBIGUOUS_FILE_EXTENSIONS.has(ext);
}

export function parseFileLinkHref(rawHref: string): ParsedFileLinkTarget | null {
  const trimmed = rawHref.trim();
  if (!trimmed || trimmed.startsWith("#") || DISALLOWED_PROTOCOL_RE.test(trimmed)) {
    return null;
  }

  let working = trimmed;
  let line: number | null = null;
  let lineEnd: number | null = null;
  const isFileUrl = /^file:\/\//i.test(working);

  if (isFileUrl) {
    working = working.replace(/^file:\/\/localhost\//i, "/").replace(/^file:\/\//i, "");
    const hashIndex = working.indexOf("#");
    if (hashIndex >= 0) {
      const range = parseLineRangeFragment(working.slice(hashIndex));
      line = range.line;
      lineEnd = range.lineEnd;
      working = working.slice(0, hashIndex);
    }
    const queryIndex = working.indexOf("?");
    if (queryIndex >= 0) {
      working = working.slice(0, queryIndex);
    }
    try {
      working = decodeURIComponent(working);
    } catch {
      return null;
    }
    if (/^\/[a-zA-Z]:[\\/]/.test(working)) {
      working = working.slice(1);
    }
    if (line === null) {
      const stripped = stripTrailingColonLineRange(working);
      working = stripped.path;
      line = stripped.line;
      lineEnd = stripped.lineEnd;
    }
    if (!working) {
      return null;
    }
    const isDirectory = /[\\/]+$/.test(working);
    return isDirectory
      ? { filePath: working, line, lineEnd, isDirectory: true }
      : { filePath: working, line, lineEnd };
  }

  const hashIndex = working.indexOf("#");
  if (hashIndex >= 0) {
    const range = parseLineRangeFragment(working.slice(hashIndex));
    line = range.line;
    lineEnd = range.lineEnd;
    working = working.slice(0, hashIndex);
  }
  const queryIndex = working.indexOf("?");
  if (queryIndex >= 0) {
    working = working.slice(0, queryIndex);
  }
  if (line === null) {
    const stripped = stripTrailingColonLineRange(working);
    working = stripped.path;
    line = stripped.line;
    lineEnd = stripped.lineEnd;
  }
  if (!working) {
    return null;
  }
  const isAbsoluteOrExplicitRelative =
    working.startsWith("./") ||
    working.startsWith("../") ||
    working.startsWith("~/") ||
    working.startsWith("~\\") ||
    working.startsWith("/") ||
    WINDOWS_DRIVE_PATH_RE.test(working);

  if (isAbsoluteOrExplicitRelative) {
    return hasRecognizedFileName(working) ? { filePath: working, line, lineEnd } : null;
  }

  // Reject arbitrary relative links without recognized filenames or extensions.
  if (hasRecognizedFileName(working)) {
    return { filePath: working, line, lineEnd };
  }
  return null;
}

export function parseCodeSpanFileTarget(rawText: string): ParsedFileLinkTarget | null {
  const trimmed = rawText.trim();
  if (
    !trimmed ||
    trimmed.length > 260 ||
    WHITESPACE_RE.test(trimmed) ||
    trimmed.includes("(") ||
    trimmed.includes(")") ||
    trimmed.includes("://") ||
    DISALLOWED_PROTOCOL_RE.test(trimmed) ||
    VERSION_OR_METRIC_RE.test(trimmed) ||
    HEX_HASH_RE.test(trimmed) ||
    trimmed.endsWith("/") ||
    trimmed.endsWith("\\") ||
    trimmed.startsWith("-") ||
    trimmed.startsWith("@")
  ) {
    return null;
  }

  let working = trimmed;
  let line: number | null = null;
  let lineEnd: number | null = null;
  const hashIndex = working.indexOf("#");
  if (hashIndex >= 0) {
    const range = parseLineRangeFragment(working.slice(hashIndex));
    if (range.line === null) {
      return null;
    }
    line = range.line;
    lineEnd = range.lineEnd;
    working = working.slice(0, hashIndex);
  }
  if (line === null) {
    const stripped = stripTrailingColonLineRange(working);
    working = stripped.path;
    line = stripped.line;
    lineEnd = stripped.lineEnd;
  }
  if (!working || !hasRecognizedFileName(working)) {
    return null;
  }
  return { filePath: working, line, lineEnd };
}

export function renderFileLinkHtml(
  target: ParsedFileLinkTarget,
  labelHtml: string,
  rawTitle?: string,
): string {
  const meta = getFileIconMeta(target.filePath);
  const spec = getFileTokenSvgSpec(target.filePath);
  const lineRangeSuffix =
    target.line !== null
      ? target.lineEnd !== null && target.lineEnd !== target.line
        ? `#L${target.line}-L${target.lineEnd}`
        : `#L${target.line}`
      : "";
  const titleText = rawTitle && rawTitle.trim().length > 0
    ? rawTitle.trim()
    : `${target.filePath}${lineRangeSuffix}`;
  const svgAttrs =
    spec.mode === "fill"
      ? `viewBox="${spec.viewBox}" fill="currentColor"`
      : `viewBox="${spec.viewBox}" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"`;
  const dataLineAttr = target.line !== null ? ` data-file-line="${target.line}"` : "";
  const dataLineEndAttr =
    target.lineEnd !== null && target.lineEnd !== target.line
      ? ` data-file-line-end="${target.lineEnd}"`
      : "";
  const dataFileKindAttr = target.isDirectory ? ' data-file-kind="directory"' : "";

  return `<button type="button" class="batten-file-link" data-file-path="${escapeHtmlAttr(target.filePath)}"${dataLineAttr}${dataLineEndAttr}${dataFileKindAttr} title="${escapeHtmlAttr(titleText)}"><svg class="batten-file-link-icon ${meta.toneClass}" data-file-icon="${meta.kind}" ${svgAttrs} aria-hidden="true">${spec.inner}</svg><span class="batten-file-link-label">${labelHtml}</span></button>`;
}
