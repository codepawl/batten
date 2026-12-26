import { FILE_BRAND_PATHS, type FileBrandKind } from "./file-brand-paths";

export type FileStrokeKind =
  | "rust"
  | "json"
  | "shell"
  | "config"
  | "database"
  | "image"
  | "media"
  | "archive"
  | "lock"
  | "folder"
  | "text"
  | "code"
  | "generic";

export type FileIconKind = FileBrandKind | FileStrokeKind;

export interface FileIconMeta {
  kind: FileIconKind;
  mode: "fill" | "stroke";
  toneClass: string;
  label: string;
}

export interface FileTokenSvgSpec {
  mode: "fill" | "stroke";
  viewBox: string;
  inner: string;
}

const SPECIAL_BASENAMES: Record<string, FileIconKind> = {
  "package.json": "nodejs",
  "package-lock.json": "nodejs",
  ".nvmrc": "nodejs",
  ".node-version": "nodejs",
  "tsconfig.json": "json",
  "jsconfig.json": "json",
  "bun.lock": "bun",
  "bun.lockb": "bun",
  "bunfig.toml": "bun",
  "pnpm-lock.yaml": "lock",
  "yarn.lock": "lock",
  "cargo.lock": "lock",
  "uv.lock": "lock",
  "poetry.lock": "lock",
  dockerfile: "docker",
  "docker-compose.yml": "docker",
  "docker-compose.yaml": "docker",
  ".dockerignore": "docker",
  ".gitignore": "git",
  ".gitattributes": "git",
  ".gitmodules": "git",
  ".editorconfig": "config",
  ".env": "config",
  ".env.local": "config",
  ".env.example": "config",
  makefile: "config",
};

const EXTENSION_KINDS: Record<string, FileIconKind> = {
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "react_ts",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "react_js",
  json: "json",
  jsonc: "json",
  json5: "json",
  md: "markdown",
  mdx: "markdown",
  markdown: "markdown",
  rs: "rust",
  py: "python",
  pyi: "python",
  ipynb: "python",
  css: "css",
  scss: "css",
  sass: "css",
  less: "css",
  styl: "css",
  html: "html",
  htm: "html",
  xml: "html",
  xhtml: "html",
  vue: "vue",
  svelte: "svelte",
  astro: "astro",
  go: "go",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hh: "cpp",
  swift: "swift",
  zig: "zig",
  toml: "toml",
  yaml: "yaml",
  yml: "yaml",
  sqlite: "sqlite",
  sqlite3: "sqlite",
  db: "sqlite",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  fish: "shell",
  ps1: "shell",
  psm1: "shell",
  bat: "shell",
  cmd: "shell",
  ini: "config",
  cfg: "config",
  conf: "config",
  env: "config",
  properties: "config",
  sql: "database",
  prisma: "database",
  graphql: "database",
  gql: "database",
  csv: "database",
  tsv: "database",
  txt: "text",
  log: "text",
  rst: "text",
  org: "text",
  tex: "text",
  rtf: "text",
  pdf: "text",
  png: "image",
  jpg: "image",
  jpeg: "image",
  webp: "image",
  gif: "image",
  svg: "image",
  ico: "image",
  avif: "image",
  bmp: "image",
  mp4: "media",
  webm: "media",
  mov: "media",
  mkv: "media",
  avi: "media",
  mp3: "media",
  wav: "media",
  ogg: "media",
  flac: "media",
  m4a: "media",
  zip: "archive",
  tar: "archive",
  gz: "archive",
  tgz: "archive",
  "7z": "archive",
  rar: "archive",
  exe: "archive",
  dmg: "archive",
  wasm: "archive",
  lock: "lock",
  c: "code",
  h: "code",
  cs: "code",
  java: "code",
  kt: "code",
  rb: "code",
  php: "code",
  lua: "code",
  dart: "code",
  ex: "code",
  exs: "code",
};

const ICON_LABELS: Record<FileIconKind, string> = {
  typescript: "TypeScript",
  react_ts: "TSX",
  javascript: "JavaScript",
  react_js: "JSX",
  nodejs: "Node.js",
  bun: "Bun",
  json: "JSON",
  markdown: "Markdown",
  rust: "Rust",
  python: "Python",
  css: "Stylesheet",
  html: "HTML",
  vue: "Vue",
  svelte: "Svelte",
  astro: "Astro",
  docker: "Docker",
  git: "Git",
  go: "Go",
  cpp: "C++",
  swift: "Swift",
  zig: "Zig",
  toml: "TOML",
  yaml: "YAML",
  sqlite: "SQLite",
  shell: "Shell",
  config: "Config",
  database: "Database",
  image: "Image",
  media: "Media",
  archive: "Archive",
  lock: "Lockfile",
  folder: "Folder",
  text: "Text",
  code: "Code",
  generic: "File",
};

