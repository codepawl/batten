import type {
  ApprovalRisk,
  AutoApprovalStrictness,
  EffectiveSandboxMode,
  ExecutionMode,
} from "@batten/protocol";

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
  readOnly?: boolean;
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

export interface ShellAnalysisResult {
  verdict: "safe" | "gray" | "risky";
  reason: string;
  ruleId?: string;
}

export interface WorkspaceContainmentContext {
  workingDirectory?: string;
  additionalDirectories?: string[];
  effectiveWorkingDirectory?: string;
}

export type SafeSegmentChecker = (
  segment: string,
  strictness: AutoApprovalStrictness,
  workspaceContext: WorkspaceContainmentContext | undefined,
  depth: number,
) => boolean;

export class AlwaysAllowRuleValidationError extends Error {
  readonly code = "invalid_rule_key";
}

export class AlwaysAllowRuleNotFoundError extends Error {
  readonly code = "rule_not_found";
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
