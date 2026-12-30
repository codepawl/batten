import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { LearningEntry } from "./learning-types";

export type MemoryHealthIssueKind =
  | "stale_reference"
  | "stale_age"
  | "harmful_ratio"
  | "conflict";
export type MemoryHealthSeverity = "warn" | "info";

export interface MemoryHealthIssue {
  id: string;
  kind: MemoryHealthIssueKind;
  severity: MemoryHealthSeverity;
  source: "learning" | "memory";
  entryId?: string;
  relatedEntryId?: string;
  title: string;
  message: string;
  evidence?: string;
  suggestedAction?: string;
}

export interface MemoryHealthReport {
  checkedAt: string;
  totalEntries: number;
  activeEntries: number;
  issueCount: number;
  countsByKind: Record<MemoryHealthIssueKind, number>;
  issues: MemoryHealthIssue[];
}

export interface AnalyzeLearningHealthInput {
  entries: readonly LearningEntry[];
  memoryText?: string;
  workingDirectory?: string;
  nowMs?: number;
  staleDays?: number;
}

interface DirectiveSource {
  source: "learning" | "memory";
  entryId?: string;
  title: string;
  text: string;
}

interface PolarityDirective {
  polarity: "always" | "never";
  subjectTokens: string[];
  raw: string;
  owner: DirectiveSource;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const DEFAULT_STALE_DAYS = 30;
const RELATIVE_PATH_RE = /(?:^|[\s`"'(\[])((?:src|packages|apps)\/[A-Za-z0-9._\-/]+)/g;
const RUN_SCRIPT_RE = /\b(npm|bun|pnpm|yarn)\s+run\s+([A-Za-z0-9:_-]+)/g;
const NEGATED_PREFIX_RE = /\b(?:never|don't|do\s+not|avoid|not|instead\s+of)\s+(?:\w+\s+){0,2}$/i;
const STOP_WORDS = new Set([
  "the", "and", "for", "with", "from", "into", "that", "this", "your", "our", "before", "after",
  "when", "where", "while", "then", "than", "also", "only", "always", "never", "dont", "not",
  "use", "run", "make", "sure", "should", "must", "please", "keep", "add", "call", "check",
  "file", "files", "code", "repo", "project", "any", "all", "are", "was", "were", "has", "have",
  "can", "will", "would", "could", "via", "using", "prefer",
]);

const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const PM_PREFERENCE_RE =
  /\b(?:use|prefer|run|install\s+with|always\s+use)\s+(npm|pnpm|yarn|bun)\b|\b(npm|pnpm|yarn|bun)\s+(?:install|add|ci)\b/gi;
const TEST_RUNNER_RE =
  /\b(?:use|prefer|run|always\s+use)\s+(bun\s+test|vitest|jest|pytest)\b(?!\.(?:config|json|ts|js|mjs|cjs)\b)|\b(bun\s+test|vitest|jest|pytest)\b(?!\.(?:config|json|ts|js|mjs|cjs)\b)/gi;
const UV_RUN_RE = /\buv\s+run(?:\s+--no-project)?(?:\s+python3?)?\b/gi;
const BARE_PYTHON_RE = /\b(?:use|prefer|run|always\s+use)\s+(?:bare\s+)?python3?\b|\bpython3?\s+-m\b/gi;
const POLARITY_CLAUSE_RE = /\b(always|never|do\s+not|don't)\s+([^.!?\n;,]{4,120})/gi;

function readPackageScripts(workingDirectory: string): Set<string> | null {
  const pkgPath = resolve(workingDirectory, "package.json");
  if (!existsSync(pkgPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as { scripts?: unknown };
    if (!parsed || typeof parsed !== "object") return null;
    if (!parsed.scripts || typeof parsed.scripts !== "object" || Array.isArray(parsed.scripts)) {
      return new Set<string>();
    }
    return new Set(Object.keys(parsed.scripts as Record<string, unknown>));
  } catch {
    return null;
  }
}

function cleanCandidatePath(raw: string): string | null {
  const trimmed = raw.replace(/[),.;:`'"]+$/g, "").replace(/\/+$/g, "");
  if (!trimmed || /(?:\.\.|[*?<>{}])/.test(trimmed) || /^(?:src|packages|apps)$/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function isNegatedBefore(text: string, matchIndex: number): boolean {
  return NEGATED_PREFIX_RE.test(text.slice(Math.max(0, matchIndex - 32), matchIndex));
}

function extractAffirmativeMatches(
  text: string,
  regex: RegExp,
  filter?: (val: string) => boolean,
): Set<string> {
  const found = new Set<string>();
  regex.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    if (isNegatedBefore(text, match.index)) continue;
    const value = (match[1] ?? match[2] ?? "").toLowerCase().replace(/\s+/g, " ");
    if (value && (!filter || filter(value))) found.add(value);
  }
  return found;
}

function detectPythonRunners(text: string): Set<string> {
  const found = new Set<string>();
  UV_RUN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = UV_RUN_RE.exec(text)) !== null) {
    if (!isNegatedBefore(text, match.index)) found.add("uv run");
  }
  BARE_PYTHON_RE.lastIndex = 0;
  while ((match = BARE_PYTHON_RE.exec(text)) !== null) {
    const before = text.slice(Math.max(0, match.index - 24), match.index);
    if (!/\buv\s+(?:run\b.*)?$/i.test(before) && !isNegatedBefore(text, match.index)) {
      found.add("bare python");
    }
  }
  return found;
}

function extractPolarityDirectives(owner: DirectiveSource): PolarityDirective[] {
  const directives: PolarityDirective[] = [];
  POLARITY_CLAUSE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = POLARITY_CLAUSE_RE.exec(owner.text)) !== null) {
    const verb = (match[1] ?? "").toLowerCase();
    const tokens = (match[2] ?? "")
      .toLowerCase()
      .replace(/[^a-z0-9_\s-]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length >= 3 && !STOP_WORDS.has(t));
    const subjectTokens = Array.from(new Set(tokens));
    if (subjectTokens.length < 2) continue;
    directives.push({
      polarity: verb === "always" ? "always" : "never",
      subjectTokens,
      raw: match[0].trim(),
      owner,
    });
  }
  return directives;
}

