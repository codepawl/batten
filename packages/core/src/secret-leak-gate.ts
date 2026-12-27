import { existsSync } from "node:fs";
import { basename } from "node:path";

export interface SecretFinding {
  kind:
    | "secret_file"
    | "openai_key"
    | "anthropic_key"
    | "openrouter_key"
    | "github_token"
    | "aws_access_key"
    | "google_api_key"
    | "slack_token"
    | "stripe_live_key"
    | "private_key"
    | "generic_secret";
  label: string;
  filePath: string;
  redactedPreview: string;
}

export interface SecretLeakScanResult {
  safe: boolean;
  findings: SecretFinding[];
}

const decoder = new TextDecoder();

const SAFE_ENV_FILENAMES = new Set([
  ".env.example",
  ".env.sample",
  ".env.template",
  ".env.dist",
]);

const SENSITIVE_FILENAMES = new Set([
  "secrets.env",
  ".secrets.key",
  ".npmrc",
  ".pypirc",
  ".netrc",
  "id_rsa",
  "id_ed25519",
  "id_ecdsa",
  "id_dsa",
  "credentials.json",
]);

const SENSITIVE_EXTENSIONS = [".pem", ".p12", ".pfx", ".jks", ".keystore"];

export const SECRET_VALUE_PATTERNS: Array<{
  kind: SecretFinding["kind"];
  label: string;
  pattern: RegExp;
}> = [
  {
    kind: "private_key",
    label: "Private key block",
    pattern: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/,
  },
  {
    kind: "anthropic_key",
    label: "Anthropic API key",
    pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/,
  },
  {
    kind: "openrouter_key",
    label: "OpenRouter API key",
    pattern: /\bsk-or-v1-[A-Za-z0-9]{20,}\b/,
  },
  {
    kind: "stripe_live_key",
    label: "Stripe live key",
    pattern: /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}\b/,
  },
  {
    kind: "openai_key",
    label: "API key (sk-...)",
    pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/,
  },
  {
    kind: "github_token",
    label: "GitHub token",
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/,
  },
  {
    kind: "aws_access_key",
    label: "AWS access key",
    pattern: /\bAKIA[0-9A-Z]{16}\b/,
  },
  {
    kind: "google_api_key",
    label: "Google API key",
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/,
  },
  {
    kind: "slack_token",
    label: "Slack token",
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/,
  },
];

