import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type {
  AuditHotspotEntry,
  AuditInventory,
  AuditInventoryFile,
  AuditInventoryTreeEntry,
  AuditLanguageStats,
  AuditSymbolOutline,
  AuditTodoEntry,
  AuditTodoKind,
} from "@batten/protocol";

export const DEFAULT_HOTSPOT_LOC = 400;
export const DEFAULT_MAX_FILES = 5000;
export const DEFAULT_MAX_SYMBOLS_PER_FILE = 32;
export const DEFAULT_MAX_TODOS = 500;

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const BINARY_PROBE_BYTES = 4096;
const MAX_TODO_TEXT_BYTES = 240;
const SKIP_DIR_NAMES = new Set([".git", "node_modules", ".next", "dist", "target", ".worktrees"]);

export interface CollectInventoryFallbackOptions {
  hotspotLoc?: number;
  maxFiles?: number;
  maxSymbolsPerFile?: number;
  maxTodos?: number;
}

interface GitignoreRule {
  negated: boolean;
  dirOnly: boolean;
  regex: RegExp;
}

interface IgnoreScope {
  baseDir: string;
  rules: GitignoreRule[];
}

const utf8StrictDecoder = new TextDecoder("utf-8", { fatal: true });

const LANGUAGE_BY_EXT: Record<string, string> = {
  ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript",
  js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
  rs: "rust", py: "python", pyi: "python", go: "go",
  json: "json", jsonc: "json", toml: "toml", yaml: "yaml", yml: "yaml",
  md: "markdown", mdx: "markdown", css: "css", scss: "css", less: "css",
  html: "html", htm: "html", sql: "sql", sh: "shell", bash: "shell", zsh: "shell",
  ps1: "powershell", psm1: "powershell", c: "c", h: "c",
  cc: "cpp", cpp: "cpp", cxx: "cpp", hpp: "cpp", hh: "cpp",
  java: "java", rb: "ruby", php: "php", swift: "swift", kt: "kotlin", kts: "kotlin",
  cs: "csharp", txt: "text",
};

const TS_SYMBOL_MATCHERS: ReadonlyArray<[RegExp, string]> = [
  [/^\s*export\s+(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][A-Za-z0-9_$]*)/, "function"],
  [/^\s*export\s+(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)/, "class"],
  [/^\s*export\s+(?:type\s+)?interface\s+([A-Za-z_$][A-Za-z0-9_$]*)/, "interface"],
  [/^\s*export\s+type\s+([A-Za-z_$][A-Za-z0-9_$]*)/, "type"],
  [/^\s*export\s+(?:const\s+)?enum\s+([A-Za-z_$][A-Za-z0-9_$]*)/, "enum"],
  [/^\s*export\s+(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)/, "const"],
  [/^(?:async\s+)?function\s*\*?\s*([A-Za-z_$][A-Za-z0-9_$]*)/, "function"],
  [/^(?:abstract\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)/, "class"],
];

const RUST_SYMBOL_MATCHERS: ReadonlyArray<[RegExp, string]> = [
  [/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)/, "fn"],
  [/^\s*(?:pub(?:\([^)]*\))?\s+)?struct\s+([A-Za-z_][A-Za-z0-9_]*)/, "struct"],
  [/^\s*(?:pub(?:\([^)]*\))?\s+)?enum\s+([A-Za-z_][A-Za-z0-9_]*)/, "enum"],
  [/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:unsafe\s+)?trait\s+([A-Za-z_][A-Za-z0-9_]*)/, "trait"],
  [/^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_][A-Za-z0-9_]*)/, "mod"],
  [/^\s*(?:pub(?:\([^)]*\))?\s+)?type\s+([A-Za-z_][A-Za-z0-9_]*)/, "type"],
  [/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:const|static)\s+([A-Za-z_][A-Za-z0-9_]*)/, "const"],
  [/^\s*(?:unsafe\s+)?impl(?:<[^>]*>)?\s+(?:[A-Za-z_][A-Za-z0-9_:<>]*\s+for\s+)?([A-Za-z_][A-Za-z0-9_]*)/, "impl"],
];