function detectPreferenceConflicts(
  sources: DirectiveSource[],
  extractor: (text: string) => Set<string>,
  categoryLabel: string,
  addIssue: (issue: Omit<MemoryHealthIssue, "id">) => void,
): void {
  const holders = new Map<string, DirectiveSource>();
  for (const owner of sources) {
    for (const choice of extractor(owner.text)) {
      if (!holders.has(choice)) holders.set(choice, owner);
    }
  }
  const choices = Array.from(holders.keys()).sort();
  if (choices.length < 2) return;
  const [leftKey, rightKey] = [choices[0]!, choices[1]!];
  const [leftOwner, rightOwner] = [holders.get(leftKey)!, holders.get(rightKey)!];
  addIssue({
    kind: "conflict",
    severity: "warn",
    source: leftOwner.source,
    entryId: leftOwner.entryId,
    relatedEntryId: rightOwner.entryId,
    title: `${categoryLabel} conflict: ${leftKey} vs ${rightKey}`,
    message: `Conflicting ${categoryLabel.toLowerCase()} directives mention both "${leftKey}" (${leftOwner.title}) and "${rightKey}" (${rightOwner.title}).`,
    evidence: choices.join(" vs "),
    suggestedAction: "Archive or edit the outdated directive so only one preference remains active.",
  });
}

function scanStaleReferences(
  sources: DirectiveSource[],
  workingDirectory: string,
  addIssue: (issue: Omit<MemoryHealthIssue, "id">) => void,
): void {
  const scripts = readPackageScripts(workingDirectory);
  for (const owner of sources) {
    const seenPaths = new Set<string>();
    RELATIVE_PATH_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = RELATIVE_PATH_RE.exec(owner.text)) !== null) {
      const cleaned = cleanCandidatePath(m[1] ?? "");
      if (!cleaned || seenPaths.has(cleaned)) continue;
      seenPaths.add(cleaned);
      if (!existsSync(resolve(workingDirectory, cleaned))) {
        addIssue({
          kind: "stale_reference",
          severity: "warn",
          source: owner.source,
          entryId: owner.entryId,
          title: `Missing path in ${owner.title}`,
          message: `Referenced path "${cleaned}" does not exist in the workspace.`,
          evidence: cleaned,
          suggestedAction: "Update the reference or archive the stale entry.",
        });
      }
    }
    if (scripts === null) continue;
    const seenScripts = new Set<string>();
    RUN_SCRIPT_RE.lastIndex = 0;
    while ((m = RUN_SCRIPT_RE.exec(owner.text)) !== null) {
      const [runner, scriptName] = [m[1]!, m[2]!];
      if (scriptName.startsWith("-") || seenScripts.has(scriptName)) continue;
      seenScripts.add(scriptName);
      if (!scripts.has(scriptName)) {
        addIssue({
          kind: "stale_reference",
          severity: "warn",
          source: owner.source,
          entryId: owner.entryId,
          title: `Missing script in ${owner.title}`,
          message: `Command "${runner} run ${scriptName}" is absent from package.json scripts.`,
          evidence: `${runner} run ${scriptName}`,
          suggestedAction: "Fix the script name or archive the outdated entry.",
        });
      }
    }
  }
}

