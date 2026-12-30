import { isEngineCoolingDown, runPacedForEngine, tripEngineCooldown } from "./cache-and-rate-limit";
import {
  parseBingRssResults,
  parseBraveHtmlResults,
  parseDuckDuckGoHtmlResults,
  parseDuckDuckGoLiteResults,
  parseExaMcpTextPayload,
} from "./search-parsers";
import { fetchWithTimeout } from "./ssrf-and-http";
import type { FetchLike, WebSearchInput, WebSearchResultItem } from "./types";

const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";

export async function searchTavily(
  input: WebSearchInput,
  apiKey: string,
  maxResults: number,
  allowedDomains: string[],
  blockedDomains: string[],
  fetchImpl: FetchLike,
  timeoutMs: number,
): Promise<WebSearchResultItem[]> {
  const body: Record<string, unknown> = {
    api_key: apiKey,
    query: input.query,
    max_results: maxResults,
    search_depth: "basic",
  };
  if (allowedDomains.length > 0) {
    body["include_domains"] = allowedDomains;
  }
  if (blockedDomains.length > 0) {
    body["exclude_domains"] = blockedDomains;
  }
  const response = await fetchWithTimeout(
    fetchImpl,
    "https://api.tavily.com/search",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
    timeoutMs,
  );
  if (!response.ok) {
    throw new Error(`Tavily search failed (${response.status})`);
  }
  const payload = (await response.json()) as {
    results?: Array<{ title?: string; url?: string; content?: string }>;
  };
  return (payload.results ?? [])
    .filter((entry) => typeof entry.url === "string" && entry.url.length > 0)
    .map((entry) => ({
      title: entry.title ?? entry.url ?? "",
      url: entry.url ?? "",
      snippet: entry.content ?? "",
    }));
}

export async function searchExa(
  input: WebSearchInput,
  apiKey: string,
  maxResults: number,
  allowedDomains: string[],
  blockedDomains: string[],
  fetchImpl: FetchLike,
  timeoutMs: number,
): Promise<WebSearchResultItem[]> {
  const body: Record<string, unknown> = {
    query: input.query,
    numResults: maxResults,
    contents: { highlights: true },
  };
  if (allowedDomains.length > 0) {
    body["includeDomains"] = allowedDomains;
  }
  if (blockedDomains.length > 0) {
    body["excludeDomains"] = blockedDomains;
  }
  const response = await fetchWithTimeout(
    fetchImpl,
    "https://api.exa.ai/search",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
      },
      body: JSON.stringify(body),
    },
    timeoutMs,
  );
  if (!response.ok) {
    throw new Error(`Exa search failed (${response.status})`);
  }
  const payload = (await response.json()) as {
    results?: Array<{ title?: string; url?: string; highlights?: string[]; text?: string }>;
  };
  return (payload.results ?? [])
    .filter((entry) => typeof entry.url === "string" && entry.url.length > 0)
    .map((entry) => ({
      title: entry.title ?? entry.url ?? "",
      url: entry.url ?? "",
      snippet: entry.highlights?.[0] ?? entry.text?.slice(0, 320) ?? "",
    }));
}

