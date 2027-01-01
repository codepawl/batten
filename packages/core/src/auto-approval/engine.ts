import type { AutoApprovalStrictness, ExecutionMode } from "@batten/protocol";
import { isInsideWorkspace, touchesSensitivePath } from "../shared/path-containment";
import {
  checkFallbackRiskRules,
  checkReadOnlyOrUiSafeCall,
  checkSecretLeakGate,
  evaluateCrossSessionPolicy,
  isExplicitlyAllowedMatch,
  makeOutcome,
} from "./policy-helpers";
import { normalizeAlwaysAllowRuleKey } from "./rule-keys";
import {
  analyzeShellCommand,
  inspectDeleteCommandAcrossSegments,
  isSafeShellCommand,
} from "./shell-analyzer";
import {
  FALLBACK_DESTRUCTIVE_PATTERN,
  READ_ONLY_MCP_TOOLS,
  READ_ONLY_TOOL_KINDS,
  READ_ONLY_TOOLS,
  UI_SAFE_TOOLS,
  WRITE_TOOLS,
} from "./tool-sets";
import {
  AlwaysAllowRuleNotFoundError,
  type ApprovalDecisionTrace,
  type AutoApprovalInput,
  type AutoApprovalOutcome,
  type FallbackClassifier,
  type GuardEvaluation,
  type GuardEvaluator,
} from "./types";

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

  private isExplicitlyAllowed(input: AutoApprovalInput, rule: string | null): boolean {
    const taskKeys = this.allowedTaskKeys.get(this.branchKey(input.threadId, input.branchId));
    return isExplicitlyAllowedMatch(input, rule, this.alwaysAllowedKeys, taskKeys, this.strictness);
  }

  private recordDenialAndEscalate(
    scopeKey: string,
    rule: string | null,
    reasonText: string,
    decidedBy: "guard" | "classifier",
  ): AutoApprovalOutcome {
    const nextCount = (this.consecutiveDenials.get(scopeKey) ?? 0) + 1;
    this.consecutiveDenials.set(scopeKey, nextCount);
    if (nextCount >= this.maxConsecutiveDenials) {
      return makeOutcome(
        3,
        "ask_user",
        "one_way",
        rule,
        `Escalated after ${nextCount} consecutive denials: ${reasonText}`,
        decidedBy,
      );
    }
    return makeOutcome(2, "deny_and_continue", "guarded", rule, reasonText, decidedBy);
  }

  private allowOrAsk(
    input: AutoApprovalInput,
    scopeKey: string,
    rule: string | null,
    allowReason: string,
    askReason: string,
  ): AutoApprovalOutcome {
    if (this.isExplicitlyAllowed(input, rule)) {
      this.consecutiveDenials.delete(scopeKey);
      return makeOutcome(1, "allow", "reversible", rule, allowReason);
    }
    return makeOutcome(3, "ask_user", "one_way", rule, askReason);
  }

  private async checkGuardEvaluator(
    input: AutoApprovalInput,
    normalizedTool: string,
    command: string,
    targetPaths: string[],
    scopeKey: string,
  ): Promise<AutoApprovalOutcome | null> {
    if (!this.guardEvaluator) {
      return null;
    }
    let guardResult: GuardEvaluation;
    try {
      guardResult = await this.guardEvaluator.check({
        tool: normalizedTool,
        command,
        paths: targetPaths,
        disabledRules: this.disabledGuardRules,
      });
    } catch (guardError) {
      const message = guardError instanceof Error ? guardError.message : String(guardError);
      return makeOutcome(
        3,
        "ask_user",
        "one_way",
        "guard_error",
        `Security guard check failed (${message}). Require explicit approval.`,
      );
    }
    if (guardResult.available && guardResult.action === "deny") {
      const reasonText =
        guardResult.reason ?? `Blocked by Rust guard '${guardResult.rule ?? "unknown"}'.`;
      return this.recordDenialAndEscalate(scopeKey, guardResult.rule, reasonText, "guard");
    }
    if (guardResult.available && guardResult.action === "ask") {
      return this.allowOrAsk(
        input,
        scopeKey,
        guardResult.rule,
        "Previously approved for this task branch.",
        guardResult.reason ?? `Guard '${guardResult.rule ?? "unknown"}' requires approval.`,
      );
    }
    return null;
  }

  private checkSafeAndModeLayers(
    input: AutoApprovalInput,
    normalizedTool: string,
    command: string,
    targetPaths: string[],
    executionMode: ExecutionMode,
    additionalDirectories: string[],
    scopeKey: string,
  ): AutoApprovalOutcome | null {
    const readOnlyOutcome = checkReadOnlyOrUiSafeCall(input, normalizedTool, command);
    if (readOnlyOutcome) {
      return readOnlyOutcome;
    }
    if (normalizedTool === "message_session" || normalizedTool === "operate_session") {
      const result = evaluateCrossSessionPolicy(input, normalizedTool, executionMode);
      if (result.resetDenials) {
        this.consecutiveDenials.delete(scopeKey);
      }
      return result.outcome;
    }
    if (executionMode === "plan") {
      return this.allowOrAsk(
        input,
        scopeKey,
        "plan_mode",
        "Action previously allowed in plan mode.",
        "Plan mode blocks mutations and shell execution without explicit approval.",
      );
    }
    if (executionMode === "ask") {
      return this.allowOrAsk(
        input,
        scopeKey,
        "ask_mode",
        "Action previously allowed in ask mode.",
        `Ask mode requires explicit approval for '${normalizedTool}'.`,
      );
    }
    if (
      WRITE_TOOLS.has(normalizedTool) &&
      targetPaths.length > 0 &&
      targetPaths.every((p) => isInsideWorkspace(p, input.workingDirectory, additionalDirectories))
    ) {
      this.consecutiveDenials.delete(scopeKey);
      return makeOutcome(1, "allow", "reversible", null, "Workspace-contained edit allowed silently.");
    }
    if (
      command.length > 0 &&
      isSafeShellCommand(command, this.strictness, {
        workingDirectory: input.workingDirectory,
        additionalDirectories,
      })
    ) {
      this.consecutiveDenials.delete(scopeKey);
      return makeOutcome(1, "allow", "reversible", null, "Reversible shell command allowed silently.");
    }
    if (this.isExplicitlyAllowed(input, null)) {
      this.consecutiveDenials.delete(scopeKey);
      return makeOutcome(1, "allow", "reversible", null, "Matches a saved always-allow rule.");
    }
    if (
      command.length > 0 &&
      (input.sandboxMode === "workspace-write" || input.sandboxMode === "network-off") &&
      analyzeShellCommand(command, input.workingDirectory, this.strictness, additionalDirectories)
        .verdict !== "risky"
    ) {
      this.consecutiveDenials.delete(scopeKey);
      return makeOutcome(
        1,
        "allow",
        "reversible",
        "sandbox_contained",
        `Allowed inside ${input.sandboxMode} workspace sandbox.`,
      );
    }
    return null;
  }

  private async runFallbackClassifierLayer(
    input: AutoApprovalInput,
    scopeKey: string,
  ): Promise<AutoApprovalOutcome | null> {
    if (!this.classifier) {
      return null;
    }
    let classified: { outcome: "allow" | "deny_and_continue" | "ask_user"; reason: string } | null;
    try {
      classified = await this.runClassifierWithTimeout(input);
    } catch (classifierError) {
      const message =
        classifierError instanceof Error ? classifierError.message : String(classifierError);
      return makeOutcome(
        3,
        "ask_user",
        "one_way",
        "classifier_error",
        `Fallback classifier failed (${message}). Require explicit approval.`,
        "classifier",
      );
    }
    if (classified === null) {
      return null;
    }
    if (classified.outcome === "allow") {
      this.consecutiveDenials.delete(scopeKey);
      return makeOutcome(2, "allow", "guarded", "classifier", classified.reason, "classifier");
    }
    if (classified.outcome === "deny_and_continue") {
      return this.recordDenialAndEscalate(scopeKey, "classifier", classified.reason, "classifier");
    }
    return makeOutcome(3, "ask_user", "one_way", "classifier", classified.reason, "classifier");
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

    if (input.readOnly === true) {
      const normalizedMcpTool = input.mcpToolName?.trim().toLowerCase() ?? "";
      const normalizedToolKind = input.toolKind?.trim().toLowerCase() ?? "";
      const isReadOnlyMcpCall =
        (normalizedTool === "call_mcp_tool" || normalizedTool === "mcp_call") &&
        normalizedMcpTool.length > 0 &&
        READ_ONLY_MCP_TOOLS.has(normalizedMcpTool);
      const isReadOnlyKind =
        normalizedTool !== "call_mcp_tool" &&
        normalizedTool !== "mcp_call" &&
        normalizedTool !== "bash" &&
        !WRITE_TOOLS.has(normalizedTool) &&
        !UI_SAFE_TOOLS.has(normalizedTool) &&
        command.length === 0 &&
        normalizedToolKind.length > 0 &&
        READ_ONLY_TOOL_KINDS.has(normalizedToolKind);

      if (READ_ONLY_TOOLS.has(normalizedTool) || isReadOnlyMcpCall || isReadOnlyKind) {
        if (!disabledRuleSet.has("sensitive_path")) {
          const sensitiveReason = touchesSensitivePath(command, targetPaths);
          if (sensitiveReason) {
            return makeOutcome(2, "deny_and_continue", "guarded", "sensitive_path", sensitiveReason);
          }
        }
        return makeOutcome(1, "allow", "reversible", null, "Read-only tool allowed silently.");
      }

      return makeOutcome(
        2,
        "deny_and_continue",
        "guarded",
        "read_only_mode",
        "Read-only audit mode blocks mutations and shell execution.",
      );
    }

    const secretLeakOutcome = checkSecretLeakGate(command, input.workingDirectory, disabledRuleSet);
    if (secretLeakOutcome) {
      return secretLeakOutcome;
    }
    const guardOutcome = await this.checkGuardEvaluator(
      input,
      normalizedTool,
      command,
      targetPaths,
      scopeKey,
    );
    if (guardOutcome) {
      return guardOutcome;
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

    const fallbackRiskOutcome = checkFallbackRiskRules(
      input,
      command,
      targetPaths,
      normalizedTool,
      additionalDirectories,
      disabledRuleSet,
      deleteInspection,
      (rule, allowReason, askReason) =>
        this.allowOrAsk(input, scopeKey, rule, allowReason, askReason),
    );
    if (fallbackRiskOutcome) {
      return fallbackRiskOutcome;
    }

    const safeOrModeOutcome = this.checkSafeAndModeLayers(
      input,
      normalizedTool,
      command,
      targetPaths,
      executionMode,
      additionalDirectories,
      scopeKey,
    );
    if (safeOrModeOutcome) {
      return safeOrModeOutcome;
    }

    const classifierOutcome = await this.runFallbackClassifierLayer(input, scopeKey);
    if (classifierOutcome) {
      return classifierOutcome;
    }

    if (
      deleteInspection.kind === "not_delete" &&
      !disabledRuleSet.has("destructive_command") &&
      FALLBACK_DESTRUCTIVE_PATTERN.test(command)
    ) {
      if (this.isExplicitlyAllowed(input, "destructive_command")) {
        this.consecutiveDenials.delete(scopeKey);
        return makeOutcome(1, "allow", "reversible", "destructive_command", "Command previously allowed.");
      }
      return makeOutcome(
        3,
        "ask_user",
        "one_way",
        "destructive_command",
        "Unclassified destructive shell command requires approval.",
        "classifier",
      );
    }

    if (this.isExplicitlyAllowed(input, "unclassified")) {
      this.consecutiveDenials.delete(scopeKey);
      return makeOutcome(1, "allow", "reversible", "unclassified", "Action previously allowed.");
    }

    return makeOutcome(
      3,
      "ask_user",
      "one_way",
      "unclassified",
      `Unclassified action '${normalizedTool}' requires explicit approval.`,
      "classifier",
    );
  }
}
