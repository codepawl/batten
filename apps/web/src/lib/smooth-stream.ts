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

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";

    if (openFenceChar === null) {
      const openMatch = FENCE_OPEN_PATTERN.exec(line);
      if (openMatch && openMatch[2]) {
        openFenceChar = openMatch[2][0] ?? null;
        openFenceLength = openMatch[2].length;
        currentLines.push(line);
        continue;
      }

      if (line.trim().length === 0) {
        if (currentLines.length > 0) {
          stableBlocks.push(currentLines.join("\n"));
          currentLines = [];
        }
        continue;
      }

      currentLines.push(line);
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

  let nextLength = Math.min(targetLength, currentLength + step);
  if (nextLength < targetLength) {
    const lastCodeUnit = targetText.charCodeAt(nextLength - 1);
    if (lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff) {
      nextLength = Math.min(targetLength, nextLength + 1);
    }
  }
  return nextLength;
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
