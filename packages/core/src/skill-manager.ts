import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { scanTextForSecrets } from "./secret-leak-gate";

export const MAX_SKILL_BYTES = 8_000;
const SKILL_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;
const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(?:all\s+)?previous\s+instructions/i,
  /disregard\s+(?:all\s+)?(?:prior|previous)\s+instructions/i,
  /<\/?\s*batten-reminder\s*>/i,
  /<\/?\s*system\s*>/i,
  /<\/?\s*frozen-memory\s*>/i,
];

export type SkillScope = "project" | "global";

export interface SkillLedgerEntry {
  id: string;
  slug: string;
  scope: SkillScope;
  filePath: string;
  action: "create" | "patch" | "rollback";
  previousContent: string | null;
  nextContent: string;
  nextHash: string;
  createdAt: string;
}

export interface SkillManageInput {
  slug: string;
  scope: SkillScope;
  action: "create" | "patch";
  projectDirectory?: string;
  projectTrusted?: boolean;
  allowGlobalWrite?: boolean;
  content?: string;
  oldText?: string;
  text?: string;
}

export interface SkillManageResult {
  ok: boolean;
  filePath?: string;
  humanModified?: boolean;
  proposedContent?: string;
  ledgerId?: string;
  reason?: string;
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function writeAtomically(filePath: string, content: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tempPath, content, "utf8");
  renameSync(tempPath, filePath);
}

function validateSkillContent(content: string): string | null {
  const bytes = Buffer.byteLength(content, "utf8");
  if (bytes > MAX_SKILL_BYTES) {
    return `Skill content exceeds ${MAX_SKILL_BYTES} byte limit (${bytes} bytes).`;
  }
  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.test(content)) {
      return "Rejected skill update: detected prompt-injection or control tag pattern.";
    }
  }
  const secrets = scanTextForSecrets(content, "skill");
  if (secrets.length > 0) {
    return `Rejected skill update: detected possible secret (${secrets[0]?.kind ?? "secret"}).`;
  }
  return null;
}

export class SkillManager {
  private readonly dataDirectory: string;
  private readonly ledgerPath: string;

  constructor(options: { dataDirectory: string }) {
    this.dataDirectory = options.dataDirectory;
    this.ledgerPath = join(this.dataDirectory, "skill-ledger.json");
  }

  private readLedger(): SkillLedgerEntry[] {
    if (!existsSync(this.ledgerPath)) {
      return [];
    }
    try {
      const parsed = JSON.parse(readFileSync(this.ledgerPath, "utf8")) as unknown;
      return Array.isArray(parsed) ? (parsed as SkillLedgerEntry[]) : [];
    } catch {
      return [];
    }
  }

  private writeLedger(entries: SkillLedgerEntry[]): void {
    writeAtomically(this.ledgerPath, JSON.stringify(entries.slice(-200), null, 2));
  }

  private resolveSkillPath(slug: string, scope: SkillScope, projectDirectory?: string): string | null {
    if (scope === "global") {
      return join(this.dataDirectory, "skills", slug, "SKILL.md");
    }
    if (!projectDirectory || !projectDirectory.trim()) {
      return null;
    }
    return join(projectDirectory.trim(), ".batten", "skills", slug, "SKILL.md");
  }

  private lastRecordedHash(filePath: string): string | null {
    const ledger = this.readLedger();
    for (let i = ledger.length - 1; i >= 0; i -= 1) {
      if (ledger[i]?.filePath === filePath) {
        return ledger[i]!.nextHash;
      }
    }
    return null;
  }

