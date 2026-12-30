import { isEngineCoolingDown, readCache, searchCache, writeCache } from "./cache-and-rate-limit";
import { tryDevFastPath } from "./dev-fast-path";
import { stripInvisibleUnicode } from "./html-markdown";
import {
  searchBingRss,
  searchBrave,
  searchBraveHtml,
  searchDuckDuckGo,
  searchExa,
  searchExaMcp,
  searchPerplexity,
  searchSearxng,
  searchTavily,
} from "./search-providers";
import type {
  WebSearchConfig,
  WebSearchEnvKey,
  WebSearchInput,
  WebSearchResolvedProvider,
  WebSearchResponse,
  WebSearchResultItem,
} from "./types";

const DEFAULT_SEARCH_TIMEOUT_MS = 15_000;
const DEFAULT_ENGINE_MIN_INTERVAL_MS = 1_500;
const FREE_ENGINE_ORDER = ["brave_html", "duckduckgo", "bing_rss"] as const;
type FreeSearchEngine = (typeof FREE_ENGINE_ORDER)[number];

function normalizeDomainList(domains?: string[]): string[] {
  if (!domains || domains.length === 0) {
    return [];
  }
  return Array.from(
    new Set(
      domains
        .map((domain) => domain.trim().toLowerCase().replace(/^\.+/, ""))
        .filter((domain) => domain.length > 0),
    ),
  );
}

function hostnameMatchesDomain(hostname: string, domain: string): boolean {
  const normalizedHost = hostname.trim().toLowerCase();
  return normalizedHost === domain || normalizedHost.endsWith(`.${domain}`);
}

function filterResultsByDomain(
  items: WebSearchResultItem[],
  allowedDomains: string[],
  blockedDomains: string[],
): WebSearchResultItem[] {
  return items.filter((item) => {
    let hostname = "";
    try {
      hostname = new URL(item.url).hostname.toLowerCase();
    } catch {
      return allowedDomains.length === 0;
    }
    if (allowedDomains.length > 0 && !allowedDomains.some((domain) => hostnameMatchesDomain(hostname, domain))) {
      return false;
    }
    if (blockedDomains.some((domain) => hostnameMatchesDomain(hostname, domain))) {
      return false;
    }
    return true;
  });
}

function formatSearchContent(provider: string, query: string, items: WebSearchResultItem[]): string {
  if (items.length === 0) {
    return `<external_web_content source="web_search:${provider}">\nNo search results found for: ${query}\n</external_web_content>`;
  }
  const lines = items.map((item, position) => {
    const cleanTitle = stripInvisibleUnicode(item.title).trim() || item.url;
    const cleanSnippet = stripInvisibleUnicode(item.snippet).replace(/\s+/g, " ").trim();
    return cleanSnippet
      ? `${position + 1}. ${cleanTitle}\n   URL: ${item.url}\n   ${cleanSnippet}`
      : `${position + 1}. ${cleanTitle}\n   URL: ${item.url}`;
  });
  return `<external_web_content source="web_search:${provider}">\n${lines.join("\n\n")}\n</external_web_content>`;
}

export function getWebSearchConfiguredKeys(
  env: Record<string, string | undefined>,
): Record<WebSearchEnvKey, boolean> {
  return {
    TAVILY_API_KEY: Boolean(env["TAVILY_API_KEY"]?.trim()),
    EXA_API_KEY: Boolean(env["EXA_API_KEY"]?.trim()),
    PERPLEXITY_API_KEY: Boolean(env["PERPLEXITY_API_KEY"]?.trim()),
    BRAVE_API_KEY: Boolean(env["BRAVE_API_KEY"]?.trim()),
  };
}

