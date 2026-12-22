export function extractTokens(text: string, minLength = 3): string[] {
  const matches = text.toLowerCase().match(/[a-z0-9_]+/g) ?? [];
  const unique = new Set<string>();
  for (const token of matches) {
    if (token.length >= minLength) {
      unique.add(token);
    }
  }
  return Array.from(unique);
}
