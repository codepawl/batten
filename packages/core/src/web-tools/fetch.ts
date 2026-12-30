import { fetchCache, readCache, writeCache } from "./cache-and-rate-limit";
import {
  htmlToCleanMarkdown,
  isLikelySpaShell,
  rewriteGithubBlobUrl,
  stripInvisibleUnicode,
} from "./html-markdown";
import {
  BATTEN_USER_AGENT,
  defaultDnsLookup,
  fetchWithTimeout,
  readBoundedResponseText,
  validatePublicUrl,
} from "./ssrf-and-http";
import type { FetchLike, WebFetchConfig, WebFetchInput, WebFetchResponse } from "./types";

const DEFAULT_FETCH_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_RAW_BYTES = 10 * 1024 * 1024;
const DEFAULT_MAX_OUTPUT_CHARS = 40_000;
const MAX_REDIRECT_HOPS = 3;

async function probeLlmsTxt(
  origin: string,
  fetchImpl: FetchLike,
  nowMs: number,
): Promise<string | null> {
  const cacheKey = `llms:${origin}`;
  const cached = readCache(fetchCache, cacheKey, nowMs);
  if (cached !== undefined) {
    return cached.length > 0 ? cached : null;
  }
  for (const candidatePath of ["/llms.txt", "/llms-full.txt"]) {
    try {
      const response = await fetchWithTimeout(
        fetchImpl,
        `${origin}${candidatePath}`,
        { method: "GET", headers: { Accept: "text/plain, text/markdown", "User-Agent": BATTEN_USER_AGENT } },
        2_500,
      );
      if (response.ok) {
        const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
        if (contentType.includes("text/html") || contentType.includes("application/xhtml")) {
          continue;
        }
        const text = (await response.text()).trim();
        const lowerStart = text.slice(0, 80).toLowerCase();
        if (
          text.length >= 40 &&
          !lowerStart.startsWith("<!doctype") &&
          !lowerStart.startsWith("<html")
        ) {
          const attributed = `[Source: ${origin}${candidatePath}]\n\n${text}`;
          writeCache(fetchCache, cacheKey, attributed, nowMs);
          return attributed;
        }
      }
    } catch {
      // Ignore probe timeout or network error.
    }
  }
  writeCache(fetchCache, cacheKey, "", nowMs);
  return null;
}

function paginateFetchedContent(
  url: string,
  status: number,
  contentType: string,
  fullText: string,
  offset: number,
  maxChars: number,
  cached: boolean,
  renderedSpa = false,
  suggestedCapabilities?: string[],
): WebFetchResponse {
  const safeOffset = Math.max(0, Math.trunc(offset));
  const safeMaxChars = Math.min(DEFAULT_MAX_OUTPUT_CHARS, Math.max(100, Math.trunc(maxChars)));
  const totalChars = fullText.length;
  const slice = fullText.slice(safeOffset, safeOffset + safeMaxChars);
  const hasMore = safeOffset + safeMaxChars < totalChars;
  const footer = hasMore ? `\n\n[truncated; pass offset=${safeOffset + safeMaxChars} to continue]` : "";
  return {
    ok: true,
    url,
    status,
    contentType,
    cached,
    renderedSpa,
    totalChars,
    offset: safeOffset,
    hasMore,
    content: `<external_web_content source="${url}" status="${status}">\n${slice}${footer}\n</external_web_content>`,
    suggestedCapabilities,
  };
}

