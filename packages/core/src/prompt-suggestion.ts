export const PROMPT_SUGGESTION_INSTRUCTION =
  "Predict the human user's next message in their own words, under 20 words. Never mimic automatic notifications. If there's no clear follow-up, reply with nothing. Output only the message. Do not use tools.";

const MAX_SUGGESTION_LENGTH = 160;
const MAX_STORED_SUGGESTIONS = 256;

const PURE_SLASH_COMMAND_PATTERN = /^\/[a-z0-9-]+(?:\s|$)/i;
const HAS_LETTER_OR_NUMBER_PATTERN = /[\p{L}\p{N}]/u;

const META_REFUSAL_SET = new Set([
  "empty",
  "(empty)",
  "none",
  "(none)",
  "nothing",
  "n/a",
  "null",
  "no suggestion",
  "no clear follow-up",
  "no follow-up",
  "nothing to suggest",
]);

const META_REFUSAL_PATTERNS: readonly RegExp[] = [
  /^next step isn'?t obvious\b/i,
  /^no clear follow-?up\b/i,
  /^no follow-?up\b/i,
  /^no suggestion\b/i,
  /^nothing to suggest\b/i,
  /^i don'?t have a suggestion\b/i,
  /^there is no (?:clear |obvious )?follow-?up\b/i,
];

const SYSTEM_MIMIC_PATTERNS: readonly RegExp[] = [
  /^delegated task\b/i,
  /^update on pull request #\d+(?:\s*\(|[,:])/i,
  /^\[system note\]/i,
  /^\[batten context bridge\]/i,
  /^no_reply$/i,
];

const ASSISTANT_ROLE_FLIP_PATTERNS: readonly RegExp[] = [
  /\bwould you like me to\b/i,
  /\bdo you want me to\b/i,
  /\byour (?:approval|permission|confirmation)\b/i,
  /\b(?:can|could|would) you approve\b/i,
];

const CLAUSE_PERMISSION_PATTERN =
  /^\s*(?:may|shall|should|can|could) i (?:proceed|continue|go ahead|apply|make|push)\b/i;

export interface CanSuggestPromptInput {
  enabled: boolean;
  finalStatus: "completed" | "cancelled" | "failed";
  promptText: string;
  isScheduled?: boolean;
  isWakeup?: boolean;
  isCrossSession?: boolean;
  isHiddenPrompt?: boolean;
}

export interface FilterPromptSuggestionContext {
  previousPrompt?: string;
  previousHadAttachments?: boolean;
}

export interface StoredPromptSuggestion {
  branchId: string;
  turnId: string | null;
  text: string;
}

export function canSuggestPrompt(input: CanSuggestPromptInput): boolean {
  if (!input.enabled || input.finalStatus !== "completed") {
    return false;
  }
  if (input.isScheduled || input.isWakeup || input.isCrossSession || input.isHiddenPrompt) {
    return false;
  }
  const trimmed = input.promptText.trim();
  if (trimmed.length === 0) {
    return false;
  }
  if (PURE_SLASH_COMMAND_PATTERN.test(trimmed)) {
    return false;
  }
  return true;
}

function stripSingleWrappingQuotes(value: string): string {
  if (value.length < 2) {
    return value;
  }
  const first = value[0];
  const last = value[value.length - 1];
  if (
    (first === "\"" && last === "\"") ||
    (first === "'" && last === "'") ||
    (first === "`" && last === "`")
  ) {
    return value.slice(1, -1).trim();
  }
  return value;
}

export function filterPromptSuggestion(
  rawSuggestion: string,
  context?: FilterPromptSuggestionContext,
): string | null {
  const nonEmptyLines = rawSuggestion
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (nonEmptyLines.length !== 1) {
    return null;
  }

  const candidate = stripSingleWrappingQuotes(nonEmptyLines[0]!);
  if (candidate.length === 0 || candidate.length > MAX_SUGGESTION_LENGTH) {
    return null;
  }
  if (!HAS_LETTER_OR_NUMBER_PATTERN.test(candidate)) {
    return null;
  }

  const lowered = candidate.toLowerCase().replace(/[.!]+$/, "").trim();
  if (META_REFUSAL_SET.has(lowered) || META_REFUSAL_SET.has(candidate.toLowerCase())) {
    return null;
  }
  if (META_REFUSAL_PATTERNS.some((pattern) => pattern.test(candidate))) {
    return null;
  }
  if (SYSTEM_MIMIC_PATTERNS.some((pattern) => pattern.test(candidate))) {
    return null;
  }
  if (ASSISTANT_ROLE_FLIP_PATTERNS.some((pattern) => pattern.test(candidate))) {
    return null;
  }
  const clauses = candidate.split(/[\p{P}\n]+/u);
  if (clauses.some((clause) => CLAUSE_PERMISSION_PATTERN.test(clause))) {
    return null;
  }

  if (context?.previousHadAttachments && context.previousPrompt) {
    const normalizedPrev = context.previousPrompt.trim().toLowerCase();
    if (normalizedPrev.length > 0 && normalizedPrev === candidate.toLowerCase()) {
      return null;
    }
  }

  return candidate;
}

export class PromptSuggestionCoordinator {
  private readonly controllers = new Map<string, AbortController>();
  private readonly stored = new Map<string, StoredPromptSuggestion>();

  set(threadId: string, record: StoredPromptSuggestion | null): void {
    if (!record) {
      this.stored.delete(threadId);
      return;
    }
    if (this.stored.has(threadId)) {
      this.stored.delete(threadId);
    }
    this.stored.set(threadId, record);
    if (this.stored.size > MAX_STORED_SUGGESTIONS) {
      const oldestKey = this.stored.keys().next().value;
      if (oldestKey !== undefined) {
        this.stored.delete(oldestKey);
      }
    }
  }

  get(threadId: string): StoredPromptSuggestion | null {
    return this.stored.get(threadId) ?? null;
  }

  cancel(threadId: string): void {
    const active = this.controllers.get(threadId);
    if (active) {
      active.abort();
      this.controllers.delete(threadId);
    }
    this.stored.delete(threadId);
  }

  run(
    threadId: string,
    branchId: string,
    turnId: string | null,
    task: (signal: AbortSignal) => Promise<string | null>,
    onResolved: (record: StoredPromptSuggestion | null) => void,
  ): void {
    const existing = this.controllers.get(threadId);
    if (existing) {
      existing.abort();
    }
    const controller = new AbortController();
    this.controllers.set(threadId, controller);

    void task(controller.signal)
      .then((suggestion) => {
        if (controller.signal.aborted || this.controllers.get(threadId) !== controller) {
          return;
        }
        const record: StoredPromptSuggestion | null = suggestion
          ? { branchId, turnId, text: suggestion }
          : null;
        this.set(threadId, record);
        onResolved(record);
      })
      .catch(() => {
        // Prompt predictions are strictly best-effort and never surface errors.
      })
      .finally(() => {
        if (this.controllers.get(threadId) === controller) {
          this.controllers.delete(threadId);
        }
      });
  }
}
