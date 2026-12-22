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
        // Unescaped newline cannot appear in valid JSON strings; reset after truncated output.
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

export function parseJsonFromResponse(rawText: string): Record<string, unknown> | null {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return null;
  }

  const direct = tryParseObject(trimmed);
  if (direct) {
    return direct;
  }

  // Try fenced JSON blocks from last to first (in case the model retried output).
  const fencedBlocks: string[] = [];
  const fencedRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  for (const match of rawText.matchAll(fencedRegex)) {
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

  // Fallback: extract all balanced JSON objects (handles truncated prefix followed by a complete retry).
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
