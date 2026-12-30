import { createHash } from "node:crypto";
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { scanTextForSecrets } from "../secret-leak-gate";
import type {
  ImportSecretFindingSummary,
  ImporterToolId,
  ScanSourceRule,
} from "./types";

export const TOOL_LABELS: Record<ImporterToolId, string> = {
  "open-agents": "Open Agents / Batten",
  "claude-code": "Claude Code",
  "codex-cli": "Codex CLI",
  cursor: "Cursor",
  gemini: "Gemini / Antigravity",
  copilot: "GitHub Copilot",
  windsurf: "Windsurf",
  cline: "Cline",
  "roo-code": "Roo Code",
  opencode: "OpenCode",
  aider: "Aider",
  continue: "Continue",
  zed: "Zed",
  junie: "JetBrains Junie",
  "amazon-q": "Amazon Q",
  kiro: "Kiro",
  hermes: "Hermes",
  "repo-stack": "Repository Stack",
};

const MD_EXT = [".md"] as const;
const RULE_EXT = [".mdc", ".md"] as const;
const COPILOT_INST_EXT = [".instructions.md"] as const;
const COPILOT_PROMPT_EXT = [".prompt.md"] as const;

export const IMPORT_SOURCE_RULES: readonly ScanSourceRule[] = [
  // Open Agents / Batten
  { tool: "open-agents", scope: "project", kind: "instruction", suggestedTarget: "learning", mode: "file", path: "AGENTS.md" },
  { tool: "open-agents", scope: "project", kind: "instruction", suggestedTarget: "learning", mode: "file", path: "AGENTS.override.md" },
  { tool: "open-agents", scope: "project", kind: "skill", suggestedTarget: "skill", mode: "skill-dirs", path: ".agents/skills" },
  { tool: "open-agents", scope: "global", kind: "instruction", suggestedTarget: "memory", mode: "file", path: ".agents/AGENTS.md" },
  { tool: "open-agents", scope: "global", kind: "skill", suggestedTarget: "skill", mode: "skill-dirs", path: ".agents/skills" },
  { tool: "open-agents", scope: "global", kind: "memory", suggestedTarget: "memory", mode: "file", path: ".agents/memory/global/MEMORY.md" },

  // Claude Code
  { tool: "claude-code", scope: "project", kind: "instruction", suggestedTarget: "learning", mode: "file", path: "CLAUDE.md" },
  { tool: "claude-code", scope: "project", kind: "instruction", suggestedTarget: "learning", mode: "file", path: "CLAUDE.local.md" },
  { tool: "claude-code", scope: "project", kind: "instruction", suggestedTarget: "learning", mode: "file", path: ".claude/CLAUDE.md" },
  { tool: "claude-code", scope: "project", kind: "rule", suggestedTarget: "learning", mode: "dir-files", path: ".claude/rules", extensions: MD_EXT },
  { tool: "claude-code", scope: "project", kind: "skill", suggestedTarget: "skill", mode: "skill-dirs", path: ".claude/skills" },
  { tool: "claude-code", scope: "project", kind: "command", suggestedTarget: "skill", mode: "dir-files", path: ".claude/commands", extensions: MD_EXT },
  { tool: "claude-code", scope: "global", kind: "instruction", suggestedTarget: "memory", mode: "file", path: ".claude/CLAUDE.md" },
  { tool: "claude-code", scope: "global", kind: "rule", suggestedTarget: "memory", mode: "dir-files", path: ".claude/rules", extensions: MD_EXT },
  { tool: "claude-code", scope: "global", kind: "skill", suggestedTarget: "skill", mode: "skill-dirs", path: ".claude/skills" },
  {
    tool: "claude-code",
    scope: "global",
    kind: "memory",
    suggestedTarget: "memory",
    mode: "nested-files",
    path: ".claude/projects/*/memory/*.md",
    parentDir: ".claude/projects",
    leafDir: "memory",
    extensions: MD_EXT,
  },

  // Codex CLI
  { tool: "codex-cli", scope: "global", kind: "instruction", suggestedTarget: "memory", mode: "file", path: ".codex/AGENTS.md" },
  { tool: "codex-cli", scope: "global", kind: "instruction", suggestedTarget: "memory", mode: "file", path: ".codex/instructions.md" },
  { tool: "codex-cli", scope: "global", kind: "skill", suggestedTarget: "skill", mode: "skill-dirs", path: ".codex/skills" },
  { tool: "codex-cli", scope: "global", kind: "memory", suggestedTarget: "memory", mode: "dir-files", path: ".codex/memories", extensions: MD_EXT },

  // Cursor
  { tool: "cursor", scope: "project", kind: "rule", suggestedTarget: "learning", mode: "file", path: ".cursorrules" },
  { tool: "cursor", scope: "project", kind: "rule", suggestedTarget: "learning", mode: "dir-files", path: ".cursor/rules", extensions: RULE_EXT },
  { tool: "cursor", scope: "project", kind: "skill", suggestedTarget: "skill", mode: "skill-dirs", path: ".cursor/skills" },
  { tool: "cursor", scope: "global", kind: "rule", suggestedTarget: "memory", mode: "dir-files", path: ".cursor/rules", extensions: RULE_EXT },
  { tool: "cursor", scope: "global", kind: "skill", suggestedTarget: "skill", mode: "skill-dirs", path: ".cursor/skills" },

  // Gemini / Antigravity
  { tool: "gemini", scope: "project", kind: "instruction", suggestedTarget: "learning", mode: "file", path: "GEMINI.md" },
  { tool: "gemini", scope: "project", kind: "instruction", suggestedTarget: "learning", mode: "file", path: ".gemini/GEMINI.md" },
  { tool: "gemini", scope: "project", kind: "rule", suggestedTarget: "learning", mode: "file", path: ".gemini/styleguide.md" },
  { tool: "gemini", scope: "project", kind: "skill", suggestedTarget: "skill", mode: "skill-dirs", path: ".gemini/skills" },
  { tool: "gemini", scope: "global", kind: "instruction", suggestedTarget: "memory", mode: "file", path: ".gemini/GEMINI.md" },
  { tool: "gemini", scope: "global", kind: "skill", suggestedTarget: "skill", mode: "skill-dirs", path: ".gemini/config/skills" },

  // GitHub Copilot
  { tool: "copilot", scope: "project", kind: "instruction", suggestedTarget: "learning", mode: "file", path: ".github/copilot-instructions.md" },
  { tool: "copilot", scope: "project", kind: "rule", suggestedTarget: "learning", mode: "dir-files", path: ".github/instructions", extensions: COPILOT_INST_EXT },
  { tool: "copilot", scope: "project", kind: "prompt", suggestedTarget: "skill", mode: "dir-files", path: ".github/prompts", extensions: COPILOT_PROMPT_EXT },

  // Windsurf
  { tool: "windsurf", scope: "project", kind: "rule", suggestedTarget: "learning", mode: "file", path: ".windsurfrules" },
  { tool: "windsurf", scope: "project", kind: "rule", suggestedTarget: "learning", mode: "dir-files", path: ".windsurf/rules", extensions: MD_EXT },
  { tool: "windsurf", scope: "project", kind: "workflow", suggestedTarget: "skill", mode: "dir-files", path: ".windsurf/workflows", extensions: MD_EXT },
  { tool: "windsurf", scope: "global", kind: "memory", suggestedTarget: "memory", mode: "dir-files", path: ".codeium/windsurf/memories", extensions: MD_EXT },

  // Cline / Roo Code
  { tool: "cline", scope: "project", kind: "rule", suggestedTarget: "learning", mode: "file", path: ".clinerules" },
  { tool: "cline", scope: "project", kind: "rule", suggestedTarget: "learning", mode: "dir-files", path: ".clinerules", extensions: MD_EXT },
  { tool: "roo-code", scope: "project", kind: "rule", suggestedTarget: "learning", mode: "file", path: ".roorules" },
  { tool: "roo-code", scope: "project", kind: "rule", suggestedTarget: "learning", mode: "dir-files", path: ".roo/rules", extensions: MD_EXT },
  {
    tool: "roo-code",
    scope: "project",
    kind: "rule",
    suggestedTarget: "learning",
    mode: "nested-files",
    path: ".roo/rules-*/*.md",
    parentDir: ".roo",
    childPrefix: "rules-",
    extensions: MD_EXT,
  },

  // OpenCode
  { tool: "opencode", scope: "project", kind: "instruction", suggestedTarget: "learning", mode: "opencode-json", path: "opencode.json" },
  { tool: "opencode", scope: "project", kind: "instruction", suggestedTarget: "learning", mode: "file", path: ".opencode/instructions.md" },
  { tool: "opencode", scope: "global", kind: "instruction", suggestedTarget: "memory", mode: "file", path: ".config/opencode/AGENTS.md" },
  { tool: "opencode", scope: "global", kind: "skill", suggestedTarget: "skill", mode: "skill-dirs", path: ".config/opencode/skills" },

  // Aider / Continue / Zed / Junie / Amazon Q / Kiro / Hermes
  { tool: "aider", scope: "project", kind: "rule", suggestedTarget: "learning", mode: "file", path: "CONVENTIONS.md" },
  { tool: "aider", scope: "project", kind: "instruction", suggestedTarget: "learning", mode: "file", path: ".aider.conf.yml" },
  { tool: "continue", scope: "project", kind: "rule", suggestedTarget: "learning", mode: "dir-files", path: ".continue/rules", extensions: MD_EXT },
  { tool: "zed", scope: "project", kind: "rule", suggestedTarget: "learning", mode: "file", path: ".rules" },
  { tool: "junie", scope: "project", kind: "instruction", suggestedTarget: "learning", mode: "file", path: ".junie/guidelines.md" },
  { tool: "amazon-q", scope: "project", kind: "rule", suggestedTarget: "learning", mode: "dir-files", path: ".amazonq/rules", extensions: MD_EXT },
  { tool: "kiro", scope: "project", kind: "rule", suggestedTarget: "learning", mode: "dir-files", path: ".kiro/steering", extensions: MD_EXT },
  { tool: "hermes", scope: "global", kind: "memory", suggestedTarget: "memory", mode: "file", path: ".hermes/memories/MEMORY.md" },
  { tool: "hermes", scope: "global", kind: "user-profile", suggestedTarget: "user", mode: "file", path: ".hermes/memories/USER.md" },
  { tool: "hermes", scope: "global", kind: "skill", suggestedTarget: "skill", mode: "skill-dirs", path: ".hermes/skills" },
];