export const GENERIC_SECRET_ASSIGNMENT_RE =
  /(?:api[_-]?key|client[_-]?secret|access[_-]?token|auth[_-]?token|secret[_-]?key|password)\s*[:=]\s*["']?([A-Za-z0-9_/+=-]{24,})["']?/i;

export const PLACEHOLDER_HINT_RE =
  /(?:your[_-]?|example|placeholder|sample|changeme|dummy|replace[_-]?me|xxxx|<|>|process\.env|import\.meta\.env|\$\{|\$[A-Z_])/i;

function redactSecret(rawValue: string): string {
  const trimmed = rawValue.trim();
  if (trimmed.length <= 6) {
    return "***";
  }
  return `${trimmed.slice(0, 4)}***`;
}

export function isSecretEnvFilePath(filePath: string): boolean {
  const normalized = filePath.trim().replaceAll("\\", "/");
  if (!normalized) {
    return false;
  }
  const baseName = basename(normalized).toLowerCase();
  if (SAFE_ENV_FILENAMES.has(baseName)) {
    return false;
  }
  if (baseName === ".env" || baseName.startsWith(".env.")) {
    return true;
  }
  if (SENSITIVE_FILENAMES.has(baseName)) {
    return true;
  }
  return SENSITIVE_EXTENSIONS.some((extension) => baseName.endsWith(extension));
}

export function scanTextForSecrets(text: string, filePath = "<input>"): SecretFinding[] {
  const findings: SecretFinding[] = [];
  const seenKeys = new Set<string>();
  const lines = text.split(/\r?\n/);

  for (const line of lines) {
    if (line.length === 0) {
      continue;
    }
    let matchedSpecific = false;
    for (const rule of SECRET_VALUE_PATTERNS) {
      const match = rule.pattern.exec(line);
      if (!match?.[0]) {
        continue;
      }
      matchedSpecific = true;
      const preview = rule.kind === "private_key" ? "BEGIN PRIVATE KEY" : redactSecret(match[0]);
      const dedupeKey = `${rule.kind}:${filePath}`;
      if (!seenKeys.has(dedupeKey)) {
        seenKeys.add(dedupeKey);
        findings.push({
          kind: rule.kind,
          label: rule.label,
          filePath,
          redactedPreview: preview,
        });
      }
    }

    if (matchedSpecific || PLACEHOLDER_HINT_RE.test(line)) {
      continue;
    }
    const genericMatch = GENERIC_SECRET_ASSIGNMENT_RE.exec(line);
    if (genericMatch?.[1]) {
      const value = genericMatch[1];
      if (/^([A-Za-z])\1+$/.test(value)) {
        continue;
      }
      const dedupeKey = `generic_secret:${filePath}`;
      if (!seenKeys.has(dedupeKey)) {
        seenKeys.add(dedupeKey);
        findings.push({
          kind: "generic_secret",
          label: "Hardcoded secret assignment",
          filePath,
          redactedPreview: redactSecret(value),
        });
      }
    }
  }

  return findings;
}

function scanUnifiedDiff(diffText: string): SecretFinding[] {
  const findings: SecretFinding[] = [];
  const seenKeys = new Set<string>();
  let currentFile = "<unknown>";

  for (const rawLine of diffText.split(/\r?\n/)) {
    if (rawLine.startsWith("+++ b/")) {
      currentFile = rawLine.slice("+++ b/".length).trim();
      continue;
    }
    if (rawLine.startsWith("+++ ") || !rawLine.startsWith("+")) {
      continue;
    }
    const addedLine = rawLine.slice(1);
    for (const finding of scanTextForSecrets(addedLine, currentFile)) {
      const dedupeKey = `${finding.kind}:${finding.filePath}`;
      if (!seenKeys.has(dedupeKey)) {
        seenKeys.add(dedupeKey);
        findings.push(finding);
      }
    }
  }

  return findings;
}

function runGitRead(repoRoot: string, args: string[]): { exitCode: number; stdout: string } {
  const result = Bun.spawnSync(["git", "-C", repoRoot, ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    exitCode: result.exitCode ?? -1,
    stdout: decoder.decode(result.stdout),
  };
}

function resolveGitRepoRoot(directory: string): string | null {
  if (!directory.trim() || !existsSync(directory)) {
    return null;
  }
  const result = runGitRead(directory, ["rev-parse", "--show-toplevel"]);
  if (result.exitCode !== 0) {
    return null;
  }
  const root = result.stdout.trim();
  return root.length > 0 ? root : null;
}

function resolveOutgoingDiffRange(repoRoot: string): string | null {
  const upstream = runGitRead(repoRoot, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  if (upstream.exitCode === 0 && upstream.stdout.trim()) {
    return `${upstream.stdout.trim()}..HEAD`;
  }
  const branchResult = runGitRead(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const branch = branchResult.stdout.trim();
  if (branch && branch !== "HEAD") {
    const originCheck = runGitRead(repoRoot, ["rev-parse", "--verify", `origin/${branch}`]);
    if (originCheck.exitCode === 0) {
      return `origin/${branch}..HEAD`;
    }
  }
  const headCheck = runGitRead(repoRoot, ["rev-parse", "--verify", "HEAD"]);
  return headCheck.exitCode === 0 ? "HEAD" : null;
}

export function scanGitRepoForSecretLeaks(
  workingDirectory: string,
  mode: "staged" | "outgoing",
): SecretLeakScanResult {
  const repoRoot = resolveGitRepoRoot(workingDirectory);
  if (!repoRoot) {
    return { safe: true, findings: [] };
  }

  const findings: SecretFinding[] = [];
  const seenKeys = new Set<string>();
  const addFinding = (finding: SecretFinding) => {
    const dedupeKey = `${finding.kind}:${finding.filePath}`;
    if (!seenKeys.has(dedupeKey)) {
      seenKeys.add(dedupeKey);
      findings.push(finding);
    }
  };

  let fileNames: string[] = [];
  let diffText = "";

  if (mode === "staged") {
    const nameResult = runGitRead(repoRoot, ["diff", "--cached", "--name-only", "--diff-filter=ACMR"]);
    fileNames = nameResult.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    diffText = runGitRead(repoRoot, ["diff", "--cached", "-U0", "--diff-filter=ACMR"]).stdout;
  } else {
    const range = resolveOutgoingDiffRange(repoRoot);
    if (!range) {
      return { safe: true, findings: [] };
    }
    if (range === "HEAD") {
      // No remote tracking branch yet: inspect all tracked files in HEAD safely.
      const listResult = runGitRead(repoRoot, ["ls-tree", "-r", "--name-only", "HEAD"]);
      fileNames = listResult.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      diffText = runGitRead(repoRoot, ["show", "--format=", "-U0", "--diff-filter=ACMR", "HEAD"]).stdout;
    } else {
      const nameResult = runGitRead(repoRoot, ["diff", "--name-only", "--diff-filter=ACMR", range]);
      fileNames = nameResult.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      diffText = runGitRead(repoRoot, ["diff", "-U0", "--diff-filter=ACMR", range]).stdout;
    }
  }

  for (const filePath of fileNames) {
    if (isSecretEnvFilePath(filePath)) {
      addFinding({
        kind: "secret_file",
        label: "Secret / .env file",
        filePath,
        redactedPreview: basename(filePath),
      });
    }
  }

  for (const finding of scanUnifiedDiff(diffText)) {
    addFinding(finding);
  }

  return {
    safe: findings.length === 0,
    findings,
  };
}

export function scanGitCommandTargetsForSecretFiles(command: string): SecretFinding[] {
  const findings: SecretFinding[] = [];
  const seenFiles = new Set<string>();
  const tokens = command
    .split(/\s+/)
    .map((token) => token.trim().replace(/^["']|["']$/g, ""))
    .filter((token) => token.length > 0 && !token.startsWith("-"));

  for (const token of tokens) {
    if (isSecretEnvFilePath(token) && !seenFiles.has(token)) {
      seenFiles.add(token);
      findings.push({
        kind: "secret_file",
        label: "Secret / .env file",
        filePath: token,
        redactedPreview: basename(token),
      });
    }
  }
  return findings;
}

export function formatSecretLeakMessage(findings: readonly SecretFinding[]): string {
  const previewItems = findings.slice(0, 3).map((finding) =>
    finding.kind === "secret_file"
      ? `${finding.filePath} (.env/secret file)`
      : `${finding.filePath} (${finding.label}: ${finding.redactedPreview})`,
  );
  const extraCount = findings.length - previewItems.length;
  const suffix = extraCount > 0 ? ` (+${extraCount} more)` : "";
  return `Secret leak blocked: ${previewItems.join(", ")}${suffix}. Add .env files to .gitignore and remove API keys before pushing.`;
}