export async function searchExaMcp(
  input: WebSearchInput,
  maxResults: number,
  fetchImpl: FetchLike,
  timeoutMs: number,
  minIntervalMs: number,
  nowFn: () => number,
): Promise<WebSearchResultItem[]> {
  if (isEngineCoolingDown("exa_mcp", nowFn())) {
    throw new Error("Exa MCP keyless endpoint is cooling down after rate limiting.");
  }
  return runPacedForEngine("exa_mcp", minIntervalMs, nowFn, async () => {
    const response = await fetchWithTimeout(
      fetchImpl,
      "https://mcp.exa.ai/mcp",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "web_search_exa",
            arguments: { query: input.query, numResults: maxResults },
          },
        }),
      },
      timeoutMs,
    );
    if (response.status === 402 || response.status === 429 || response.status === 432) {
      tripEngineCooldown("exa_mcp", nowFn());
      throw new Error(`Exa MCP rate limited (HTTP ${response.status}). Cooldown open for 15m.`);
    }
    if (!response.ok) {
      throw new Error(`Exa MCP failed (HTTP ${response.status})`);
    }
    type ExaMcpJsonPayload = {
      error?: { message?: string };
      result?: { isError?: boolean; content?: Array<{ type?: string; text?: string }> };
    };
    const rawBody = await response.text();
    let jsonPayload: ExaMcpJsonPayload | null = null;

    const trimmed = rawBody.trim();
    if (trimmed.startsWith("{")) {
      jsonPayload = JSON.parse(trimmed) as ExaMcpJsonPayload;
    } else {
      const dataLines = trimmed
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
        .filter((line) => line.length > 0 && line !== "[DONE]");
      for (const line of dataLines) {
        try {
          const candidate = JSON.parse(line) as ExaMcpJsonPayload;
          if (candidate?.result || candidate?.error) {
            jsonPayload = candidate;
            break;
          }
        } catch {
          // Ignore non-JSON SSE keepalive lines.
        }
      }
    }
    if (jsonPayload?.error?.message) {
      tripEngineCooldown("exa_mcp", nowFn());
      throw new Error(`Exa MCP error: ${jsonPayload.error.message}`);
    }
    if (jsonPayload?.result?.isError) {
      tripEngineCooldown("exa_mcp", nowFn());
      const detail = jsonPayload.result.content?.map((item) => item.text ?? "").join(" ").trim();
      throw new Error(`Exa MCP quota/tool error: ${detail || "request rejected"}`);
    }
    const textContent = (jsonPayload?.result?.content ?? [])
      .filter((item) => item.type === "text" && typeof item.text === "string")
      .map((item) => item.text ?? "")
      .join("\n");
    return parseExaMcpTextPayload(textContent, maxResults);
  });
}

export async function searchPerplexity(
  input: WebSearchInput,
  apiKey: string,
  maxResults: number,
  allowedDomains: string[],
  fetchImpl: FetchLike,
  timeoutMs: number,
): Promise<WebSearchResultItem[]> {
  const body: Record<string, unknown> = {
    query: input.query,
    max_results: maxResults,
  };
  if (allowedDomains.length > 0) {
    body["search_domain_filter"] = allowedDomains;
  }
  const response = await fetchWithTimeout(
    fetchImpl,
    "https://api.perplexity.ai/search",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
    },
    timeoutMs,
  );
  if (!response.ok) {
    throw new Error(`Perplexity search failed (${response.status})`);
  }
  const payload = (await response.json()) as {
    results?: Array<{ title?: string; url?: string; snippet?: string }>;
  };
  return (payload.results ?? [])
    .filter((entry) => typeof entry.url === "string" && entry.url.length > 0)
    .map((entry) => ({
      title: entry.title ?? entry.url ?? "",
      url: entry.url ?? "",
      snippet: entry.snippet ?? "",
    }));
}

export async function searchBrave(
  input: WebSearchInput,
  apiKey: string,
  maxResults: number,
  fetchImpl: FetchLike,
  timeoutMs: number,
): Promise<WebSearchResultItem[]> {
  const searchUrl = new URL("https://api.search.brave.com/res/v1/web/search");
  searchUrl.searchParams.set("q", input.query);
  searchUrl.searchParams.set("count", String(maxResults));
  const response = await fetchWithTimeout(
    fetchImpl,
    searchUrl.toString(),
    {
      method: "GET",
      headers: {
        Accept: "application/json",
        "X-Subscription-Token": apiKey,
      },
    },
    timeoutMs,
  );
  if (!response.ok) {
    throw new Error(`Brave search failed (${response.status})`);
  }
  const payload = (await response.json()) as {
    web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
  };
  return (payload.web?.results ?? [])
    .filter((entry) => typeof entry.url === "string" && entry.url.length > 0)
    .map((entry) => ({
      title: entry.title ?? entry.url ?? "",
      url: entry.url ?? "",
      snippet: entry.description ?? "",
    }));
}

