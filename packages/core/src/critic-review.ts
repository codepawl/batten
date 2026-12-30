import type { ReasoningEffort } from "@batten/protocol";
import { captureGitDiffSnapshot } from "./context-bridge";
import type { TraceBus } from "./trace-bus";

export interface CriticFinding {
  file?: string | null;
  line?: number | null;
  severity: "high" | "medium" | "low";
  summary: string;
}

export interface CriticReviewResult {
  verdict: "clean" | "bug" | "skipped" | "error";
  summary: string;
  findings: CriticFinding[];
  durationMs: number;
  model: string;
  effort: ReasoningEffort;
  error?: string;
}

export interface CriticAdapterOptions {
  profileId: string;
  model: string;
  effort: ReasoningEffort;
  workingDirectory: string;
  timeoutMs: number;
}

export interface CriticExecutionAdapter {
  runReview(prompt: string, options: CriticAdapterOptions): Promise<string>;
}

export interface RunCriticInput {
  workingDirectory: string;
  goal: string;
  adapter: CriticExecutionAdapter;
  profileId?: string;
  model?: string;
  effort?: ReasoningEffort;
  diffOverride?: string;
  verifyOutput?: string;
  timeoutMs?: number;
  traceBus?: TraceBus | null;
  threadId?: string;
  branchId?: string;
}

export const DEFAULT_CRITIC_OPTIONS = {
  profileId: "agy-main",
  model: "gemini-helium",
  effort: "low" as ReasoningEffort,
  mode: "static" as const,
  timeoutMs: 60_000,
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function tryParseObject(text: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(text.trim());
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function extractBalancedJsonObjects(text: string): string[] {
  const candidates: string[] = [];
  const stack: number[] = [];
  let inString = false;
  let escaping = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (char === "\n" || char === "\r") {
        // Unescaped newline cannot occur in valid JSON strings; reset after truncated output.
        inString = false;
        escaping = false;
        stack.length = 0;
        continue;
      }
      if (escaping) {
        escaping = false;
      } else if (char === "\\") {
        escaping = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === "{") {
      stack.push(index);
      continue;
    }
    if (char === "}" && stack.length > 0) {
      const startIndex = stack.pop() as number;
      candidates.push(text.slice(startIndex, index + 1));
    }
  }

  return candidates;
}

export function parseCriticJson(rawText: string): Record<string, unknown> | null {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return null;
  }

  const direct = tryParseObject(trimmed);
  if (direct) {
    return direct;
  }

  const fencedBlocks: string[] = [];
  for (const match of rawText.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    if (match[1]) {
      fencedBlocks.push(match[1]);
    }
  }
  for (let index = fencedBlocks.length - 1; index >= 0; index -= 1) {
    const parsed = tryParseObject(fencedBlocks[index] ?? "");
    if (parsed) {
      return parsed;
    }
  }

  const balanced = extractBalancedJsonObjects(rawText);
  let lastValidObject: Record<string, unknown> | null = null;
  for (let index = balanced.length - 1; index >= 0; index -= 1) {
    const parsed = tryParseObject(balanced[index] ?? "");
    if (!parsed) {
      continue;
    }
    if ("verdict" in parsed) {
      return parsed;
    }
    if (!lastValidObject) {
      lastValidObject = parsed;
    }
  }

  return lastValidObject;
}

function buildCriticPrompt(goal: string, diffText: string, verifyOutput?: string): string {
  const parts = [
    "Static code review ONLY (blinded). Review the raw git diff below against the stated goal and real verification output. You are intentionally given NO author rationale. Do NOT call write tools or run mutating commands.",
    "Focus ONLY on real defects: broken invariants, logic bugs, edge cases, race conditions, security leaks, or scope mismatches. Do NOT prefer shorter diffs over complete edge-case handling, and skip pure style nitpicks.",
    `Goal: ${goal}`,
    'Return ONLY valid JSON (no prose outside JSON): {"verdict":"clean"|"bug","summary":"one short sentence","findings":[{"file":"path","line":number|null,"severity":"high"|"medium"|"low","summary":"short concrete bug description"}]}',
    'If the diff satisfies the goal without real bugs, verdict MUST be "clean" and findings MUST be [].',
  ];
  if (verifyOutput && verifyOutput.trim().length > 0) {
    parts.push(`Verification output:\n${verifyOutput.trim().slice(0, 4000)}`);
  }
  parts.push("```diff", diffText.trimEnd(), "```");
  return parts.join("\n\n");
}