const PY_DEF_RE = /^\s*(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)/;
const PY_CLASS_RE = /^\s*class\s+([A-Za-z_][A-Za-z0-9_]*)/;
const GO_FUNC_RE = /^func\s+(?:\([^)]+\)\s*)?([A-Za-z_][A-Za-z0-9_]*)/;
const GO_TYPE_RE = /^type\s+([A-Za-z_][A-Za-z0-9_]*)\s+(struct|interface)\b/;
const TODO_COMMENT_RE = /(?:\/\/|#|\/\*|\*|<!--|--)\s*\b(TODO|FIXME|HACK|XXX)\b(?:\([^)]*\))?:?\s*(.*)/;
const TODO_TAG_RE = /^\s*\b(TODO|FIXME|HACK|XXX):(?:\([^)]*\))?\s*(.*)/;

function globSegmentToRegex(pattern: string): string {
  let out = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]!;
    const next = pattern[i + 1];
    if (ch === "\\" && next !== undefined) {
      out += next.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      i += 1;
      continue;
    }
    if (ch === "*" && next === "*") {
      if (pattern[i + 2] === "/") {
        out += "(?:.*/)?";
        i += 2;
      } else {
        out += ".*";
        i += 1;
      }
      continue;
    }
    out += ch === "*" ? "[^/]*" : ch === "?" ? "[^/]" : ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return out;
}

function parseGitignoreFile(filePath: string): GitignoreRule[] {
  if (!existsSync(filePath)) return [];
  let raw = "";
  try {
    raw = readFileSync(filePath, "utf8");
  } catch {
    return [];
  }
  const rules: GitignoreRule[] = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    let line = rawLine.replace(/(?<!\\)\s+$/, "");
    if (!line || line.startsWith("#")) continue;
    let negated = false;
    if (line.startsWith("!")) {
      negated = true;
      line = line.slice(1);
    } else if (line.startsWith("\\#") || line.startsWith("\\!")) {
      line = line.slice(1);
    }
    let dirOnly = false;
    if (line.endsWith("/")) {
      dirOnly = true;
      line = line.slice(0, -1);
    }
    if (!line) continue;
    const anchored = line.includes("/");
    if (line.startsWith("/")) line = line.slice(1);
    const body = globSegmentToRegex(line);
    const pattern = anchored ? `^${body}(?:/.*)?$` : `(?:^|/)${body}(?:/.*)?$`;
    try {
      rules.push({ negated, dirOnly, regex: new RegExp(pattern) });
    } catch {
      // Skip malformed patterns.
    }
  }
  return rules;
}

function isIgnoredByScopes(relPath: string, isDir: boolean, scopes: IgnoreScope[]): boolean {
  let ignored = false;
  for (const scope of scopes) {
    const localRel =
      scope.baseDir === ""
        ? relPath
        : relPath.startsWith(`${scope.baseDir}/`)
          ? relPath.slice(scope.baseDir.length + 1)
          : null;
    if (localRel === null) continue;
    for (const rule of scope.rules) {
      if (rule.dirOnly && !isDir) {
        const slashIdx = localRel.lastIndexOf("/");
        if (slashIdx > 0 && rule.regex.test(localRel.slice(0, slashIdx))) {
          ignored = !rule.negated;
        }
        continue;
      }
      if (rule.regex.test(localRel)) ignored = !rule.negated;
    }
  }
  return ignored;
}

function inferLanguage(relPath: string): string {
  const slashIdx = relPath.lastIndexOf("/");
  const lowerName = (slashIdx >= 0 ? relPath.slice(slashIdx + 1) : relPath).toLowerCase();
  if (lowerName === "dockerfile" || lowerName.startsWith("dockerfile.")) return "docker";
  if (lowerName === "makefile") return "makefile";
  const dotIdx = lowerName.lastIndexOf(".");
  if (dotIdx < 0) return "other";
  return LANGUAGE_BY_EXT[lowerName.slice(dotIdx + 1)] ?? "other";
}

function cleanTodoText(raw: string): string {
  const trimmed = raw.trim().replace(/(?:\*\/|-->)$/, "").trim();
  return trimmed.length <= MAX_TODO_TEXT_BYTES ? trimmed : `${trimmed.slice(0, MAX_TODO_TEXT_BYTES)}...`;
}

