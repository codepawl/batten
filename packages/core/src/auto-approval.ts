import { existsSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";
import type {
  ApprovalRisk,
  AutoApprovalStrictness,
  EffectiveSandboxMode,
  ExecutionMode,
} from "@batten/protocol";
import { inspectDeleteSegment, type DeleteInspectionResult } from "./delete-inspector";
import {
  formatSecretLeakMessage,
  scanGitCommandTargetsForSecretFiles,
  scanGitRepoForSecretLeaks,
} from "./secret-leak-gate";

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
  sandboxMode?: EffectiveSandboxMode;
  additionalDirectories?: string[];
  crossSessionContext?: {
    action?: string;
    targetThreadId?: string;
    targetWorkingDirectory?: string;
    mentionedThreadIds?: readonly string[];
  };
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
) => Promise<{ outcome: "allow" | "deny_and_continue" | "ask_user"; reason: string } | null>;

export interface ApprovalDecisionTrace {
  input: AutoApprovalInput;
  outcome: AutoApprovalOutcome;
  durationMs: number;
}

const READ_ONLY_TOOLS = new Set([
  "browser_check",
  "read",
  "read_file",
  "read_session",
  "session_search",
  "list_sessions",
  "lsp_definition",
  "lsp_diagnostics",
  "lsp_references",
  "lsp_symbols",
  "grep",
  "glob",
  "list",
  "list_dir",
  "search",
  "find",
  "view_file",
  "web_search",
  "web_fetch",
  "tool_search",
  "read_widget_guide",
]);

const UI_SAFE_TOOLS = new Set([
  "ask_user",
  "manage_task",
  "memory",
  "schedule",
  "show_native_widget",
  "show_widget",
  "update_tasks",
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
  "git status",
  "git stash",
  "git stash list",
  "git fetch",
]);

const CAUTIOUS_MUTATING_GIT_PREFIXES = new Set([
  "git add",
  "git commit",
  "git stash push",
  "git stash save",
  "git checkout -b",
  "git switch -c",
]);

const SAFE_SHELL_PREFIXES = [
  "git status",
  "git diff",
  "git diff-tree",
  "git log",
  "git show",
  "git rev-parse",
  "git rev-list",
  "git merge-base",
  "git describe",
  "git name-rev",
  "git blame",
  "git shortlog",
  "git grep",
  "git check-ignore",
  "git ls-files",
  "git ls-tree",
  "git cat-file",
  "git count-objects",
  "git reflog",
  "git worktree list",
  "git config --get",
  "git config --list",
  "git config -l",
  "git remote -v",
  "git remote get-url",
  "git remote show",
  "git --version",
  "git -v",
  "git branch --show-current",
  "git branch -a",
  "git branch -l",
  "git branch --list",
  "git branch -v",
  "git branch -vv",
  "git tag -l",
  "git tag --list",
  "git add",
  "git commit",
  "git stash show",
  "git stash push",
  "git stash save",
  "git checkout -b",
  "git switch -c",
  "git fetch",
  "bun test",
  "bun --version",
  "bun -v",
  "bun pm ls",
  "node --version",
  "node -v",
  "npm test",
  "npm --version",
  "npm -v",
  "npm ls",
  "npm list",
  "pnpm test",
  "pnpm --version",
  "pnpm -v",
  "pnpm ls",
  "pnpm list",
  "yarn test",
  "yarn --version",
  "yarn -v",
  "uv --version",
  "uv -v",
  "python --version",
  "python3 --version",
  "cargo test",
  "cargo check",
  "cargo build",
  "cargo clippy",
  "cargo fmt --check",
  "cargo metadata",
  "cargo --version",
  "cargo -v",
  "rustc --version",
  "rustc -v",
  "go test",
  "go vet",
  "go build",
  "go version",
  "go list",
  "go doc",
  "docker --version",
  "docker ps",
  "docker images",
  "pytest",
  "ruff check",
  "ruff format --check",
  "mypy",
  "pyright",
  "flake8",
  "tsc",
  "eslint",
  "biome",
  "oxlint",
  "prettier --check",
  "vitest run",
  "jest",
  "bunx tsc",
  "npx tsc",
  "bunx eslint",
  "npx eslint",
  "bunx biome",
  "npx biome",
  "bunx oxlint",
  "npx oxlint",
  "bunx prettier --check",
  "npx prettier --check",
  "bunx vitest run",
  "npx vitest run",
  "bunx jest",
  "npx jest",
  "gh run view",
  "gh run list",
  "gh run watch",
  "gh pr view",
  "gh pr list",
  "gh pr checks",
  "gh pr status",
  "gh issue view",
  "gh issue list",
  "gh repo view",
  "gh repo list",
  "gh auth status",
  "batten session list",
  "batten session read",
  "rg",
  "fd",
  "grep",
  "findstr",
  "cat",
  "type",
  "head",
  "tail",
  "wc",
  "sort",
  "uniq",
  "cut",
  "nl",
  "tr",
  "stat",
  "file",
  "tree",
  "basename",
  "dirname",
  "realpath",
  "readlink",
  "uname",
  "hostname",
  "date",
  "id",
  "nproc",
  "df",
  "du",
  "free",
  "get-content",
  "gc",
  "get-childitem",
  "gci",
  "get-command",
  "gcm",
  "get-alias",
  "get-process",
  "get-filehash",
  "get-help",
  "select-string",
  "sls",
  "select-object",
  "select",
  "where-object",
  "foreach-object",
  "sort-object",
  "measure-object",
  "measure",
  "compare-object",
  "group-object",
  "format-table",
  "ft",
  "format-list",
  "fl",
  "format-hex",
  "convertfrom-json",
  "convertto-json",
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
  "printf",
  "write-output",
  "write-host",
  "pwd",
  "whoami",
  "get-location",
  "gl",
];

const AUTONOMOUS_SAFE_SHELL_PREFIXES = [
  "git stash pop",
  "git stash apply",
  "git stash",
  "git add",
  "git commit",
  "git checkout",
  "git restore",
  "git merge",
  "git rebase",
  "git cherry-pick",
  "bun install",
  "bun i",
  "bun run",
  "bun test",
  "bun add",
  "bun remove",
  "npm install",
  "npm i",
  "npm ci",
  "npm run",
  "npm test",
  "pnpm install",
  "pnpm i",
  "pnpm run",
  "pnpm add",
  "pnpm test",
  "yarn",
  "uv sync",
  "uv run",
  "uv init",
  "uv venv",
  "uv add",
  "uv remove",
  "uv pip",
  "uv python",
  "cargo fetch",
  "cargo run",
  "cargo add",
  "go mod tidy",
  "go run",
  "prettier --write",
  "ruff format",
  "ruff check --fix",
  "cargo fmt",
  "gofmt -w",
  "biome format --write",
  "biome check --write",
  "eslint --fix",
];

const SAFE_SCRIPT_RUN_NAMES = new Set([
  "build",
  "typecheck",
  "lint",
  "test",
  "check",
  "verify",
  "format:check",
  "fmt:check",
  "dev:check",
  "web:build",
  "desktop:build",
]);

const AUTONOMOUS_SAFE_SCRIPT_RUN_NAMES = new Set([
  "format",
  "fmt",
  "fix",
  "generate",
  "codegen",
  "compile",
  "prepare",
  "docs:build",
  "dev:build",
]);

const SAFE_SCRIPT_RUN_PREFIXES = [
  "build:",
  "typecheck:",
  "lint:",
  "test:",
  "check:",
  "verify:",
];

const AUTONOMOUS_SAFE_SCRIPT_RUN_PREFIXES = [
  "format:",
  "fmt:",
  "gen:",
  "codegen:",
];

const NODE_CHECK_UNSAFE_FLAGS_PATTERN =
  /(?:^|\s)(?:-r\S*|--require(?:=|\s|$)|--import(?:=|\s|$)|--loader(?:=|\s|$)|--experimental-loader(?:=|\s|$)|-e\S*|--eval(?:=|\s|$)|-p\S*|--print(?:=|\s|$)|--input-type(?:=|\s|$))/;
const GIT_GREP_UNSAFE_FLAGS_PATTERN =
  /(?:^|\s)(?:-O\S*|--open-files-in-pager(?:=|\s|$)|--ext-diff(?:\s|$)|--textconv(?:\s|$))/;
const GIT_DIFF_UNSAFE_FLAGS_PATTERN = /(?:^|\s)(?:--ext-diff|--textconv)(?:\s|$)/i;
const GIT_SWITCH_UNSAFE_FLAGS_PATTERN = /(?:^|\s)(?:--discard-changes|-f|--force|-C|--force-create)(?=\s|$)/;

const SAFE_PACKAGE_EXEC_TOOLS = new Set([
  "tsc",
  "eslint",
  "biome",
  "oxlint",
  "jest",
]);

const SAFE_UV_SUBCOMMANDS = new Set(["pytest", "ruff", "mypy", "pyright", "flake8"]);

const MUTATING_SCRIPTBLOCK_PATTERN =
  /\b(?:remove-item|del|erase|rmdir|rd|rm|set-content|add-content|out-file|new-item|copy-item|move-item|rename-item|invoke-expression|iex|invoke-webrequest|iwr|invoke-restmethod|irm|start-process|stop-process|kill|curl|wget)\b/i;