function normalizeFindings(rawFindings: unknown): CriticFinding[] {
  if (!Array.isArray(rawFindings)) {
    return [];
  }
  const findings: CriticFinding[] = [];
  for (const item of rawFindings) {
    if (!isPlainObject(item)) {
      continue;
    }
    const summary = typeof item["summary"] === "string" ? item["summary"].trim() : "";
    if (!summary) {
      continue;
    }
    const rawSeverity = String(item["severity"] ?? "medium").toLowerCase();
    const severity: "high" | "medium" | "low" =
      rawSeverity === "high" || rawSeverity === "low" ? rawSeverity : "medium";
    findings.push({
      file: typeof item["file"] === "string" ? item["file"] : null,
      line: typeof item["line"] === "number" ? Math.trunc(item["line"]) : null,
      severity,
      summary,
    });
  }
  return findings;
}

export async function runCrossVendorCritic(input: RunCriticInput): Promise<CriticReviewResult> {
  const profileId = input.profileId ?? DEFAULT_CRITIC_OPTIONS.profileId;
  const model = input.model ?? DEFAULT_CRITIC_OPTIONS.model;
  const effort = input.effort ?? DEFAULT_CRITIC_OPTIONS.effort;
  const timeoutMs = input.timeoutMs ?? DEFAULT_CRITIC_OPTIONS.timeoutMs;
  const startedAt = performance.now();

  const diffText =
    input.diffOverride !== undefined
      ? input.diffOverride
      : captureGitDiffSnapshot(input.workingDirectory).gitDiff;

  if (diffText.trim().length === 0) {
    input.traceBus?.emit({
      kind: "critic_review",
      threadId: input.threadId,
      branchId: input.branchId,
      durationMs: 0,
      outcome: "skipped",
      detail: `${profileId}/${model}`,
    });
    return {
      verdict: "skipped",
      summary: "No changes to review.",
      findings: [],
      durationMs: 0,
      model,
      effort,
    };
  }

  let rawResponse: string;
  try {
    rawResponse = await input.adapter.runReview(
      buildCriticPrompt(input.goal, diffText, input.verifyOutput),
      {
      profileId,
      model,
      effort,
      workingDirectory: input.workingDirectory,
      timeoutMs,
    });
  } catch (adapterError) {
    const durationMs = Number((performance.now() - startedAt).toFixed(3));
    const message = adapterError instanceof Error ? adapterError.message : String(adapterError);
    input.traceBus?.emit({
      kind: "critic_review",
      threadId: input.threadId,
      branchId: input.branchId,
      durationMs,
      outcome: "error",
      detail: `${profileId}/${model}`,
      error: message,
    });
    return {
      verdict: "error",
      summary: "Critic execution failed.",
      findings: [],
      durationMs,
      model,
      effort,
      error: message,
    };
  }

  const durationMs = Number((performance.now() - startedAt).toFixed(3));
  const parsed = parseCriticJson(rawResponse);
  const rawVerdict = String(parsed?.["verdict"] ?? "").trim().toLowerCase();
  if (!parsed || (rawVerdict !== "clean" && rawVerdict !== "bug")) {
    const message = "Critic returned unparseable or invalid JSON verdict.";
    input.traceBus?.emit({
      kind: "critic_review",
      threadId: input.threadId,
      branchId: input.branchId,
      durationMs,
      outcome: "error",
      detail: `${profileId}/${model}`,
      error: message,
    });
    return {
      verdict: "error",
      summary: message,
      findings: [],
      durationMs,
      model,
      effort,
      error: rawResponse.slice(0, 300),
    };
  }

  const verdict = rawVerdict as "clean" | "bug";
  const summary =
    typeof parsed["summary"] === "string" && parsed["summary"].trim().length > 0
      ? parsed["summary"].trim()
      : verdict === "clean"
        ? "Diff looks clean."
        : "Potential bug detected.";
  const findings = normalizeFindings(parsed["findings"]);

  input.traceBus?.emit({
    kind: "critic_review",
    threadId: input.threadId,
    branchId: input.branchId,
    durationMs,
    outcome: verdict,
    detail: `${profileId}/${model} findings=${findings.length}`,
  });

  return {
    verdict,
    summary,
    findings,
    durationMs,
    model,
    effort,
  };
}
