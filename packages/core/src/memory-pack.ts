import {
  normalizeLearningKey,
  validateLessonText,
  type LearningEntry,
  type LearningKind,
  type LearningProvenance,
  type LearningStatus,
} from "./learning-types";
import { scrubSecrets } from "./secret-scrubber";

export const MEMORY_PACK_SCHEMA_VERSION = "batten-memory-pack/v1";
const MAX_SKILL_BYTES = 8_000;
const SKILL_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;
const VALID_KINDS = new Set<LearningKind>(["episode", "rule", "anti_pattern"]);
const VALID_PROVENANCES = new Set<LearningProvenance>(["user", "verified_run", "untrusted_repo", "web"]);
const VALID_STATUSES = new Set<LearningStatus>(["candidate", "active", "archived"]);

export interface MemoryPackEntryItem {
  id?: string;
  projectKey: string;
  kind: LearningKind;
  failureSignature: string;
  title: string;
  content: string;
  provenance: LearningProvenance;
  status: LearningStatus;
  helpfulCount: number;
  harmfulCount: number;
}

export interface MemoryPackSkillItem {
  slug: string;
  scope: "project" | "global";
  content: string;
}

export interface BattenMemoryPack {
  schemaVersion: typeof MEMORY_PACK_SCHEMA_VERSION;
  exportedAt: string;
  projectKey?: string;
  memoryText: string;
  userText: string;
  entries: MemoryPackEntryItem[];
  skills: MemoryPackSkillItem[];
  redactedCount: number;
}

export interface MemoryPackPreviewItem {
  kind: "memory" | "user" | "entry" | "skill";
  key: string;
  title: string;
  status: "new" | "identical" | "conflict";
  reason?: string;
}

export interface MemoryPackPreviewResult {
  ok: boolean;
  schemaVersion: string;
  items: MemoryPackPreviewItem[];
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

export interface ExportMemoryPackInput {
  projectKey?: string;
  memoryText?: string;
  userText?: string;
  entries?: readonly LearningEntry[];
  skills?: readonly MemoryPackSkillItem[];
  includeArchived?: boolean;
  nowIso?: string;
}

export interface PreviewMemoryPackInput {
  pack: unknown;
  currentMemoryText?: string;
  currentUserText?: string;
  existingEntries?: readonly LearningEntry[];
  existingSkills?: readonly MemoryPackSkillItem[];
}

export interface ApplyMemoryPackInput extends PreviewMemoryPackInput {
  conflictPolicy?: "skip" | "overwrite";
  onApplyMemory?: (text: string) => { ok: boolean; message?: string };
  onApplyUser?: (text: string) => { ok: boolean; message?: string };
  onApplyEntry?: (entry: MemoryPackEntryItem, action: "new" | "overwrite") => { ok: boolean; reason?: string };
  onApplySkill?: (skill: MemoryPackSkillItem, action: "new" | "overwrite") => { ok: boolean; reason?: string };
}

function scrubTracked(value: string, tracker: { count: number }): string {
  const result = scrubSecrets(value);
  tracker.count += result.redactedCount;
  return result.text;
}

function entryMatchKey(projectKey: string, failureSignature: string, title: string): string {
  const p = normalizeLearningKey(projectKey || "global");
  const sig = normalizeLearningKey(failureSignature);
  return sig ? `${p}::sig:${sig}` : `${p}::title:${normalizeLearningKey(title)}`;
}

function skillMatchKey(scope: string, slug: string): string {
  return `${scope}:${slug.trim()}`;
}

export function exportMemoryPack(input: ExportMemoryPackInput): BattenMemoryPack {
  const tracker = { count: 0 };
  const projectFilter = input.projectKey?.trim();
  const entries: MemoryPackEntryItem[] = [];
  for (const entry of input.entries ?? []) {
    if (entry.provenance === "web") continue;
    if (!input.includeArchived && entry.status === "archived") continue;
    if (projectFilter && entry.projectKey !== projectFilter) continue;
    entries.push({
      id: entry.id,
      projectKey: entry.projectKey,
      kind: entry.kind,
      failureSignature: scrubTracked(entry.failureSignature, tracker),
      title: scrubTracked(entry.title, tracker),
      content: scrubTracked(entry.content, tracker),
      provenance: entry.provenance,
      status: entry.status,
      helpfulCount: entry.helpfulCount,
      harmfulCount: entry.harmfulCount,
    });
  }
  const skills: MemoryPackSkillItem[] = (input.skills ?? []).map((skill) => ({
    slug: skill.slug.trim(),
    scope: skill.scope === "global" ? "global" : "project",
    content: scrubTracked(skill.content, tracker),
  }));
  return {
    schemaVersion: MEMORY_PACK_SCHEMA_VERSION,
    exportedAt: input.nowIso ?? new Date().toISOString(),
    ...(projectFilter ? { projectKey: projectFilter } : {}),
    memoryText: scrubTracked((input.memoryText ?? "").trim(), tracker),
    userText: scrubTracked((input.userText ?? "").trim(), tracker),
    entries,
    skills,
    redactedCount: tracker.count,
  };
}

function validatePackShape(
  raw: unknown,
): { ok: true; pack: BattenMemoryPack } | { ok: false; error: string; schemaVersion: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Memory pack must be a JSON object.", schemaVersion: "unknown" };
  }
  const obj = raw as Record<string, unknown>;
  const schemaVersion = typeof obj.schemaVersion === "string" ? obj.schemaVersion : "missing";
  if (schemaVersion !== MEMORY_PACK_SCHEMA_VERSION) {
    return { ok: false, error: `Unsupported schemaVersion "${schemaVersion}".`, schemaVersion };
  }
  if (typeof obj.memoryText !== "string" || typeof obj.userText !== "string") {
    return { ok: false, error: "Pack requires string memoryText and userText.", schemaVersion };
  }
  if (!Array.isArray(obj.entries) || !Array.isArray(obj.skills)) {
    return { ok: false, error: "Pack requires array entries and skills.", schemaVersion };
  }
  return { ok: true, pack: obj as unknown as BattenMemoryPack };
}

