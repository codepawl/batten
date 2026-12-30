import { MAX_SKILL_BYTES } from "../skill-manager";
import {
  inspectContentSafety,
  parseMarkdownFrontmatter,
  slugifyImportKey,
} from "./sources";
import type {
  ApplyCandidateSelection,
  ApplyImportOptions,
  ApplyImportReport,
  ApplyItemResult,
  ImportCandidate,
  ImportTarget,
} from "./types";

const MAX_LEARNING_TITLE_CHARS = 140;
const MAX_LEARNING_CONTENT_CHARS = 900;

function ensureSkillFrontmatter(
  content: string,
  slug: string,
  title: string,
  toolLabel: string,
): string {
  const trimmed = content.trim();
  const { frontmatter } = parseMarkdownFrontmatter(trimmed);
  if (frontmatter.name && frontmatter.description) {
    return trimmed;
  }
  const safeDesc = title.replace(/[\r\n"]+/g, " ").trim().slice(0, 140) || `Imported from ${toolLabel}`;
  const body = trimmed.startsWith("---")
    ? parseMarkdownFrontmatter(trimmed).body.trim()
    : trimmed;
  return [
    "---",
    `name: ${slug}`,
    `description: "${safeDesc}"`,
    "---",
    "",
    body,
  ].join("\n");
}

function classifyFailure(reason: string): "skipped" | "blocked" | "error" {
  const lower = reason.toLowerCase();
  if (
    lower.includes("secret")
    || lower.includes("injection")
    || lower.includes("untrusted")
    || lower.includes("approval")
  ) {
    return "blocked";
  }
  if (lower.includes("already exists") || lower.includes("limit") || lower.includes("exceeds")) {
    return "skipped";
  }
  return "error";
}

function applySingleSelection(
  candidate: ImportCandidate,
  selection: ApplyCandidateSelection,
  options: ApplyImportOptions,
): ApplyItemResult {
  const target: ImportTarget = selection.target ?? candidate.suggestedTarget;
  const effectiveTitle = (selection.title ?? candidate.title).trim();
  const effectiveContent = (selection.content ?? candidate.content).trim();
  const effectiveSlug = slugifyImportKey(selection.slug ?? candidate.slug, `${candidate.tool}-${candidate.kind}`);

  if (!effectiveContent) {
    return {
      candidateId: candidate.id,
      sourcePath: candidate.sourcePath,
      target,
      status: "skipped",
      reason: "Skipped empty content.",
    };
  }

  // Always block flagged candidates and re-scan edited text before writing anywhere.
  const safety = inspectContentSafety(`${effectiveTitle}\n${effectiveContent}`, candidate.sourcePath);
  if (candidate.hasSecretWarning || safety.hasSecretWarning) {
    const first = candidate.secretFindings[0] ?? safety.secretFindings[0];
    return {
      candidateId: candidate.id,
      sourcePath: candidate.sourcePath,
      target,
      status: "blocked",
      reason: `Blocked possible secret (${first?.label ?? "secret"}). Remove secret before importing.`,
    };
  }
  if (candidate.hasInjectionWarning || safety.hasInjectionWarning) {
    const matchLabel = candidate.injectionMatches[0] ?? safety.injectionMatches[0] ?? "control tag";
    return {
      candidateId: candidate.id,
      sourcePath: candidate.sourcePath,
      target,
      status: "blocked",
      reason: `Blocked prompt-injection pattern (${matchLabel}).`,
    };
  }

  if (target === "memory" || target === "user") {
    const store = options.frozenMemoryStore;
    if (!store) {
      return {
        candidateId: candidate.id,
        sourcePath: candidate.sourcePath,
        target,
        status: "error",
        reason: "FrozenMemoryStore is not configured.",
      };
    }
    const existing = store.readRaw(target);
    if (existing.includes(effectiveContent)) {
      return {
        candidateId: candidate.id,
        sourcePath: candidate.sourcePath,
        target,
        status: "skipped",
        deduplicated: true,
        targetRef: target === "user" ? "USER.md" : "MEMORY.md",
        reason: `Already present in ${target === "user" ? "USER.md" : "MEMORY.md"}.`,
      };
    }
    const result = store.applyOperation({ target, action: "add", text: effectiveContent });
    if (!result.ok) {
      return {
        candidateId: candidate.id,
        sourcePath: candidate.sourcePath,
        target,
        status: classifyFailure(result.message),
        reason: result.message,
      };
    }
    return {
      candidateId: candidate.id,
      sourcePath: candidate.sourcePath,
      target,
      status: "applied",
      targetRef: target === "user" ? "USER.md" : "MEMORY.md",
      reason: result.message,
    };
  }

  if (target === "learning") {
    const engine = options.learningEngine;
    if (!engine) {
      return {
        candidateId: candidate.id,
        sourcePath: candidate.sourcePath,
        target,
        status: "error",
        reason: "LearningEngine is not configured.",
      };
    }
    const truncated = effectiveContent.length > MAX_LEARNING_CONTENT_CHARS;
    const clippedTitle = effectiveTitle.slice(0, MAX_LEARNING_TITLE_CHARS);
    const clippedContent = truncated
      ? `${effectiveContent.slice(0, MAX_LEARNING_CONTENT_CHARS - 1).trimEnd()}…`
      : effectiveContent;
    const result = engine.recordVerifiedLesson({
      projectKey: options.projectKey,
      threadId: options.threadId ?? "ecosystem-import",
      kind: "rule",
      failureSignature: `import:${candidate.tool}:${effectiveSlug}`,
      title: clippedTitle,
      content: clippedContent,
      provenance: "user",
      verifyPassed: true,
    });
    if (!result.ok) {
      const reason = result.reason ?? "Failed to record learning entry.";
      return {
        candidateId: candidate.id,
        sourcePath: candidate.sourcePath,
        target,
        status: classifyFailure(reason),
        reason,
      };
    }
    return {
      candidateId: candidate.id,
      sourcePath: candidate.sourcePath,
      target,
      status: "applied",
      deduplicated: result.deduplicated,
      targetRef: result.entry?.id,
      reason: result.deduplicated
        ? `Merged into existing learning entry (${result.entry?.id}).`
        : `Saved learning entry${truncated ? " (truncated to 900 chars)" : ""}.`,
    };
  }

  const skillManager = options.skillManager;
  if (!skillManager) {
    return {
      candidateId: candidate.id,
      sourcePath: candidate.sourcePath,
      target,
      status: "error",
      reason: "SkillManager is not configured.",
    };
  }
  const formattedSkill = ensureSkillFrontmatter(
    effectiveContent,
    effectiveSlug,
    effectiveTitle,
    candidate.toolLabel,
  );
  const skillBytes = Buffer.byteLength(formattedSkill, "utf8");
  if (skillBytes > MAX_SKILL_BYTES) {
    return {
      candidateId: candidate.id,
      sourcePath: candidate.sourcePath,
      target,
      status: "skipped",
      reason: `Skill content exceeds ${MAX_SKILL_BYTES} byte limit (${skillBytes} bytes).`,
    };
  }
  const scope = options.skillScope ?? (options.projectDirectory && options.projectTrusted ? "project" : "global");
  const result = skillManager.apply({
    slug: effectiveSlug,
    scope,
    action: "create",
    projectDirectory: options.projectDirectory,
    projectTrusted: options.projectTrusted,
    allowGlobalWrite: options.allowGlobalSkillWrite,
    content: formattedSkill,
  });
  if (!result.ok) {
    const reason = result.reason ?? "Failed to create skill.";
    return {
      candidateId: candidate.id,
      sourcePath: candidate.sourcePath,
      target,
      status: classifyFailure(reason),
      targetRef: result.filePath,
      reason,
    };
  }
  return {
    candidateId: candidate.id,
    sourcePath: candidate.sourcePath,
    target,
    status: "applied",
    targetRef: result.filePath,
    reason: `Created ${scope} skill '${effectiveSlug}'.`,
  };
}

export function applyImportSelections(options: ApplyImportOptions): ApplyImportReport {
  const byId = new Map(options.candidates.map((candidate) => [candidate.id, candidate]));
  const applied: ApplyItemResult[] = [];
  const skipped: ApplyItemResult[] = [];
  const blocked: ApplyItemResult[] = [];
  const errors: ApplyItemResult[] = [];

  for (const selection of options.selections) {
    const candidate = byId.get(selection.candidateId);
    if (!candidate) {
      skipped.push({
        candidateId: selection.candidateId,
        sourcePath: "<unknown>",
        target: selection.target ?? "learning",
        status: "skipped",
        reason: "Candidate not found.",
      });
      continue;
    }
    const result = applySingleSelection(candidate, selection, options);
    if (result.status === "applied") {
      applied.push(result);
    } else if (result.status === "skipped") {
      skipped.push(result);
    } else if (result.status === "blocked") {
      blocked.push(result);
    } else {
      errors.push(result);
    }
  }

  return {
    applied,
    skipped,
    blocked,
    errors,
    counts: {
      applied: applied.length,
      skipped: skipped.length,
      blocked: blocked.length,
      errors: errors.length,
    },
  };
}
