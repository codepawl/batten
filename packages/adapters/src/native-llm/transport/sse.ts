const decoder = new TextDecoder();

export async function consumeSseStream(
  body: ReadableStream<Uint8Array>,
  onEvent: (eventName: string | null, data: string) => void,
): Promise<void> {
  const reader = body.getReader();
  let remainder = "";
  let currentEvent: string | null = null;
  let dataLines: string[] = [];

  const flush = () => {
    if (dataLines.length > 0) {
      onEvent(currentEvent, dataLines.join("\n"));
      dataLines = [];
      currentEvent = null;
    }
  };

  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) {
        break;
      }
      remainder += decoder.decode(chunk.value, { stream: true });
      let newlineIndex = remainder.indexOf("\n");
      while (newlineIndex >= 0) {
        const line = remainder.slice(0, newlineIndex).replace(/\r$/, "");
        remainder = remainder.slice(newlineIndex + 1);
        if (line === "") {
          flush();
        } else if (line.startsWith("event:")) {
          currentEvent = line.slice(6).trim();
        } else if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).trimStart());
        }
        newlineIndex = remainder.indexOf("\n");
      }
    }
    flush();
  } finally {
    reader.releaseLock();
  }
}

function isHtmlErrorBody(rawText: string): boolean {
  return /<!doctype\s+html|<html\b|<!--\[if\b/i.test(rawText);
}

function extractHtmlTitle(rawText: string): string | null {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(rawText);
  const title = match?.[1]?.replace(/\s+/g, " ").trim();
  return title ? title.slice(0, 140) : null;
}

export function formatHttpErrorDetail(status: number, rawText: string): string {
  const trimmed = rawText.trim();
  if (isHtmlErrorBody(trimmed)) {
    if (status === 524) {
      return "Gateway timed out waiting for the provider to start responding (Cloudflare 524)";
    }
    if (status === 522) {
      return "Gateway connection timed out reaching the provider (Cloudflare 522)";
    }
    if (status === 504) {
      return "Gateway timeout waiting for the provider (504)";
    }
    if (status === 502 || status === 503 || status === 520) {
      return `Provider gateway temporarily unavailable (${status})`;
    }
    return extractHtmlTitle(trimmed) ?? `Provider returned an HTML error page (${status})`;
  }
  return trimmed.slice(0, 300);
}

export function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) {
    return null;
  }
  const numericSeconds = Number(headerValue.trim());
  if (!Number.isFinite(numericSeconds) || numericSeconds < 0) {
    return null;
  }
  return Math.min(15_000, Math.round(numericSeconds * 1000));
}

export function sleepWithAbort(delayMs: number, signal?: AbortSignal | null): Promise<void> {
  if (delayMs <= 0) {
    if (signal?.aborted) {
      return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    }
    return Promise.resolve();
  }
  return new Promise((resolvePromise, rejectPromise) => {
    if (signal?.aborted) {
      rejectPromise(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", handleAbort);
      resolvePromise();
    }, delayMs);
    const handleAbort = () => {
      clearTimeout(timer);
      rejectPromise(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", handleAbort, { once: true });
  });
}