export function previewMemoryPackImport(input: PreviewMemoryPackInput): MemoryPackPreviewResult {
  const shape = validatePackShape(input.pack);
  if (!shape.ok) {
    return {
      ok: false,
      schemaVersion: shape.schemaVersion,
      items: [],
      summary: { newCount: 0, identicalCount: 0, conflictCount: 0, rejectedCount: 1 },
      errors: [shape.error],
    };
  }
  const { pack } = shape;
  const items: MemoryPackPreviewItem[] = [];
  const errors: string[] = [];
  const summary = { newCount: 0, identicalCount: 0, conflictCount: 0, rejectedCount: 0 };
  const reject = (msg: string) => { summary.rejectedCount += 1; errors.push(msg); };
  const pushItem = (item: MemoryPackPreviewItem) => {
    items.push(item);
    summary[item.status === "new" ? "newCount" : item.status === "identical" ? "identicalCount" : "conflictCount"] += 1;
  };
  const checkDoc = (kind: "memory" | "user", incomingRaw: string, currentRaw: string) => {
    const incoming = incomingRaw.trim();
    if (!incoming) return;
    const label = kind === "memory" ? "MEMORY.md" : "USER.md";
    const violation = validateLessonText(incoming);
    if (violation) return reject(`${label}: ${violation}`);
    const current = currentRaw.trim();
    if (!current) pushItem({ kind, key: kind, title: label, status: "new" });
    else if (current === incoming) pushItem({ kind, key: kind, title: label, status: "identical" });
    else pushItem({ kind, key: kind, title: label, status: "conflict", reason: "Existing content differs." });
  };
  checkDoc("memory", pack.memoryText, input.currentMemoryText ?? "");
  checkDoc("user", pack.userText, input.currentUserText ?? "");

  const existingEntries = new Map(
    (input.existingEntries ?? [])
      .filter((e) => e.status !== "archived")
      .map((e) => [entryMatchKey(e.projectKey, e.failureSignature, e.title), e]),
  );
  for (const entry of pack.entries) {
    if (!entry || typeof entry !== "object") { reject("Invalid learning entry object."); continue; }
    if (!VALID_KINDS.has(entry.kind) || !VALID_PROVENANCES.has(entry.provenance) || !VALID_STATUSES.has(entry.status)) {
      reject(`Entry "${String(entry.title ?? "unknown")}" has invalid metadata.`); continue;
    }
    if (entry.provenance === "web") { reject(`Entry "${entry.title}" rejected: web provenance disallowed.`); continue; }
    if (typeof entry.projectKey !== "string" || typeof entry.title !== "string" || typeof entry.content !== "string" || !entry.title.trim() || !entry.content.trim()) {
      reject("Entry missing required projectKey, title, or content."); continue;
    }
    const violation = validateLessonText(`${entry.title}\n${entry.content}\n${entry.failureSignature ?? ""}`);
    if (violation) { reject(`Entry "${entry.title}": ${violation}`); continue; }
    const key = entryMatchKey(entry.projectKey, entry.failureSignature ?? "", entry.title);
    const existing = existingEntries.get(key);
    if (!existing) pushItem({ kind: "entry", key, title: entry.title, status: "new" });
    else if (existing.content.trim() === entry.content.trim() && existing.kind === entry.kind) {
      pushItem({ kind: "entry", key, title: entry.title, status: "identical" });
    } else pushItem({ kind: "entry", key, title: entry.title, status: "conflict", reason: "Matching entry differs." });
  }

  const existingSkills = new Map((input.existingSkills ?? []).map((s) => [skillMatchKey(s.scope, s.slug), s]));
  for (const skill of pack.skills) {
    if (!skill || typeof skill !== "object" || typeof skill.slug !== "string" || typeof skill.content !== "string") {
      reject("Invalid skill object."); continue;
    }
    const slug = skill.slug.trim();
    if (!SKILL_SLUG_RE.test(slug)) { reject(`Skill "${slug}" rejected: invalid kebab-case slug.`); continue; }
    if (Buffer.byteLength(skill.content, "utf8") > MAX_SKILL_BYTES) {
      reject(`Skill "${slug}" rejected: exceeds ${MAX_SKILL_BYTES} byte limit.`); continue;
    }
    const violation = validateLessonText(skill.content);
    if (violation) { reject(`Skill "${slug}": ${violation}`); continue; }
    const key = skillMatchKey(skill.scope, slug);
    const existing = existingSkills.get(key);
    if (!existing) pushItem({ kind: "skill", key, title: slug, status: "new" });
    else if (existing.content.trim() === skill.content.trim()) {
      pushItem({ kind: "skill", key, title: slug, status: "identical" });
    } else pushItem({ kind: "skill", key, title: slug, status: "conflict", reason: "Existing skill differs." });
  }

  return { ok: errors.length === 0, schemaVersion: pack.schemaVersion, items, summary, errors };
}

