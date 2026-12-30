const DECISION_OPEN_TAG = "<batten-decisions>";
const DECISION_CLOSE_TAG = "</batten-decisions>";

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

export function stripStreamingDecisionTag(text: string): string {
  if (!text || !text.includes("<batten-decisions")) {
    return text;
  }
  const fenceRanges = collectFenceRanges(text);
  let output = "";
  let cursor = 0;
  while (cursor < text.length) {
    const openIdx = text.indexOf(DECISION_OPEN_TAG, cursor);
    if (openIdx < 0) {
      // Mask partial trailing "<batten-dec" prefix during streaming.
      const partialIdx = text.lastIndexOf("<batten-d");
      if (
        partialIdx >= cursor &&
        !fenceRanges.some((r) => partialIdx >= r.start && partialIdx < r.end) &&
        DECISION_OPEN_TAG.startsWith(text.slice(partialIdx))
      ) {
        output += text.slice(cursor, partialIdx);
      } else {
        output += text.slice(cursor);
      }
      break;
    }
    if (fenceRanges.some((r) => openIdx >= r.start && openIdx < r.end)) {
      output += text.slice(cursor, openIdx + DECISION_OPEN_TAG.length);
      cursor = openIdx + DECISION_OPEN_TAG.length;
      continue;
    }
    output += text.slice(cursor, openIdx);
    const closeIdx = text.indexOf(DECISION_CLOSE_TAG, openIdx + DECISION_OPEN_TAG.length);
    if (closeIdx < 0) {
      break;
    }
    cursor = closeIdx + DECISION_CLOSE_TAG.length;
  }
  return output.replace(/\n{3,}/g, "\n\n").trimEnd();
}
