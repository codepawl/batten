export const SHELL_LANGS = new Set([
  "bash",
  "sh",
  "zsh",
  "shell",
  "shellscript",
  "powershell",
  "pwsh",
  "ps1",
  "cmd",
  "bat",
  "dos",
  "console",
  "terminal",
]);

const UNLABELLED_LANGS = new Set(["", "text", "plaintext", "plain", "txt"]);

const KNOWN_CLI_PREFIXES = new Set([
  "uv",
  "bun",
  "bunx",
  "npm",
  "npx",
  "pnpm",
  "yarn",
  "git",
  "gh",
  "python",
  "python3",
  "py",
  "pip",
  "pip3",
  "cargo",
  "rustc",
  "node",
  "deno",
  "go",
  "docker",
  "docker-compose",
  "kubectl",
  "curl",
  "wget",
  "rg",
  "fd",
  "pytest",
  "make",
  "cmake",
  "ffmpeg",
  "yt-dlp",
  "ssh",
  "scp",
  "rsync",
  "ls",
  "dir",
  "cd",
  "cat",
  "echo",
  "mkdir",
  "rm",
  "cp",
  "mv",
  "chmod",
  "export",
  "set",
  "pwsh",
  "powershell",
  "batten",
  "claude",
  "codex",
  "start",
  "open",
  "winget",
  "brew",
  "apt",
  "apt-get",
]);

const PROMPT_PREFIX_RE = /^(?:PS\s+[^>]+>\s*|PS>\s*|\$\s+|>\s+)/;
const COMMENT_LINE_RE = /^(?:#|\/\/|::|REM\s)/i;

export function stripShellPromptPrefix(line: string): string {
  return line.replace(PROMPT_PREFIX_RE, "");
}

export function normalizeRunnableCommand(rawText: string): string {
  const lines = rawText.replace(/\r\n/g, "\n").split("\n");
  while (lines.length > 0 && !(lines[0] ?? "").trim()) {
    lines.shift();
  }
  while (lines.length > 0 && !(lines[lines.length - 1] ?? "").trim()) {
    lines.pop();
  }
  if (lines.length === 0) {
    return "";
  }
  return lines
    .map((line) => stripShellPromptPrefix(line).trimEnd())
    .join("\n")
    .trim();
}

export function isRunnableCodeBlock(rawText: string, rawLang?: string | null): boolean {
  const normalized = normalizeRunnableCommand(rawText);
  if (!normalized) {
    return false;
  }
  const nonEmptyLines = normalized
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const firstCommandLine = nonEmptyLines.find((line) => !COMMENT_LINE_RE.test(line));
  if (!firstCommandLine) {
    return false;
  }

  const lang = (rawLang ?? "").trim().toLowerCase();
  if (SHELL_LANGS.has(lang)) {
    return true;
  }
  if (!UNLABELLED_LANGS.has(lang)) {
    return false;
  }

  if (nonEmptyLines.length > 3) {
    return false;
  }

  if (firstCommandLine.startsWith("./") || firstCommandLine.startsWith(".\\")) {
    return true;
  }

  const firstToken = firstCommandLine.split(/\s+/)[0]?.toLowerCase() ?? "";
  if (!firstToken) {
    return false;
  }
  return KNOWN_CLI_PREFIXES.has(firstToken);
}
