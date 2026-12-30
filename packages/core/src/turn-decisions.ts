export interface TurnDecisionItem {
  topic: string;
  chosen: string;
  alternative: string;
  file?: string;
}

export interface ExtractTurnDecisionsOptions {
  editedFiles?: readonly string[];
  allowUnanchored?: boolean;
  maxItems?: number;
}

export interface ExtractTurnDecisionsResult {
  cleanText: string;
  decisions: TurnDecisionItem[];
}

const OPEN_TAG = "<batten-decisions>";
const CLOSE_TAG = "</batten-decisions>";
const DEFAULT_MAX_ITEMS = 4;
const MAX_TOPIC_CHARS = 80;
const MAX_CHOSEN_CHARS = 160;
const MAX_ALTERNATIVE_CHARS = 200;

const STRAWMAN_PATTERNS: RegExp[] = [
  /^(?:none|n\/a|na|nothing|skip|no\s+change|no\s+changes|do\s+nothing|leave\s+as\s+is|keep\s+as\s+is|same\s+as\s+before|not\s+applicable)\.?$/i,
];

function normalizePath(value: string): string {
  return value.trim().replaceAll("\\", "/").replace(/^\.\//, "").toLowerCase();
}

function basenameOf(value: string): string {
  const norm = normalizePath(value);
  const idx = norm.lastIndexOf("/");
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

function matchEditedFile(candidate: string, editedFiles: readonly string[]): string | undefined {
  const normCandidate = normalizePath(candidate);
  if (!normCandidate) return undefined;
  const candidateBase = basenameOf(normCandidate);
  for (const edited of editedFiles) {
    const normEdited = normalizePath(edited);
    if (
      normEdited === normCandidate ||
      normEdited.endsWith(`/${normCandidate}`) ||
      normCandidate.endsWith(`/${normEdited}`) ||
      (candidateBase.length > 0 && basenameOf(normEdited) === candidateBase)
    ) {
      return candidate.trim().slice(0, 160);
    }
  }
  return undefined;
}

function isStrawmanAlternative(value: string, chosen: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length < 4) return true;
  if (trimmed.toLowerCase() === chosen.trim().toLowerCase()) return true;
  return STRAWMAN_PATTERNS.some((pattern) => pattern.test(trimmed));
}

function parseJsonArrayFromTag(rawBody: string): unknown[] {
  const stripped = rawBody
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  if (!stripped) return [];
  try {
    const parsed = JSON.parse(stripped) as unknown;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function collectFenceRanges(text: string): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  let index = 0;
  while (index < text.length) {
    const atLineStart = index === 0 || text[index - 1] === "\n";
    if (atLineStart && (text.startsWith("```", index) || text.startsWith("~~~", index))) {
      const marker = text[index]!;
      let count = 0;
      while (index + count < text.length && text[index + count] === marker) count += 1;
      const fence = marker.repeat(count);
      const nl = text.indexOf("\n", index);
      let close = text.length;
      if (nl >= 0) {
        let scan = nl + 1;
        while (scan < text.length) {
          const nextNl = text.indexOf("\n", scan);
          const lineEnd = nextNl >= 0 ? nextNl : text.length;
          const trimmed = text.slice(scan, lineEnd).trim();
          if (trimmed.startsWith(fence) && trimmed.replaceAll(marker, "").length === 0) {
            close = nextNl >= 0 ? nextNl + 1 : lineEnd;
            break;
          }
          if (nextNl < 0) break;
          scan = nextNl + 1;
        }
      }
      ranges.push({ start: index, end: close });
      index = close;
      continue;
    }
    index += 1;
  }
  return ranges;
}

function isInsideRanges(pos: number, ranges: readonly { start: number; end: number }[]): boolean {
  return ranges.some((range) => pos >= range.start && pos < range.end);
}

function stripDecisionBlocks(rawText: string): { cleanText: string; bodies: string[] } {
  if (!rawText || !rawText.includes("<batten-decisions")) {
    return { cleanText: rawText, bodies: [] };
  }
  const fenceRanges = collectFenceRanges(rawText);
  const bodies: string[] = [];
  let output = "";
  let cursor = 0;

  while (cursor < rawText.length) {
    const openIdx = rawText.indexOf(OPEN_TAG, cursor);
    if (openIdx < 0) {
      output += rawText.slice(cursor);
      break;
    }
    if (isInsideRanges(openIdx, fenceRanges)) {
      output += rawText.slice(cursor, openIdx + OPEN_TAG.length);
      cursor = openIdx + OPEN_TAG.length;
      continue;
    }
    output += rawText.slice(cursor, openIdx);
    const bodyStart = openIdx + OPEN_TAG.length;
    const closeIdx = rawText.indexOf(CLOSE_TAG, bodyStart);
    if (closeIdx < 0) {
      // Unclosed trailing tag (e.g. during live streaming or truncated output).
      cursor = rawText.length;
      break;
    }
    bodies.push(rawText.slice(bodyStart, closeIdx));
    cursor = closeIdx + CLOSE_TAG.length;
  }

  return {
    cleanText: output.replace(/\n{3,}/g, "\n\n").trimEnd(),
    bodies,
  };
}

export function stripStreamingDecisionTag(text: string): string {
  if (!text || !text.includes("<batten-decisions")) {
    return text;
  }
  return stripDecisionBlocks(text).cleanText;
}

export function extractAndStripTurnDecisions(
  rawText: string,
  options?: ExtractTurnDecisionsOptions,
): ExtractTurnDecisionsResult {
  const { cleanText, bodies } = stripDecisionBlocks(rawText);
  if (bodies.length === 0) {
    return { cleanText, decisions: [] };
  }

  const editedFiles = options?.editedFiles ?? [];
  const allowUnanchored = Boolean(options?.allowUnanchored);
  if (!allowUnanchored && editedFiles.length === 0) {
    return { cleanText, decisions: [] };
  }

  const maxItems = Math.max(1, Math.min(8, options?.maxItems ?? DEFAULT_MAX_ITEMS));
  const seenTopics = new Set<string>();
  const decisions: TurnDecisionItem[] = [];

  for (const body of bodies) {
    const parsedItems = parseJsonArrayFromTag(body);
    for (const raw of parsedItems) {
      if (decisions.length >= maxItems) break;
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const record = raw as Record<string, unknown>;
      const topic = typeof record["topic"] === "string" ? record["topic"].trim().slice(0, MAX_TOPIC_CHARS) : "";
      const chosen = typeof record["chosen"] === "string" ? record["chosen"].trim().slice(0, MAX_CHOSEN_CHARS) : "";
      const alternative =
        typeof record["alternative"] === "string"
          ? record["alternative"].trim().slice(0, MAX_ALTERNATIVE_CHARS)
          : "";
      if (!topic || !chosen || isStrawmanAlternative(alternative, chosen)) continue;
      const topicKey = topic.toLowerCase().replace(/\s+/g, " ");
      if (seenTopics.has(topicKey)) continue;
      seenTopics.add(topicKey);

      const rawFile = typeof record["file"] === "string" ? record["file"].trim() : "";
      const anchoredFile = rawFile
        ? editedFiles.length > 0
          ? matchEditedFile(rawFile, editedFiles)
          : allowUnanchored
            ? rawFile.slice(0, 160)
            : undefined
        : undefined;

      decisions.push({
        topic,
        chosen,
        alternative,
        ...(anchoredFile ? { file: anchoredFile } : {}),
      });
    }
  }

  return { cleanText, decisions };
}

export function buildDecisionTrackingPromptHint(
  experienceProfile?: "guided" | "builder" | "pro",
): string {
  const toneLine =
    experienceProfile === "guided"
      ? "Write each topic, chosen, and alternative in plain everyday words without jargon."
      : "Keep each topic, chosen, and alternative concise and concrete.";
  return [
    "Unasked design decisions (hidden metadata for the turn receipt):",
    "Only when this turn edits files or proposes a plan AND you made non-trivial UX, default, or architecture choices not specified in the user prompt, append one tag at the very end:",
    '<batten-decisions>[{"topic":"...","chosen":"...","alternative":"...","file":"optional/path"}]</batten-decisions>',
    `Include at most 4 real choices, omit the tag completely for Q&A or trivial edits, and never invent fake alternatives like "do nothing". ${toneLine}`,
  ].join("\n");
}
