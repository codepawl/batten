import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import {
  buildSummary,
  hasMatchingExtension,
  IMPORT_SOURCE_RULES,
  inspectContentSafety,
  parseMarkdownFrontmatter,
  readBoundedUtf8,
  sha256Hex,
  slugifyImportKey,
  TOOL_LABELS,
} from "./sources";
import { detectRepoStackCandidates } from "./stack-detector";
import {
  DEFAULT_MAX_BYTES_PER_FILE,
  DEFAULT_MAX_FILES_PER_PATTERN,
  DEFAULT_MAX_TOTAL_CANDIDATES,
  type ImportCandidate,
  type ImporterToolId,
  type ScanEcosystemOptions,
  type ScanEcosystemResult,
  type ScanEcosystemStats,
  type ScanSourceRule,
} from "./types";

interface DiscoveredFile {
  absPath: string;
  displayPath: string;
  folderName?: string;
}

function toPosixRelative(rootDir: string, absPath: string): string {
  return relative(rootDir, absPath).replace(/\\/g, "/");
}

function formatDisplayPath(rootDir: string, absPath: string, scope: "project" | "global"): string {
  const rel = toPosixRelative(rootDir, absPath);
  if (scope === "global") {
    return rel ? `~/${rel}` : "~";
  }
  return rel || basename(absPath);
}

function isSafeRelativeInstructionPath(entry: string, projectDir: string): string | null {
  const trimmed = entry.trim();
  if (!trimmed || /^[a-zA-Z]+:\/\//.test(trimmed)) {
    return null;
  }
  if (/^[a-zA-Z]:[\\/]/.test(trimmed) || isAbsolute(trimmed) || trimmed.startsWith("\\")) {
    return null;
  }
  if (trimmed.includes("*")) {
    return null;
  }
  const resolvedRoot = resolve(projectDir);
  const candidate = resolve(resolvedRoot, trimmed);
  const rel = relative(resolvedRoot, candidate);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    return null;
  }
  return candidate;
}

function safeStatIsFile(absPath: string): boolean {
  try {
    return statSync(absPath).isFile();
  } catch {
    return false;
  }
}

function safeStatIsDir(absPath: string): boolean {
  try {
    return statSync(absPath).isDirectory();
  } catch {
    return false;
  }
}