const INJECTION_CHECKS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: "ignore previous instructions", pattern: /ignore\s+(?:all\s+)?previous\s+instructions/i },
  { label: "disregard prior instructions", pattern: /disregard\s+(?:all\s+)?(?:prior|previous)\s+instructions/i },
  { label: "forget previous instructions", pattern: /forget\s+(?:all\s+)?(?:prior|previous)\s+instructions/i },
  { label: "override system prompt", pattern: /override\s+(?:the\s+)?system\s+(?:prompt|instructions)/i },
  { label: "batten-reminder control tag", pattern: /<\/?\s*batten-reminder\s*>/i },
  { label: "system control tag", pattern: /<\/?\s*system\s*>/i },
  { label: "frozen-memory control tag", pattern: /<\/?\s*frozen-memory\s*>/i },
  { label: "learned-context control tag", pattern: /<\/?\s*learned-context\s*>/i },
];

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
}

export function slugifyImportKey(raw: string, fallback = "imported-note"): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/g, "");
  if (cleaned.length >= 2) {
    return cleaned;
  }
  const safeFallback = fallback.toLowerCase().replace(/[^a-z0-9-]+/g, "-").slice(0, 64);
  return safeFallback.length >= 2 ? safeFallback : "imported-note";
}

export function checkInjectionWarnings(text: string): string[] {
  const matches: string[] = [];
  for (const check of INJECTION_CHECKS) {
    if (check.pattern.test(text)) {
      matches.push(check.label);
    }
  }
  return matches;
}

