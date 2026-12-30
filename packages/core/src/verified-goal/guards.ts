import { createHash } from "node:crypto";
import type {
  DeterministicStopGateState,
  GoalVerifyResult,
  SkepticVerdict,
} from "./types";

export function canStopAfterVerify(state: DeterministicStopGateState): boolean {
  return state.lastVerifyPassSeq >= state.lastEditSeq;
}

const PRE_EXISTING_TEST_FILE_PATTERNS = [
  /(?:^|\/)oracle\.(?:ts|tsx|js|jsx|mjs|cjs|py)$/i,
  /(?:^|\/)[^/]+\.(?:test|spec)\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs)$/i,
  /(?:^|\/)(?:tests|__tests__)\//i,
];

export function detectTamperedTestFiles(
  changedFiles: string[],
  allowTestEdits = false,
): string[] {
  if (allowTestEdits) {
    return [];
  }
  return changedFiles.filter((filePath) => {
    const normalized = filePath.replace(/\\/g, "/");
    return PRE_EXISTING_TEST_FILE_PATTERNS.some((pattern) => pattern.test(normalized));
  });
}

export function computeFailureSignature(verifyResult: GoalVerifyResult): string {
  const topLines = verifyResult.output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, 6)
    .join("\n")
    .replace(/\b\d+(?:\.\d+)?ms\b/g, "<ms>")
    .replace(/:(\d+):(\d+)\b/g, ":<line>:<col>");
  return createHash("sha256")
    .update(`${verifyResult.exitCode}\n${topLines}`)
    .digest("hex")
    .slice(0, 16);
}

export function normalizeSkepticVerdict(raw: Partial<SkepticVerdict>): SkepticVerdict {
  const siblingGaps = Array.isArray(raw.siblingGaps)
    ? raw.siblingGaps.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
    : [];
  const styleNotes = Array.isArray(raw.styleNotes)
    ? raw.styleNotes.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
    : [];
  const brokenInvariant =
    typeof raw.brokenInvariant === "string" && raw.brokenInvariant.trim().length > 0
      ? raw.brokenInvariant.trim()
      : undefined;
  const counterexample =
    typeof raw.counterexample === "string" && raw.counterexample.trim().length > 0
      ? raw.counterexample.trim()
      : undefined;

  if (raw.verdict === "REJECT") {
    // R2E-Gym / SWE-ABS guard: skeptic cannot veto passing tests with vague prose alone.
    if (!brokenInvariant && !counterexample) {
      return {
        verdict: "APPROVE",
        siblingGaps,
        styleNotes: [...styleNotes, "Downgraded unsubstantiated skeptic rejection to non-blocking note."],
        downgradedFromVagueReject: true,
      };
    }
    return {
      verdict: "REJECT",
      brokenInvariant,
      counterexample,
      siblingGaps,
      styleNotes,
    };
  }

  return {
    verdict: "APPROVE",
    brokenInvariant,
    counterexample,
    siblingGaps,
    styleNotes,
  };
}

export function parseSkepticJson(rawText: string): SkepticVerdict {
  const fencedMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(rawText);
  const candidate = fencedMatch?.[1]?.trim() ?? rawText.trim();
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) {
    return normalizeSkepticVerdict({
      verdict: "APPROVE",
      styleNotes: ["Skeptic returned non-JSON output, skipping blocking veto."],
    });
  }
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1)) as Partial<SkepticVerdict>;
    return normalizeSkepticVerdict(parsed);
  } catch {
    return normalizeSkepticVerdict({
      verdict: "APPROVE",
      styleNotes: ["Skeptic returned invalid JSON output, skipping blocking veto."],
    });
  }
}
