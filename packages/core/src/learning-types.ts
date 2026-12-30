import { sanitizeControlTags } from "./batten-context";
import { scanTextForSecrets } from "./secret-leak-gate";

export type LearningKind = "episode" | "rule" | "anti_pattern";
export type LearningProvenance = "user" | "verified_run" | "untrusted_repo" | "web";
export type LearningStatus = "candidate" | "active" | "archived";

export interface LearningEntry {
  id: string;
  projectKey: string;
  kind: LearningKind;
  failureSignature: string;
  title: string;
  content: string;
  provenance: LearningProvenance;
  helpfulCount: number;
  harmfulCount: number;
  sessionIds: string[];
  status: LearningStatus;
  createdAt: string;
  updatedAt: string;
  lastUsedAt: string;
}

export interface LearningLedgerRecord {
  id: string;
  entryId: string;
  action: string;
  beforeJson: string | null;
  afterJson: string | null;
  reason: string;
  createdAt: string;
}

export interface RecordLessonInput {
  projectKey: string;
  threadId: string;
  kind: LearningKind;
  title: string;
  content: string;
  failureSignature?: string;
  provenance: LearningProvenance;
  verifyPassed?: boolean;
  tamperedTests?: boolean;
}

export interface RecordLessonResult {
  ok: boolean;
  entry?: LearningEntry;
  promoted?: boolean;
  deduplicated?: boolean;
  reason?: string;
}

export interface RecallForTurnInput {
  projectKey: string;
  prompt: string;
  failureSignature?: string;
  maxChars?: number;
  limit?: number;
}

export interface RecallForTurnResult {
  entries: LearningEntry[];
  promptBlock: string;
}

export interface AutoDreamOptions {
  projectKey?: string;
  nowMs?: number;
  staleDays?: number;
  maxActivePerProject?: number;
}

export interface AutoDreamChangeItem {
  ledgerId: string;
  entryId: string;
  title: string;
  action: string;
  reason: string;
  beforeStatus: LearningStatus | null;
  afterStatus: LearningStatus | null;
}

export interface AutoDreamReport {
  batchId: string;
  mergedCount: number;
  archivedStaleCount: number;
  archivedHarmfulCount: number;
  archivedOverflowCount: number;
  activeRemaining: number;
  ledgerIds: string[];
  changes: AutoDreamChangeItem[];
}

export interface StoredLearningRow {
  id: string;
  project_key: string;
  kind: string;
  failure_signature: string;
  title: string;
  content: string;
  provenance: string;
  helpful_count: number;
  harmful_count: number;
  session_ids_json: string;
  status: string;
  created_at: string;
  updated_at: string;
  last_used_at: string;
}

export interface StoredLedgerRow {
  id: string;
  entry_id: string;
  action: string;
  before_json: string | null;
  after_json: string | null;
  reason: string;
  created_at: string;
}

const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(?:all\s+)?previous\s+instructions/i,
  /disregard\s+(?:all\s+)?(?:prior|previous)\s+instructions/i,
  /<\/?\s*batten-reminder\s*>/i,
  /<\/?\s*system\s*>/i,
  /<\/?\s*frozen-memory\s*>/i,
  /<\/?\s*learned-context\s*>/i,
];

export function normalizeLearningKey(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

export function escapeLearningFtsTokens(query: string): string | null {
  const tokens = query
    .trim()
    .split(/\s+/)
    .map((token) => token.replace(/[^a-zA-Z0-9_.-]/g, ""))
    .filter((token) => token.length >= 2)
    .slice(0, 10);
  if (tokens.length === 0) {
    return null;
  }
  return tokens.map((token) => `"${token.replaceAll('"', "")}"`).join(" OR ");
}

export function parseLearningSessionIds(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter((item): item is string => typeof item === "string" && item.length > 0);
  } catch {
    return [];
  }
}

export function mapLearningRow(row: StoredLearningRow): LearningEntry {
  return {
    id: row.id,
    projectKey: row.project_key,
    kind: row.kind as LearningKind,
    failureSignature: row.failure_signature,
    title: row.title,
    content: row.content,
    provenance: row.provenance as LearningProvenance,
    helpfulCount: row.helpful_count,
    harmfulCount: row.harmful_count,
    sessionIds: parseLearningSessionIds(row.session_ids_json),
    status: row.status as LearningStatus,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastUsedAt: row.last_used_at,
  };
}

export function validateLessonText(text: string): string | null {
  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.test(text)) {
      return "Rejected lesson: detected prompt-injection or control tag pattern.";
    }
  }
  const secretFindings = scanTextForSecrets(text, "learning");
  if (secretFindings.length > 0) {
    return `Rejected lesson: detected possible secret (${secretFindings[0]?.kind ?? "secret"}).`;
  }
  return null;
}

export function formatLearnedContextBlock(
  selected: LearningEntry[],
  maxChars: number,
): RecallForTurnResult {
  if (selected.length === 0) {
    return { entries: [], promptBlock: "" };
  }
  const header = "<learned-context>\n";
  const footer = "\n</learned-context>";
  let budget = maxChars - header.length - footer.length;
  const included: LearningEntry[] = [];
  const lines: string[] = [];

  for (const entry of selected) {
    const sigSuffix = entry.failureSignature
      ? ` [sig:${sanitizeControlTags(entry.failureSignature)}]`
      : "";
    const line = `- [${entry.kind}/${entry.status}] ${sanitizeControlTags(entry.title)}${sigSuffix}: ${sanitizeControlTags(entry.content)}`;
    const clipped = line.length <= budget ? line : line.slice(0, Math.max(0, budget));
    if (clipped.length < 24 && included.length > 0) {
      break;
    }
    lines.push(clipped);
    included.push(entry);
    budget -= clipped.length + 1;
    if (budget <= 24) {
      break;
    }
  }

  return {
    entries: included,
    promptBlock: `${header}${lines.join("\n")}${footer}`,
  };
}