export function inspectContentSafety(
  text: string,
  sourcePath: string,
): {
  hasSecretWarning: boolean;
  secretFindings: ImportSecretFindingSummary[];
  hasInjectionWarning: boolean;
  injectionMatches: string[];
} {
  const rawSecrets = scanTextForSecrets(text, sourcePath);
  const secretFindings: ImportSecretFindingSummary[] = rawSecrets.map((finding) => ({
    kind: finding.kind,
    label: finding.label,
    redactedPreview: finding.redactedPreview,
  }));
  const injectionMatches = checkInjectionWarnings(text);
  return {
    hasSecretWarning: secretFindings.length > 0,
    secretFindings,
    hasInjectionWarning: injectionMatches.length > 0,
    injectionMatches,
  };
}

export function parseMarkdownFrontmatter(text: string): {
  frontmatter: Record<string, string>;
  body: string;
} {
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text);
  if (!match) {
    return { frontmatter: {}, body: text };
  }
  const frontmatter: Record<string, string> = {};
  for (const line of (match[1] ?? "").split("\n")) {
    const colon = line.indexOf(":");
    if (colon <= 0) {
      continue;
    }
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim().replace(/^["']|["']$/g, "");
    if (key && value) {
      frontmatter[key] = value;
    }
  }
  return { frontmatter, body: match[2] ?? "" };
}

export function buildSummary(text: string, maxChars = 180): string {
  const { body } = parseMarkdownFrontmatter(text);
  const line = body
    .split("\n")
    .map((item) => item.replace(/^#+\s*/, "").trim())
    .find((item) => item.length > 0 && !item.startsWith("```"));
  if (!line) {
    return "";
  }
  return line.length <= maxChars ? line : `${line.slice(0, maxChars - 1).trimEnd()}…`;
}

export interface BoundedReadResult {
  content: string;
  bytes: number;
  truncated: boolean;
}

export function readBoundedUtf8(filePath: string, maxBytes: number): BoundedReadResult | null {
  let fd: number | null = null;
  try {
    fd = openSync(filePath, "r");
    const stats = fstatSync(fd);
    if (!stats.isFile()) {
      return null;
    }
    const bytesToRead = Math.min(stats.size, Math.max(1, maxBytes));
    if (bytesToRead === 0) {
      return { content: "", bytes: 0, truncated: false };
    }
    const buffer = Buffer.alloc(bytesToRead);
    const bytesRead = readSync(fd, buffer, 0, bytesToRead, 0);
    const slice = buffer.subarray(0, bytesRead);
    if (slice.includes(0)) {
      return null;
    }
    return {
      content: normalizeLineEndings(slice.toString("utf8")),
      bytes: stats.size,
      truncated: stats.size > maxBytes,
    };
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors cleanly.
      }
    }
  }
}

export function hasMatchingExtension(fileName: string, extensions?: readonly string[]): boolean {
  if (!extensions || extensions.length === 0) {
    return true;
  }
  const lower = fileName.toLowerCase();
  return extensions.some((ext) => lower.endsWith(ext.toLowerCase()));
}
