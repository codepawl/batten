import type {
  AutoDreamResponse,
  BattenMemoryPack,
  BrainImportApplyResult,
  BrainScanResult,
  ExtensionsResponse,
  LearningEntryItem,
  LearningStateResponse,
  MemoryHealthReport,
  MemoryPackApplyResult,
  MemoryPackPreviewResult,
  MemoryStateResponse,
  MemoryWriteResponse,
  SkillEntry,
  SkillLedgerItem,
} from "../types";
import { requestJson } from "./client";

export function fetchSkills(directory?: string): Promise<{ skills: SkillEntry[] }> {
  const suffix = directory && directory.trim()
    ? `?directory=${encodeURIComponent(directory.trim())}`
    : "";
  return requestJson<{ skills: SkillEntry[] }>(`/api/skills${suffix}`);
}

export function fetchMemoryState(): Promise<MemoryStateResponse> {
  return requestJson("/api/memory");
}

export function updateMemoryContent(
  target: "memory" | "user",
  content: string,
): Promise<MemoryWriteResponse> {
  return requestJson("/api/memory", {
    method: "PUT",
    body: JSON.stringify({ target, content }),
  });
}

export function fetchLearningState(options?: {
  projectKey?: string;
  status?: "candidate" | "active" | "archived";
  limit?: number;
}): Promise<LearningStateResponse> {
  const params = new URLSearchParams();
  if (options?.projectKey) {
    params.set("projectKey", options.projectKey);
  }
  if (options?.status) {
    params.set("status", options.status);
  }
  if (typeof options?.limit === "number") {
    params.set("limit", String(options.limit));
  }
  const query = params.toString();
  return requestJson(`/api/learning${query ? `?${query}` : ""}`);
}

export function runAutoDream(options?: {
  projectKey?: string;
}): Promise<AutoDreamResponse> {
  return requestJson("/api/learning/dream", {
    method: "POST",
    body: JSON.stringify(options ?? {}),
  });
}

export function promoteLearningEntry(
  entryId: string,
): Promise<{ entry: LearningEntryItem }> {
  return requestJson(`/api/learning/${encodeURIComponent(entryId)}/promote`, {
    method: "POST",
  });
}

export function archiveLearningEntry(
  entryId: string,
): Promise<{ entry: LearningEntryItem }> {
  return requestJson(`/api/learning/${encodeURIComponent(entryId)}/archive`, {
    method: "POST",
  });
}

export function submitLearningFeedback(
  entryId: string,
  helpful: boolean,
  reason?: string,
): Promise<{ entry: LearningEntryItem }> {
  return requestJson(`/api/learning/${encodeURIComponent(entryId)}/feedback`, {
    method: "POST",
    body: JSON.stringify({ helpful, reason }),
  });
}

export function rollbackLearningLedger(
  ledgerId: string,
): Promise<{ entry: LearningEntryItem }> {
  return requestJson(`/api/learning/rollback/${encodeURIComponent(ledgerId)}`, {
    method: "POST",
  });
}

export function fetchSkillLedger(
  limit = 50,
): Promise<{ entries: SkillLedgerItem[] }> {
  return requestJson(`/api/skills/ledger?limit=${encodeURIComponent(String(limit))}`);
}

export function rollbackSkill(
  slug: string,
): Promise<{ ok: boolean; filePath?: string; ledgerId?: string; reason?: string }> {
  return requestJson(`/api/skills/${encodeURIComponent(slug)}/rollback`, {
    method: "POST",
  });
}

export function fetchExtensions(cwd?: string): Promise<ExtensionsResponse> {
  const suffix = cwd && cwd.trim() ? `?cwd=${encodeURIComponent(cwd.trim())}` : "";
  return requestJson(`/api/extensions${suffix}`);
}

export function createLearningEntry(input: {
  projectKey?: string;
  kind: "episode" | "rule" | "anti_pattern";
  title: string;
  content: string;
  failureSignature?: string;
}): Promise<{ entry: LearningEntryItem }> {
  return requestJson("/api/learning", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function updateLearningEntry(
  entryId: string,
  patch: {
    title?: string;
    content?: string;
    kind?: "episode" | "rule" | "anti_pattern";
    failureSignature?: string;
  },
): Promise<{ entry: LearningEntryItem }> {
  return requestJson(`/api/learning/${encodeURIComponent(entryId)}`, {
    method: "PUT",
    body: JSON.stringify(patch),
  });
}

export function manageSkillEntry(input: {
  slug: string;
  scope: "project" | "global";
  action: "create" | "patch";
  projectDirectory?: string;
  content?: string;
  oldText?: string;
  text?: string;
  allowGlobalWrite?: boolean;
}): Promise<{
  ok: boolean;
  filePath?: string;
  humanModified?: boolean;
  proposedContent?: string;
  ledgerId?: string;
  reason?: string;
}> {
  return requestJson("/api/skills/manage", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function fetchLearningHealth(cwd?: string): Promise<MemoryHealthReport> {
  const suffix = cwd && cwd.trim() ? `?cwd=${encodeURIComponent(cwd.trim())}` : "";
  return requestJson(`/api/learning/health${suffix}`);
}

export function rollbackLearningBatch(
  ledgerIds: string[],
): Promise<{ entries: LearningEntryItem[]; rolledBackCount: number }> {
  return requestJson("/api/learning/rollback-batch", {
    method: "POST",
    body: JSON.stringify({ ledgerIds }),
  });
}

export function scanBrainImport(input?: {
  workingDirectory?: string;
  includeGlobal?: boolean;
  includeStack?: boolean;
}): Promise<BrainScanResult> {
  return requestJson("/api/memory/import/scan", {
    method: "POST",
    body: JSON.stringify(input ?? { includeGlobal: true }),
  });
}

export function applyBrainImport(input: {
  workingDirectory?: string;
  items: Array<{
    candidateId: string;
    target: "learning" | "memory" | "user" | "skill";
    title?: string;
    content?: string;
    slug?: string;
  }>;
}): Promise<BrainImportApplyResult> {
  return requestJson("/api/memory/import/apply", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function exportMemoryPack(input?: {
  projectKey?: string;
  includeArchived?: boolean;
}): Promise<{ pack: BattenMemoryPack; redactedCount: number }> {
  return requestJson("/api/memory/pack/export", {
    method: "POST",
    body: JSON.stringify(input ?? {}),
  });
}

export function previewMemoryPack(input: {
  pack: BattenMemoryPack;
  workingDirectory?: string;
}): Promise<MemoryPackPreviewResult> {
  return requestJson("/api/memory/pack/import", {
    method: "POST",
    body: JSON.stringify({ ...input, mode: "preview" }),
  });
}

export function applyMemoryPack(input: {
  pack: BattenMemoryPack;
  workingDirectory?: string;
  overwriteConflicts?: boolean;
}): Promise<MemoryPackApplyResult> {
  return requestJson("/api/memory/pack/import", {
    method: "POST",
    body: JSON.stringify({ ...input, mode: "apply" }),
  });
}