export async function executeWebFetch(
  input: WebFetchInput,
  config: WebFetchConfig = {},
): Promise<WebFetchResponse> {
  const rewrittenInputUrl = rewriteGithubBlobUrl(input.url.trim());
  const lookupFn = config.lookupFn ?? defaultDnsLookup;
  const initialValidation = await validatePublicUrl(rewrittenInputUrl, lookupFn);
  if (!initialValidation.ok) {
    return {
      ok: false,
      url: rewrittenInputUrl,
      content: initialValidation.error,
      error: initialValidation.error,
    };
  }

  const canonicalUrl = initialValidation.url.toString();
  const nowFn = config.now ?? Date.now;
  const nowMs = nowFn();
  const offset = input.offset ?? 0;
  const maxChars = input.maxChars ?? config.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS;

  const cachedText = readCache(fetchCache, canonicalUrl, nowMs);
  if (cachedText !== undefined) {
    return paginateFetchedContent(canonicalUrl, 200, "cached", cachedText, offset, maxChars, true);
  }

  const fetchImpl = config.fetchImpl ?? fetch;
  const timeoutMs = config.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const maxRawBytes = config.maxRawBytes ?? DEFAULT_MAX_RAW_BYTES;

  // Probe origin /llms.txt when fetching doc roots for crisp low-token markdown.
  const pathname = initialValidation.url.pathname;
  if (pathname === "/" || pathname === "" || /^\/docs\/?$/i.test(pathname)) {
    const llmsText = await probeLlmsTxt(initialValidation.url.origin, fetchImpl, nowMs);
    if (llmsText) {
      writeCache(fetchCache, canonicalUrl, llmsText, nowMs);
      return paginateFetchedContent(canonicalUrl, 200, "text/markdown", llmsText, offset, maxChars, false);
    }
  }

  try {
    let currentUrl = initialValidation.url;
    let response: Response | null = null;
    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
      response = await fetchWithTimeout(
        fetchImpl,
        currentUrl.toString(),
        {
          method: "GET",
          redirect: "manual",
          headers: {
            Accept: "text/markdown, text/plain, text/html;q=0.9",
            "User-Agent": BATTEN_USER_AGENT,
          },
        },
        timeoutMs,
      );
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (!location) {
          break;
        }
        const redirectTarget = new URL(location, currentUrl);
        if (redirectTarget.protocol !== "http:" && redirectTarget.protocol !== "https:") {
          return {
            ok: false,
            url: currentUrl.toString(),
            status: response.status,
            content: `Blocked redirect to unsupported protocol: ${redirectTarget.protocol}`,
            error: `Blocked redirect to unsupported protocol: ${redirectTarget.protocol}`,
          };
        }
        if (redirectTarget.hostname.toLowerCase() !== currentUrl.hostname.toLowerCase()) {
          const message = `Cross-host redirect to ${redirectTarget.toString()}. Call web_fetch with that URL if you want to follow it.`;
          return {
            ok: true,
            url: currentUrl.toString(),
            status: response.status,
            redirectedTo: redirectTarget.toString(),
            content: message,
          };
        }
        const hopValidation = await validatePublicUrl(redirectTarget.toString(), lookupFn);
        if (!hopValidation.ok) {
          return {
            ok: false,
            url: redirectTarget.toString(),
            status: response.status,
            content: hopValidation.error,
            error: hopValidation.error,
          };
        }
        currentUrl = hopValidation.url;
        continue;
      }
      break;
    }

    if (!response) {
      return { ok: false, url: canonicalUrl, content: "No HTTP response received.", error: "No HTTP response received." };
    }

    const contentType = response.headers.get("content-type") ?? "text/plain";
    const rawBody = await readBoundedResponseText(response, maxRawBytes);
    const isHtml =
      /text\/html|application\/xhtml\+xml/i.test(contentType) ||
      (!/markdown|plain|json/i.test(contentType) && /<html|<body|<main|<article/i.test(rawBody));
    let cleanText = isHtml ? htmlToCleanMarkdown(rawBody) : stripInvisibleUnicode(rawBody).trim();
    let renderedSpa = false;
    let suggestedCapabilities: string[] | undefined;

    if (response.ok && isHtml && isLikelySpaShell(rawBody, cleanText)) {
      if (config.renderSpaHtml) {
        try {
          const renderedHtml = await config.renderSpaHtml(currentUrl.toString());
          if (renderedHtml) {
            const spaMarkdown = htmlToCleanMarkdown(renderedHtml);
            if (spaMarkdown.length > cleanText.length) {
              cleanText = spaMarkdown;
              renderedSpa = true;
            }
          }
        } catch {
          // Keep HTTP extraction and offer opt-in browser connector below.
        }
      }
      if (cleanText.length < 300) {
        suggestedCapabilities = ["browser_connector"];
      }
    }

    if (response.ok) {
      writeCache(fetchCache, canonicalUrl, cleanText, nowMs);
      writeCache(fetchCache, currentUrl.toString(), cleanText, nowMs);
    }

    if (!response.ok) {
      const needsBrowser = response.status === 401 || response.status === 403;
      const errorText = `HTTP ${response.status} fetching ${currentUrl.toString()}\n${cleanText.slice(0, 1200)}`;
      return {
        ok: false,
        url: currentUrl.toString(),
        status: response.status,
        contentType,
        content: errorText,
        error: `HTTP ${response.status}`,
        suggestedCapabilities: needsBrowser ? ["browser_connector"] : undefined,
      };
    }

    return paginateFetchedContent(
      currentUrl.toString(),
      response.status,
      contentType,
      cleanText,
      offset,
      maxChars,
      false,
      renderedSpa,
      suggestedCapabilities,
    );
  } catch (fetchError) {
    const message = fetchError instanceof Error ? fetchError.message : String(fetchError);
    return {
      ok: false,
      url: canonicalUrl,
      content: `Fetch failed: ${message}`,
      error: message,
    };
  }
}