const SAFE_PS_DOUBLE_QUOTED_LITERAL = `"(?:[^"$\\\`\\r\\n]|\\$(?:env:)?[a-z_][a-z0-9_]*|\\\`[nrt])*"`;
const SAFE_PS_SCALAR_LITERAL = `(?:${SAFE_PS_DOUBLE_QUOTED_LITERAL}|'[^'\\r\\n]*'|\\d+(?:\\.\\d+)?|\\$true|\\$false|\\$null)`;
const SAFE_PS_STANDALONE_LITERAL_RE = new RegExp(`^${SAFE_PS_SCALAR_LITERAL}$`, "i");
const SAFE_PS_ARRAY_LITERAL_RE = new RegExp(
  `^@\\(\\s*(?:${SAFE_PS_SCALAR_LITERAL}(?:\\s*,\\s*${SAFE_PS_SCALAR_LITERAL})*)?\\s*\\)$`,
  "i",
);
const SAFE_PS_VAR_ASSIGN_RE = new RegExp(
  `^\\$[a-z_][a-z0-9_]*\\s*=\\s*(?:${SAFE_PS_SCALAR_LITERAL}|@\\(\\s*(?:${SAFE_PS_SCALAR_LITERAL}(?:\\s*,\\s*${SAFE_PS_SCALAR_LITERAL})*)?\\s*\\))$`,
  "i",
);
const SAFE_PS_FOREACH_SOURCE_RE = new RegExp(
  `^(?:\\$[a-z_][a-z0-9_]*|@\\(\\s*(?:${SAFE_PS_SCALAR_LITERAL}(?:\\s*,\\s*${SAFE_PS_SCALAR_LITERAL})*)?\\s*\\))$`,
  "i",
);

function hasUnsafeCommandSubstitution(command: string): boolean {
  if (command.includes("$(")) {
    return true;
  }
  // Allow PowerShell whitespace escapes (`n, `r, `t) inside double-quoted literals only.
  const withoutSafePsEscapes = command.replace(/"((?:[^"`$\r\n]|`[nrt])*)"/g, (quoted) =>
    quoted.replace(/`[nrt]/g, ""),
  );
  return withoutSafePsEscapes.includes("`");
}