export function resolveActiveWebSearchProvider(
  config: Pick<WebSearchConfig, "provider" | "searxngUrl" | "env">,
): WebSearchResolvedProvider {
  const configured = config.provider ?? "auto";
  if (configured !== "auto") {
    return configured;
  }
  const env = config.env ?? {};
  if (env["TAVILY_API_KEY"]?.trim()) {
    return "tavily";
  }
  if (env["EXA_API_KEY"]?.trim()) {
    return "exa";
  }
  if (env["PERPLEXITY_API_KEY"]?.trim()) {
    return "perplexity";
  }
  if (env["BRAVE_API_KEY"]?.trim()) {
    return "brave";
  }
  if (config.searxngUrl?.trim()) {
    return "searxng";
  }
  return "free_router";
}

export async function executeWebSearch(
  input: WebSearchInput,
  config: WebSearchConfig = {},
): Promise<WebSearchResponse> {
  const query = input.query.trim();
  if (!query) {
    return {
      ok: false,
      provider: "none",
      results: [],
      content: "Missing search query.",
      error: "Missing search query.",
    };
  }
  const provider = resolveActiveWebSearchProvider(config);
  if (provider === "disabled") {
    const message = "Web search is disabled in Settings (MCP & Tools > Web search).";
    return { ok: false, provider, results: [], content: message, error: message };
  }

  const maxResults = Math.min(10, Math.max(1, Math.trunc(input.maxResults ?? 5)));
  const allowedDomains = normalizeDomainList(input.allowedDomains);
  const blockedDomains = normalizeDomainList(input.blockedDomains);
  const nowFn = config.now ?? Date.now;
  const nowMs = nowFn();
  const minIntervalMs =
    config.minEngineIntervalMs ?? config.ddgMinIntervalMs ?? DEFAULT_ENGINE_MIN_INTERVAL_MS;
  const cacheKey = JSON.stringify({
    provider,
    query: query.toLowerCase(),
    maxResults,
    allowedDomains,
    blockedDomains,
    searxngUrl: provider === "searxng" ? config.searxngUrl?.trim() ?? "" : "",
  });

  const cached = readCache(searchCache, cacheKey, nowMs);
  if (cached) {
    return { ...cached, cached: true };
  }

  const fetchImpl = config.fetchImpl ?? fetch;
  const timeoutMs = config.timeoutMs ?? DEFAULT_SEARCH_TIMEOUT_MS;
  const env = config.env ?? {};

  const runFreeEngine = async (engine: FreeSearchEngine): Promise<WebSearchResultItem[]> => {
    if (engine === "brave_html") {
      return searchBraveHtml(input, maxResults, fetchImpl, timeoutMs, minIntervalMs, nowFn);
    }
    if (engine === "duckduckgo") {
      return searchDuckDuckGo(input, maxResults, fetchImpl, timeoutMs, minIntervalMs, nowFn);
    }
    return searchBingRss(input, maxResults, fetchImpl, timeoutMs, minIntervalMs, nowFn);
  };

  try {
    if (provider === "free_router") {
      const fastPath = await tryDevFastPath(query, maxResults, fetchImpl, timeoutMs);
      if (fastPath && fastPath.results.length > 0) {
        const filtered = filterResultsByDomain(fastPath.results, allowedDomains, blockedDomains).slice(
          0,
          maxResults,
        );
        const fastResponse: WebSearchResponse = {
          ok: true,
          provider: fastPath.provider,
          results: filtered,
          content: formatSearchContent(fastPath.provider, query, filtered),
        };
        writeCache(searchCache, cacheKey, fastResponse, nowMs);
        return fastResponse;
      }

      const errors: string[] = [];
      for (const engine of FREE_ENGINE_ORDER) {
        if (isEngineCoolingDown(engine, nowFn())) {
          errors.push(`${engine}: cooling down`);
          continue;
        }
        try {
          const rawResults = await runFreeEngine(engine);
          const filtered = filterResultsByDomain(rawResults, allowedDomains, blockedDomains).slice(
            0,
            maxResults,
          );
          if (filtered.length > 0) {
            const response: WebSearchResponse = {
              ok: true,
              provider: engine,
              results: filtered,
              content: formatSearchContent(engine, query, filtered),
            };
            writeCache(searchCache, cacheKey, response, nowMs);
            return response;
          }
          errors.push(`${engine}: empty results`);
        } catch (engineError) {
          const message = engineError instanceof Error ? engineError.message : String(engineError);
          errors.push(`${engine}: ${message}`);
        }
      }

      const message =
        "All built-in free search engines are temporarily rate-limited or returned no results. Do not blindly retry; fetch known docs URLs directly or enable Tavily (1,000 free/mo, no card), local SearXNG, or Exa MCP in Settings > MCP & Tools.";
      return {
        ok: false,
        provider: "free_router",
        results: [],
        content: `${message}\nDetails: ${errors.join(" | ")}`,
        error: message,
        suggestedCapabilities: ["tavily_search", "searxng_search", "exa_mcp"],
      };
    }

    let rawResults: WebSearchResultItem[] = [];
    if (provider === "tavily") {
      const apiKey = env["TAVILY_API_KEY"]?.trim();
      if (!apiKey) {
        throw new Error("TAVILY_API_KEY is not configured in Settings > MCP & Tools.");
      }
      rawResults = await searchTavily(input, apiKey, maxResults, allowedDomains, blockedDomains, fetchImpl, timeoutMs);
    } else if (provider === "exa") {
      const apiKey = env["EXA_API_KEY"]?.trim();
      if (!apiKey) {
        throw new Error("EXA_API_KEY is not configured in Settings > MCP & Tools.");
      }
      rawResults = await searchExa(input, apiKey, maxResults, allowedDomains, blockedDomains, fetchImpl, timeoutMs);
    } else if (provider === "exa_mcp") {
      rawResults = await searchExaMcp(input, maxResults, fetchImpl, timeoutMs, minIntervalMs, nowFn);
    } else if (provider === "perplexity") {
      const apiKey = env["PERPLEXITY_API_KEY"]?.trim();
      if (!apiKey) {
        throw new Error("PERPLEXITY_API_KEY is not configured in Settings > MCP & Tools.");
      }
      rawResults = await searchPerplexity(input, apiKey, maxResults, allowedDomains, fetchImpl, timeoutMs);
    } else if (provider === "brave") {
      const apiKey = env["BRAVE_API_KEY"]?.trim();
      if (!apiKey) {
        throw new Error("BRAVE_API_KEY is not configured in Settings > MCP & Tools.");
      }
      rawResults = await searchBrave(input, apiKey, maxResults, fetchImpl, timeoutMs);
    } else if (provider === "searxng") {
      const searxngUrl = config.searxngUrl?.trim();
      if (!searxngUrl) {
        throw new Error("SearXNG URL is not configured in Settings > MCP & Tools.");
      }
      rawResults = await searchSearxng(input, searxngUrl, maxResults, fetchImpl, timeoutMs);
    } else if (provider === "brave_html" || provider === "duckduckgo" || provider === "bing_rss") {
      rawResults = await runFreeEngine(provider);
    }

    const filtered = filterResultsByDomain(rawResults, allowedDomains, blockedDomains).slice(0, maxResults);
    const response: WebSearchResponse = {
      ok: true,
      provider,
      results: filtered,
      content: formatSearchContent(provider, query, filtered),
    };
    writeCache(searchCache, cacheKey, response, nowMs);
    return response;
  } catch (searchError) {
    const message = searchError instanceof Error ? searchError.message : String(searchError);
    const isRateLimited = /rate limit|cooling down|Circuit breaker|429|402|432|202|challenge/i.test(
      message,
    );
    return {
      ok: false,
      provider,
      results: [],
      content: message,
      error: message,
      suggestedCapabilities: isRateLimited
        ? ["tavily_search", "searxng_search", "exa_mcp"]
        : undefined,
    };
  }
}
