const THINK_OPEN_TAGS = ["<think>", "<thought>"] as const;
const THINK_CLOSE_TAGS = ["</think>", "</thought>"] as const;

function findPartialTagPrefix(text: string, tags: readonly string[]): number {
  let maxMatch = 0;
  for (const tag of tags) {
    const limit = Math.min(tag.length - 1, text.length);
    for (let len = limit; len >= 1; len -= 1) {
      if (text.endsWith(tag.slice(0, len))) {
        if (len > maxMatch) {
          maxMatch = len;
        }
        break;
      }
    }
  }
  return maxMatch;
}

export function createThinkTagStreamSplitter(
  onText: (chunk: string) => void,
  onReasoning: (chunk: string) => void,
): { push: (chunk: string) => void; flush: () => void } {
  let buffer = "";
  let inThinkTag = false;
  let activeCloseTag = "</think>";
  let trimLeadingAfterClose = false;

  const emitText = (raw: string) => {
    let chunk = raw;
    if (trimLeadingAfterClose) {
      chunk = chunk.replace(/^\s+/, "");
      if (chunk.length === 0) {
        return;
      }
      trimLeadingAfterClose = false;
    }
    if (chunk.length > 0) {
      onText(chunk);
    }
  };

  const drain = (isFlush: boolean) => {
    while (buffer.length > 0) {
      if (inThinkTag) {
        const lower = buffer.toLowerCase();
        const closeIndex = lower.indexOf(activeCloseTag);
        if (closeIndex >= 0) {
          const reasoningPart = buffer.slice(0, closeIndex);
          if (reasoningPart.length > 0) {
            onReasoning(reasoningPart);
          }
          buffer = buffer.slice(closeIndex + activeCloseTag.length);
          inThinkTag = false;
          trimLeadingAfterClose = true;
          continue;
        }
        if (isFlush) {
          onReasoning(buffer);
          buffer = "";
          return;
        }
        const holdLen = findPartialTagPrefix(lower, [activeCloseTag]);
        const safeLen = buffer.length - holdLen;
        if (safeLen > 0) {
          onReasoning(buffer.slice(0, safeLen));
          buffer = buffer.slice(safeLen);
        }
        return;
      }

      const lower = buffer.toLowerCase();
      let earliestIndex = -1;
      let matchedOpen = "";
      let matchedClose = "";
      for (let i = 0; i < THINK_OPEN_TAGS.length; i += 1) {
        const openTag = THINK_OPEN_TAGS[i]!;
        const idx = lower.indexOf(openTag);
        if (idx >= 0 && (earliestIndex < 0 || idx < earliestIndex)) {
          earliestIndex = idx;
          matchedOpen = openTag;
          matchedClose = THINK_CLOSE_TAGS[i]!;
        }
      }
      if (earliestIndex >= 0) {
        if (earliestIndex > 0) {
          emitText(buffer.slice(0, earliestIndex));
        }
        buffer = buffer.slice(earliestIndex + matchedOpen.length);
        inThinkTag = true;
        activeCloseTag = matchedClose;
        continue;
      }
      if (isFlush) {
        emitText(buffer);
        buffer = "";
        return;
      }
      const holdLen = findPartialTagPrefix(lower, THINK_OPEN_TAGS);
      const safeLen = buffer.length - holdLen;
      if (safeLen > 0) {
        emitText(buffer.slice(0, safeLen));
        buffer = buffer.slice(safeLen);
      }
      return;
    }
  };

  return {
    push(chunk: string) {
      if (chunk.length === 0) {
        return;
      }
      buffer += chunk;
      drain(false);
    },
    flush() {
      drain(true);
    },
  };
}
