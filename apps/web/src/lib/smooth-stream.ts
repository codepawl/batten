export interface SplitMarkdownBlocks {
  stableBlocks: string[];
  tail: string;
}

export interface StreamingTailBlock {
  kind: "code" | "heading" | "prose";
  fenceLang?: string;
  headingLevel?: 1 | 2 | 3;
  body: string;
}

const FENCE_OPEN_PATTERN = /^(\s*)(`{3,}|~{3,})([^\r\n]*)$/;
const HEADING_PATTERN = /^(#{1,3})\s+(.*)$/s;

export function splitStableMarkdownBlocks(sourceText: string): SplitMarkdownBlocks {
  if (!sourceText) {
    return { stableBlocks: [], tail: "" };
  }

  const normalized = sourceText.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const stableBlocks: string[] = [];
  let currentLines: string[] = [];
  let openFenceChar: string | null = null;
  let openFenceLength = 0;
  let openMathDelimiter: "$$" | "\\[" | null = null;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";

    if (openFenceChar === null && openMathDelimiter === null) {
      const openMatch = FENCE_OPEN_PATTERN.exec(line);
      if (openMatch && openMatch[2]) {
        openFenceChar = openMatch[2][0] ?? null;
        openFenceLength = openMatch[2].length;
        currentLines.push(line);
        continue;
      }

      const trimmedLine = line.trim();
      if (trimmedLine === "$$" || (trimmedLine.startsWith("$$") && !trimmedLine.slice(2).includes("$$"))) {
        openMathDelimiter = "$$";
        currentLines.push(line);
        continue;
      }
      if (trimmedLine === "\\[" || (trimmedLine.startsWith("\\[") && !trimmedLine.includes("\\]"))) {
        openMathDelimiter = "\\[";
        currentLines.push(line);
        continue;
      }

      if (trimmedLine.length === 0) {
        if (currentLines.length > 0) {
          stableBlocks.push(currentLines.join("\n"));
          currentLines = [];
        }
        continue;
      }

      currentLines.push(line);
      continue;
    }

    if (openMathDelimiter !== null) {
      currentLines.push(line);
      const closer = openMathDelimiter === "$$" ? "$$" : "\\]";
      if (line.includes(closer)) {
        openMathDelimiter = null;
      }
      continue;
    }

    currentLines.push(line);
    const trimmed = line.trim();
    if (trimmed.length >= openFenceLength) {
      const closeChar = openFenceChar;
      let isClose = true;
      for (let charIndex = 0; charIndex < trimmed.length; charIndex += 1) {
        if (trimmed[charIndex] !== closeChar) {
          isClose = false;
          break;
        }
      }
      if (isClose) {
        openFenceChar = null;
        openFenceLength = 0;
      }
    }
  }

  const tail = currentLines.join("\n");
  if (tail.length === 0) {
    return { stableBlocks, tail: "" };
  }

  return { stableBlocks, tail };
}

export interface SmoothStreamPacer {
  step(currentLength: number, targetText: string, nowMs: number, snap?: boolean): number;
  reset(): void;
}

const DEFAULT_EMA_CHARS_PER_SEC = 52;
const MIN_EMA_CHARS_PER_SEC = 28;
const MAX_EMA_CHARS_PER_SEC = 1800;
const ARRIVAL_EMA_ALPHA = 0.28;
const CATCHUP_LAG_SECONDS = 0.14;
const CUSHION_LAG_SECONDS = 0.075;

function clampSurrogateSafeLength(targetText: string, candidateLength: number): number {
  const targetLength = targetText.length;
  let nextLength = Math.min(targetLength, Math.max(0, candidateLength));
  if (nextLength > 0 && nextLength < targetLength) {
    const lastCodeUnit = targetText.charCodeAt(nextLength - 1);
    if (lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff) {
      nextLength = Math.min(targetLength, nextLength + 1);
    }
  }
  return nextLength;
}

export function createSmoothStreamPacer(): SmoothStreamPacer {
  let lastTargetLength = 0;
  let lastArrivalMs: number | null = null;
  let lastStepMs: number | null = null;
  let emaCharsPerSec = DEFAULT_EMA_CHARS_PER_SEC;
  let charBudget = 0;

  const reset = () => {
    lastTargetLength = 0;
    lastArrivalMs = null;
    lastStepMs = null;
    emaCharsPerSec = DEFAULT_EMA_CHARS_PER_SEC;
    charBudget = 0;
  };

  const step = (
    currentLength: number,
    targetText: string,
    nowMs: number,
    snap = false,
  ): number => {
    const targetLength = targetText.length;
    if (targetLength < lastTargetLength) {
      reset();
    }

    if (targetLength <= currentLength) {
      lastTargetLength = targetLength;
      lastStepMs = nowMs;
      charBudget = 0;
      return targetLength;
    }

    if (snap) {
      lastTargetLength = targetLength;
      lastStepMs = nowMs;
      charBudget = 0;
      return targetLength;
    }

    if (targetLength > lastTargetLength) {
      const arrivedChars = targetLength - lastTargetLength;
      if (lastArrivalMs !== null) {
        const arrivalDeltaMs = Math.min(Math.max(nowMs - lastArrivalMs, 16), 400);
        const instantRate = (arrivedChars * 1000) / arrivalDeltaMs;
        emaCharsPerSec = Math.min(
          MAX_EMA_CHARS_PER_SEC,
          Math.max(
            MIN_EMA_CHARS_PER_SEC,
            emaCharsPerSec * (1 - ARRIVAL_EMA_ALPHA) + instantRate * ARRIVAL_EMA_ALPHA,
          ),
        );
      }
      lastArrivalMs = nowMs;
      lastTargetLength = targetLength;
    }

    const backlog = targetLength - currentLength;
    const clampedDeltaMs =
      lastStepMs !== null ? Math.min(Math.max(nowMs - lastStepMs, 4), 50) : 16;
    lastStepMs = nowMs;

    const baseRate = emaCharsPerSec;
    let effectiveRate = baseRate;
    if (backlog > baseRate * CATCHUP_LAG_SECONDS) {
      effectiveRate = Math.max(baseRate, backlog / CATCHUP_LAG_SECONDS);
    } else if (backlog < baseRate * CUSHION_LAG_SECONDS && backlog <= 8) {
      effectiveRate = Math.max(24, baseRate * 0.78);
    }

    charBudget += (effectiveRate * clampedDeltaMs) / 1000;
    const wholeChars = Math.floor(charBudget);
    if (wholeChars <= 0) {
      return currentLength;
    }

    const consumed = Math.min(backlog, wholeChars);
    charBudget = Math.max(0, charBudget - consumed);
    return clampSurrogateSafeLength(targetText, currentLength + consumed);
  };

  return { step, reset };
}

export function stepAdaptiveReveal(
  currentLength: number,
  targetText: string,
  deltaMs: number,
  snap = false,
): number {
  const targetLength = targetText.length;
  if (targetLength <= currentLength) {
    return targetLength;
  }
  if (snap) {
    return targetLength;
  }

  const backlog = targetLength - currentLength;
  const clampedDeltaMs = Math.min(Math.max(deltaMs, 4), 50);
  const step =
    backlog <= 3
      ? 1
      : Math.max(1, Math.ceil(backlog * Math.min(0.5, clampedDeltaMs / 52)));

  return clampSurrogateSafeLength(targetText, currentLength + step);
}

export function parseStreamingTailBlock(tail: string): StreamingTailBlock {
  const normalized = tail.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const firstLine = lines[0] ?? "";
  const fenceMatch = FENCE_OPEN_PATTERN.exec(firstLine);

  if (fenceMatch && fenceMatch[2]) {
    const fenceLang = (fenceMatch[3] ?? "").trim();
    return {
      kind: "code",
      fenceLang: fenceLang.length > 0 ? fenceLang : undefined,
      body: lines.slice(1).join("\n"),
    };
  }

  const headingMatch = HEADING_PATTERN.exec(normalized);
  if (headingMatch && headingMatch[1]) {
    const level = Math.min(3, Math.max(1, headingMatch[1].length)) as 1 | 2 | 3;
    return {
      kind: "heading",
      headingLevel: level,
      body: headingMatch[2] ?? "",
    };
  }

  return {
    kind: "prose",
    body: normalized,
  };
}