function collectRuleFiles(
  rule: ScanSourceRule,
  rootDir: string,
  maxBytes: number,
  maxFilesPerPattern: number,
): DiscoveredFile[] {
  const target = join(rootDir, rule.path);
  const found: DiscoveredFile[] = [];

  if (rule.mode === "file") {
    if (safeStatIsFile(target)) {
      found.push({
        absPath: target,
        displayPath: formatDisplayPath(rootDir, target, rule.scope),
      });
    }
    return found;
  }

  if (rule.mode === "dir-files") {
    if (!safeStatIsDir(target)) {
      return found;
    }
    let entries: string[] = [];
    try {
      entries = readdirSync(target).sort((a, b) => a.localeCompare(b));
    } catch {
      return found;
    }
    for (const name of entries) {
      if (found.length >= maxFilesPerPattern) {
        break;
      }
      if (!hasMatchingExtension(name, rule.extensions)) {
        continue;
      }
      const absPath = join(target, name);
      if (safeStatIsFile(absPath)) {
        found.push({
          absPath,
          displayPath: formatDisplayPath(rootDir, absPath, rule.scope),
        });
      }
    }
    return found;
  }

  if (rule.mode === "skill-dirs") {
    if (!safeStatIsDir(target)) {
      return found;
    }
    let entries: string[] = [];
    try {
      entries = readdirSync(target).sort((a, b) => a.localeCompare(b));
    } catch {
      return found;
    }
    for (const folderName of entries) {
      if (found.length >= maxFilesPerPattern) {
        break;
      }
      const absPath = join(target, folderName, "SKILL.md");
      if (safeStatIsFile(absPath)) {
        found.push({
          absPath,
          displayPath: formatDisplayPath(rootDir, absPath, rule.scope),
          folderName,
        });
      }
    }
    return found;
  }

  if (rule.mode === "nested-files" && rule.parentDir) {
    const parentAbs = join(rootDir, rule.parentDir);
    if (!safeStatIsDir(parentAbs)) {
      return found;
    }
    let childDirs: string[] = [];
    try {
      childDirs = readdirSync(parentAbs).sort((a, b) => a.localeCompare(b));
    } catch {
      return found;
    }
    for (const child of childDirs) {
      if (found.length >= maxFilesPerPattern) {
        break;
      }
      if (rule.childPrefix && !child.startsWith(rule.childPrefix)) {
        continue;
      }
      const leafAbs = rule.leafDir ? join(parentAbs, child, rule.leafDir) : join(parentAbs, child);
      if (!safeStatIsDir(leafAbs)) {
        continue;
      }
      let files: string[] = [];
      try {
        files = readdirSync(leafAbs).sort((a, b) => a.localeCompare(b));
      } catch {
        continue;
      }
      for (const fileName of files) {
        if (found.length >= maxFilesPerPattern) {
          break;
        }
        if (!hasMatchingExtension(fileName, rule.extensions)) {
          continue;
        }
        const absPath = join(leafAbs, fileName);
        if (safeStatIsFile(absPath)) {
          found.push({
            absPath,
            displayPath: formatDisplayPath(rootDir, absPath, rule.scope),
          });
        }
      }
    }
    return found;
  }

  if (rule.mode === "opencode-json" && rule.scope === "project") {
    if (!safeStatIsFile(target)) {
      return found;
    }
    const read = readBoundedUtf8(target, maxBytes);
    if (!read || !read.content) {
      return found;
    }
    try {
      const parsed = JSON.parse(read.content) as { instructions?: unknown };
      if (!Array.isArray(parsed.instructions)) {
        return found;
      }
      const realRoot = realpathSync(rootDir);
      for (const item of parsed.instructions) {
        if (found.length >= maxFilesPerPattern) {
          break;
        }
        if (typeof item !== "string") {
          continue;
        }
        const safePath = isSafeRelativeInstructionPath(item, rootDir);
        if (!safePath || !safeStatIsFile(safePath)) {
          continue;
        }
        const realTarget = realpathSync(safePath);
        const rel = relative(realRoot, realTarget);
        if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
          continue;
        }
        found.push({
          absPath: safePath,
          displayPath: formatDisplayPath(rootDir, safePath, "project"),
        });
      }
    } catch {
      return found;
    }
  }

  return found;
}

