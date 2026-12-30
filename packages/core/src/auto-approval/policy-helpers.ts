import { resolve } from "node:path";
import type { ApprovalRisk, AutoApprovalStrictness, ExecutionMode } from "@batten/protocol";
import type { DeleteInspectionResult } from "../delete-inspector";
import {
  formatSecretLeakMessage,
  scanGitCommandTargetsForSecretFiles,
  scanGitRepoForSecretLeaks,
} from "../secret-leak-gate";
import { isInsideWorkspace, touchesSensitivePath } from "../shared/path-containment";
import { splitTopLevelShellSegments, stripBenignRedirections } from "../shared/shell-tokens";
import { buildAllowTaskKey, extractAllowCommandPrefix } from "./rule-keys";
import { isSafeShellSegment } from "./shell-analyzer";
import {
  EXFILTRATION_PATTERN,
  FALLBACK_DESTRUCTIVE_PATTERN,
  ONE_WAY_COMMAND_PATTERNS,
  PIPE_TO_SHELL_PATTERN,
  READ_ONLY_MCP_TOOLS,
  READ_ONLY_TOOL_KINDS,
  READ_ONLY_TOOLS,
  UI_SAFE_TOOLS,
  WRITE_TOOLS,
} from "./tool-sets";
import type {
  AutoApprovalInput,
  AutoApprovalOutcome,
  WorkspaceContainmentContext,
} from "./types";

export function makeOutcome(
  layer: 1 | 2 | 3,
  outcome: "allow" | "deny_and_continue" | "ask_user",
  risk: ApprovalRisk,
  rule: string | null,
  reason: string,
  decidedBy: "guard" | "classifier" = "guard",
): AutoApprovalOutcome {
  return { layer, outcome, risk, rule, reason, decidedBy };
}

export function segmentMatchesPrefixAllow(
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

export function isExplicitlyAllowedMatch(
  input: AutoApprovalInput,
  rule: string | null,
  alwaysAllowedKeys: Set<string>,
  taskKeys: Set<string> | undefined,
  strictness: AutoApprovalStrictness,
): boolean {
  const exactKey = buildAllowTaskKey(input, rule);
  if (alwaysAllowedKeys.has(exactKey) || Boolean(taskKeys?.has(exactKey))) {
    return true;
  }

  const normalizedCommand = input.command?.trim().toLowerCase() ?? "";
  if (normalizedCommand.length === 0) {
    return false;
  }

  const legacyCmdKey = rule ? `rule:${rule}:cmd:${normalizedCommand}` : `cmd:${normalizedCommand}`;
  if (alwaysAllowedKeys.has(legacyCmdKey) || Boolean(taskKeys?.has(legacyCmdKey))) {
    return true;
  }

  const combinedKeys = new Set<string>(alwaysAllowedKeys);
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
    return segmentMatchesPrefixAllow(segments[0]!, rule, combinedKeys);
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
      isSafeShellSegment(segment, strictness, workspaceContext) ||
      segmentMatchesPrefixAllow(segment, null, combinedKeys),
  );
}

export function checkSecretLeakGate(
  command: string,
  workingDirectory: string,
  disabledRuleSet: Set<string>,
): AutoApprovalOutcome | null {
  if (
    disabledRuleSet.has("secret_leak") ||
    command.length === 0 ||
    !/\bgit\b(?:\s+(?:-[^\s]+(?:\s+[^\s-]+)?))*\s+(?:add|commit|push)\b/i.test(command)
  ) {
    return null;
  }
  const explicitTargetFindings = /\bgit\b[\s\S]*\badd\b/i.test(command)
    ? scanGitCommandTargetsForSecretFiles(command)
    : [];
  const isPushCommand = /\bgit\b(?:\s+(?:-[^\s]+(?:\s+[^\s-]+)?))*\s+push\b/i.test(command);
  const repoScan = isPushCommand
    ? scanGitRepoForSecretLeaks(workingDirectory, "outgoing")
    : scanGitRepoForSecretLeaks(workingDirectory, "staged");
  const allFindings = [...explicitTargetFindings, ...repoScan.findings];
  if (allFindings.length === 0) {
    return null;
  }
  return makeOutcome(3, "ask_user", "one_way", "secret_leak", formatSecretLeakMessage(allFindings));
}