export const STROKE_ICON_SVG_INNER: Record<FileStrokeKind, string> = {
  rust:
    '<circle cx="12" cy="12" r="7.2"/><path d="M12 2v2.4M12 19.6V22M2 12h2.4M19.6 12H22M4.9 4.9l1.7 1.7M17.4 17.4l1.7 1.7M19.1 4.9l-1.7 1.7M6.6 17.4l-1.7 1.7"/><path d="M9.6 15.5v-7h2.9a2 2 0 0 1 0 4H9.6m2.5 0 2.5 3"/>',
  json:
    '<path d="M8 4H6a2 2 0 0 0-2 2v4a2 2 0 0 1-2 2 2 2 0 0 1 2 2v4a2 2 0 0 0 2 2h2"/><path d="M16 4h2a2 2 0 0 1 2 2v4a2 2 0 0 0 2 2 2 2 0 0 0-2 2v4a2 2 0 0 1-2 2h-2"/>',
  shell:
    '<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>',
  config:
    '<line x1="4" y1="8" x2="10" y2="8"/><line x1="14" y1="8" x2="20" y2="8"/><circle cx="12" cy="8" r="2"/><line x1="4" y1="16" x2="13" y2="16"/><line x1="17" y1="16" x2="20" y2="16"/><circle cx="15" cy="16" r="2"/>',
  database:
    '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.66 3.58 3 8 3s8-1.34 8-3V5"/><path d="M4 12c0 1.66 3.58 3 8 3s8-1.34 8-3"/>',
  image:
    '<rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m21 16-5-5-8 8"/>',
  media:
    '<rect x="3" y="5" width="18" height="14" rx="2.5"/><polygon points="10 9 16 12 10 15 10 9"/>',
  archive:
    '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M12 4v6M10 14h4"/>',
  lock:
    '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  folder:
    '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/>',
  text:
    '<path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/>',
  code:
    '<path d="m8 7-5 5 5 5m8-10 5 5-5 5"/>',
  generic:
    '<path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/>',
};

function isBrandKind(kind: FileIconKind): kind is FileBrandKind {
  return Object.prototype.hasOwnProperty.call(FILE_BRAND_PATHS, kind);
}

function cleanFilePath(filePath: string): string {
  return (
    filePath
      .trim()
      .replace(/\\/g, "/")
      .split(/[?#]/)[0] ?? ""
  );
}

export function resolveFileIconKind(filePath: string): FileIconKind {
  const cleaned = cleanFilePath(filePath);
  if (!cleaned) {
    return "generic";
  }
  if (cleaned.endsWith("/")) {
    return "folder";
  }
  const baseName = (cleaned.split("/").pop() ?? cleaned).toLowerCase();
  const special = SPECIAL_BASENAMES[baseName];
  if (special) {
    return special;
  }
  if (baseName.endsWith(".d.ts")) {
    return "typescript";
  }
  if (baseName.startsWith(".env.")) {
    return "config";
  }
  const dotIndex = baseName.lastIndexOf(".");
  if (dotIndex < 0 || dotIndex === baseName.length - 1) {
    return "generic";
  }
  const extension = baseName.slice(dotIndex + 1);
  return EXTENSION_KINDS[extension] ?? "generic";
}

export function getFileIconMeta(filePath: string): FileIconMeta {
  const kind = resolveFileIconKind(filePath);
  return {
    kind,
    mode: isBrandKind(kind) ? "fill" : "stroke",
    toneClass: `batten-file-tone-${kind}`,
    label: ICON_LABELS[kind],
  };
}

export function getFileTokenSvgSpec(filePath: string): FileTokenSvgSpec {
  const kind = resolveFileIconKind(filePath);
  if (isBrandKind(kind)) {
    return {
      mode: "fill",
      viewBox: "-2 -2 28 28",
      inner: `<path d="${FILE_BRAND_PATHS[kind]}" />`,
    };
  }
  return {
    mode: "stroke",
    viewBox: "0 0 24 24",
    inner: STROKE_ICON_SVG_INNER[kind],
  };
}