export function analyzeLearningHealth(input: AnalyzeLearningHealthInput): MemoryHealthReport {
  const nowMs = input.nowMs ?? Date.now();
  const staleDays = Math.max(1, input.staleDays ?? DEFAULT_STALE_DAYS);
  const staleMs = staleDays * MS_PER_DAY;
  const activeEntries = input.entries.filter((entry) => entry.status === "active");
  const issues: MemoryHealthIssue[] = [];
  const countsByKind: Record<MemoryHealthIssueKind, number> = {
    stale_reference: 0, stale_age: 0, harmful_ratio: 0, conflict: 0,
  };
  const addIssue = (issue: Omit<MemoryHealthIssue, "id">) => {
    countsByKind[issue.kind] += 1;
    issues.push({ id: `hlt-${issue.kind}-${issues.length + 1}`, ...issue });
  };

  const sources: DirectiveSource[] = activeEntries.map((entry) => ({
    source: "learning",
    entryId: entry.id,
    title: entry.title,
    text: `${entry.title}\n${entry.content}`,
  }));
  const memoryText = (input.memoryText ?? "").trim();
  if (memoryText.length > 0) {
    sources.push({ source: "memory", title: "MEMORY.md", text: memoryText });
  }

  const workingDirectory = input.workingDirectory?.trim();
  if (workingDirectory) scanStaleReferences(sources, workingDirectory, addIssue);

  for (const entry of activeEntries) {
    const lastUsedMs = Date.parse(entry.lastUsedAt);
    if (Number.isFinite(lastUsedMs) && nowMs - lastUsedMs > staleMs) {
      const ageDays = Math.floor((nowMs - lastUsedMs) / MS_PER_DAY);
      addIssue({
        kind: "stale_age",
        severity: "info",
        source: "learning",
        entryId: entry.id,
        title: `Unused for ${ageDays} days: ${entry.title}`,
        message: `Entry has not been used in ${ageDays} days (threshold: ${staleDays} days).`,
        evidence: entry.lastUsedAt,
        suggestedAction: "Verify if still accurate or archive during AutoDream.",
      });
    }
    if (entry.harmfulCount >= 2 && entry.harmfulCount >= entry.helpfulCount) {
      addIssue({
        kind: "harmful_ratio",
        severity: "warn",
        source: "learning",
        entryId: entry.id,
        title: `High harmful ratio: ${entry.title}`,
        message: `Recorded ${entry.harmfulCount} harmful vs ${entry.helpfulCount} helpful outcomes.`,
        evidence: `${entry.harmfulCount} harmful / ${entry.helpfulCount} helpful`,
        suggestedAction: "Review or archive this entry before it misleads future turns.",
      });
    }
  }

  detectPreferenceConflicts(
    sources,
    (text) => extractAffirmativeMatches(text, PM_PREFERENCE_RE, (v) => PACKAGE_MANAGERS.has(v)),
    "Package manager",
    addIssue,
  );
  detectPreferenceConflicts(
    sources,
    (text) => extractAffirmativeMatches(text, TEST_RUNNER_RE),
    "Test runner",
    addIssue,
  );
  detectPreferenceConflicts(sources, detectPythonRunners, "Python runner", addIssue);

  const polarityList = sources.flatMap(extractPolarityDirectives);
  const seenPairs = new Set<string>();
  for (let i = 0; i < polarityList.length; i += 1) {
    const left = polarityList[i]!;
    for (let j = i + 1; j < polarityList.length; j += 1) {
      const right = polarityList[j]!;
      if (left.polarity === right.polarity) continue;
      const leftSet = new Set(left.subjectTokens);
      const shared = right.subjectTokens.filter((token) => leftSet.has(token));
      const minSize = Math.min(left.subjectTokens.length, right.subjectTokens.length);
      if (shared.length < 2 || shared.length / minSize < 0.5) continue;
      const pairKey = [left.raw.toLowerCase(), right.raw.toLowerCase()].sort().join("||");
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);
      addIssue({
        kind: "conflict",
        severity: "warn",
        source: left.owner.source,
        entryId: left.owner.entryId,
        relatedEntryId: right.owner.entryId,
        title: `Opposing directives on ${shared.slice(0, 3).join(", ")}`,
        message: `"${left.raw}" (${left.owner.title}) conflicts with "${right.raw}" (${right.owner.title}).`,
        evidence: shared.join(", "),
        suggestedAction: "Resolve the contradiction so the agent follows one clear rule.",
      });
    }
  }

  return {
    checkedAt: new Date(nowMs).toISOString(),
    totalEntries: input.entries.length,
    activeEntries: activeEntries.length,
    issueCount: issues.length,
    countsByKind,
    issues,
  };
}