export async function searchSearxng(
  input: WebSearchInput,
  baseUrl: string,
  maxResults: number,
  fetchImpl: FetchLike,
  timeoutMs: number,
): Promise<WebSearchResultItem[]> {
  const normalizedBase = baseUrl.trim().replace(/\/+$/, "");
  const parsed = new URL(`${normalizedBase}/search`);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("SearXNG URL must use http or https");
  }
  parsed.searchParams.set("format", "json");
  parsed.searchParams.set("q", input.query);
  const response = await fetchWithTimeout(
    fetchImpl,
    parsed.toString(),
    {
      method: "GET",
      headers: { Accept: "application/json" },
    },
    timeoutMs,
  );
  if (!response.ok) {
    throw new Error(`SearXNG search failed (${response.status})`);
  }
  const payload = (await response.json()) as {
    results?: Array<{ title?: string; url?: string; content?: string }>;
  };
  return (payload.results ?? [])
    .filter((entry) => typeof entry.url === "string" && entry.url.length > 0)
    .slice(0, maxResults)
    .map((entry) => ({
      title: entry.title ?? entry.url ?? "",
      url: entry.url ?? "",
      snippet: entry.content ?? "",
    }));
}

export async function searchBraveHtml(
  input: WebSearchInput,
  maxResults: number,
  fetchImpl: FetchLike,
  timeoutMs: number,
  minIntervalMs: number,
  nowFn: () => number,
): Promise<WebSearchResultItem[]> {
  if (isEngineCoolingDown("brave_html", nowFn())) {
    throw new Error("Brave HTML fallback is cooling down after rate limiting.");
  }
  return runPacedForEngine("brave_html", minIntervalMs, nowFn, async () => {
    if (isEngineCoolingDown("brave_html", nowFn())) {
      throw new Error("Brave HTML fallback is cooling down after rate limiting.");
    }
    const searchUrl = `https://search.brave.com/search?q=${encodeURIComponent(input.query)}&source=web`;
    const response = await fetchWithTimeout(
      fetchImpl,
      searchUrl,
      {
        method: "GET",
        headers: {
          "User-Agent": BROWSER_USER_AGENT,
          Accept: "text/html,application/xhtml+xml",
          "Accept-Language": "en-US,en;q=0.9",
        },
      },
      timeoutMs,
    );
    if (response.status === 403 || response.status === 429 || response.status === 503) {
      tripEngineCooldown("brave_html", nowFn());
      throw new Error(`Brave HTML blocked (HTTP ${response.status}). Cooldown open for 15m.`);
    }
    if (!response.ok) {
      throw new Error(`Brave HTML failed (HTTP ${response.status})`);
    }
    const html = await response.text();
    if (/captcha|rate limit|PoW|verify you are human/i.test(html)) {
      tripEngineCooldown("brave_html", nowFn());
      throw new Error("Brave HTML returned a bot challenge. Cooldown open for 15m.");
    }
    return parseBraveHtmlResults(html, maxResults);
  });
}

