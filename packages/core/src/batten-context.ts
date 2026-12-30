import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type {
  ContextBudgetReport,
  ContextBudgetSection,
  ExecutionMode,
  ExecutionStrategy,
  PlaybookMetadata,
} from "@batten/protocol";

const DEFAULT_REPO_INSTRUCTIONS_TOKEN_CAP = 2_000;
const DEFAULT_CONTEXT_BUDGET_TOKENS = 16_000;

export const IMMUTABLE_TIER0_PROMPT = [
  "You are batten, a coding agent that prioritizes correctness, minimal diffs, and verified outcomes.",
  "Read target files before editing and prefer targeted search-replace edits over rewrites.",
  "If the task is underspecified, impossible, or conflicts with existing test assertions, STOP and report the exact contradiction instead of weakening tests or fabricating a passing workaround.",
  "Never declare a task complete after edits without running and reporting real verification output.",
  "Keep thinking and self-talk in your reasoning channel only, never in user-facing replies.",
  "For 3+ step work, track short steps live via update_tasks (in_progress -> passed).",
].join("\n");

export function estimateTokenCount(text: string): number {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return 0;
  }
  return Math.max(1, Math.ceil(trimmed.length / 4));
}

export function buildImmutableTier0Prompt(): string {
  return IMMUTABLE_TIER0_PROMPT;
}

export function computePrefixHash(systemPrompt: string, sortedTools: unknown[]): string {
  const canonicalPayload = JSON.stringify({
    systemPrompt,
    tools: sortedTools,
  });
  return createHash("sha256").update(canonicalPayload).digest("hex").slice(0, 16);
}

