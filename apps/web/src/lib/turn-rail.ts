export function summarizeMarkdownPreview(markdown: string, maxLength = 220): string {
  const withoutFences = markdown.replace(/```[^\n]*\n?([\s\S]*?)```/g, (_match, inner: string) => {
    return ` ${inner.trim()} `;
  });

  const stripped = withoutFences
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^>\s+/gm, "")
    .replace(/^[-*+]\s+/gm, "")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/_([^_]+)_/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

  if (stripped.length <= maxLength) {
    return stripped;
  }

  return `${stripped.slice(0, Math.max(0, maxLength - 3)).trimEnd()}...`;
}

export function computeTickWidthClass(
  distance: number | null,
  isActive: boolean,
  isBookmarked: boolean,
): string {
  if (distance === 0) {
    return "w-5";
  }
  if (distance === 1) {
    return "w-3.5";
  }
  if (distance === 2) {
    return "w-2.5";
  }
  if (isBookmarked || isActive) {
    return "w-2.5";
  }
  return "w-1.5";
}

export function findNextBookmarkedTurnIndex(
  entries: Array<{ nodeId: string }>,
  bookmarkedSet: Set<string>,
  currentIndex: number,
): number {
  if (entries.length === 0 || bookmarkedSet.size === 0) {
    return -1;
  }
  const start = currentIndex >= 0 && currentIndex < entries.length ? currentIndex : -1;
  for (let step = 1; step <= entries.length; step += 1) {
    const candidateIndex = (start + step) % entries.length;
    const candidate = entries[candidateIndex];
    if (candidate && bookmarkedSet.has(candidate.nodeId)) {
      return candidateIndex;
    }
  }
  return -1;
}