function extractSymbol(language: string, line: string, lineNumber: number): AuditSymbolOutline | null {
  if (language === "typescript" || language === "javascript") {
    for (const [regex, kind] of TS_SYMBOL_MATCHERS) {
      const m = regex.exec(line);
      if (m?.[1]) return { name: m[1], kind, line: lineNumber };
    }
    return null;
  }
  if (language === "rust") {
    for (const [regex, kind] of RUST_SYMBOL_MATCHERS) {
      const m = regex.exec(line);
      if (m?.[1]) return { name: m[1], kind, line: lineNumber };
    }
    return null;
  }
  if (language === "python") {
    const defMatch = PY_DEF_RE.exec(line);
    if (defMatch?.[1]) return { name: defMatch[1], kind: "def", line: lineNumber };
    const clsMatch = PY_CLASS_RE.exec(line);
    return clsMatch?.[1] ? { name: clsMatch[1], kind: "class", line: lineNumber } : null;
  }
  if (language === "go") {
    const fnMatch = GO_FUNC_RE.exec(line);
    if (fnMatch?.[1]) return { name: fnMatch[1], kind: "func", line: lineNumber };
    const typeMatch = GO_TYPE_RE.exec(line);
    return typeMatch?.[1] && typeMatch[2] ? { name: typeMatch[1], kind: typeMatch[2], line: lineNumber } : null;
  }
  return null;
}

function splitLinesMatchingRust(content: string): string[] {
  if (content.length === 0) return [];
  const trimmed = content.endsWith("\r\n")
    ? content.slice(0, -2)
    : content.endsWith("\n")
      ? content.slice(0, -1)
      : content;
  return trimmed.split(/\r?\n/);
}

function scanSingleFile(
  relPath: string,
  fullPath: string,
  hotspotLoc: number,
  maxSymbolsPerFile: number,
): { entry: AuditInventoryFile; todos: AuditTodoEntry[] } | null {
  let bytesSize = 0;
  try {
    const st = statSync(fullPath);
    if (!st.isFile() || st.size > MAX_FILE_BYTES) return null;
    bytesSize = st.size;
  } catch {
    return null;
  }
  let buffer: Buffer;
  try {
    buffer = readFileSync(fullPath);
  } catch {
    return null;
  }
  if (buffer.subarray(0, Math.min(buffer.length, BINARY_PROBE_BYTES)).includes(0)) return null;
  let content: string;
  try {
    content = utf8StrictDecoder.decode(buffer);
  } catch {
    return null;
  }

  const language = inferLanguage(relPath);
  const slashIdx = relPath.lastIndexOf("/");
  const dir = slashIdx > 0 ? relPath.slice(0, slashIdx) : ".";
  const lines = splitLinesMatchingRust(content);
  const symbols: AuditSymbolOutline[] = [];
  const todos: AuditTodoEntry[] = [];

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx]!;
    const lineNumber = idx + 1;
    if (symbols.length < maxSymbolsPerFile) {
      const sym = extractSymbol(language, line, lineNumber);
      if (sym) symbols.push(sym);
    }
    const todoMatch = TODO_COMMENT_RE.exec(line) ?? TODO_TAG_RE.exec(line);
    if (todoMatch?.[1]) {
      todos.push({
        file: relPath,
        line: lineNumber,
        kind: todoMatch[1] as AuditTodoKind,
        text: cleanTodoText(todoMatch[2] ?? ""),
      });
    }
  }

  return {
    entry: {
      path: relPath,
      dir,
      loc: lines.length,
      bytes: bytesSize,
      language,
      isHotspot: lines.length >= hotspotLoc,
      symbols,
    },
    todos,
  };
}