function parseFrontmatter(content: string): {
  name?: string;
  description?: string;
  icon?: string;
  body: string;
} {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(content);
  if (!match) {
    return { body: content };
  }
  const rawHeader = match[1] ?? "";
  const body = match[2] ?? "";
  let name: string | undefined;
  let description: string | undefined;
  let icon: string | undefined;
  for (const line of rawHeader.split(/\r?\n/)) {
    const colonIndex = line.indexOf(":");
    if (colonIndex <= 0) {
      continue;
    }
    const key = line.slice(0, colonIndex).trim().toLowerCase();
    const value = line.slice(colonIndex + 1).trim().replace(/^["']|["']$/g, "");
    if (key === "name" && value.length > 0) {
      name = value;
    } else if (key === "description" && value.length > 0) {
      description = value;
    } else if (key === "icon" && value.length > 0) {
      icon = value;
    }
  }
  return { name, description, icon, body };
}

export function defaultBuiltinSkillsDir(): string {
  return resolve(import.meta.dir, "../../../templates/skills");
}

export function defaultGlobalBattenSkillsDir(): string {
  return join(homedir(), ".batten", "skills");
}

export interface ListBattenPlaybooksOptions {
  builtinDir?: string;
  globalDir?: string;
  projectDir?: string;
}

export interface BattenPlaybookEntry extends PlaybookMetadata {
  content: string;
}

export function listBattenPlaybooks(
  options: ListBattenPlaybooksOptions = {},
): BattenPlaybookEntry[] {
  const builtinRoot = options.builtinDir ?? defaultBuiltinSkillsDir();
  const globalRoot = options.globalDir ?? defaultGlobalBattenSkillsDir();
  const projectRoots: string[] = options.projectDir
    ? [
        join(resolve(options.projectDir), ".claude", "skills"),
        join(resolve(options.projectDir), "skills"),
        join(resolve(options.projectDir), ".batten", "skills"),
      ]
    : [];

  const byName = new Map<string, BattenPlaybookEntry>();

  const scanRoot = (rootDir: string, source: PlaybookMetadata["source"]) => {
    if (!existsSync(rootDir)) {
      return;
    }
    let entries: string[] = [];
    try {
      entries = readdirSync(rootDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort((left, right) => left.localeCompare(right));
    } catch {
      return;
    }
    for (const folderName of entries) {
      const skillFile = join(rootDir, folderName, "SKILL.md");
      if (!existsSync(skillFile)) {
        continue;
      }
      try {
        const rawText = readFileSync(skillFile, "utf8");
        const parsed = parseFrontmatter(rawText);
        const resolvedName = (parsed.name ?? folderName).trim().toLowerCase();
        const fallbackDescription = parsed.body
          .split(/\r?\n/)
          .map((line) => line.replace(/^#+\s*/, "").trim())
          .find((line) => line.length > 0) ?? "";
        byName.set(resolvedName, {
          name: resolvedName,
          description: parsed.description ?? fallbackDescription.slice(0, 120),
          ...(parsed.icon ? { icon: parsed.icon } : {}),
          source,
          path: skillFile,
          estimatedTokens: estimateTokenCount(rawText),
          content: rawText,
        });
      } catch {
        // Skip unreadable skill files cleanly.
      }
    }
  };

  // Precedence: .batten/skills > skills > .claude/skills > global > builtin (never scans ~/.agents/skills).
  scanRoot(builtinRoot, "builtin");
  scanRoot(globalRoot, "global");
  for (const projectRoot of projectRoots) {
    scanRoot(projectRoot, "project");
  }

  return Array.from(byName.values()).sort((left, right) => left.name.localeCompare(right.name));
}

export interface RepoInstructionsResult {
  path: string;
  content: string;
  tokens: number;
  truncated: boolean;
  overCap: boolean;
}

export function readOptInRepoInstructions(
  workingDirectory: string | undefined,
  enabled: boolean,
  tokenCap = DEFAULT_REPO_INSTRUCTIONS_TOKEN_CAP,
): RepoInstructionsResult | null {
  if (!enabled || !workingDirectory || workingDirectory.trim().length === 0) {
    return null;
  }
  const resolvedRoot = resolve(workingDirectory);
  const candidates = [
    join(resolvedRoot, ".batten", "AGENTS.md"),
    join(resolvedRoot, "AGENTS.md"),
    join(resolvedRoot, "CLAUDE.md"),
    join(resolvedRoot, ".claude", "CLAUDE.md"),
  ];
  for (const candidatePath of candidates) {
    if (!existsSync(candidatePath)) {
      continue;
    }
    try {
      const rawText = readFileSync(candidatePath, "utf8").trim();
      if (rawText.length === 0) {
        continue;
      }
      const rawTokens = estimateTokenCount(rawText);
      const maxChars = tokenCap * 4;
      const truncated = rawText.length > maxChars;
      const content = truncated
        ? `${rawText.slice(0, maxChars)}\n... [truncated at ${tokenCap} token cap]`
        : rawText;
      return {
        path: candidatePath,
        content,
        tokens: rawTokens,
        truncated,
        overCap: rawTokens > tokenCap,
      };
    } catch {
      return null;
    }
  }
  return null;
}

export interface TurnReminderInput {
  workingDirectory: string;
  platform?: NodeJS.Platform;
  shell?: string;
  mode?: ExecutionMode;
  strategy?: ExecutionStrategy;
  activePlaybook?: BattenPlaybookEntry | null;
  repoInstructions?: RepoInstructionsResult | null;
  dynamicNotes?: string[];
}

const CONTROL_TAG_BREAKOUT_RE = /<(\/?\s*(?:batten-reminder|frozen-memory|system|learned-context)\s*)>/gi;

const PLAYBOOK_STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "when", "then",
  "have", "will", "your", "does", "what", "how", "can", "are", "was", "not",
  "use", "run", "fix", "add", "get", "set", "all", "new", "one", "out",
]);

export function sanitizeControlTags(text: string): string {
  return text.replace(CONTROL_TAG_BREAKOUT_RE, "&lt;$1&gt;");
}

export function suggestMatchingPlaybooks(
  prompt: string,
  playbooks: BattenPlaybookEntry[],
  maxSuggestions = 2,
): BattenPlaybookEntry[] {
  const promptTokens = new Set(
    prompt
      .toLowerCase()
      .split(/[^a-z0-9_-]+/)
      .filter((token) => token.length >= 3 && !PLAYBOOK_STOP_WORDS.has(token)),
  );
  if (promptTokens.size === 0 || playbooks.length === 0 || maxSuggestions <= 0) {
    return [];
  }
  const scored: Array<{ entry: BattenPlaybookEntry; score: number }> = [];
  for (const entry of playbooks) {
    const slugTokens = entry.name
      .toLowerCase()
      .split(/[-_]+/)
      .filter((token) => token.length >= 3 && !PLAYBOOK_STOP_WORDS.has(token));
    const descTokens = entry.description
      .toLowerCase()
      .split(/[^a-z0-9_-]+/)
      .filter((token) => token.length >= 3 && !PLAYBOOK_STOP_WORDS.has(token));
    let score = 0;
    for (const token of slugTokens) {
      if (promptTokens.has(token)) {
        score += 3;
      }
    }
    const seenDesc = new Set<string>();
    for (const token of descTokens) {
      if (!seenDesc.has(token) && promptTokens.has(token)) {
        seenDesc.add(token);
        score += 1;
      }
    }
    if (score >= 3) {
      scored.push({ entry, score });
    }
  }
  scored.sort((left, right) => right.score - left.score || left.entry.name.localeCompare(right.entry.name));
  return scored.slice(0, maxSuggestions).map((item) => item.entry);
}

export function buildTurnReminder(input: TurnReminderInput): string {
  const platform = input.platform ?? process.platform;
  const shell =
    input.shell ??
    (platform === "win32"
      ? "Windows PowerShell 5.1 (use PowerShell cmdlets and `;` chaining, not Unix `head`/`ls -la`/`&&`)"
      : "POSIX sh");
  const lines: string[] = [
    `workspace: ${input.workingDirectory}`,
    `platform: ${platform}`,
    `shell: ${shell}`,
    `mode: ${input.mode ?? "auto"}`,
    `strategy: ${input.strategy ?? "direct"}`,
  ];
  if (input.activePlaybook) {
    lines.push(`playbook: ${input.activePlaybook.name} (${input.activePlaybook.source})`);
    lines.push(sanitizeControlTags(input.activePlaybook.content.trim()));
  }
  if (input.repoInstructions) {
    lines.push(`repo_instructions_path: ${input.repoInstructions.path}`);
    lines.push(sanitizeControlTags(input.repoInstructions.content));
  }
  if (input.dynamicNotes && input.dynamicNotes.length > 0) {
    for (const note of input.dynamicNotes) {
      const trimmed = note.trim();
      if (trimmed.length > 0) {
        lines.push(`note: ${sanitizeControlTags(trimmed)}`);
      }
    }
  }
  return `<batten-reminder>\n${lines.join("\n")}\n</batten-reminder>`;
}

export function matchLeadingPlaybook(
  prompt: string,
  playbooks: BattenPlaybookEntry[],
): BattenPlaybookEntry | null {
  const match = /^\/([a-z0-9][a-z0-9-]*)\b/i.exec(prompt.trim());
  if (!match) {
    return null;
  }
  const slug = (match[1] ?? "").toLowerCase();
  return playbooks.find((entry) => entry.name === slug) ?? null;
}

export interface MeasureContextBudgetInput {
  workingDirectory?: string;
  readRepoAgentsMd?: boolean;
  budgetTokens?: number;
  sortedTools?: unknown[];
  mcpServerCount?: number;
  builtinSkillsDir?: string;
  globalSkillsDir?: string;
  previousPrefixHash?: string | null;
}

export function measureContextBudget(
  input: MeasureContextBudgetInput = {},
): ContextBudgetReport {
  const budgetTokens = input.budgetTokens ?? DEFAULT_CONTEXT_BUDGET_TOKENS;
  const tier0Prompt = buildImmutableTier0Prompt();
  const sortedTools = input.sortedTools ?? [];
  const tier0Tokens = estimateTokenCount(tier0Prompt);
  const toolsTokens = sortedTools.length > 0 ? estimateTokenCount(JSON.stringify(sortedTools)) : 0;

  const playbooks = listBattenPlaybooks({
    builtinDir: input.builtinSkillsDir,
    globalDir: input.globalSkillsDir,
    projectDir: input.workingDirectory,
  });
  const playbooksTokens = playbooks.reduce(
    (sum, entry) => sum + estimateTokenCount(`${entry.name}: ${entry.description}`),
    0,
  );
  const mcpCount = input.mcpServerCount ?? 0;
  // Lazy tool_search keeps MCP prefix overhead to a small constant per registered server name.
  const mcpTokens = mcpCount > 0 ? mcpCount * 24 : 0;

  const repoInstructions = readOptInRepoInstructions(
    input.workingDirectory,
    Boolean(input.readRepoAgentsMd),
  );
  const repoTokens = repoInstructions?.tokens ?? 0;

  const sections: ContextBudgetSection[] = [
    { id: "tier0", label: "Core Tier-0 prompt", tokens: tier0Tokens },
    { id: "tools", label: "Core tool schemas", tokens: toolsTokens },
    { id: "playbooks", label: `Playbook index (${playbooks.length})`, tokens: playbooksTokens },
    { id: "mcp", label: `MCP directory (${mcpCount})`, tokens: mcpTokens },
  ];
  if (repoInstructions) {
    sections.push({
      id: "repo",
      label: "Repo AGENTS.md (opt-in)",
      tokens: repoTokens,
      path: repoInstructions.path,
      overCap: repoInstructions.overCap,
    });
  }

  const totalTokens = sections.reduce((sum, section) => sum + section.tokens, 0);
  const prefixHash = computePrefixHash(tier0Prompt, sortedTools);
  const prefixStable = input.previousPrefixHash
    ? input.previousPrefixHash === prefixHash
    : true;

  return {
    totalTokens,
    budgetTokens,
    overBudget: totalTokens > budgetTokens,
    sections,
    prefixHash,
    prefixStable,
  };
}
