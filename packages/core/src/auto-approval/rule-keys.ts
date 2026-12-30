import type { AutoApprovalStrictness } from "@batten/protocol";
import { normalizePlatformPath } from "../shared/path-containment";
import { splitTopLevelShellSegments, stripBenignRedirections } from "../shared/shell-tokens";
import { isSafeShellSegment } from "./shell-analyzer";
import { GENERIC_SHELL_WRAPPERS, MULTI_WORD_PREFIX_TOOLS } from "./tool-sets";
import {
  AlwaysAllowRuleValidationError,
  type AutoApprovalInput,
  type WorkspaceContainmentContext,
} from "./types";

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
  if (
    (first === "node" || first === "python" || first === "python3") &&
    (second === "-e" || second === "-c")
  ) {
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
  const commandPrefix =
    normalizedCommand.length > 0 ? extractAllowCommandPrefix(normalizedCommand) : null;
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
