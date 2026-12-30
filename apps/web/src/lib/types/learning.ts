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

export interface AutoDreamResponse {
  mergedCount: number;
  archivedStaleCount: number;
  archivedHarmfulCount: number;
  archivedOverflowCount: number;
  activeRemaining: number;
  ledgerIds: string[];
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
