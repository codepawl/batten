export function unquoteShellToken(token: string): string {
  const trimmed = token.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function hasUnsafeCommandSubstitution(command: string): boolean {
  if (command.includes("$(")) {
    return true;
  }
  // Allow PowerShell whitespace escapes (`n, `r, `t) inside double-quoted literals only.
  const withoutSafePsEscapes = command.replace(/"((?:[^"`$\r\n]|`[nrt])*)"/g, (quoted) =>
    quoted.replace(/`[nrt]/g, ""),
  );
  return withoutSafePsEscapes.includes("`");
}

export function stripBenignRedirections(command: string): string {
  return command
    .replace(/(?:^|\s)[12]>&[12](?=\s|$|[;&|])/g, " ")
    .replace(/(?:^|\s)(?:[12]?>\s*(?:\/dev\/null|nul|\$null))(?=\s|$|[;&|])/gi, " ");
}

export function splitTopLevelShellSegments(command: string): string[] {
  const segments: string[] = [];
  let current = "";
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let braceDepth = 0;

  for (let index = 0; index < command.length; index += 1) {
    const ch = command[index]!;
    const next = command[index + 1] ?? "";
    const previousChar = command[index - 1] ?? "";

    if (ch === "'" && !inDoubleQuote && previousChar !== "\\") {
      inSingleQuote = !inSingleQuote;
      current += ch;
      continue;
    }
    if (ch === '"' && !inSingleQuote && previousChar !== "\\") {
      inDoubleQuote = !inDoubleQuote;
      current += ch;
      continue;
    }
    if (!inSingleQuote && !inDoubleQuote) {
      if (ch === "{") {
        braceDepth += 1;
        current += ch;
        continue;
      }
      if (ch === "}") {
        braceDepth = Math.max(0, braceDepth - 1);
        current += ch;
        continue;
      }
      if (braceDepth === 0) {
        if ((ch === "&" && next === "&") || (ch === "|" && next === "|")) {
          const trimmed = current.trim();
          if (trimmed.length > 0) {
            segments.push(trimmed);
          }
          current = "";
          index += 1;
          continue;
        }
        if (ch === ";" || ch === "|" || ch === "\n") {
          const trimmed = current.trim();
          if (trimmed.length > 0) {
            segments.push(trimmed);
          }
          current = "";
          continue;
        }
      }
    }
    current += ch;
  }

  const trailing = current.trim();
  if (trailing.length > 0) {
    segments.push(trailing);
  }
  return segments;
}

export function hasUnsafeRedirectionOutsideQuotes(segment: string): boolean {
  let inSingleQuote = false;
  let inDoubleQuote = false;
  for (let index = 0; index < segment.length; index += 1) {
    const ch = segment[index]!;
    const previousChar = segment[index - 1] ?? "";
    if (ch === "'" && !inDoubleQuote && previousChar !== "\\") {
      inSingleQuote = !inSingleQuote;
      continue;
    }
    if (ch === '"' && !inSingleQuote && previousChar !== "\\") {
      inDoubleQuote = !inDoubleQuote;
      continue;
    }
    if (!inSingleQuote && !inDoubleQuote && (ch === ">" || ch === "<")) {
      return true;
    }
  }
  return false;
}

export function splitShellArgsPreservingQuotes(rawArgs: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  for (let index = 0; index < rawArgs.length; index += 1) {
    const character = rawArgs[index]!;
    if (character === "'" && !inDouble) {
      inSingle = !inSingle;
      current += character;
      continue;
    }
    if (character === '"' && !inSingle) {
      inDouble = !inDouble;
      current += character;
      continue;
    }
    if (/\s/.test(character) && !inSingle && !inDouble) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += character;
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

export function splitCommaPathsPreservingQuotes(rawToken: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  for (let index = 0; index < rawToken.length; index += 1) {
    const character = rawToken[index]!;
    if (character === "'" && !inDouble) {
      inSingle = !inSingle;
      current += character;
      continue;
    }
    if (character === '"' && !inSingle) {
      inDouble = !inDouble;
      current += character;
      continue;
    }
    if (character === "," && !inSingle && !inDouble) {
      const cleaned = unquoteShellToken(current);
      if (cleaned.length > 0) {
        parts.push(cleaned);
      }
      current = "";
      continue;
    }
    current += character;
  }
  const trailing = unquoteShellToken(current);
  if (trailing.length > 0) {
    parts.push(trailing);
  }
  return parts;
}