export function checkFallbackRiskRules(
  input: AutoApprovalInput,
  command: string,
  targetPaths: string[],
  normalizedTool: string,
  additionalDirectories: string[],
  disabledRuleSet: Set<string>,
  deleteInspection: DeleteInspectionResult,
  allowOrAsk: (rule: string, allowReason: string, askReason: string) => AutoApprovalOutcome,
): AutoApprovalOutcome | null {
  if (!disabledRuleSet.has("sensitive_path")) {
    const sensitiveReason = touchesSensitivePath(command, targetPaths);
    if (sensitiveReason) {
      return allowOrAsk(
        "sensitive_path",
        "Sensitive path access approved for this task branch.",
        sensitiveReason,
      );
    }
  }

  for (const candidate of ONE_WAY_COMMAND_PATTERNS) {
    if (!disabledRuleSet.has(candidate.rule) && candidate.pattern.test(command)) {
      return allowOrAsk(candidate.rule, "Action approved for this task branch.", candidate.reason);
    }
  }

  if (deleteInspection.kind === "deny_and_continue") {
    return makeOutcome(
      2,
      "deny_and_continue",
      "guarded",
      deleteInspection.rule,
      deleteInspection.reason,
    );
  }
  if (deleteInspection.kind === "ask_user") {
    return allowOrAsk(deleteInspection.rule, "Command previously allowed.", deleteInspection.reason);
  }

  if (
    deleteInspection.kind === "not_delete" &&
    !disabledRuleSet.has("destructive_command") &&
    FALLBACK_DESTRUCTIVE_PATTERN.test(command)
  ) {
    return allowOrAsk(
      "destructive_command",
      "Command previously allowed.",
      "Destructive shell command requires explicit approval.",
    );
  }
  if (!disabledRuleSet.has("destructive_command") && PIPE_TO_SHELL_PATTERN.test(command)) {
    return makeOutcome(
      3,
      "ask_user",
      "one_way",
      "destructive_command",
      "Piping remote output or invoking dynamic expressions requires explicit approval.",
    );
  }
  if (!disabledRuleSet.has("one_way_external") && EXFILTRATION_PATTERN.test(command)) {
    return makeOutcome(
      3,
      "ask_user",
      "one_way",
      "one_way_external",
      "Network upload or outbound request referencing secrets requires explicit approval.",
    );
  }

  if (WRITE_TOOLS.has(normalizedTool) && targetPaths.length > 0) {
    const outsidePath = targetPaths.find(
      (targetPath) =>
        !isInsideWorkspace(targetPath, input.workingDirectory, additionalDirectories),
    );
    if (outsidePath) {
      return allowOrAsk(
        "outside_workspace",
        "Outside-workspace access previously allowed.",
        `Write or delete outside workspace root: ${outsidePath}`,
      );
    }
  }
  return null;
}

export function checkReadOnlyOrUiSafeCall(
  input: AutoApprovalInput,
  normalizedTool: string,
  command: string,
): AutoApprovalOutcome | null {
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
    const reason = UI_SAFE_TOOLS.has(normalizedTool)
      ? "UI widget render tool allowed silently."
      : "Read-only tool allowed silently.";
    return makeOutcome(1, "allow", "reversible", null, reason);
  }
  return null;
}

export function evaluateCrossSessionPolicy(
  input: AutoApprovalInput,
  normalizedTool: string,
  executionMode: ExecutionMode,
): { outcome: AutoApprovalOutcome; resetDenials: boolean } {
  const action = (input.crossSessionContext?.action ?? "").trim().toLowerCase();
  const isReadOnlyOperation =
    normalizedTool === "operate_session" &&
    (action === "status" || action === "sync_context");
  if (isReadOnlyOperation) {
    return {
      outcome: makeOutcome(
        1,
        "allow",
        "reversible",
        null,
        "Read-only cross-session operation allowed silently.",
      ),
      resetDenials: false,
    };
  }
  if (executionMode === "plan") {
    return {
      outcome: makeOutcome(
        3,
        "deny_and_continue",
        "guarded",
        "plan_mode",
        "Cross-session writes are blocked in plan mode.",
      ),
      resetDenials: false,
    };
  }
  if (executionMode === "ask") {
    return {
      outcome: makeOutcome(
        3,
        "ask_user",
        "guarded",
        "ask_mode",
        `Ask mode requires explicit approval for '${normalizedTool}'.`,
      ),
      resetDenials: false,
    };
  }
  const targetThreadId = (input.crossSessionContext?.targetThreadId ?? "").trim();
  const mentionedIds = input.crossSessionContext?.mentionedThreadIds ?? [];
  const isMentioned = targetThreadId.length > 0 && mentionedIds.includes(targetThreadId);
  const targetDirectory = (input.crossSessionContext?.targetWorkingDirectory ?? "").trim();
  const sourceDirectory = input.workingDirectory.trim();
  const normalizedTargetDir =
    targetDirectory.length > 0
      ? process.platform === "win32"
        ? resolve(targetDirectory).toLowerCase()
        : resolve(targetDirectory)
      : "";
  const normalizedSourceDir =
    sourceDirectory.length > 0
      ? process.platform === "win32"
        ? resolve(sourceDirectory).toLowerCase()
        : resolve(sourceDirectory)
      : "";
  const isSameProject =
    normalizedTargetDir.length > 0 && normalizedTargetDir === normalizedSourceDir;
  if (isMentioned || isSameProject) {
    return {
      outcome: makeOutcome(
        1,
        "allow",
        "reversible",
        isMentioned ? "cross_session_mentioned" : "cross_session_same_project",
        isMentioned
          ? "Cross-session action allowed for user-mentioned session."
          : "Cross-session action allowed inside the same project.",
      ),
      resetDenials: true,
    };
  }
  return {
    outcome: makeOutcome(
      3,
      "ask_user",
      "guarded",
      "cross_session_unmentioned",
      "Messaging or modifying an unmentioned session in another project requires approval.",
    ),
    resetDenials: false,
  };
}