const PIPE_TO_SHELL_PATTERN =
  /\b(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b[\s\S]*\|\s*(?:sh|bash|zsh|pwsh|powershell|iex|invoke-expression)\b|\b(?:invoke-expression|iex)\b/i;

const EXFILTRATION_PATTERN =
  /\b(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|ssh|scp|nc)\b[\s\S]*(?:\s-(?:d|F|T)\b|--data(?:-[a-z]+)?|--upload-file|-Method\s+['"]?(?:POST|PUT|PATCH)|\.env\b|\.ssh\b|credentials\.json|secrets\.env|\.secrets\.key|daemon\.token|\.batten\b|id_rsa|id_ed25519)/i;

const MULTI_WORD_PREFIX_TOOLS = new Set([
  "git",
  "bun",
  "npm",
  "pnpm",
  "yarn",
  "cargo",
  "uv",
  "gh",
  "docker",
  "kubectl",
  "go",
  "python",
  "python3",
  "pytest",
]);

const GENERIC_SHELL_WRAPPERS = new Set([
  "powershell",
  "powershell.exe",
  "pwsh",
  "pwsh.exe",
  "bash",
  "bash.exe",
  "sh",
  "zsh",
  "cmd",
  "cmd.exe",
]);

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
    pattern: /\bgh\b(?:\s+(?:-[^\s]+(?:\s+[^\s-]+)?))*\s+(?:pr\s+merge|release\s+create|issue\s+create|pr\s+create)\b/i,
    reason: "Creating PRs/issues, merging PRs, or publishing releases requires explicit approval.",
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
  ".gnupg/",
  ".gnupg\\",
  ".npmrc",
  "secrets.env",
  ".secrets.key",
  "daemon.token",
  "/etc/shadow",
  "c:\\windows\\system32",
];

const FALLBACK_DESTRUCTIVE_PATTERN =
  /\b(?:rm\s+-[a-z]*r[a-z]*f|rm\s+-[a-z]*f[a-z]*r|rm\s+-rf|rmdir\s+\/s|rd\s+\/s|del\s+\/s\s+\/q|remove-item\b.*-recurse|git\s+reset\s+--hard|git\s+clean\s+-[a-z]*f[a-z]*d|format\s+[a-z]:|mkfs(?:\.[a-z0-9]+)?|dd\s+if=)\b/i;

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

export interface ShellAnalysisResult {
  verdict: "safe" | "gray" | "risky";
  reason: string;
  ruleId?: string;
}

function stripBenignRedirections(command: string): string {
  return command
    .replace(/(?:^|\s)[12]>&[12](?=\s|$|[;&|])/g, " ")
    .replace(/(?:^|\s)(?:[12]?>\s*(?:\/dev\/null|nul|\$null))(?=\s|$|[;&|])/gi, " ");
}

function splitTopLevelShellSegments(command: string): string[] {
  const segments: string[] = [];
  let current = "";
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let braceDepth = 0;

  for (let index = 0; index < command.length; index += 1) {
    const ch = command[index]!;
    const next = command[index + 1] ?? "";
    const previousChar = command[index - 1] ?? "";

    if (ch === "'" && !inDoubleQuote && previousChar !== "\\") {
      inSingleQuote = !inSingleQuote;
      current += ch;
      continue;
    }
    if (ch === '"' && !inSingleQuote && previousChar !== "\\") {
      inDoubleQuote = !inDoubleQuote;
      current += ch;
      continue;
    }
    if (!inSingleQuote && !inDoubleQuote) {
      if (ch === "{") {
        braceDepth += 1;
        current += ch;
        continue;
      }
      if (ch === "}") {
        braceDepth = Math.max(0, braceDepth - 1);
        current += ch;
        continue;
      }
      if (braceDepth === 0) {
        if ((ch === "&" && next === "&") || (ch === "|" && next === "|")) {
          const trimmed = current.trim();
          if (trimmed.length > 0) {
            segments.push(trimmed);
          }
          current = "";
          index += 1;
          continue;
        }
        if (ch === ";" || ch === "|" || ch === "\n") {
          const trimmed = current.trim();
          if (trimmed.length > 0) {
            segments.push(trimmed);
          }
          current = "";
          continue;
        }
      }
    }
    current += ch;
  }

  const trailing = current.trim();
  if (trailing.length > 0) {
    segments.push(trailing);
  }
  return segments;
}

function hasUnsafeRedirectionOutsideQuotes(segment: string): boolean {
  let inSingleQuote = false;
  let inDoubleQuote = false;
  for (let index = 0; index < segment.length; index += 1) {
    const ch = segment[index]!;
    const previousChar = segment[index - 1] ?? "";
    if (ch === "'" && !inDoubleQuote && previousChar !== "\\") {
      inSingleQuote = !inSingleQuote;
      continue;
    }
    if (ch === '"' && !inSingleQuote && previousChar !== "\\") {
      inDoubleQuote = !inDoubleQuote;
      continue;
    }
    if (!inSingleQuote && !inDoubleQuote && (ch === ">" || ch === "<")) {
      return true;
    }
  }
  return false;
}

function extractBraceBlocks(segment: string): string[] {
  const blocks: string[] = [];
  let depth = 0;
  let start = -1;
  for (let index = 0; index < segment.length; index += 1) {
    const ch = segment[index]!;
    if (ch === "{") {
      if (depth === 0) {
        start = index + 1;
      }
      depth += 1;
    } else if (ch === "}" && depth > 0) {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        blocks.push(segment.slice(start, index));
        start = -1;
      }
    }
  }
  return blocks;
}

interface WorkspaceContainmentContext {
  workingDirectory?: string;
  additionalDirectories?: string[];
  effectiveWorkingDirectory?: string;
}

const SAFE_CD_HEAD_PATTERN = /^(?:cd|set-location|sl|chdir|push-location|pushd)\s+(.+)$/i;
const SAFE_DELETE_HEAD_PATTERN = /^(?:remove-item|rm|ri|del|erase|unlink)\s+(.+)$/i;
const SAFE_FILE_OP_HEAD_PATTERN =
  /^(?:new-item|ni|mkdir|md|touch|copy-item|cp|cpi|move-item|mv|mi|rename-item|rni)\s+(.+)$/i;
const AUTONOMOUS_INLINE_EVAL_PATTERN = /^(?:node|bun)\s+(?:-e|-p|--eval|--print)\s+/i;
const RECURSIVE_DELETE_FLAG_PATTERN =
  /(?:^|\s)(?:-recurse|-r|-rf|-fr|\/s|--recursive)(?=\s|$)/i;
const GIT_METADATA_PATH_PATTERN = /(?:^|[\\/])\.git(?:[\\/]|$)/i;

function splitShellArgsPreservingQuotes(rawArgs: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  for (let index = 0; index < rawArgs.length; index += 1) {
    const character = rawArgs[index]!;
    if (character === "'" && !inDouble) {
      inSingle = !inSingle;
      current += character;
      continue;
    }
    if (character === '"' && !inSingle) {
      inDouble = !inDouble;
      current += character;
      continue;
    }
    if (/\s/.test(character) && !inSingle && !inDouble) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += character;
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

function splitCommaPathsPreservingQuotes(rawToken: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  for (let index = 0; index < rawToken.length; index += 1) {
    const character = rawToken[index]!;
    if (character === "'" && !inDouble) {
      inSingle = !inSingle;
      current += character;
      continue;
    }
    if (character === '"' && !inSingle) {
      inDouble = !inDouble;
      current += character;
      continue;
    }
    if (character === "," && !inSingle && !inDouble) {
      const cleaned = unquoteShellToken(current);
      if (cleaned.length > 0) {
        parts.push(cleaned);
      }
      current = "";
      continue;
    }
    current += character;
  }
  const trailing = unquoteShellToken(current);
  if (trailing.length > 0) {
    parts.push(trailing);
  }
  return parts;
}

function resolveTargetAgainstBase(rawTarget: string, baseDirectory: string): string {
  const cleaned = normalizePlatformPath(rawTarget, baseDirectory);
  return isAbsolute(cleaned) ? resolve(cleaned) : resolve(baseDirectory, cleaned);
}

function tryResolveSafeCdTarget(
  segment: string,
  workspaceContext?: WorkspaceContainmentContext,
): string | null {
  const workingDirectory = workspaceContext?.workingDirectory?.trim() ?? "";
  if (workingDirectory.length === 0) {
    return null;
  }
  const trimmed = segment.trim();
  const match = SAFE_CD_HEAD_PATTERN.exec(trimmed);
  if (!match?.[1]) {
    return null;
  }
  if (hasUnsafeCommandSubstitution(trimmed) || hasUnsafeRedirectionOutsideQuotes(trimmed)) {
    return null;
  }
  const tokens = splitShellArgsPreservingQuotes(match[1].trim());
  const pathTokens: string[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    const lowered = token.toLowerCase();
    if (lowered === "-path" || lowered === "-literalpath" || lowered === "/d") {
      continue;
    }
    if (lowered.startsWith("-")) {
      return null;
    }
    pathTokens.push(unquoteShellToken(token));
  }
  if (pathTokens.length !== 1 || !pathTokens[0]) {
    return null;
  }
  const baseDirectory = workspaceContext?.effectiveWorkingDirectory ?? workingDirectory;
  const resolvedTarget = resolveTargetAgainstBase(pathTokens[0], baseDirectory);
  if (
    !isInsideWorkspace(
      resolvedTarget,
      workingDirectory,
      workspaceContext?.additionalDirectories ?? [],
    )
  ) {
    return null;
  }
  return resolvedTarget;
}

function isSameNormalizedPath(leftPath: string, rightPath: string): boolean {
  const left = resolveRealPathOrAncestor(leftPath);
  const right = resolveRealPathOrAncestor(rightPath);
  return process.platform === "win32"
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

function isSafeAutonomousWorkspaceDelete(
  segment: string,
  workspaceContext?: WorkspaceContainmentContext,
): boolean {
  const workingDirectory = workspaceContext?.workingDirectory?.trim() ?? "";
  if (workingDirectory.length === 0) {
    return false;
  }
  const trimmed = segment.trim();
  const match = SAFE_DELETE_HEAD_PATTERN.exec(trimmed);
  if (!match?.[1]) {
    return false;
  }
  if (
    RECURSIVE_DELETE_FLAG_PATTERN.test(match[1]) ||
    hasUnsafeCommandSubstitution(trimmed) ||
    hasUnsafeRedirectionOutsideQuotes(trimmed) ||
    touchesSensitivePath(trimmed, []) !== null
  ) {
    return false;
  }
  const tokens = splitShellArgsPreservingQuotes(match[1].trim());
  const targetPaths: string[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    const lowered = token.toLowerCase();
    if (lowered === "-erroraction" || lowered === "-ea" || lowered === "-warningaction") {
      index += 1;
      continue;
    }
    if (
      lowered === "-force" ||
      lowered === "-f" ||
      lowered === "-path" ||
      lowered === "-literalpath" ||
      lowered === "--" ||
      lowered === "/f" ||
      lowered === "/q"
    ) {
      continue;
    }
    if (lowered.startsWith("-")) {
      return false;
    }
    for (const part of splitCommaPathsPreservingQuotes(token)) {
      if (/[*?[\]]/.test(part) || GIT_METADATA_PATH_PATTERN.test(part)) {
        return false;
      }
      targetPaths.push(part);
    }
  }
  if (targetPaths.length === 0) {
    return false;
  }
  const baseDirectory = workspaceContext?.effectiveWorkingDirectory ?? workingDirectory;
  const allRoots = [workingDirectory, ...(workspaceContext?.additionalDirectories ?? [])].filter(
    (entry) => entry.length > 0,
  );
  for (const rawTarget of targetPaths) {
    const resolvedTarget = resolveTargetAgainstBase(rawTarget, baseDirectory);
    if (!isInsideWorkspace(resolvedTarget, workingDirectory, workspaceContext?.additionalDirectories ?? [])) {
      return false;
    }
    if (allRoots.some((root) => isSameNormalizedPath(resolvedTarget, root))) {
      return false;
    }
    if (GIT_METADATA_PATH_PATTERN.test(resolvedTarget) || touchesSensitivePath("", [resolvedTarget]) !== null) {
      return false;
    }
  }
  return true;
}

function isSafeAutonomousWorkspaceFileOp(
  segment: string,
  workspaceContext?: WorkspaceContainmentContext,
): boolean {
  const workingDirectory = workspaceContext?.workingDirectory?.trim() ?? "";
  if (workingDirectory.length === 0) {
    return false;
  }
  const trimmed = segment.trim();
  const match = SAFE_FILE_OP_HEAD_PATTERN.exec(trimmed);
  if (!match?.[1]) {
    return false;
  }
  if (
    hasUnsafeCommandSubstitution(trimmed) ||
    hasUnsafeRedirectionOutsideQuotes(trimmed) ||
    touchesSensitivePath(trimmed, []) !== null
  ) {
    return false;
  }
  const tokens = splitShellArgsPreservingQuotes(match[1].trim());
  const baseDirectory = workspaceContext?.effectiveWorkingDirectory ?? workingDirectory;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    const lowered = token.toLowerCase();
    if (
      lowered === "-itemtype" ||
      lowered === "-type" ||
      lowered === "-name" ||
      lowered === "-value" ||
      lowered === "-newname" ||
      lowered === "-erroraction" ||
      lowered === "-ea"
    ) {
      index += 1;
      continue;
    }
    if (lowered.startsWith("-")) {
      continue;
    }
    for (const part of splitCommaPathsPreservingQuotes(token)) {
      if (GIT_METADATA_PATH_PATTERN.test(part)) {
        return false;
      }
      const looksLikePath =
        part.includes("/") || part.includes("\\") || part.startsWith(".") || isAbsolute(part);
      if (!looksLikePath) {
        continue;
      }
      const resolvedTarget = resolveTargetAgainstBase(part, baseDirectory);
      if (!isInsideWorkspace(resolvedTarget, workingDirectory, workspaceContext?.additionalDirectories ?? [])) {
        return false;
      }
    }
  }
  return true;
}

function unquoteShellToken(rawToken: string): string {
  const trimmed = rawToken.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function areDirectoriesInsideWorkspace(
  directories: readonly string[],
  context?: WorkspaceContainmentContext,
): boolean {
  if (directories.length === 0) {
    return true;
  }
  const workingDirectory = context?.workingDirectory?.trim() ?? "";
  if (workingDirectory.length === 0) {
    return true;
  }
  const additionalDirectories = context?.additionalDirectories ?? [];
  let currentDirectory = workingDirectory;
  for (const rawDirectory of directories) {
    const cleaned = unquoteShellToken(rawDirectory);
    if (cleaned.length === 0) {
      return false;
    }
    const normalized = normalizePlatformPath(cleaned, currentDirectory);
    const nextDirectory = isAbsolute(normalized)
      ? normalized
      : resolve(currentDirectory, normalized);
    if (!isInsideWorkspace(nextDirectory, workingDirectory, additionalDirectories)) {
      return false;
    }
    currentDirectory = nextDirectory;
  }
  return true;
}

function stripSafeGitLeadingFlags(segment: string): {
  command: string;
  directories: string[];
} {
  const trimmed = segment.trim();
  const gitHeadMatch = /^git\s+([\s\S]+)$/i.exec(trimmed);
  if (!gitHeadMatch?.[1]) {
    return { command: trimmed, directories: [] };
  }
  let rest = gitHeadMatch[1].trimStart();
  let strippedAny = false;
  const directories: string[] = [];
  while (rest.length > 0) {
    // Only strip read-safe global flags (--no-pager, -P, -C <path>). Never strip -c (can execute pager/alias).
    const noArgMatch = /^(?:--no-pager|-P)(?=\s+|$)/.exec(rest);
    if (noArgMatch) {
      rest = rest.slice(noArgMatch[0].length).trimStart();
      strippedAny = true;
      continue;
    }
    const dirFlagMatch = /^-C\s+("[^"]*"|'[^']*'|\S+)(?=\s+|$)/.exec(rest);
    if (dirFlagMatch?.[1]) {
      directories.push(dirFlagMatch[1]);
      rest = rest.slice(dirFlagMatch[0].length).trimStart();
      strippedAny = true;
      continue;
    }
    break;
  }
  return {
    command: strippedAny && rest.length > 0 ? `git ${rest}` : trimmed,
    directories,
  };
}

function isSafeScriptName(
  rawName: string,
  strictness: AutoApprovalStrictness = "balanced",
): boolean {
  const lowered = rawName.toLowerCase();
  if (SAFE_SCRIPT_RUN_NAMES.has(lowered)) {
    return true;
  }
  if (strictness === "autonomous" && AUTONOMOUS_SAFE_SCRIPT_RUN_NAMES.has(lowered)) {
    return true;
  }
  const allowedPrefixes =
    strictness === "autonomous"
      ? [...SAFE_SCRIPT_RUN_PREFIXES, ...AUTONOMOUS_SAFE_SCRIPT_RUN_PREFIXES]
      : SAFE_SCRIPT_RUN_PREFIXES;
  return allowedPrefixes.some((prefix) => {
    if (!lowered.startsWith(prefix)) {
      return false;
    }
    const rest = lowered.slice(prefix.length);
    return rest.length > 0 && /^[a-z0-9:_-]+$/.test(rest);
  });
}

function stripLeadingPackageDirFlags(argsText: string): {
  rest: string;
  directories: string[];
} {
  let rest = argsText.trimStart();
  const directories: string[] = [];
  while (rest.length > 0) {
    const match = /^(?:--cwd|--prefix|--dir|-C)(?:=|\s+)("[^"]*"|'[^']*'|\S+)(?=\s+|$)/i.exec(
      rest,
    );
    if (!match?.[1]) {
      break;
    }
    directories.push(match[1]);
    rest = rest.slice(match[0].length).trimStart();
  }
  return { rest, directories };
}

function extractTrailingPackageDirFlags(argsText: string): string[] {
  const directories: string[] = [];
  const pattern = /(?:^|\s)(?:--cwd|--prefix|--dir)(?:=|\s+)("[^"]*"|'[^']*'|\S+)(?=\s|$)/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(argsText)) !== null) {
    if (match[1]) {
      directories.push(match[1]);
    }
  }
  return directories;
}

function isSafePackageExecSegment(rawSegment: string): boolean {
  const match = /^(?:bunx|npx)\s+(?:--no-install\s+)?([a-z0-9_@/-]+)(?:\s+([\s\S]*))?$/i.exec(
    rawSegment.trim(),
  );
  if (!match?.[1]) {
    return false;
  }
  const tool = match[1].toLowerCase();
  const rest = (match[2] ?? "").trim().toLowerCase();
  if (SAFE_PACKAGE_EXEC_TOOLS.has(tool)) {
    return true;
  }
  if (tool === "prettier" && /^--check(?:\s|$)/.test(rest)) {
    return true;
  }
  if (tool === "vitest" && /^run(?:\s|$)/.test(rest)) {
    return true;
  }
  return false;
}

function isSafeNodeCheckSegment(rawSegment: string): boolean {
  const match = /^node\s+--check(?:\s+([\s\S]*))?$/i.exec(rawSegment.trim());
  if (!match) {
    return false;
  }
  const rest = match[1] ?? "";
  if (rest.trim().length === 0) {
    return false;
  }
  return !NODE_CHECK_UNSAFE_FLAGS_PATTERN.test(rest);
}

function hasUnsafeGitSubcommandFlags(normalizedGit: string): boolean {
  if (/^git\s+grep\b/i.test(normalizedGit)) {
    return GIT_GREP_UNSAFE_FLAGS_PATTERN.test(normalizedGit);
  }
  if (/^git\s+(?:diff|show|log)\b/i.test(normalizedGit)) {
    return GIT_DIFF_UNSAFE_FLAGS_PATTERN.test(normalizedGit);
  }
  if (/^git\s+switch\b/i.test(normalizedGit)) {
    return GIT_SWITCH_UNSAFE_FLAGS_PATTERN.test(normalizedGit);
  }
  if (/^git\s+checkout\b/i.test(normalizedGit)) {
    return /(?:^|\s)(?:-B|-f|--force)(?=\s|$)/.test(normalizedGit);
  }
  return false;
}

function isSafeGitSwitchSegment(normalizedGit: string): boolean {
  if (!/^git\s+switch\b/i.test(normalizedGit)) {
    return false;
  }
  return !GIT_SWITCH_UNSAFE_FLAGS_PATTERN.test(normalizedGit);
}

function isSafeScriptRunSegment(
  rawSegment: string,
  strictness: AutoApprovalStrictness = "balanced",
  workspaceContext?: WorkspaceContainmentContext,
): boolean {
  const pmMatch = /^(bun|npm|pnpm|yarn)\s+([\s\S]+)$/i.exec(rawSegment.trim());
  if (pmMatch?.[2]) {
    const firstPass = stripLeadingPackageDirFlags(pmMatch[2]);
    const runPrefix = /^run\s+([\s\S]+)$/i.exec(firstPass.rest);
    if (runPrefix?.[1]) {
      const secondPass = stripLeadingPackageDirFlags(runPrefix[1]);
      const scriptMatch = /^([a-z0-9:_-]+)(?:\s+([\s\S]*))?$/i.exec(secondPass.rest);
      if (scriptMatch?.[1] && isSafeScriptName(scriptMatch[1], strictness)) {
        const trailingDirectories = scriptMatch[2]
          ? extractTrailingPackageDirFlags(scriptMatch[2])
          : [];
        const allDirectories = [
          ...firstPass.directories,
          ...secondPass.directories,
          ...trailingDirectories,
        ];
        return areDirectoriesInsideWorkspace(allDirectories, workspaceContext);
      }
    }
  }
  const lowered = rawSegment.trim().toLowerCase();
  if (
    /^batten\s+session\s+operate\s+\S+\s+(?:status|sync_context)(?:\s|$)/i.test(lowered) ||
    /^bun\s+(?:run\s+)?["']?[^\s"']*apps[\\/]cli[\\/]src[\\/]main\.ts["']?\s+session\s+(?:list|read)(?:\s|$)/i.test(lowered) ||
    /^bun\s+(?:run\s+)?["']?[^\s"']*apps[\\/]cli[\\/]src[\\/]main\.ts["']?\s+session\s+operate\s+\S+\s+(?:status|sync_context)(?:\s|$)/i.test(lowered)
  ) {
    return true;
  }
  const uvMatch = /^uv\s+run\s+(?:--no-project\s+)?([a-z0-9_.-]+)(?:\s+(.*))?$/i.exec(lowered);
  if (uvMatch?.[1]) {
    const tool = uvMatch[1].toLowerCase();
    const rest = (uvMatch[2] ?? "").trim().toLowerCase();
    if (SAFE_UV_SUBCOMMANDS.has(tool)) {
      return true;
    }
    if ((tool === "python" || tool === "python3") && /^-(?:m\s+pytest)\b/.test(rest)) {
      return true;
    }
  }
  return false;
}

function matchesSafePrefix(lowered: string, strictness: AutoApprovalStrictness): boolean {
  const matchesBase = SAFE_SHELL_PREFIXES.some((prefix) => {
    if (strictness === "cautious" && CAUTIOUS_MUTATING_GIT_PREFIXES.has(prefix)) {
      return false;
    }
    return lowered === prefix || lowered.startsWith(`${prefix} `);
  });
  if (matchesBase) {
    return true;
  }
  if (strictness === "autonomous") {
    return AUTONOMOUS_SAFE_SHELL_PREFIXES.some(
      (prefix) => lowered === prefix || lowered.startsWith(`${prefix} `),
    );
  }
  return false;
}

function readBalancedBlock(
  text: string,
  startIndex: number,
  openChar: string,
  closeChar: string,
): { inner: string; endIndex: number } | null {
  if (text[startIndex] !== openChar) {
    return null;
  }
  let depth = 0;
  let inSingleQuote = false;
  let inDoubleQuote = false;
  for (let index = startIndex; index < text.length; index += 1) {
    const character = text[index]!;
    const previousChar = text[index - 1] ?? "";
    if (character === "'" && !inDoubleQuote && previousChar !== "\\") {
      inSingleQuote = !inSingleQuote;
      continue;
    }
    if (character === '"' && !inSingleQuote && previousChar !== "\\") {
      inDoubleQuote = !inDoubleQuote;
      continue;
    }
    if (inSingleQuote || inDoubleQuote) {
      continue;
    }
    if (character === openChar) {
      depth += 1;
    } else if (character === closeChar) {
      depth -= 1;
      if (depth === 0) {
        return { inner: text.slice(startIndex + 1, index), endIndex: index };
      }
    }
  }
  return null;
}

function skipWhitespace(text: string, startIndex: number): number {
  let cursor = startIndex;
  while (cursor < text.length && /\s/.test(text[cursor]!)) {
    cursor += 1;
  }
  return cursor;
}

function areAllSegmentsSafe(
  body: string,
  strictness: AutoApprovalStrictness,
  workspaceContext: WorkspaceContainmentContext | undefined,
  depth: number,
): boolean {
  const segments = splitTopLevelShellSegments(body);
  if (segments.length === 0) {
    return false;
  }
  return segments.every((segment) =>
    isSafeShellSegment(segment, strictness, workspaceContext, depth),
  );
}

function flattenPsControlFlowSegments(rawBody: string, depth: number): string[] {
  const flattened: string[] = [];
  for (const child of splitTopLevelShellSegments(rawBody)) {
    const nested = extractPsControlFlowInnerSegments(child, depth + 1);
    if (nested) {
      flattened.push(...nested);
    } else {
      flattened.push(child);
    }
  }
  return flattened;
}

function extractPsControlFlowInnerSegments(segment: string, depth = 0): string[] | null {
  if (depth >= 4) {
    return null;
  }
  const trimmed = segment.trim();

  const foreachKeyword = /^foreach\b/i.exec(trimmed);
  if (foreachKeyword) {
    const headerStart = skipWhitespace(trimmed, foreachKeyword[0].length);
    const header = readBalancedBlock(trimmed, headerStart, "(", ")");
    if (!header) {
      return null;
    }
    const bodyStart = skipWhitespace(trimmed, header.endIndex + 1);
    const body = readBalancedBlock(trimmed, bodyStart, "{", "}");
    if (!body || trimmed.slice(body.endIndex + 1).trim().length > 0) {
      return null;
    }
    return flattenPsControlFlowSegments(body.inner, depth);
  }

  const ifKeyword = /^if\b/i.exec(trimmed);
  if (!ifKeyword) {
    return null;
  }
  const collected: string[] = [];
  let cursor = skipWhitespace(trimmed, ifKeyword[0].length);
  const condition = readBalancedBlock(trimmed, cursor, "(", ")");
  if (!condition) {
    return null;
  }
  collected.push(...flattenPsControlFlowSegments(condition.inner, depth));
  cursor = skipWhitespace(trimmed, condition.endIndex + 1);
  const thenBody = readBalancedBlock(trimmed, cursor, "{", "}");
  if (!thenBody) {
    return null;
  }
  collected.push(...flattenPsControlFlowSegments(thenBody.inner, depth));
  cursor = skipWhitespace(trimmed, thenBody.endIndex + 1);
  while (cursor < trimmed.length) {
    const rest = trimmed.slice(cursor);
    const elseifKeyword = /^elseif\b/i.exec(rest);
    if (elseifKeyword) {
      const nextCondStart = skipWhitespace(trimmed, cursor + elseifKeyword[0].length);
      const nextCond = readBalancedBlock(trimmed, nextCondStart, "(", ")");
      if (!nextCond) {
        return null;
      }
      collected.push(...flattenPsControlFlowSegments(nextCond.inner, depth));
      const nextBodyStart = skipWhitespace(trimmed, nextCond.endIndex + 1);
      const nextBody = readBalancedBlock(trimmed, nextBodyStart, "{", "}");
      if (!nextBody) {
        return null;
      }
      collected.push(...flattenPsControlFlowSegments(nextBody.inner, depth));
      cursor = skipWhitespace(trimmed, nextBody.endIndex + 1);
      continue;
    }
    const elseKeyword = /^else\b/i.exec(rest);
    if (elseKeyword) {
      const elseBodyStart = skipWhitespace(trimmed, cursor + elseKeyword[0].length);
      const elseBody = readBalancedBlock(trimmed, elseBodyStart, "{", "}");
      if (!elseBody || trimmed.slice(elseBody.endIndex + 1).trim().length > 0) {
        return null;
      }
      collected.push(...flattenPsControlFlowSegments(elseBody.inner, depth));
      return collected;
    }
    return null;
  }
  return collected;
}

function isSafePsControlFlowSegment(
  segment: string,
  strictness: AutoApprovalStrictness,
  workspaceContext: WorkspaceContainmentContext | undefined,
  depth: number,
): boolean {
  if (depth >= 4) {
    return false;
  }
  const trimmed = segment.trim();
  if (
    hasUnsafeCommandSubstitution(trimmed) ||
    hasUnsafeRedirectionOutsideQuotes(trimmed) ||
    touchesSensitivePath(trimmed, []) !== null ||
    EXFILTRATION_PATTERN.test(trimmed) ||
    PIPE_TO_SHELL_PATTERN.test(trimmed) ||
    NON_DELETE_DESTRUCTIVE_PATTERN.test(trimmed)
  ) {
    return false;
  }

  const foreachKeyword = /^foreach\b/i.exec(trimmed);
  if (foreachKeyword) {
    const headerStart = skipWhitespace(trimmed, foreachKeyword[0].length);
    const header = readBalancedBlock(trimmed, headerStart, "(", ")");
    if (!header) {
      return false;
    }
    const headerMatch = /^\s*\$[a-z_][a-z0-9_]*\s+in\s+([\s\S]+?)\s*$/i.exec(header.inner);
    if (!headerMatch?.[1] || !SAFE_PS_FOREACH_SOURCE_RE.test(headerMatch[1].trim())) {
      return false;
    }
    const bodyStart = skipWhitespace(trimmed, header.endIndex + 1);
    const body = readBalancedBlock(trimmed, bodyStart, "{", "}");
    if (!body || trimmed.slice(body.endIndex + 1).trim().length > 0) {
      return false;
    }
    return areAllSegmentsSafe(body.inner, strictness, workspaceContext, depth + 1);
  }

  const ifKeyword = /^if\b/i.exec(trimmed);
  if (!ifKeyword) {
    return false;
  }
  let cursor = skipWhitespace(trimmed, ifKeyword[0].length);
  const condition = readBalancedBlock(trimmed, cursor, "(", ")");
  if (!condition || !areAllSegmentsSafe(condition.inner, strictness, workspaceContext, depth + 1)) {
    return false;
  }
  cursor = skipWhitespace(trimmed, condition.endIndex + 1);
  const thenBody = readBalancedBlock(trimmed, cursor, "{", "}");
  if (!thenBody || !areAllSegmentsSafe(thenBody.inner, strictness, workspaceContext, depth + 1)) {
    return false;
  }
  cursor = skipWhitespace(trimmed, thenBody.endIndex + 1);
  while (cursor < trimmed.length) {
    const rest = trimmed.slice(cursor);
    const elseifKeyword = /^elseif\b/i.exec(rest);
    if (elseifKeyword) {
      const nextCondStart = skipWhitespace(trimmed, cursor + elseifKeyword[0].length);
      const nextCond = readBalancedBlock(trimmed, nextCondStart, "(", ")");
      if (
        !nextCond ||
        !areAllSegmentsSafe(nextCond.inner, strictness, workspaceContext, depth + 1)
      ) {
        return false;
      }
      const nextBodyStart = skipWhitespace(trimmed, nextCond.endIndex + 1);
      const nextBody = readBalancedBlock(trimmed, nextBodyStart, "{", "}");
      if (
        !nextBody ||
        !areAllSegmentsSafe(nextBody.inner, strictness, workspaceContext, depth + 1)
      ) {
        return false;
      }
      cursor = skipWhitespace(trimmed, nextBody.endIndex + 1);
      continue;
    }
    const elseKeyword = /^else\b/i.exec(rest);
    if (elseKeyword) {
      const elseBodyStart = skipWhitespace(trimmed, cursor + elseKeyword[0].length);
      const elseBody = readBalancedBlock(trimmed, elseBodyStart, "{", "}");
      if (
        !elseBody ||
        trimmed.slice(elseBody.endIndex + 1).trim().length > 0 ||
        !areAllSegmentsSafe(elseBody.inner, strictness, workspaceContext, depth + 1)
      ) {
        return false;
      }
      return true;
    }
    return false;
  }
  return true;
}

function isSafeShellSegment(
  segment: string,
  strictness: AutoApprovalStrictness = "balanced",
  workspaceContext?: WorkspaceContainmentContext,
  depth = 0,
): boolean {
  const { command: normalizedGit, directories: gitDirectories } = stripSafeGitLeadingFlags(segment);
  if (!areDirectoriesInsideWorkspace(gitDirectories, workspaceContext)) {
    return false;
  }
  const lowered = normalizedGit.trim().toLowerCase();
  if (lowered.length === 0) {
    return true;
  }
  if (hasUnsafeCommandSubstitution(normalizedGit)) {
    return false;
  }
  if (hasUnsafeRedirectionOutsideQuotes(normalizedGit)) {
    return false;
  }
  if (/^git\s+branch\b.*\s-d\b/i.test(normalizedGit)) {
    return false;
  }
  if (hasUnsafeGitSubcommandFlags(normalizedGit)) {
    return false;
  }
  if (isSafeNodeCheckSegment(normalizedGit)) {
    return true;
  }
  if (isSafePackageExecSegment(normalizedGit)) {
    return true;
  }
  if (strictness === "autonomous") {
    if (isSafeGitSwitchSegment(normalizedGit)) {
      return true;
    }
    if (isSafeAutonomousWorkspaceDelete(normalizedGit, workspaceContext)) {
      return true;
    }
    if (isSafeAutonomousWorkspaceFileOp(normalizedGit, workspaceContext)) {
      return true;
    }
    if (
      AUTONOMOUS_INLINE_EVAL_PATTERN.test(normalizedGit) &&
      !EXFILTRATION_PATTERN.test(normalizedGit) &&
      !PIPE_TO_SHELL_PATTERN.test(normalizedGit) &&
      !FALLBACK_DESTRUCTIVE_PATTERN.test(normalizedGit) &&
      touchesSensitivePath(normalizedGit, []) === null
    ) {
      return true;
    }
  }
  if (/^find\b/i.test(lowered)) {
    if (/\s-(?:delete|exec|execdir|ok|okdir)\b/i.test(lowered)) {
      return false;
    }
    return true;
  }
  const trimmedNormalized = normalizedGit.trim();
  if (
    SAFE_PS_STANDALONE_LITERAL_RE.test(trimmedNormalized) ||
    SAFE_PS_VAR_ASSIGN_RE.test(trimmedNormalized) ||
    SAFE_PS_ARRAY_LITERAL_RE.test(trimmedNormalized)
  ) {
    return true;
  }
  if (normalizedGit.includes("{") || normalizedGit.includes("}")) {
    if (isSafePsControlFlowSegment(normalizedGit, strictness, workspaceContext, depth)) {
      return true;
    }
    const blocks = extractBraceBlocks(normalizedGit);
    if (blocks.length === 0) {
      return false;
    }
    if (blocks.some((block) => MUTATING_SCRIPTBLOCK_PATTERN.test(block))) {
      return false;
    }
    const baseHead = normalizedGit.slice(0, normalizedGit.indexOf("{")).trim().toLowerCase();
    return matchesSafePrefix(baseHead, strictness);
  }
  if (SAFE_SHELL_EXACT.has(lowered)) {
    if (strictness === "cautious" && lowered === "git stash") {
      return false;
    }
    return true;
  }
  if (workspaceContext?.workingDirectory) {
    const inspectedDelete = inspectDeleteSegment(normalizedGit, {
      workingDirectory: workspaceContext.workingDirectory,
      effectiveWorkingDirectory: workspaceContext.effectiveWorkingDirectory,
      additionalDirectories: workspaceContext.additionalDirectories,
      strictness,
    });
    if (inspectedDelete.kind === "allow") {
      return true;
    }
  }
  if (isSafeScriptRunSegment(normalizedGit, strictness, workspaceContext)) {
    return true;
  }
  return matchesSafePrefix(lowered, strictness);
}

const NON_DELETE_DESTRUCTIVE_PATTERN =
  /\b(?:git\s+reset\s+--hard|git\s+clean\s+-[a-z]*f[a-z]*d|format\s+[a-z]:|mkfs(?:\.[a-z0-9]+)?|dd\s+if=)\b/i;

function inspectDeleteCommandAcrossSegments(
  command: string,
  workingDirectory: string,
  strictness: AutoApprovalStrictness,
  additionalDirectories: string[] = [],
): DeleteInspectionResult {
  const sanitized = stripBenignRedirections(command.trim());
  const segments = splitTopLevelShellSegments(sanitized);
  if (segments.length === 0) {
    return { kind: "not_delete" };
  }
  const workspaceContext: WorkspaceContainmentContext = {
    workingDirectory,
    additionalDirectories,
    effectiveWorkingDirectory: workingDirectory,
  };
  let sawDelete = false;
  let lastAllow: Extract<DeleteInspectionResult, { kind: "allow" }> | null = null;
  for (const segment of segments) {
    const cdTarget = tryResolveSafeCdTarget(segment, workspaceContext);
    if (cdTarget !== null) {
      workspaceContext.effectiveWorkingDirectory = cdTarget;
      continue;
    }
    const candidates = extractPsControlFlowInnerSegments(segment) ?? [segment];
    for (const candidate of candidates) {
      const inspected = inspectDeleteSegment(candidate, {
        workingDirectory,
        effectiveWorkingDirectory: workspaceContext.effectiveWorkingDirectory,
        additionalDirectories,
        strictness,
      });
      if (inspected.kind === "not_delete") {
        continue;
      }
      sawDelete = true;
      if (inspected.kind === "deny_and_continue" || inspected.kind === "ask_user") {
        return inspected;
      }
      lastAllow = inspected;
    }
  }
  if (!sawDelete || !lastAllow) {
    return { kind: "not_delete" };
  }
  return lastAllow;
}

export function analyzeShellCommand(
  command: string,
  workingDirectory = "",
  strictness: AutoApprovalStrictness = "balanced",
  additionalDirectories: string[] = [],
): ShellAnalysisResult {
  const trimmed = command.trim();
  if (trimmed.length === 0) {
    return { verdict: "gray", reason: "Empty shell command." };
  }

  const sensitiveReason = touchesSensitivePath(trimmed, []);
  if (sensitiveReason) {
    return { verdict: "risky", reason: sensitiveReason, ruleId: "sensitive_path" };
  }
  if (PIPE_TO_SHELL_PATTERN.test(trimmed)) {
    return {
      verdict: "risky",
      reason: "Piping remote output or invoking dynamic expressions requires approval.",
      ruleId: "destructive_command",
    };
  }
  if (EXFILTRATION_PATTERN.test(trimmed)) {
    return {
      verdict: "risky",
      reason: "Network upload or outbound request referencing secrets requires approval.",
      ruleId: "one_way_external",
    };
  }
  if (NON_DELETE_DESTRUCTIVE_PATTERN.test(trimmed)) {
    return {
      verdict: "risky",
      reason: "Destructive reset or disk format requires explicit approval.",
      ruleId: "destructive_command",
    };
  }
  const deleteCheck = inspectDeleteCommandAcrossSegments(
    trimmed,
    workingDirectory,
    strictness,
    additionalDirectories,
  );
  if (deleteCheck.kind === "deny_and_continue" || deleteCheck.kind === "ask_user") {
    return {
      verdict: "risky",
      reason: deleteCheck.reason,
      ruleId: deleteCheck.rule,
    };
  }
  if (deleteCheck.kind === "not_delete" && FALLBACK_DESTRUCTIVE_PATTERN.test(trimmed)) {
    return {
      verdict: "risky",
      reason: "Destructive delete, reset, or disk format requires explicit approval.",
      ruleId: "destructive_command",
    };
  }
  for (const candidate of ONE_WAY_COMMAND_PATTERNS) {
    if (candidate.pattern.test(trimmed)) {
      return { verdict: "risky", reason: candidate.reason, ruleId: candidate.rule };
    }
  }

  const sanitized = stripBenignRedirections(trimmed);
  const segments = splitTopLevelShellSegments(sanitized);
  if (segments.length === 0) {
    return { verdict: "gray", reason: "Could not parse shell command segments." };
  }

  const workspaceContext: WorkspaceContainmentContext = {
    workingDirectory,
    additionalDirectories,
    effectiveWorkingDirectory: workingDirectory,
  };
  let allSafe = true;
  for (const segment of segments) {
    const cdTarget = tryResolveSafeCdTarget(segment, workspaceContext);
    if (cdTarget !== null) {
      workspaceContext.effectiveWorkingDirectory = cdTarget;
      continue;
    }
    if (!isSafeShellSegment(segment, strictness, workspaceContext)) {
      allSafe = false;
      break;
    }
  }
  if (allSafe) {
    return {
      verdict: "safe",
      reason: "All shell segments match deterministic safe read, check, or reversible git rules.",
    };
  }
  return {
    verdict: "gray",
    reason: "Command contains operations outside deterministic safe rules.",
  };
}

function isSafeShellCommand(
  command: string,
  strictness: AutoApprovalStrictness = "balanced",
  workspaceContext?: WorkspaceContainmentContext,
): boolean {
  return (
    analyzeShellCommand(
      command,
      workspaceContext?.workingDirectory ?? "",
      strictness,
      workspaceContext?.additionalDirectories ?? [],
    ).verdict === "safe"
  );
}

export function extractAllowCommandPrefix(rawCommand: string): string | null {
  const trimmed = rawCommand.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const segments = splitTopLevelShellSegments(stripBenignRedirections(trimmed));
  if (segments.length !== 1) {
    return null;
  }
  const tokens = segments[0]!
    .split(/\s+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 0);
  if (tokens.length === 0) {
    return null;
  }
  const firstRaw = tokens[0]!.replace(/^['"]|['"]$/g, "");
  const first = firstRaw.split(/[/\\]/).pop()?.toLowerCase() ?? firstRaw.toLowerCase();
  if (GENERIC_SHELL_WRAPPERS.has(first)) {
    return null;
  }
  const second = tokens[1]?.replace(/^['"]|['"]$/g, "").toLowerCase() ?? "";
  if ((first === "node" || first === "python" || first === "python3") && (second === "-e" || second === "-c")) {
    return null;
  }
  if (MULTI_WORD_PREFIX_TOOLS.has(first)) {
    if (second.length === 0 || second.startsWith("-")) {
      return null;
    }
    return `${first} ${second}`;
  }
  return first;
}

export function formatAlwaysAllowRuleLabel(key: string): string {
  if (key.startsWith("prefix:")) {
    return `Allow command prefix: ${key.slice("prefix:".length)}`;
  }
  if (key.startsWith("cmd:")) {
    return `Allow command: ${key.slice("cmd:".length)}`;
  }
  const rulePrefixMatch = /^rule:([^:]+):(prefix|cmd|paths|tool):(.*)$/.exec(key);
  if (rulePrefixMatch) {
    const [, ruleName, kind, value] = rulePrefixMatch;
    return `Allow (${ruleName}): ${kind === "prefix" ? `${value}*` : value}`;
  }
  return key;
}

export class AlwaysAllowRuleValidationError extends Error {
  readonly code = "invalid_rule_key";
}

export class AlwaysAllowRuleNotFoundError extends Error {
  readonly code = "rule_not_found";
}

export function normalizeAlwaysAllowRuleKey(rawKey: string): string {
  if (typeof rawKey !== "string") {
    throw new AlwaysAllowRuleValidationError("Always-allow rule must be a string.");
  }
  const trimmed = rawKey.trim();
  if (trimmed.length === 0 || trimmed.length > 300 || /[\r\n]/.test(trimmed)) {
    throw new AlwaysAllowRuleValidationError(
      "Always-allow rule must be 1-300 characters on a single line.",
    );
  }
  const loweredHead = trimmed.toLowerCase();
  if (loweredHead.startsWith("prefix:")) {
    const suffix = trimmed.slice("prefix:".length).trim().toLowerCase().replace(/\s+/g, " ");
    if (!suffix) {
      throw new AlwaysAllowRuleValidationError("Always-allow rule prefix cannot be empty.");
    }
    return `prefix:${suffix}`;
  }
  if (loweredHead.startsWith("cmd:")) {
    const suffix = trimmed.slice("cmd:".length).trim().toLowerCase();
    if (!suffix) {
      throw new AlwaysAllowRuleValidationError("Always-allow rule command cannot be empty.");
    }
    return `cmd:${suffix}`;
  }
  if (loweredHead.startsWith("tool:")) {
    const suffix = trimmed.slice("tool:".length).trim().toLowerCase();
    if (!suffix) {
      throw new AlwaysAllowRuleValidationError("Always-allow tool rule cannot be empty.");
    }
    if (suffix.includes(":paths:")) {
      const pathsMatch = /^([^:]+):paths:(.+)$/.exec(suffix);
      const toolPart = pathsMatch?.[1]?.trim() ?? "";
      const pathsPart = pathsMatch?.[2]?.trim() ?? "";
      if (!toolPart || !pathsPart) {
        throw new AlwaysAllowRuleValidationError("Invalid tool paths rule format.");
      }
      return `tool:${toolPart}:paths:${pathsPart}`;
    }
    if (suffix.includes(":")) {
      throw new AlwaysAllowRuleValidationError("Invalid tool rule format.");
    }
    return `tool:${suffix}`;
  }
  if (loweredHead.startsWith("rule:")) {
    const ruleMatch = /^rule:([^:]+):(prefix|cmd|paths|tool):(.*)$/i.exec(trimmed);
    if (!ruleMatch) {
      throw new AlwaysAllowRuleValidationError(
        "Invalid rule format. Expected rule:<name>:<prefix|cmd|paths|tool>:<value>.",
      );
    }
    const ruleName = (ruleMatch[1] ?? "").trim().toLowerCase();
    const kind = (ruleMatch[2] ?? "").toLowerCase();
    const rawValue = ruleMatch[3] ?? "";
    const value =
      kind === "prefix"
        ? rawValue.trim().toLowerCase().replace(/\s+/g, " ")
        : rawValue.trim().toLowerCase();
    if (!ruleName || !value) {
      throw new AlwaysAllowRuleValidationError("Rule name and value cannot be empty.");
    }
    return `rule:${ruleName}:${kind}:${value}`;
  }
  if (/^[a-z0-9_-]+:\s*$/i.test(trimmed)) {
    throw new AlwaysAllowRuleValidationError("Always-allow rule value cannot be empty.");
  }
  const extractedPrefix = extractAllowCommandPrefix(trimmed);
  if (extractedPrefix) {
    return `prefix:${extractedPrefix.toLowerCase()}`;
  }
  return `cmd:${trimmed.toLowerCase()}`;
}

export function buildAlwaysAllowKeys(
  input: AutoApprovalInput,
  rule: string | null,
  strictness: AutoApprovalStrictness = "balanced",
): string[] {
  const fallbackKey = buildAllowTaskKey(input, rule);
  if (rule !== null) {
    return [fallbackKey];
  }
  const normalizedCommand = input.command?.trim().toLowerCase() ?? "";
  if (normalizedCommand.length === 0) {
    return [fallbackKey];
  }
  const segments = splitTopLevelShellSegments(stripBenignRedirections(normalizedCommand));
  if (segments.length <= 1) {
    return [fallbackKey];
  }
  const workspaceContext: WorkspaceContainmentContext = {
    workingDirectory: input.workingDirectory,
    additionalDirectories: input.additionalDirectories,
  };
  const nonSafeSegments = segments.filter(
    (segment) => !isSafeShellSegment(segment, strictness, workspaceContext),
  );
  if (nonSafeSegments.length === 0) {
    return [fallbackKey];
  }
  const uniquePrefixes = new Set<string>();
  for (const segment of nonSafeSegments) {
    const prefix = extractAllowCommandPrefix(segment);
    if (!prefix) {
      return [fallbackKey];
    }
    uniquePrefixes.add(prefix);
  }
  if (uniquePrefixes.size === 0 || uniquePrefixes.size > 6) {
    return [fallbackKey];
  }
  return Array.from(uniquePrefixes).map((prefix) => `prefix:${prefix}`);
}

export function buildAllowTaskKey(input: AutoApprovalInput, rule: string | null): string {
  const normalizedCommand = input.command?.trim().toLowerCase() ?? "";
  const commandPrefix = normalizedCommand.length > 0 ? extractAllowCommandPrefix(normalizedCommand) : null;
  const normalizedPaths = (input.targetPaths ?? [])
    .map((entry) => normalizePlatformPath(entry, input.workingDirectory).toLowerCase())
    .sort()
    .join(",");

  if (rule) {
    if (commandPrefix) {
      return `rule:${rule}:prefix:${commandPrefix}`;
    }
    if (normalizedCommand.length > 0) {
      return `rule:${rule}:cmd:${normalizedCommand}`;
    }
    if (normalizedPaths.length > 0) {
      return `rule:${rule}:paths:${normalizedPaths}`;
    }
    return `rule:${rule}:tool:${input.toolName.toLowerCase()}`;
  }
  if (commandPrefix) {
    return `prefix:${commandPrefix}`;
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
  {
    id: "secret_leak",
    label: "Secret & .env leak guard",
    description: "Blocks committing or pushing .env files, private keys, or API keys to GitHub.",
    risk: "one_way",
  },
];

const DEFAULT_CLASSIFIER_TIMEOUT_MS = 8000;

export class AutoApprovalEngine {
  private readonly guardEvaluator: GuardEvaluator | null;
  private readonly maxConsecutiveDenials: number;
  private disabledGuardRules: string[];
  private strictness: AutoApprovalStrictness;
  private readonly classifier: FallbackClassifier | null;
  private readonly classifierTimeoutMs: number;
  private readonly onDecision: ((record: ApprovalDecisionTrace) => void) | null;
  private readonly onAlwaysAllowAdded: ((key: string) => void) | null;
  private readonly onAlwaysAllowChanged: ((keys: string[]) => void) | null;
  private readonly consecutiveDenials = new Map<string, number>();
  private readonly allowedTaskKeys = new Map<string, Set<string>>();
  private readonly alwaysAllowedKeys = new Set<string>();

  constructor(options?: {
    guardEvaluator?: GuardEvaluator | null;
    maxConsecutiveDenials?: number;
    disabledGuardRules?: string[];
    strictness?: AutoApprovalStrictness;
    classifier?: FallbackClassifier | null;
    classifierTimeoutMs?: number;
    onDecision?: ((record: ApprovalDecisionTrace) => void) | null;
    initialAlwaysAllowedKeys?: string[];
    onAlwaysAllowAdded?: ((key: string) => void) | null;
    onAlwaysAllowChanged?: ((keys: string[]) => void) | null;
  }) {
    this.guardEvaluator = options?.guardEvaluator ?? null;
    this.maxConsecutiveDenials = options?.maxConsecutiveDenials ?? 3;
    this.disabledGuardRules = options?.disabledGuardRules ?? [];
    this.strictness = options?.strictness ?? "balanced";
    this.classifier = options?.classifier ?? null;
    this.classifierTimeoutMs = Math.max(
      1,
      options?.classifierTimeoutMs ?? DEFAULT_CLASSIFIER_TIMEOUT_MS,
    );
    this.onDecision = options?.onDecision ?? null;
    this.onAlwaysAllowAdded = options?.onAlwaysAllowAdded ?? null;
    this.onAlwaysAllowChanged = options?.onAlwaysAllowChanged ?? null;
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
  ): Promise<{ outcome: "allow" | "deny_and_continue" | "ask_user"; reason: string } | null> {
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

  private notifyAlwaysAllowChanged(changedKey: string): void {
    if (this.onAlwaysAllowAdded) {
      try {
        this.onAlwaysAllowAdded(changedKey);
      } catch {
        // Persistence errors must never break security decisions.
      }
    }
    if (this.onAlwaysAllowChanged) {
      try {
        this.onAlwaysAllowChanged(this.listAlwaysAllowRules());
      } catch {
        // Persistence errors must never break security decisions.
      }
    }
  }

  allowAlwaysRule(key: string): void {
    if (!key || this.alwaysAllowedKeys.has(key)) {
      return;
    }
    this.alwaysAllowedKeys.add(key);
    this.notifyAlwaysAllowChanged(key);
  }

  allowAlwaysRules(keys: readonly string[]): void {
    for (const key of keys) {
      this.allowAlwaysRule(key);
    }
  }

  addAlwaysAllowRule(rawKey: string): string {
    const normalized = normalizeAlwaysAllowRuleKey(rawKey);
    if (!this.alwaysAllowedKeys.has(normalized)) {
      this.alwaysAllowedKeys.add(normalized);
      this.notifyAlwaysAllowChanged(normalized);
    }
    return normalized;
  }

  updateAlwaysAllowRule(oldKey: string, rawNewKey: string): string {
    const normalizedNew = normalizeAlwaysAllowRuleKey(rawNewKey);
    if (!this.alwaysAllowedKeys.has(oldKey)) {
      throw new AlwaysAllowRuleNotFoundError(`Always-allow rule not found: ${oldKey}`);
    }
    if (oldKey === normalizedNew) {
      return normalizedNew;
    }
    this.alwaysAllowedKeys.delete(oldKey);
    this.alwaysAllowedKeys.add(normalizedNew);
    this.notifyAlwaysAllowChanged(normalizedNew);
    return normalizedNew;
  }

  getAlwaysAllowedKeys(): string[] {
    return Array.from(this.alwaysAllowedKeys);
  }

  listAlwaysAllowRules(): string[] {
    return Array.from(this.alwaysAllowedKeys).sort((left, right) => left.localeCompare(right));
  }

  revokeAlwaysAllowRule(key: string): boolean {
    const removed = this.alwaysAllowedKeys.delete(key);
    if (removed) {
      this.notifyAlwaysAllowChanged(key);
    }
    return removed;
  }

  clearAlwaysAllowRules(): number {
    const count = this.alwaysAllowedKeys.size;
    if (count === 0) {
      return 0;
    }
    this.alwaysAllowedKeys.clear();
    this.notifyAlwaysAllowChanged("*");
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

  getStrictness(): AutoApprovalStrictness {
    return this.strictness;
  }

  setStrictness(strictness: AutoApprovalStrictness): void {
    this.strictness = strictness;
  }

  resetBranch(threadId: string, branchId: string): void {
    const scopeKey = this.branchKey(threadId, branchId);
    this.consecutiveDenials.delete(scopeKey);
    this.allowedTaskKeys.delete(scopeKey);
  }

  private segmentMatchesPrefixAllow(
    segment: string,
    rule: string | null,
    allowedSet: Set<string>,
  ): boolean {
    const prefix = extractAllowCommandPrefix(segment);
    if (!prefix) {
      return false;
    }
    const candidateKeys = rule
      ? [`rule:${rule}:prefix:${prefix}`, `prefix:${prefix}`]
      : [`prefix:${prefix}`];
    return candidateKeys.some((candidate) => allowedSet.has(candidate));
  }

  private isExplicitlyAllowed(input: AutoApprovalInput, rule: string | null): boolean {
    const taskKeys = this.allowedTaskKeys.get(this.branchKey(input.threadId, input.branchId));
    const exactKey = buildAllowTaskKey(input, rule);
    if (this.alwaysAllowedKeys.has(exactKey) || Boolean(taskKeys?.has(exactKey))) {
      return true;
    }

    const normalizedCommand = input.command?.trim().toLowerCase() ?? "";
    if (normalizedCommand.length === 0) {
      return false;
    }

    const legacyCmdKey = rule ? `rule:${rule}:cmd:${normalizedCommand}` : `cmd:${normalizedCommand}`;
    if (this.alwaysAllowedKeys.has(legacyCmdKey) || Boolean(taskKeys?.has(legacyCmdKey))) {
      return true;
    }

    const combinedKeys = new Set<string>(this.alwaysAllowedKeys);
    if (taskKeys) {
      for (const entry of taskKeys) {
        combinedKeys.add(entry);
      }
    }

    const segments = splitTopLevelShellSegments(stripBenignRedirections(normalizedCommand));
    if (segments.length === 0) {
      return false;
    }
    if (segments.length === 1) {
      return this.segmentMatchesPrefixAllow(segments[0]!, rule, combinedKeys);
    }
    // Compound commands match prefix rules only when EVERY segment is either safe or explicitly allowed.
    if (rule !== null) {
      return false;
    }
    const workspaceContext: WorkspaceContainmentContext = {
      workingDirectory: input.workingDirectory,
      additionalDirectories: input.additionalDirectories,
    };
    return segments.every(
      (segment) =>
        isSafeShellSegment(segment, this.strictness, workspaceContext) ||
        this.segmentMatchesPrefixAllow(segment, null, combinedKeys),
    );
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
    const disabledRuleSet = new Set(this.disabledGuardRules);

    // Hard-stop secret leak gate runs before guard allowlists and generic path/publish prompts
    // so `Always allow`, `allow_task`, or `autonomous` never silently stage, commit, or push secrets.
    if (
      !disabledRuleSet.has("secret_leak") &&
      command.length > 0 &&
      /\bgit\b(?:\s+(?:-[^\s]+(?:\s+[^\s-]+)?))*\s+(?:add|commit|push)\b/i.test(command)
    ) {
      const explicitTargetFindings = /\bgit\b[\s\S]*\badd\b/i.test(command)
        ? scanGitCommandTargetsForSecretFiles(command)
        : [];
      const isPushCommand = /\bgit\b(?:\s+(?:-[^\s]+(?:\s+[^\s-]+)?))*\s+push\b/i.test(command);
      const repoScan = isPushCommand
        ? scanGitRepoForSecretLeaks(input.workingDirectory, "outgoing")
        : scanGitRepoForSecretLeaks(input.workingDirectory, "staged");
      const allFindings = [...explicitTargetFindings, ...repoScan.findings];
      if (allFindings.length > 0) {
        return {
          layer: 3,
          outcome: "ask_user",
          risk: "one_way",
          rule: "secret_leak",
          reason: formatSecretLeakMessage(allFindings),
          decidedBy: "guard",
        };
      }
    }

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

    // Step 2: TypeScript Layer 3 fallback (respecting disabledGuardRules).
    if (!disabledRuleSet.has("sensitive_path")) {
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
    }

    for (const candidate of ONE_WAY_COMMAND_PATTERNS) {
      if (disabledRuleSet.has(candidate.rule)) {
        continue;
      }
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

    const deleteInspection =
      command.length > 0 && !disabledRuleSet.has("destructive_command")
        ? inspectDeleteCommandAcrossSegments(
            command,
            input.workingDirectory,
            this.strictness,
            additionalDirectories,
          )
        : ({ kind: "not_delete" } as const);
    if (deleteInspection.kind === "deny_and_continue") {
      return {
        layer: 2,
        outcome: "deny_and_continue",
        risk: "guarded",
        rule: deleteInspection.rule,
        reason: deleteInspection.reason,
        decidedBy: "guard",
      };
    }
    if (deleteInspection.kind === "ask_user") {
      if (this.isExplicitlyAllowed(input, deleteInspection.rule)) {
        this.consecutiveDenials.delete(scopeKey);
        return {
          layer: 1,
          outcome: "allow",
          risk: "reversible",
          rule: deleteInspection.rule,
          reason: "Command previously allowed.",
          decidedBy: "guard",
        };
      }
      return {
        layer: 3,
        outcome: "ask_user",
        risk: "one_way",
        rule: deleteInspection.rule,
        reason: deleteInspection.reason,
        decidedBy: "guard",
      };
    }

    if (
      deleteInspection.kind === "not_delete" &&
      !disabledRuleSet.has("destructive_command") &&
      FALLBACK_DESTRUCTIVE_PATTERN.test(command)
    ) {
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
        reason: "Destructive shell command requires explicit approval.",
        decidedBy: "guard",
      };
    }

    if (
      !disabledRuleSet.has("destructive_command") &&
      PIPE_TO_SHELL_PATTERN.test(command)
    ) {
      return {
        layer: 3,
        outcome: "ask_user",
        risk: "one_way",
        rule: "destructive_command",
        reason: "Piping remote output or invoking dynamic expressions requires explicit approval.",
        decidedBy: "guard",
      };
    }

    if (
      !disabledRuleSet.has("one_way_external") &&
      EXFILTRATION_PATTERN.test(command)
    ) {
      return {
        layer: 3,
        outcome: "ask_user",
        risk: "one_way",
        rule: "one_way_external",
        reason: "Network upload or outbound request referencing secrets requires explicit approval.",
        decidedBy: "guard",
      };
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
      (normalizedTool === "call_mcp_tool" || normalizedTool === "mcp_call") &&
      normalizedMcpTool.length > 0 &&
      READ_ONLY_MCP_TOOLS.has(normalizedMcpTool);
    const isReadOnlyKind =
      normalizedTool !== "call_mcp_tool" &&
      normalizedTool !== "mcp_call" &&
      command.length === 0 &&
      normalizedToolKind.length > 0 &&
      READ_ONLY_TOOL_KINDS.has(normalizedToolKind);

    if (
      READ_ONLY_TOOLS.has(normalizedTool) ||
      UI_SAFE_TOOLS.has(normalizedTool) ||
      isReadOnlyMcpCall ||
      isReadOnlyKind
    ) {
      return {
        layer: 1,
        outcome: "allow",
        risk: "reversible",
        rule: null,
        reason: UI_SAFE_TOOLS.has(normalizedTool)
          ? "UI widget render tool allowed silently."
          : "Read-only tool allowed silently.",
        decidedBy: "guard",
      };
    }

    if (normalizedTool === "message_session" || normalizedTool === "operate_session") {
      const action = (input.crossSessionContext?.action ?? "").trim().toLowerCase();
      const isReadOnlyOperation =
        normalizedTool === "operate_session" &&
        (action === "status" || action === "sync_context");
      if (isReadOnlyOperation) {
        return {
          layer: 1,
          outcome: "allow",
          risk: "reversible",
          rule: null,
          reason: "Read-only cross-session operation allowed silently.",
          decidedBy: "guard",
        };
      }
      if (executionMode === "plan") {
        return {
          layer: 3,
          outcome: "deny_and_continue",
          risk: "guarded",
          rule: "plan_mode",
          reason: "Cross-session writes are blocked in plan mode.",
          decidedBy: "guard",
        };
      }
      if (executionMode === "ask") {
        return {
          layer: 3,
          outcome: "ask_user",
          risk: "guarded",
          rule: "ask_mode",
          reason: `Ask mode requires explicit approval for '${normalizedTool}'.`,
          decidedBy: "guard",
        };
      }
      const targetThreadId = (input.crossSessionContext?.targetThreadId ?? "").trim();
      const mentionedIds = input.crossSessionContext?.mentionedThreadIds ?? [];
      const isMentioned = targetThreadId.length > 0 && mentionedIds.includes(targetThreadId);
      const targetDirectory = (input.crossSessionContext?.targetWorkingDirectory ?? "").trim();
      const sourceDirectory = input.workingDirectory.trim();
      const normalizedTargetDir =
        targetDirectory.length > 0
          ? (process.platform === "win32" ? resolve(targetDirectory).toLowerCase() : resolve(targetDirectory))
          : "";
      const normalizedSourceDir =
        sourceDirectory.length > 0
          ? (process.platform === "win32" ? resolve(sourceDirectory).toLowerCase() : resolve(sourceDirectory))
          : "";
      const isSameProject =
        normalizedTargetDir.length > 0 && normalizedTargetDir === normalizedSourceDir;
      if (isMentioned || isSameProject) {
        this.consecutiveDenials.delete(scopeKey);
        return {
          layer: 1,
          outcome: "allow",
          risk: "reversible",
          rule: isMentioned ? "cross_session_mentioned" : "cross_session_same_project",
          reason: isMentioned
            ? "Cross-session action allowed for user-mentioned session."
            : "Cross-session action allowed inside the same project.",
          decidedBy: "guard",
        };
      }
      return {
        layer: 3,
        outcome: "ask_user",
        risk: "guarded",
        rule: "cross_session_unmentioned",
        reason: "Messaging or modifying an unmentioned session in another project requires approval.",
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

    if (
      command.length > 0 &&
      isSafeShellCommand(command, this.strictness, {
        workingDirectory: input.workingDirectory,
        additionalDirectories,
      })
    ) {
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

    if (this.isExplicitlyAllowed(input, null)) {
      this.consecutiveDenials.delete(scopeKey);
      return {
        layer: 1,
        outcome: "allow",
        risk: "reversible",
        rule: null,
        reason: "Matches a saved always-allow rule.",
        decidedBy: "guard",
      };
    }

    if (
      command.length > 0 &&
      (input.sandboxMode === "workspace-write" || input.sandboxMode === "network-off") &&
      analyzeShellCommand(
        command,
        input.workingDirectory,
        this.strictness,
        additionalDirectories,
      ).verdict !== "risky"
    ) {
      this.consecutiveDenials.delete(scopeKey);
      return {
        layer: 1,
        outcome: "allow",
        risk: "reversible",
        rule: "sandbox_contained",
        reason: `Allowed inside ${input.sandboxMode} workspace sandbox.`,
        decidedBy: "guard",
      };
    }

    // Step 4: Unclassified action -> optional classifier (timeout + fail closed), else cautious default.
    if (this.classifier) {
      let classified: { outcome: "allow" | "deny_and_continue" | "ask_user"; reason: string } | null;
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
      if (classified !== null) {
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
    }

    if (
      deleteInspection.kind === "not_delete" &&
      !disabledRuleSet.has("destructive_command") &&
      FALLBACK_DESTRUCTIVE_PATTERN.test(command)
    ) {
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