export function applyMemoryPackImport(input: ApplyMemoryPackInput): MemoryPackApplyResult {
  const preview = previewMemoryPackImport(input);
  if (!preview.ok) {
    return { ok: false, appliedMemory: false, appliedUser: false, appliedEntries: 0, appliedSkills: 0, skippedCount: 0, errors: preview.errors };
  }
  const pack = input.pack as BattenMemoryPack;
  const policy = input.conflictPolicy ?? "skip";
  const statusMap = new Map(preview.items.map((item) => [`${item.kind}::${item.key}`, item.status]));
  const shouldApply = (status: MemoryPackPreviewItem["status"] | undefined) =>
    status === "new" || (status === "conflict" && policy === "overwrite");

  let appliedMemory = false;
  let appliedUser = false;
  let appliedEntries = 0;
  let appliedSkills = 0;
  let skippedCount = 0;
  const errors: string[] = [];

  const memStatus = statusMap.get("memory::memory");
  if (shouldApply(memStatus)) {
    const res = input.onApplyMemory?.(scrubSecrets(pack.memoryText.trim()).text);
    if (res && !res.ok) errors.push(res.message ?? "Failed to apply MEMORY.md.");
    else if (res?.ok) appliedMemory = true;
  } else if (memStatus) skippedCount += 1;

  const userStatus = statusMap.get("user::user");
  if (shouldApply(userStatus)) {
    const res = input.onApplyUser?.(scrubSecrets(pack.userText.trim()).text);
    if (res && !res.ok) errors.push(res.message ?? "Failed to apply USER.md.");
    else if (res?.ok) appliedUser = true;
  } else if (userStatus) skippedCount += 1;

  for (const entry of pack.entries) {
    const status = statusMap.get(`entry::${entryMatchKey(entry.projectKey, entry.failureSignature ?? "", entry.title)}`);
    if (!shouldApply(status)) { skippedCount += 1; continue; }
    const res = input.onApplyEntry?.(
      {
        ...entry,
        title: scrubSecrets(entry.title.trim()).text,
        content: scrubSecrets(entry.content.trim()).text,
        failureSignature: scrubSecrets((entry.failureSignature ?? "").trim()).text,
      },
      status === "conflict" ? "overwrite" : "new",
    );
    if (res && !res.ok) errors.push(res.reason ?? `Failed to apply entry "${entry.title}".`);
    else if (res?.ok) appliedEntries += 1;
  }

  for (const skill of pack.skills) {
    const slug = skill.slug.trim();
    const status = statusMap.get(`skill::${skillMatchKey(skill.scope, slug)}`);
    if (!shouldApply(status)) { skippedCount += 1; continue; }
    const res = input.onApplySkill?.(
      { slug, scope: skill.scope === "global" ? "global" : "project", content: scrubSecrets(skill.content).text },
      status === "conflict" ? "overwrite" : "new",
    );
    if (res && !res.ok) errors.push(res.reason ?? `Failed to apply skill "${slug}".`);
    else if (res?.ok) appliedSkills += 1;
  }

  return { ok: errors.length === 0, appliedMemory, appliedUser, appliedEntries, appliedSkills, skippedCount, errors };
}
