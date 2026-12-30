import type { AutoApprovalStrictness } from "@batten/protocol";
import { inspectDeleteSegment, type DeleteInspectionResult } from "../delete-inspector";
import { touchesSensitivePath } from "../shared/path-containment";
import {
  hasUnsafeCommandSubstitution,
  hasUnsafeRedirectionOutsideQuotes,
  splitTopLevelShellSegments,
  stripBenignRedirections,
} from "../shared/shell-tokens";
import {
  extractBraceBlocks,
  extractPsControlFlowInnerSegments,
  isSafePsControlFlowSegment,
  SAFE_PS_ARRAY_LITERAL_RE,
  SAFE_PS_STANDALONE_LITERAL_RE,
  SAFE_PS_VAR_ASSIGN_RE,
} from "./ps-control-flow";
import {
  AUTONOMOUS_INLINE_EVAL_PATTERN,
  AUTONOMOUS_SAFE_SCRIPT_RUN_NAMES,
  AUTONOMOUS_SAFE_SCRIPT_RUN_PREFIXES,
  AUTONOMOUS_SAFE_SHELL_PREFIXES,
  CAUTIOUS_MUTATING_GIT_PREFIXES,
  EXFILTRATION_PATTERN,
  FALLBACK_DESTRUCTIVE_PATTERN,
  GIT_DIFF_UNSAFE_FLAGS_PATTERN,
  GIT_GREP_UNSAFE_FLAGS_PATTERN,
  GIT_SWITCH_UNSAFE_FLAGS_PATTERN,
  MUTATING_SCRIPTBLOCK_PATTERN,
  NODE_CHECK_UNSAFE_FLAGS_PATTERN,
  NON_DELETE_DESTRUCTIVE_PATTERN,
  ONE_WAY_COMMAND_PATTERNS,
  PIPE_TO_SHELL_PATTERN,
  SAFE_PACKAGE_EXEC_TOOLS,
  SAFE_SCRIPT_RUN_NAMES,
  SAFE_SCRIPT_RUN_PREFIXES,
  SAFE_SHELL_EXACT,
  SAFE_SHELL_PREFIXES,
  SAFE_UV_SUBCOMMANDS,
} from "./tool-sets";
import type { ShellAnalysisResult, WorkspaceContainmentContext } from "./types";
import {
  areDirectoriesInsideWorkspace,
  isSafeAutonomousWorkspaceDelete,
  isSafeAutonomousWorkspaceFileOp,
  tryResolveSafeCdTarget,
} from "./workspace-ops";

export function stripSafeGitLeadingFlags(segment: string): {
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

export function isSafeScriptRunSegment(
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

export function isSafeShellSegment(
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
  if (
    hasUnsafeCommandSubstitution(normalizedGit) ||
    hasUnsafeRedirectionOutsideQuotes(normalizedGit) ||
    /^git\s+branch\b.*\s-d\b/i.test(normalizedGit) ||
    hasUnsafeGitSubcommandFlags(normalizedGit)
  ) {
    return false;
  }
  if (isSafeNodeCheckSegment(normalizedGit) || isSafePackageExecSegment(normalizedGit)) {
    return true;
  }
  if (strictness === "autonomous") {
    if (
      isSafeGitSwitchSegment(normalizedGit) ||
      isSafeAutonomousWorkspaceDelete(normalizedGit, workspaceContext) ||
      isSafeAutonomousWorkspaceFileOp(normalizedGit, workspaceContext)
    ) {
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
    return !/\s-(?:delete|exec|execdir|ok|okdir)\b/i.test(lowered);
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
    if (
      isSafePsControlFlowSegment(
        normalizedGit,
        strictness,
        workspaceContext,
        depth,
        isSafeShellSegment,
      )
    ) {
      return true;
    }
    const blocks = extractBraceBlocks(normalizedGit);
    if (blocks.length === 0 || blocks.some((block) => MUTATING_SCRIPTBLOCK_PATTERN.test(block))) {
      return false;
    }
    const baseHead = normalizedGit.slice(0, normalizedGit.indexOf("{")).trim().toLowerCase();
    return matchesSafePrefix(baseHead, strictness);
  }
  if (SAFE_SHELL_EXACT.has(lowered)) {
    return !(strictness === "cautious" && lowered === "git stash");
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

export function inspectDeleteCommandAcrossSegments(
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
  return sawDelete && lastAllow ? lastAllow : { kind: "not_delete" };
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
    return { verdict: "risky", reason: deleteCheck.reason, ruleId: deleteCheck.rule };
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

export function isSafeShellCommand(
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
