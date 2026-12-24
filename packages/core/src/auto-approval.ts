import { existsSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";
import type { ApprovalRisk, ExecutionMode } from "@batten/protocol";

export interface GuardEvaluation {
  available: boolean;
  action: "allow" | "deny" | "ask";
  rule: string | null;
  reason: string | null;
}

export interface GuardEvaluator {
  check(input: {
    tool: string;
    command?: string;
    paths?: string[];
    disabledRules?: string[];
  }): Promise<GuardEvaluation>;
}

export interface AutoApprovalInput {
  threadId: string;
  branchId: string;
  toolName: string;
  toolKind?: string;
  mcpToolName?: string;
  command?: string;
  targetPaths?: string[];
  workingDirectory: string;
  mode?: ExecutionMode;
  additionalDirectories?: string[];
}

export interface AutoApprovalOutcome {
  layer: 1 | 2 | 3;
  outcome: "allow" | "deny_and_continue" | "ask_user";
  risk: ApprovalRisk;
  rule: string | null;
  reason: string;
  decidedBy: "guard" | "classifier";
}

export type FallbackClassifier = (
  input: AutoApprovalInput,
) => Promise<{ outcome: "allow" | "deny_and_continue" | "ask_user"; reason: string }>;

export interface ApprovalDecisionTrace {
  input: AutoApprovalInput;
  outcome: AutoApprovalOutcome;
  durationMs: number;
}

const READ_ONLY_TOOLS = new Set([
  "read",
  "read_file",
  "grep",
  "glob",
  "list",
  "list_dir",
  "search",
  "find",
  "view_file",
]);

const READ_ONLY_TOOL_KINDS = new Set([
  "read",
  "search",
]);

const READ_ONLY_MCP_TOOLS = new Set([
  "ws_glob",
  "ws_search",
  "ws_lint",
  "gh_list_prs",
  "gh_list_issues",
  "gh_batch_prs",
  "gh_batch_issues",
  "gemini_search_docs",
  "gemini_get_doc",
  "search_documents",
  "get_documents",
  "answer_query",
]);

const WRITE_TOOLS = new Set([
  "write",
  "write_file",
  "edit",
  "edit_file",
  "apply_patch",
  "file_change",
  "delete",
  "delete_file",
  "remove",
]);

const SAFE_SHELL_EXACT = new Set([
  "git branch",
  "git tag",
]);

const SAFE_SHELL_PREFIXES = [
  "git status",
  "git diff",
  "git log",
  "git show",
  "git rev-parse",
  "git remote -v",
  "git branch --show-current",
  "git branch -a",
  "git branch -l",
  "git branch --list",
  "git branch -v",
  "git branch -vv",
  "git tag -l",
  "git tag --list",
  "bun test",
  "bun --version",
  "node --version",
  "cargo test",
  "cargo check",
  "cargo build",
  "cargo --version",
  "rustc --version",
  "tsc",
  "rg",
  "findstr",
  "cat",
  "type",
  "head",
  "tail",
  "wc",
  "sort",
  "uniq",
  "cut",
  "stat",
  "file",
  "tree",
  "get-content",
  "gc",
  "get-childitem",
  "gci",
  "select-string",
  "sls",
  "select-object",
  "select",
  "sort-object",
  "measure-object",
  "measure",
  "format-table",
  "ft",
  "format-list",
  "fl",
  "out-string",
  "get-item",
  "get-itemproperty",
  "test-path",
  "resolve-path",
  "split-path",
  "join-path",
  "get-date",
  "which",
  "where",
  "where.exe",
  "ls",
  "dir",
  "echo",
  "pwd",
  "whoami",
  "get-location",
  "gl",
];

const ONE_WAY_COMMAND_PATTERNS: Array<{ rule: string; pattern: RegExp; reason: string }> = [
  {
    rule: "one_way_publish",
    pattern: /\bgit\b(?:\s+(?:-[^\s]+(?:\s+[^\s-]+)?))*\s+push\b/i,
    reason: "Pushing commits externally requires explicit approval.",
  },
  {
    rule: "one_way_publish",
    pattern: /\b(?:npm|bun)\b(?:\s+(?:-[^\s]+(?:\s+[^\s-]+)?))*\s+publish\b/i,
    reason: "Publishing a package requires explicit approval.",
  },
  {
    rule: "one_way_publish",
    pattern: /\b(?:wrangler|cf)\b(?:\s+(?:-[^\s]+(?:\s+[^\s-]+)?))*\s+deploy\b/i,
    reason: "Deploying infrastructure requires explicit approval.",
  },
  {
    rule: "one_way_publish",
    pattern: /\bgh\b(?:\s+(?:-[^\s]+(?:\s+[^\s-]+)?))*\s+(?:pr\s+merge|release\s+create)\b/i,
    reason: "Merging PRs or publishing releases requires explicit approval.",
  },
  {
    rule: "one_way_external",
    pattern: /\b(?:gmail\s+send|sendmail|x_publish)\b/i,
    reason: "Sending external messages or posts requires explicit approval.",
  },
];

const SENSITIVE_PATH_MARKERS = [
  ".ssh/",
  ".ssh\\",
  "id_rsa",
  "id_ed25519",
  "credentials.json",
  ".aws/credentials",
  ".aws\\credentials",
  ".npmrc",
];

const FALLBACK_DESTRUCTIVE_PATTERN = /\b(?:rm\s+-rf|rmdir\s+\/s|rd\s+\/s|remove-item\b.*-recurse|format\s+[a-z]:)\b/i;

function normalizePlatformPath(rawPath: string, baseDirectory?: string): string {
  // Strip ACP/URI-style leading slash on Windows drive paths ("/C:/repo/file.ts" -> "C:/repo/file.ts").
  let cleaned = rawPath.replace(/^\/([a-zA-Z]:[\\/])/, "$1");
  // Resolve drive-less Windows rooted path ("\repo\file.ts") against the workspace drive when available.
  if (baseDirectory && /^[\\/]/.test(cleaned) && !/^[a-zA-Z]:/.test(cleaned)) {
    const driveMatch = /^([a-zA-Z]:)/.exec(baseDirectory);
    if (driveMatch && driveMatch[1]) {
      cleaned = `${driveMatch[1]}${cleaned}`;
    }
  }
  return cleaned;
}

function resolveRealPathOrAncestor(targetPath: string): string {
  let current = normalize(resolve(targetPath));
  const trailingSegments: string[] = [];

  for (let depth = 0; depth < 64; depth += 1) {
    if (existsSync(current)) {
      try {
        const realBase = realpathSync(current);
        return trailingSegments.length > 0
          ? join(realBase, ...trailingSegments.reverse())
          : realBase;
      } catch {
        return trailingSegments.length > 0
          ? join(current, ...trailingSegments.reverse())
          : current;
      }
    }
    const parent = dirname(current);
    if (parent === current) {
      break;
    }
    const baseSegment = current.slice(parent.length).replace(/^[\\/]+/, "");
    if (baseSegment.length > 0) {
      trailingSegments.push(baseSegment);
    }
    current = parent;
  }

  return normalize(resolve(targetPath));
}

function isInsideSingleRoot(targetPath: string, rootDirectory: string): boolean {
  const cleanedRoot = normalizePlatformPath(rootDirectory);
  const cleanedTarget = normalizePlatformPath(targetPath, cleanedRoot);
  const resolvedRoot = resolveRealPathOrAncestor(cleanedRoot);
  const absoluteTarget = isAbsolute(cleanedTarget)
    ? cleanedTarget
    : resolve(resolvedRoot, cleanedTarget);
  const resolvedTarget = resolveRealPathOrAncestor(absoluteTarget);

  const compareRoot =
    process.platform === "win32" ? resolvedRoot.toLowerCase() : resolvedRoot;
  const compareTarget =
    process.platform === "win32" ? resolvedTarget.toLowerCase() : resolvedTarget;

  const relativePath = relative(compareRoot, compareTarget);
  if (relativePath === "") {
    return true;
  }
  if (isAbsolute(relativePath)) {
    return false;
  }
  return (
    relativePath !== ".." &&
    !relativePath.startsWith(`..${sep}`) &&
    !relativePath.startsWith("../") &&
    !relativePath.startsWith("..\\")
  );
}

function isInsideWorkspace(
  targetPath: string,
  workingDirectory: string,
  additionalDirectories: string[] = [],
): boolean {
  const roots = [workingDirectory, ...additionalDirectories].filter(
    (entry) => entry.length > 0,
  );
  return roots.some((rootDirectory) => isInsideSingleRoot(targetPath, rootDirectory));
}

function touchesSensitivePath(command: string, targetPaths: string[]): string | null {
  const candidates = [command, ...targetPaths].filter((entry) => entry.length > 0);
  for (const candidate of candidates) {
    const lowered = candidate.toLowerCase();
    for (const marker of SENSITIVE_PATH_MARKERS) {
      if (lowered.includes(marker)) {
        return `Touches sensitive path matching '${marker}'.`;
      }
    }
    const tokens = lowered.split(/[\s"'=,;|&><]+/);
    for (const token of tokens) {
      const baseName = token.split(/[/\\]/).pop() ?? token;
      if (baseName === ".env" || (baseName.startsWith(".env.") && baseName !== ".env.example")) {
        return "Touches a .env secret file. Require explicit approval.";
      }
    }
  }
  return null;
}

function isSafeShellCommand(command: string): boolean {
  const trimmed = command.trim();
  if (trimmed.length === 0) {
    return false;
  }
  const sanitized = trimmed.replace(/(?:^|\s)[12]>&[12](?=\s|$|[;&|])/g, " ");
  if (
    sanitized.includes(">") ||
    sanitized.includes("<") ||
    sanitized.includes("$(") ||
    sanitized.includes("`") ||
    sanitized.includes("{") ||
    sanitized.includes("}")
  ) {
    return false;
  }
  const segments = sanitized.split(/[;&|\n]+/).map((segment) => segment.trim()).filter(Boolean);
  if (segments.length === 0) {
    return false;
  }
  return segments.every((segment) => {
    const lowered = segment.toLowerCase();
    return (
      SAFE_SHELL_EXACT.has(lowered) ||
      SAFE_SHELL_PREFIXES.some(
        (prefix) => lowered === prefix || lowered.startsWith(`${prefix} `),
      )
    );
  });
}

export function buildAllowTaskKey(input: AutoApprovalInput, rule: string | null): string {
  const normalizedCommand = input.command?.trim().toLowerCase() ?? "";
  const normalizedPaths = (input.targetPaths ?? [])
    .map((entry) => normalizePlatformPath(entry, input.workingDirectory).toLowerCase())
    .sort()
    .join(",");

  if (rule) {
    if (normalizedCommand.length > 0) {
      return `rule:${rule}:cmd:${normalizedCommand}`;
    }
    if (normalizedPaths.length > 0) {
      return `rule:${rule}:paths:${normalizedPaths}`;
    }
    return `rule:${rule}:tool:${input.toolName.toLowerCase()}`;
  }
  if (normalizedCommand.length > 0) {
    return `cmd:${normalizedCommand}`;
  }
  if (normalizedPaths.length > 0) {
    return `tool:${input.toolName.toLowerCase()}:paths:${normalizedPaths}`;
  }
  return `tool:${input.toolName.toLowerCase()}`;
}

export interface GuardRuleDescriptor {
  id: string;
  label: string;
  description: string;
  risk: ApprovalRisk;
}

export const GUARD_RULE_CATALOG: GuardRuleDescriptor[] = [
  {
    id: "one_way_publish",
    label: "Publish and deploy commands",
    description: "Requires approval before git push, package publish, deploy, or release creation.",
    risk: "one_way",
  },
  {
    id: "one_way_external",
    label: "External sends and posts",
    description: "Requires approval before sending emails or publishing social posts.",
    risk: "one_way",
  },
  {
    id: "destructive_command",
    label: "Recursive delete or format",
    description: "Requires approval before rm -rf, rmdir /s, Remove-Item -Recurse, or disk format.",
    risk: "one_way",
  },
  {
    id: "sensitive_path",
    label: "Sensitive credential paths",
    description: "Protects SSH keys, cloud credentials, and .npmrc from unapproved access.",
    risk: "guarded",
  },
];

const DEFAULT_CLASSIFIER_TIMEOUT_MS = 8000;

export class AutoApprovalEngine {
  private readonly guardEvaluator: GuardEvaluator | null;
  private readonly maxConsecutiveDenials: number;
  private disabledGuardRules: string[];
  private readonly classifier: FallbackClassifier | null;
  private readonly classifierTimeoutMs: number;
  private readonly onDecision: ((record: ApprovalDecisionTrace) => void) | null;
  private readonly onAlwaysAllowAdded: ((key: string) => void) | null;
  private readonly consecutiveDenials = new Map<string, number>();
  private readonly allowedTaskKeys = new Map<string, Set<string>>();
  private readonly alwaysAllowedKeys = new Set<string>();

  constructor(options?: {
    guardEvaluator?: GuardEvaluator | null;
    maxConsecutiveDenials?: number;
    disabledGuardRules?: string[];
    classifier?: FallbackClassifier | null;
    classifierTimeoutMs?: number;
    onDecision?: ((record: ApprovalDecisionTrace) => void) | null;
    initialAlwaysAllowedKeys?: string[];
    onAlwaysAllowAdded?: ((key: string) => void) | null;
  }) {
    this.guardEvaluator = options?.guardEvaluator ?? null;
    this.maxConsecutiveDenials = options?.maxConsecutiveDenials ?? 3;
    this.disabledGuardRules = options?.disabledGuardRules ?? [];
    this.classifier = options?.classifier ?? null;
    this.classifierTimeoutMs = Math.max(
      1,
      options?.classifierTimeoutMs ?? DEFAULT_CLASSIFIER_TIMEOUT_MS,
    );
    this.onDecision = options?.onDecision ?? null;
    this.onAlwaysAllowAdded = options?.onAlwaysAllowAdded ?? null;
    for (const key of options?.initialAlwaysAllowedKeys ?? []) {
      if (typeof key === "string" && key.length > 0) {
        this.alwaysAllowedKeys.add(key);
      }
    }
  }

  private recordDecision(
    input: AutoApprovalInput,
    outcome: AutoApprovalOutcome,
    startedAt: number,
  ): AutoApprovalOutcome {
    if (this.onDecision) {
      const durationMs = Number((performance.now() - startedAt).toFixed(3));
      try {
        this.onDecision({ input, outcome, durationMs });
      } catch {
        // Logging failures must never break security decisions.
      }
    }
    return outcome;
  }

  private async runClassifierWithTimeout(
    input: AutoApprovalInput,
  ): Promise<{ outcome: "allow" | "deny_and_continue" | "ask_user"; reason: string }> {
    const classifier = this.classifier as FallbackClassifier;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`classifier timed out after ${this.classifierTimeoutMs}ms`));
        }, this.classifierTimeoutMs);
      });
      return await Promise.race([classifier(input), timeoutPromise]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }

  private branchKey(threadId: string, branchId: string): string {
    return `${threadId}:${branchId}`;
  }

  allowTaskRule(threadId: string, branchId: string, key: string): void {
    const scopeKey = this.branchKey(threadId, branchId);
    let keys = this.allowedTaskKeys.get(scopeKey);
    if (!keys) {
      keys = new Set<string>();
      this.allowedTaskKeys.set(scopeKey, keys);
    }
    keys.add(key);
  }

  allowAlwaysRule(key: string): void {
    if (!key || this.alwaysAllowedKeys.has(key)) {
      return;
    }
    this.alwaysAllowedKeys.add(key);
    if (this.onAlwaysAllowAdded) {
      try {
        this.onAlwaysAllowAdded(key);
      } catch {
        // Persistence errors must never break security decisions.
      }
    }
  }

  getAlwaysAllowedKeys(): string[] {
    return Array.from(this.alwaysAllowedKeys);
  }

  listAlwaysAllowRules(): string[] {
    return Array.from(this.alwaysAllowedKeys).sort((left, right) => left.localeCompare(right));
  }

  revokeAlwaysAllowRule(key: string): boolean {
    const removed = this.alwaysAllowedKeys.delete(key);
    if (removed && this.onAlwaysAllowAdded) {
      try {
        this.onAlwaysAllowAdded(key);
      } catch {
        // Persistence errors must never break security decisions.
      }
    }
    return removed;
  }

  clearAlwaysAllowRules(): number {
    const count = this.alwaysAllowedKeys.size;
    if (count === 0) {
      return 0;
    }
    this.alwaysAllowedKeys.clear();
    if (this.onAlwaysAllowAdded) {
      try {
        this.onAlwaysAllowAdded("*");
      } catch {
        // Persistence errors must never break security decisions.
      }
    }
    return count;
  }

  getDisabledGuardRules(): string[] {
    return [...this.disabledGuardRules];
  }

  setDisabledGuardRules(rules: string[]): void {
    this.disabledGuardRules = Array.from(
      new Set(rules.map((rule) => rule.trim()).filter((rule) => rule.length > 0)),
    );
  }

  resetBranch(threadId: string, branchId: string): void {
    const scopeKey = this.branchKey(threadId, branchId);
    this.consecutiveDenials.delete(scopeKey);
    this.allowedTaskKeys.delete(scopeKey);
  }

  private isExplicitlyAllowed(input: AutoApprovalInput, rule: string | null): boolean {
    const key = buildAllowTaskKey(input, rule);
    if (this.alwaysAllowedKeys.has(key)) {
      return true;
    }
    const keys = this.allowedTaskKeys.get(this.branchKey(input.threadId, input.branchId));
    return Boolean(keys?.has(key));
  }

  private isAllowedForTask(input: AutoApprovalInput, rule: string | null): boolean {
    return this.isExplicitlyAllowed(input, rule);
  }

  async evaluate(input: AutoApprovalInput): Promise<AutoApprovalOutcome> {
    const startedAt = performance.now();
    const outcome = await this.evaluateInternal(input);
    return this.recordDecision(input, outcome, startedAt);
  }

  private async evaluateInternal(input: AutoApprovalInput): Promise<AutoApprovalOutcome> {
    const scopeKey = this.branchKey(input.threadId, input.branchId);
    const command = input.command?.trim() ?? "";
    const targetPaths = input.targetPaths ?? [];
    const normalizedTool = input.toolName.trim().toLowerCase();
    const executionMode: ExecutionMode = input.mode ?? "auto";
    const additionalDirectories = input.additionalDirectories ?? [];

    // Step 1: Rust Plane A guards run before any Layer 1 allowlist (fail closed on error/timeout).
    if (this.guardEvaluator) {
      let guardResult: GuardEvaluation;
      try {
        guardResult = await this.guardEvaluator.check({
          tool: normalizedTool,
          command,
          paths: targetPaths,
          disabledRules: this.disabledGuardRules,
        });
      } catch (guardError) {
        const message =
          guardError instanceof Error ? guardError.message : String(guardError);
        return {
          layer: 3,
          outcome: "ask_user",
          risk: "one_way",
          rule: "guard_error",
          reason: `Security guard check failed (${message}). Require explicit approval.`,
          decidedBy: "guard",
        };
      }

      if (guardResult.available && guardResult.action === "deny") {
        const nextCount = (this.consecutiveDenials.get(scopeKey) ?? 0) + 1;
        this.consecutiveDenials.set(scopeKey, nextCount);
        const reasonText =
          guardResult.reason ?? `Blocked by Rust guard '${guardResult.rule ?? "unknown"}'.`;

        if (nextCount >= this.maxConsecutiveDenials) {
          return {
            layer: 3,
            outcome: "ask_user",
            risk: "one_way",
            rule: guardResult.rule,
            reason: `Escalated after ${nextCount} consecutive denials: ${reasonText}`,
            decidedBy: "guard",
          };
        }

        return {
          layer: 2,
          outcome: "deny_and_continue",
          risk: "guarded",
          rule: guardResult.rule,
          reason: reasonText,
          decidedBy: "guard",
        };
      }

      if (guardResult.available && guardResult.action === "ask") {
        if (this.isAllowedForTask(input, guardResult.rule)) {
          this.consecutiveDenials.delete(scopeKey);
          return {
            layer: 1,
            outcome: "allow",
            risk: "reversible",
            rule: guardResult.rule,
            reason: "Previously approved for this task branch.",
            decidedBy: "guard",
          };
        }
        return {
          layer: 3,
          outcome: "ask_user",
          risk: "one_way",
          rule: guardResult.rule,
          reason:
            guardResult.reason ?? `Guard '${guardResult.rule ?? "unknown"}' requires approval.`,
          decidedBy: "guard",
        };
      }
    }

    // Step 2: TypeScript Layer 3 fallback (sensitive paths, one-way commands, out-of-workspace writes).
    const sensitiveReason = touchesSensitivePath(command, targetPaths);
    if (sensitiveReason) {
      if (this.isAllowedForTask(input, "sensitive_path")) {
        this.consecutiveDenials.delete(scopeKey);
        return {
          layer: 1,
          outcome: "allow",
          risk: "reversible",
          rule: "sensitive_path",
          reason: "Sensitive path access approved for this task branch.",
          decidedBy: "guard",
        };
      }
      return {
        layer: 3,
        outcome: "ask_user",
        risk: "one_way",
        rule: "sensitive_path",
        reason: sensitiveReason,
        decidedBy: "guard",
      };
    }

    for (const candidate of ONE_WAY_COMMAND_PATTERNS) {
      if (candidate.pattern.test(command)) {
        if (this.isAllowedForTask(input, candidate.rule)) {
          this.consecutiveDenials.delete(scopeKey);
          return {
            layer: 1,
            outcome: "allow",
            risk: "reversible",
            rule: candidate.rule,
            reason: "Action approved for this task branch.",
            decidedBy: "guard",
          };
        }
        return {
          layer: 3,
          outcome: "ask_user",
          risk: "one_way",
          rule: candidate.rule,
          reason: candidate.reason,
          decidedBy: "guard",
        };
      }
    }

    if (WRITE_TOOLS.has(normalizedTool) && targetPaths.length > 0) {
      const outsidePath = targetPaths.find(
        (targetPath) =>
          !isInsideWorkspace(targetPath, input.workingDirectory, additionalDirectories),
      );
      if (outsidePath) {
        if (this.isExplicitlyAllowed(input, "outside_workspace")) {
          this.consecutiveDenials.delete(scopeKey);
          return {
            layer: 1,
            outcome: "allow",
            risk: "reversible",
            rule: "outside_workspace",
            reason: "Outside-workspace access previously allowed.",
            decidedBy: "guard",
          };
        }
        return {
          layer: 3,
          outcome: "ask_user",
          risk: "one_way",
          rule: "outside_workspace",
          reason: `Write or delete outside workspace root: ${outsidePath}`,
          decidedBy: "guard",
        };
      }
    }

    // Step 3: Layer 1 silent allow for read-only tools (does NOT reset consecutiveDenials).
    const normalizedMcpTool = input.mcpToolName?.trim().toLowerCase() ?? "";
    const normalizedToolKind = input.toolKind?.trim().toLowerCase() ?? "";
    const isReadOnlyMcpCall =
      normalizedTool === "call_mcp_tool" &&
      normalizedMcpTool.length > 0 &&
      READ_ONLY_MCP_TOOLS.has(normalizedMcpTool);
    const isReadOnlyKind =
      normalizedTool !== "call_mcp_tool" &&
      command.length === 0 &&
      normalizedToolKind.length > 0 &&
      READ_ONLY_TOOL_KINDS.has(normalizedToolKind);

    if (READ_ONLY_TOOLS.has(normalizedTool) || isReadOnlyMcpCall || isReadOnlyKind) {
      return {
        layer: 1,
        outcome: "allow",
        risk: "reversible",
        rule: null,
        reason: "Read-only tool allowed silently.",
        decidedBy: "guard",
      };
    }

    if (executionMode === "plan") {
      if (this.isExplicitlyAllowed(input, "plan_mode")) {
        this.consecutiveDenials.delete(scopeKey);
        return {
          layer: 1,
          outcome: "allow",
          risk: "reversible",
          rule: "plan_mode",
          reason: "Action previously allowed in plan mode.",
          decidedBy: "guard",
        };
      }
      return {
        layer: 3,
        outcome: "ask_user",
        risk: "one_way",
        rule: "plan_mode",
        reason: "Plan mode blocks mutations and shell execution without explicit approval.",
        decidedBy: "guard",
      };
    }

    if (executionMode === "ask") {
      if (this.isExplicitlyAllowed(input, "ask_mode")) {
        this.consecutiveDenials.delete(scopeKey);
        return {
          layer: 1,
          outcome: "allow",
          risk: "reversible",
          rule: "ask_mode",
          reason: "Action previously allowed in ask mode.",
          decidedBy: "guard",
        };
      }
      return {
        layer: 3,
        outcome: "ask_user",
        risk: "one_way",
        rule: "ask_mode",
        reason: `Ask mode requires explicit approval for '${normalizedTool}'.`,
        decidedBy: "guard",
      };
    }

    if (WRITE_TOOLS.has(normalizedTool)) {
      const allInside =
        targetPaths.length > 0 &&
        targetPaths.every((targetPath) =>
          isInsideWorkspace(targetPath, input.workingDirectory, additionalDirectories),
        );
      if (allInside) {
        this.consecutiveDenials.delete(scopeKey);
        return {
          layer: 1,
          outcome: "allow",
          risk: "reversible",
          rule: null,
          reason: "Workspace-contained edit allowed silently.",
          decidedBy: "guard",
        };
      }
    }

    if (isSafeShellCommand(command)) {
      this.consecutiveDenials.delete(scopeKey);
      return {
        layer: 1,
        outcome: "allow",
        risk: "reversible",
        rule: null,
        reason: "Reversible shell command allowed silently.",
        decidedBy: "guard",
      };
    }

    // Step 4: Unclassified action -> optional classifier (timeout + fail closed), else cautious default.
    if (this.classifier) {
      let classified: { outcome: "allow" | "deny_and_continue" | "ask_user"; reason: string };
      try {
        classified = await this.runClassifierWithTimeout(input);
      } catch (classifierError) {
        const message =
          classifierError instanceof Error ? classifierError.message : String(classifierError);
        return {
          layer: 3,
          outcome: "ask_user",
          risk: "one_way",
          rule: "classifier_error",
          reason: `Fallback classifier failed (${message}). Require explicit approval.`,
          decidedBy: "classifier",
        };
      }
      if (classified.outcome === "allow") {
        this.consecutiveDenials.delete(scopeKey);
        return {
          layer: 2,
          outcome: "allow",
          risk: "guarded",
          rule: "classifier",
          reason: classified.reason,
          decidedBy: "classifier",
        };
      }
      if (classified.outcome === "deny_and_continue") {
        const nextCount = (this.consecutiveDenials.get(scopeKey) ?? 0) + 1;
        this.consecutiveDenials.set(scopeKey, nextCount);
        if (nextCount >= this.maxConsecutiveDenials) {
          return {
            layer: 3,
            outcome: "ask_user",
            risk: "one_way",
            rule: "classifier",
            reason: `Escalated after ${nextCount} consecutive denials: ${classified.reason}`,
            decidedBy: "classifier",
          };
        }
        return {
          layer: 2,
          outcome: "deny_and_continue",
          risk: "guarded",
          rule: "classifier",
          reason: classified.reason,
          decidedBy: "classifier",
        };
      }
      return {
        layer: 3,
        outcome: "ask_user",
        risk: "one_way",
        rule: "classifier",
        reason: classified.reason,
        decidedBy: "classifier",
      };
    }

    if (FALLBACK_DESTRUCTIVE_PATTERN.test(command)) {
      if (this.isExplicitlyAllowed(input, "destructive_command")) {
        this.consecutiveDenials.delete(scopeKey);
        return {
          layer: 1,
          outcome: "allow",
          risk: "reversible",
          rule: "destructive_command",
          reason: "Command previously allowed.",
          decidedBy: "guard",
        };
      }
      return {
        layer: 3,
        outcome: "ask_user",
        risk: "one_way",
        rule: "destructive_command",
        reason: "Unclassified destructive shell command requires approval.",
        decidedBy: "classifier",
      };
    }

    if (this.isExplicitlyAllowed(input, "unclassified")) {
      this.consecutiveDenials.delete(scopeKey);
      return {
        layer: 1,
        outcome: "allow",
        risk: "reversible",
        rule: "unclassified",
        reason: "Action previously allowed.",
        decidedBy: "guard",
      };
    }

    return {
      layer: 3,
      outcome: "ask_user",
      risk: "one_way",
      rule: "unclassified",
      reason: `Unclassified action '${normalizedTool}' requires explicit approval.`,
      decidedBy: "classifier",
    };
  }
}