export async function searchDuckDuckGo(
  input: WebSearchInput,
  maxResults: number,
  fetchImpl: FetchLike,
  timeoutMs: number,
  minIntervalMs: number,
  nowFn: () => number,
): Promise<WebSearchResultItem[]> {
  if (isEngineCoolingDown("duckduckgo", nowFn())) {
    throw new Error("DuckDuckGo fallback is cooling down after rate limiting.");
  }
  return runPacedForEngine("duckduckgo", minIntervalMs, nowFn, async () => {
    if (isEngineCoolingDown("duckduckgo", nowFn())) {
      throw new Error("DuckDuckGo fallback is cooling down after rate limiting.");
    }
    const body = new URLSearchParams({ q: input.query }).toString();
    const response = await fetchWithTimeout(
      fetchImpl,
      "https://html.duckduckgo.com/html/",
      {
        method: "POST",
        headers: {
          "User-Agent": BROWSER_USER_AGENT,
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "text/html,application/xhtml+xml",
          "Accept-Language": "en-US,en;q=0.9",
        },
        body,
      },
      timeoutMs,
    );
    if (response.status === 202 || response.status === 403 || response.status === 429) {
      tripEngineCooldown("duckduckgo", nowFn());
      throw new Error(`DuckDuckGo fallback blocked (HTTP ${response.status}). Circuit breaker open for 15m.`);
    }
    if (!response.ok) {
      throw new Error(`DuckDuckGo search failed (HTTP ${response.status})`);
    }
    const html = await response.text();
    if (/anomaly-modal|\/anomaly\.js|Unfortunately, bots use DuckDuckGo too|captcha|Please complete the following challenge/i.test(html)) {
      tripEngineCooldown("duckduckgo", nowFn());
      throw new Error("DuckDuckGo returned a bot challenge. Circuit breaker open for 15m.");
    }
    const parsedHtml = parseDuckDuckGoHtmlResults(html, maxResults);
    if (parsedHtml.length > 0) {
      return parsedHtml;
    }
    const liteResponse = await fetchWithTimeout(
      fetchImpl,
      `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(input.query)}`,
      {
        method: "GET",
        headers: {
          "User-Agent": BROWSER_USER_AGENT,
          Accept: "text/html,application/xhtml+xml",
          "Accept-Language": "en-US,en;q=0.9",
        },
      },
      timeoutMs,
    );
    if (liteResponse.status === 202 || liteResponse.status === 403 || liteResponse.status === 429) {
      tripEngineCooldown("duckduckgo", nowFn());
      throw new Error(`DuckDuckGo Lite blocked (HTTP ${liteResponse.status}). Circuit breaker open for 15m.`);
    }
    if (!liteResponse.ok) {
      return [];
    }
    const liteHtml = await liteResponse.text();
    if (/anomaly-modal|\/anomaly\.js|Unfortunately, bots use DuckDuckGo too|captcha/i.test(liteHtml)) {
      tripEngineCooldown("duckduckgo", nowFn());
      throw new Error("DuckDuckGo Lite returned a bot challenge. Circuit breaker open for 15m.");
    }
    return parseDuckDuckGoLiteResults(liteHtml, maxResults);
  });
}

export async function searchBingRss(
  input: WebSearchInput,
  maxResults: number,
  fetchImpl: FetchLike,
  timeoutMs: number,
  minIntervalMs: number,
  nowFn: () => number,
): Promise<WebSearchResultItem[]> {
  if (isEngineCoolingDown("bing_rss", nowFn())) {
    throw new Error("Bing RSS fallback is cooling down after rate limiting.");
  }
  return runPacedForEngine("bing_rss", minIntervalMs, nowFn, async () => {
    if (isEngineCoolingDown("bing_rss", nowFn())) {
      throw new Error("Bing RSS fallback is cooling down after rate limiting.");
    }
    const searchUrl = `https://www.bing.com/search?q=${encodeURIComponent(input.query)}&format=rss`;
    const response = await fetchWithTimeout(
      fetchImpl,
      searchUrl,
      {
        method: "GET",
        headers: {
          "User-Agent": BROWSER_USER_AGENT,
          Accept: "application/rss+xml, application/xml, text/xml;q=0.9",
          "Accept-Language": "en-US,en;q=0.9",
        },
      },
      timeoutMs,
    );
    if (response.status === 403 || response.status === 429 || response.status === 503) {
      tripEngineCooldown("bing_rss", nowFn());
      throw new Error(`Bing RSS blocked (HTTP ${response.status}). Cooldown open for 15m.`);
    }
    if (!response.ok) {
      throw new Error(`Bing RSS failed (HTTP ${response.status})`);
    }
    const xml = await response.text();
    if (!/<item\b/i.test(xml) && /captcha|blocked|challenge/i.test(xml)) {
      tripEngineCooldown("bing_rss", nowFn());
      throw new Error("Bing RSS returned a challenge page. Cooldown open for 15m.");
    }
    return parseBingRssResults(xml, maxResults);
  });
}
