import type { FrozenMemoryStore } from "../frozen-memory";
import type { LearningEngine } from "../learning-store";
import type { SkillManager, SkillScope } from "../skill-manager";

export const DEFAULT_MAX_BYTES_PER_FILE = 65_536;
export const DEFAULT_MAX_FILES_PER_PATTERN = 64;
export const DEFAULT_MAX_TOTAL_CANDIDATES = 250;

export type ImporterToolId =
  | "open-agents"
  | "claude-code"
  | "codex-cli"
  | "cursor"
  | "gemini"
  | "copilot"
  | "windsurf"
  | "cline"
  | "roo-code"
  | "opencode"
  | "aider"
  | "continue"
  | "zed"
  | "junie"
  | "amazon-q"
  | "kiro"
  | "hermes"
  | "repo-stack";

export type ImportSourceScope = "project" | "global" | "repo-stack";

export type ImportSourceKind =
  | "instruction"
  | "rule"
  | "memory"
  | "user-profile"
  | "skill"
  | "command"
  | "workflow"
  | "prompt"
  | "stack";

export type ImportTarget = "learning" | "memory" | "user" | "skill";

export interface ImportSecretFindingSummary {
  kind: string;
  label: string;
  redactedPreview: string;
}

export interface ImportCandidate {
  id: string;
  tool: ImporterToolId;
  toolLabel: string;
  scope: ImportSourceScope;
  kind: ImportSourceKind;
  suggestedTarget: ImportTarget;
  title: string;
  slug: string;
  summary: string;
  content: string;
  sourcePath: string;
  sha256: string;
  bytes: number;
  truncated: boolean;
  hasSecretWarning: boolean;
  secretFindings: ImportSecretFindingSummary[];
  hasInjectionWarning: boolean;
  injectionMatches: string[];
  mergedSources: string[];
}

export interface ScanSourceRule {
  tool: ImporterToolId;
  scope: "project" | "global";
  kind: ImportSourceKind;
  suggestedTarget: ImportTarget;
  mode: "file" | "dir-files" | "skill-dirs" | "nested-files" | "opencode-json";
  path: string;
  extensions?: readonly string[];
  parentDir?: string;
  childPrefix?: string;
  leafDir?: string;
}

export interface ScanEcosystemOptions {
  projectDir?: string;
  homeDir?: string;
  includeGlobal?: boolean;
  includeProject?: boolean;
  includeStack?: boolean;
  maxBytesPerFile?: number;
  maxFilesPerPattern?: number;
  maxTotalCandidates?: number;
}

export interface ScanEcosystemStats {
  scannedFiles: number;
  dedupedByPath: number;
  dedupedByHash: number;
  skippedOversized: number;
  skippedUnreadable: number;
  secretWarningCount: number;
  injectionWarningCount: number;
  stackCandidatesCount: number;
}

export interface ScanEcosystemResult {
  candidates: ImportCandidate[];
  stats: ScanEcosystemStats;
  toolsDetected: ImporterToolId[];
}

export interface ApplyCandidateSelection {
  candidateId: string;
  target?: ImportTarget;
  slug?: string;
  title?: string;
  content?: string;
}

export interface ApplyImportOptions {
  candidates: ImportCandidate[];
  selections: ApplyCandidateSelection[];
  projectKey: string;
  threadId?: string;
  projectDirectory?: string;
  projectTrusted?: boolean;
  allowGlobalSkillWrite?: boolean;
  skillScope?: SkillScope;
  frozenMemoryStore?: FrozenMemoryStore;
  learningEngine?: LearningEngine;
  skillManager?: SkillManager;
}

export interface ApplyItemResult {
  candidateId: string;
  sourcePath: string;
  target: ImportTarget;
  status: "applied" | "skipped" | "blocked" | "error";
  reason: string;
  deduplicated?: boolean;
  targetRef?: string;
}

export interface ApplyImportReport {
  applied: ApplyItemResult[];
  skipped: ApplyItemResult[];
  blocked: ApplyItemResult[];
  errors: ApplyItemResult[];
  counts: {
    applied: number;
    skipped: number;
    blocked: number;
    errors: number;
  };
}