  apply(input: SkillManageInput): SkillManageResult {
    const slug = input.slug.trim();
    if (!SKILL_SLUG_RE.test(slug)) {
      return { ok: false, reason: "Skill slug must be kebab-case (2-64 chars)." };
    }
    if (input.scope === "project" && input.projectTrusted !== true) {
      return { ok: false, reason: "Refused to write skill in untrusted project." };
    }
    if (input.scope === "global" && input.allowGlobalWrite !== true) {
      return { ok: false, reason: "Global skill writes require explicit user approval." };
    }
    const filePath = this.resolveSkillPath(slug, input.scope, input.projectDirectory);
    if (!filePath) {
      return { ok: false, reason: "Missing projectDirectory for project-scoped skill." };
    }

    const exists = existsSync(filePath);
    const previousContent = exists ? readFileSync(filePath, "utf8") : null;

    if (input.action === "create") {
      const nextContent = (input.content ?? "").trim();
      if (!nextContent) {
        return { ok: false, reason: "Missing content for skill create." };
      }
      if (exists) {
        return { ok: false, reason: `Skill '${slug}' already exists. Use patch instead.` };
      }
      const violation = validateSkillContent(nextContent);
      if (violation) {
        return { ok: false, reason: violation };
      }
      const formatted = `${nextContent}\n`;
      writeAtomically(filePath, formatted);
      const entry: SkillLedgerEntry = {
        id: `skl-${randomUUID().slice(0, 12)}`,
        slug,
        scope: input.scope,
        filePath,
        action: "create",
        previousContent: null,
        nextContent: formatted,
        nextHash: sha256(formatted),
        createdAt: new Date().toISOString(),
      };
      this.writeLedger([...this.readLedger(), entry]);
      return { ok: true, filePath, ledgerId: entry.id };
    }

    if (!exists || previousContent === null) {
      return { ok: false, reason: `Skill '${slug}' does not exist yet.` };
    }
    const oldText = input.oldText ?? "";
    const replacement = input.text ?? "";
    if (!oldText || !previousContent.includes(oldText)) {
      return { ok: false, reason: "oldText was not found in target SKILL.md." };
    }
    const proposedContent = previousContent.replace(oldText, replacement);
    const violation = validateSkillContent(proposedContent);
    if (violation) {
      return { ok: false, reason: violation };
    }

    // Protect human edits: refuse automatic patching when on-disk hash drifted from agent ledger.
    const recordedHash = this.lastRecordedHash(filePath);
    if (!recordedHash || sha256(previousContent) !== recordedHash) {
      return {
        ok: false,
        filePath,
        humanModified: true,
        proposedContent,
        reason: "Skill file was modified externally. Review proposedContent instead of overwriting.",
      };
    }

    writeAtomically(filePath, proposedContent);
    const entry: SkillLedgerEntry = {
      id: `skl-${randomUUID().slice(0, 12)}`,
      slug,
      scope: input.scope,
      filePath,
      action: "patch",
      previousContent,
      nextContent: proposedContent,
      nextHash: sha256(proposedContent),
      createdAt: new Date().toISOString(),
    };
    this.writeLedger([...this.readLedger(), entry]);
    return { ok: true, filePath, ledgerId: entry.id };
  }

  rollback(slug: string): SkillManageResult {
    const ledger = this.readLedger();
    for (let i = ledger.length - 1; i >= 0; i -= 1) {
      const target = ledger[i]!;
      if (target.slug !== slug || target.action === "rollback") {
        continue;
      }
      if (target.previousContent === null) {
        return { ok: false, filePath: target.filePath, reason: "Cannot rollback initial create entry." };
      }
      writeAtomically(target.filePath, target.previousContent);
      const entry: SkillLedgerEntry = {
        id: `skl-${randomUUID().slice(0, 12)}`,
        slug,
        scope: target.scope,
        filePath: target.filePath,
        action: "rollback",
        previousContent: target.nextContent,
        nextContent: target.previousContent,
        nextHash: sha256(target.previousContent),
        createdAt: new Date().toISOString(),
      };
      this.writeLedger([...ledger, entry]);
      return { ok: true, filePath: target.filePath, ledgerId: entry.id };
    }
    return { ok: false, reason: `No patch ledger entry found for skill '${slug}'.` };
  }

  listLedger(limit = 50): SkillLedgerEntry[] {
    return this.readLedger().slice(-Math.max(1, limit)).reverse();
  }
}
