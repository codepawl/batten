export interface MemoryStateResponse {
  memoryText: string;
  userText: string;
  memoryCharLimit: number;
  userCharLimit: number;
  memoryPath: string;
  userPath: string;
}

export interface MemoryWriteResponse {
  ok: boolean;
  target: "memory" | "user";
  charsUsed: number;
  charLimit: number;
  message: string;
}

export interface LearningEntryItem {
  id: string;
  projectKey: string;
  kind: "episode" | "rule" | "anti_pattern";
  failureSignature: string;
  title: string;
  content: string;
  provenance: "user" | "verified_run" | "untrusted_repo" | "web";
  helpfulCount: number;
  harmfulCount: number;
  sessionIds: string[];
  status: "candidate" | "active" | "archived";
  createdAt: string;
  updatedAt: string;
  lastUsedAt: string;
}

export interface LearningLedgerItem {
  id: string;
  entryId: string;
  action: string;
  beforeJson: string | null;
  afterJson: string | null;
  reason: string;
  createdAt: string;
}

export interface LearningStateResponse {
  entries: LearningEntryItem[];
  ledger: LearningLedgerItem[];
}

export interface AutoDreamChangeItem {
  ledgerId: string;
  entryId: string;
  title: string;
  action: string;
  reason: string;
  beforeStatus: string | null;
  afterStatus: string | null;
}

export interface AutoDreamResponse {
  batchId: string;
  mergedCount: number;
  archivedStaleCount: number;
  archivedHarmfulCount: number;
  archivedOverflowCount: number;
  activeRemaining: number;
  ledgerIds: string[];
  changes: AutoDreamChangeItem[];
}

export type MemoryHealthIssueKind =
  | "stale_reference"
  | "stale_age"
  | "harmful_ratio"
  | "conflict";

export interface MemoryHealthIssue {
  id: string;
  kind: MemoryHealthIssueKind;
  severity: "warn" | "info";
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

export interface BrainImportCandidate {
  id: string;
  tool: string;
  toolLabel: string;
  scope: "project" | "global" | "repo-stack";
  kind: string;
  suggestedTarget: "learning" | "memory" | "user" | "skill";
  title: string;
  slug: string;
  summary: string;
  content: string;
  sourcePath: string;
  sha256: string;
  bytes: number;
  truncated: boolean;
  hasSecretWarning: boolean;
  secretFindings: Array<{ kind: string; label: string; redactedPreview: string }>;
  hasInjectionWarning: boolean;
  injectionMatches: string[];
  mergedSources: string[];
}

export interface BrainScanResult {
  candidates: BrainImportCandidate[];
  stats: {
    scannedFiles: number;
    dedupedByPath: number;
    dedupedByHash: number;
    skippedOversized: number;
    skippedUnreadable: number;
    secretWarningCount: number;
    injectionWarningCount: number;
    stackCandidatesCount: number;
  };
  toolsDetected: string[];
}

export interface BrainImportItemResult {
  candidateId: string;
  sourcePath: string;
  target: "learning" | "memory" | "user" | "skill";
  status: "applied" | "skipped" | "blocked" | "error";
  reason: string;
  deduplicated?: boolean;
  targetRef?: string;
}

export interface BrainImportApplyResult {
  applied: BrainImportItemResult[];
  skipped: BrainImportItemResult[];
  blocked: BrainImportItemResult[];
  errors: BrainImportItemResult[];
  counts: {
    applied: number;
    skipped: number;
    blocked: number;
    errors: number;
  };
}

export interface BattenMemoryPack {
  schemaVersion: "batten-memory-pack/v1";
  exportedAt: string;
  projectKey?: string;
  memoryText: string;
  userText: string;
  entries: Array<{
    id?: string;
    projectKey: string;
    kind: "episode" | "rule" | "anti_pattern";
    failureSignature: string;
    title: string;
    content: string;
    provenance: "user" | "verified_run" | "untrusted_repo" | "web";
    status: "candidate" | "active" | "archived";
    helpfulCount: number;
    harmfulCount: number;
  }>;
  skills: Array<{
    slug: string;
    scope: "project" | "global";
    content: string;
  }>;
  redactedCount: number;
}

export interface MemoryPackPreviewResult {
  ok: boolean;
  schemaVersion: string;
  items: Array<{
    kind: "memory" | "user" | "entry" | "skill";
    key: string;
    title: string;
    status: "new" | "identical" | "conflict";
    reason?: string;
  }>;
  summary: { newCount: number; identicalCount: number; conflictCount: number; rejectedCount: number };
  errors: string[];
}

export interface MemoryPackApplyResult {
  ok: boolean;
  appliedMemory: boolean;
  appliedUser: boolean;
  appliedEntries: number;
  appliedSkills: number;
  skippedCount: number;
  errors: string[];
}

export interface SkillLedgerItem {
  id: string;
  slug: string;
  scope: "project" | "global";
  filePath: string;
  action: "create" | "patch" | "rollback";
  previousContent: string | null;
  nextContent: string;
  nextHash: string;
  createdAt: string;
}

export interface ExtensionToolItem {
  name: string;
  description: string;
  sourcePath: string;
  scope?: string;
}

export interface ExtensionsResponse {
  projectTrusted: boolean;
  tools: ExtensionToolItem[];
  errors: Array<{ path?: string; file?: string; message?: string; error?: string }>;
}