function collectCandidateFiles(
  rootDir: string,
  relDir: string,
  parentScopes: IgnoreScope[],
  out: Array<{ relPath: string; fullPath: string }>,
): void {
  const absDir = relDir ? join(rootDir, relDir) : rootDir;
  let scopes = parentScopes;
  const gitignoreRules = parseGitignoreFile(join(absDir, ".gitignore"));
  if (relDir === "") {
    const excludeRules = parseGitignoreFile(join(absDir, ".git", "info", "exclude"));
    if (gitignoreRules.length > 0 || excludeRules.length > 0) {
      scopes = [...parentScopes, { baseDir: "", rules: [...excludeRules, ...gitignoreRules] }];
    }
  } else if (gitignoreRules.length > 0) {
    scopes = [...parentScopes, { baseDir: relDir, rules: gitignoreRules }];
  }

  let entries;
  try {
    entries = readdirSync(absDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const dirent of entries) {
    const relPath = relDir ? `${relDir}/${dirent.name}` : dirent.name;
    if (dirent.isDirectory()) {
      if (SKIP_DIR_NAMES.has(dirent.name) || isIgnoredByScopes(relPath, true, scopes)) continue;
      collectCandidateFiles(rootDir, relPath, scopes, out);
    } else if (dirent.isFile() && !isIgnoredByScopes(relPath, false, scopes)) {
      out.push({ relPath, fullPath: join(absDir, dirent.name) });
    }
  }
}

export function collectRepoInventoryFallback(
  rootDir: string,
  options: CollectInventoryFallbackOptions = {},
): AuditInventory {
  const resolvedRoot = resolve(rootDir);
  let isDir = false;
  try {
    isDir = statSync(resolvedRoot).isDirectory();
  } catch {
    throw new Error(`failed to access root '${rootDir}'`);
  }
  if (!isDir) throw new Error(`root '${rootDir}' is not a directory`);

  const hotspotLoc = Math.max(1, Math.trunc(options.hotspotLoc ?? DEFAULT_HOTSPOT_LOC));
  const maxFiles = Math.max(1, Math.trunc(options.maxFiles ?? DEFAULT_MAX_FILES));
  const maxSymbolsPerFile = Math.max(0, Math.trunc(options.maxSymbolsPerFile ?? DEFAULT_MAX_SYMBOLS_PER_FILE));
  const maxTodos = Math.max(0, Math.trunc(options.maxTodos ?? DEFAULT_MAX_TODOS));

  const candidates: Array<{ relPath: string; fullPath: string }> = [];
  collectCandidateFiles(resolvedRoot, "", [], candidates);
  candidates.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));

  const files: AuditInventoryFile[] = [];
  let allTodos: AuditTodoEntry[] = [];
  let fileTruncated = false;

  for (const candidate of candidates) {
    if (files.length >= maxFiles) {
      if (scanSingleFile(candidate.relPath, candidate.fullPath, hotspotLoc, 0) !== null) {
        fileTruncated = true;
        break;
      }
      continue;
    }
    const scanned = scanSingleFile(candidate.relPath, candidate.fullPath, hotspotLoc, maxSymbolsPerFile);
    if (scanned) {
      files.push(scanned.entry);
      allTodos.push(...scanned.todos);
    }
  }

  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  allTodos.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));

  const todoTruncated = allTodos.length > maxTodos;
  if (todoTruncated) allTodos = allTodos.slice(0, maxTodos);

  let totalLoc = 0;
  let totalBytes = 0;
  const languages: Record<string, AuditLanguageStats> = {};
  const treeMap = new Map<string, { fileCount: number; totalLoc: number; hotspotCount: number }>();
  const hotspots: AuditHotspotEntry[] = [];

  for (const entry of files) {
    totalLoc += entry.loc;
    totalBytes += entry.bytes;
    const langStats = languages[entry.language] ?? { files: 0, loc: 0 };
    langStats.files += 1;
    langStats.loc += entry.loc;
    languages[entry.language] = langStats;

    const dirStats = treeMap.get(entry.dir) ?? { fileCount: 0, totalLoc: 0, hotspotCount: 0 };
    dirStats.fileCount += 1;
    dirStats.totalLoc += entry.loc;
    if (entry.isHotspot) {
      dirStats.hotspotCount += 1;
      hotspots.push({ path: entry.path, loc: entry.loc, bytes: entry.bytes, language: entry.language });
    }
    treeMap.set(entry.dir, dirStats);
  }

  hotspots.sort((a, b) => (b.loc !== a.loc ? b.loc - a.loc : a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const tree: AuditInventoryTreeEntry[] = Array.from(treeMap.entries())
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([dir, s]) => ({ dir, fileCount: s.fileCount, totalLoc: s.totalLoc, hotspotCount: s.hotspotCount }));

  const sortedLanguages: Record<string, AuditLanguageStats> = {};
  for (const key of Object.keys(languages).sort()) sortedLanguages[key] = languages[key]!;

  return {
    root: resolvedRoot.replaceAll("\\", "/"),
    hotspotThresholdLoc: hotspotLoc,
    summary: {
      totalFiles: files.length,
      totalLoc,
      totalBytes,
      hotspotCount: hotspots.length,
      todoCount: allTodos.length,
      truncated: fileTruncated || todoTruncated,
      languages: sortedLanguages,
    },
    tree,
    files,
    hotspots,
    todos: allTodos,
  };
}