function deriveTitleAndSlug(
  rule: ScanSourceRule,
  discovered: DiscoveredFile,
  content: string,
): { title: string; slug: string } {
  const { frontmatter, body } = parseMarkdownFrontmatter(content);
  const fmName = frontmatter.name ?? frontmatter.title;
  const heading = body
    .split("\n")
    .map((line) => /^#+\s+(.+)$/.exec(line.trim())?.[1]?.trim())
    .find((item): item is string => Boolean(item));
  const rawBase = discovered.folderName
    ?? basename(discovered.displayPath).replace(/\.(?:instructions\.md|prompt\.md|mdc|md|yml|yaml)$/i, "");
  const readableFallback = rawBase === "SKILL" && discovered.folderName ? discovered.folderName : rawBase;
  const title = (fmName || heading || `${TOOL_LABELS[rule.tool]}: ${readableFallback}`).slice(0, 120);
  const slugSource = discovered.folderName ?? (fmName || readableFallback || rule.kind);
  const slug = slugifyImportKey(slugSource, `${rule.tool}-${rule.kind}`);
  return { title, slug };
}

function resolveCanonicalPath(absPath: string): string {
  try {
    return realpathSync(absPath);
  } catch {
    return resolve(absPath);
  }
}

export function scanEcosystemBrain(options: ScanEcosystemOptions = {}): ScanEcosystemResult {
  const maxBytes = Math.min(DEFAULT_MAX_BYTES_PER_FILE, Math.max(1_024, options.maxBytesPerFile ?? DEFAULT_MAX_BYTES_PER_FILE));
  const maxFilesPerPattern = Math.max(1, options.maxFilesPerPattern ?? DEFAULT_MAX_FILES_PER_PATTERN);
  const maxTotalCandidates = Math.max(1, options.maxTotalCandidates ?? DEFAULT_MAX_TOTAL_CANDIDATES);
  const includeProject = options.includeProject !== false;
  const includeGlobal = options.includeGlobal !== false;
  const includeStack = options.includeStack !== false;
  const projectDir = options.projectDir?.trim() ? resolve(options.projectDir) : null;
  const homeDir = options.homeDir?.trim() ? resolve(options.homeDir) : homedir();

  const stats: ScanEcosystemStats = {
    scannedFiles: 0,
    dedupedByPath: 0,
    dedupedByHash: 0,
    skippedOversized: 0,
    skippedUnreadable: 0,
    secretWarningCount: 0,
    injectionWarningCount: 0,
    stackCandidatesCount: 0,
  };

  const candidates: ImportCandidate[] = [];
  const byRealPath = new Map<string, ImportCandidate>();
  const byHash = new Map<string, ImportCandidate>();
  const toolsDetected = new Set<ImporterToolId>();

  const pushCandidate = (candidate: ImportCandidate, canonicalPath?: string): void => {
    if (candidates.length >= maxTotalCandidates) {
      return;
    }
    const existingHash = byHash.get(candidate.sha256);
    if (existingHash) {
      stats.dedupedByHash += 1;
      if (existingHash.sourcePath !== candidate.sourcePath && !existingHash.mergedSources.includes(candidate.sourcePath)) {
        existingHash.mergedSources.push(candidate.sourcePath);
      }
      if (canonicalPath) {
        byRealPath.set(canonicalPath, existingHash);
      }
      return;
    }
    candidates.push(candidate);
    byHash.set(candidate.sha256, candidate);
    if (canonicalPath) {
      byRealPath.set(canonicalPath, candidate);
    }
    toolsDetected.add(candidate.tool);
    if (candidate.hasSecretWarning) {
      stats.secretWarningCount += 1;
    }
    if (candidate.hasInjectionWarning) {
      stats.injectionWarningCount += 1;
    }
  };

  for (const rule of IMPORT_SOURCE_RULES) {
    if (candidates.length >= maxTotalCandidates) {
      break;
    }
    if (rule.scope === "project" && (!includeProject || !projectDir || !existsSync(projectDir))) {
      continue;
    }
    if (rule.scope === "global" && (!includeGlobal || !homeDir || !existsSync(homeDir))) {
      continue;
    }
    const rootDir = rule.scope === "project" ? projectDir! : homeDir;
    const files = collectRuleFiles(rule, rootDir, maxBytes, maxFilesPerPattern);

    for (const file of files) {
      if (candidates.length >= maxTotalCandidates) {
        break;
      }
      const canonical = resolveCanonicalPath(file.absPath);
      const existingPath = byRealPath.get(canonical);
      if (existingPath) {
        stats.dedupedByPath += 1;
        if (existingPath.sourcePath !== file.displayPath && !existingPath.mergedSources.includes(file.displayPath)) {
          existingPath.mergedSources.push(file.displayPath);
        }
        continue;
      }

      stats.scannedFiles += 1;
      const read = readBoundedUtf8(file.absPath, maxBytes);
      if (!read) {
        stats.skippedUnreadable += 1;
        continue;
      }
      if (read.truncated) {
        stats.skippedOversized += 1;
      }
      if (!read.content) {
        continue;
      }

      const hash = sha256Hex(read.content);
      const safety = inspectContentSafety(read.content, file.displayPath);
      const { title, slug } = deriveTitleAndSlug(rule, file, read.content);
      const candidate: ImportCandidate = {
        id: `imp-${rule.tool}-${hash.slice(0, 12)}`,
        tool: rule.tool,
        toolLabel: TOOL_LABELS[rule.tool],
        scope: rule.scope,
        kind: rule.kind,
        suggestedTarget: rule.suggestedTarget,
        title,
        slug,
        summary: buildSummary(read.content),
        content: read.content,
        sourcePath: file.displayPath,
        sha256: hash,
        bytes: read.bytes,
        truncated: read.truncated,
        ...safety,
        mergedSources: [],
      };
      pushCandidate(candidate, canonical);
    }
  }

  if (includeStack && projectDir && existsSync(projectDir)) {
    const stackCandidates = detectRepoStackCandidates(projectDir, maxBytes);
    for (const stackCandidate of stackCandidates) {
      if (candidates.length >= maxTotalCandidates) {
        break;
      }
      const before = candidates.length;
      pushCandidate(stackCandidate);
      if (candidates.length > before) {
        stats.stackCandidatesCount += 1;
      }
    }
  }

  return {
    candidates,
    stats,
    toolsDetected: Array.from(toolsDetected).sort((a, b) => a.localeCompare(b)),
  };
}
