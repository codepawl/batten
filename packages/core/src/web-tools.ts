import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { WebSearchProvider } from "@batten/protocol";

export const WEB_SEARCH_ENV_KEYS = [
  "TAVILY_API_KEY",
  "EXA_API_KEY",
  "PERPLEXITY_API_KEY",
  "BRAVE_API_KEY",
] as const;

export type WebSearchEnvKey = (typeof WEB_SEARCH_ENV_KEYS)[number];

export interface WebSearchInput {
  query: string;
  maxResults?: number;
  allowedDomains?: string[];
  blockedDomains?: string[];
}

export interface WebSearchResultItem {
  title: string;
  url: string;
  snippet: string;
}

export interface WebSearchResponse {
  ok: boolean;
  provider: string;
  cached?: boolean;
  results: WebSearchResultItem[];
  content: string;
  error?: string;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface WebSearchConfig {
  provider?: WebSearchProvider;
  searxngUrl?: string | null;
  env?: Record<string, string | undefined>;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  ddgMinIntervalMs?: number;
  now?: () => number;
}

export interface WebFetchInput {
  url: string;
  offset?: number;
  maxChars?: number;
}

export interface WebFetchResponse {
  ok: boolean;
  url: string;
  status?: number;
  contentType?: string;
  cached?: boolean;
  redirectedTo?: string;
  totalChars?: number;
  offset?: number;
  hasMore?: boolean;
  content: string;
  error?: string;
}

export interface WebFetchConfig {
  fetchImpl?: FetchLike;
  lookupFn?: (hostname: string) => Promise<string[]>;
  timeoutMs?: number;
  maxRawBytes?: number;
  maxOutputChars?: number;
  now?: () => number;
}

interface CacheEntry<Value> {
  expiresAt: number;
  value: Value;
}

const DEFAULT_CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_CACHE_ENTRIES = 64;
const DEFAULT_SEARCH_TIMEOUT_MS = 15_000;
const DEFAULT_FETCH_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_RAW_BYTES = 10 * 1024 * 1024;
const DEFAULT_MAX_OUTPUT_CHARS = 40_000;
const MAX_REDIRECT_HOPS = 3;
const DEFAULT_DDG_MIN_INTERVAL_MS = 2_000;
const DDG_CIRCUIT_BREAKER_MS = 5 * 60 * 1000;
const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const searchCache = new Map<string, CacheEntry<WebSearchResponse>>();
const fetchCache = new Map<string, CacheEntry<string>>();
let ddgCircuitOpenUntil = 0;
let ddgLastRequestAt = 0;
let ddgQueue: Promise<void> = Promise.resolve();

export function clearWebToolCaches(): void {
  searchCache.clear();
  fetchCache.clear();
  ddgCircuitOpenUntil = 0;
  ddgLastRequestAt = 0;
}

function readCache<Value>(
  cache: Map<string, CacheEntry<Value>>,
  key: string,
  nowMs: number,
): Value | undefined {
  const existing = cache.get(key);
  if (!existing) {
    return undefined;
  }
  if (existing.expiresAt <= nowMs) {
    cache.delete(key);
    return undefined;
  }
  return existing.value;
}

function writeCache<Value>(
  cache: Map<string, CacheEntry<Value>>,
  key: string,
  value: Value,
  nowMs: number,
): void {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      cache.delete(oldestKey);
    }
  }
  cache.set(key, {
    expiresAt: nowMs + DEFAULT_CACHE_TTL_MS,
    value,
  });
}

function stripInvisibleUnicode(text: string): string {
  return text.replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, "");
}

function decodeHtmlEntities(input: string): string {
  const named: Record<string, string> = {
    "&amp;": "&",
    "&lt;": "<",
    "&gt;": ">",
    "&quot;": "\"",
    "&#39;": "'",
    "&apos;": "'",
    "&nbsp;": " ",
  };
  return input
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/gi, (match) => named[match.toLowerCase()] ?? match)
    .replace(/&#(\d+);/g, (_match, decimal: string) => {
      const codePoint = Number.parseInt(decimal, 10);
      return Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : "";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => {
      const codePoint = Number.parseInt(hex, 16);
      return Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : "";
    });
}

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
): Exclude<WebSearchProvider, "auto"> {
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
  return "duckduckgo";
}

function normalizeIpv4Octets(address: string): number[] | null {
  const parts = address.split(".");
  if (parts.length !== 4) {
    return null;
  }
  const octets = parts.map((part) => Number.parseInt(part, 10));
  if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    return null;
  }
  return octets;
}

function isBlockedIpv4(address: string): boolean {
  const octets = normalizeIpv4Octets(address);
  if (!octets) {
    return true;
  }
  const first = octets[0]!;
  const second = octets[1]!;
  if (first === 0 || first === 10 || first === 127) {
    return true;
  }
  if (first === 169 && second === 254) {
    return true;
  }
  if (first === 172 && second >= 16 && second <= 31) {
    return true;
  }
  if (first === 192 && second === 168) {
    return true;
  }
  if (first === 100 && second >= 64 && second <= 127) {
    return true;
  }
  return false;
}

function isBlockedIpAddress(rawAddress: string): boolean {
  const address = rawAddress.trim().toLowerCase().replace(/^\[|\]$/g, "").split("%")[0] ?? "";
  const version = isIP(address);
  if (version === 4) {
    return isBlockedIpv4(address);
  }
  if (version === 6) {
    if (address === "::" || address === "::1") {
      return true;
    }
    if (address.startsWith("::ffff:")) {
      const mapped = address.slice("::ffff:".length);
      if (isIP(mapped) === 4) {
        return isBlockedIpv4(mapped);
      }
      const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(mapped);
      if (hexMatch) {
        const high = Number.parseInt(hexMatch[1]!, 16);
        const low = Number.parseInt(hexMatch[2]!, 16);
        const dotted = `${(high >> 8) & 0xff}.${high & 0xff}.${(low >> 8) & 0xff}.${low & 0xff}`;
        return isBlockedIpv4(dotted);
      }
      return true;
    }
    const firstHextet = Number.parseInt(address.split(":")[0] || "0", 16);
    if (Number.isNaN(firstHextet)) {
      return true;
    }
    // Unique local fc00::/7 and link-local fe80::/10
    if ((firstHextet & 0xfe00) === 0xfc00 || (firstHextet & 0xffc0) === 0xfe80) {
      return true;
    }
    return false;
  }
  return true;
}

export function isBlockedSsrfHost(hostname: string, resolvedAddresses: string[] = []): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!normalized) {
    return true;
  }
  if (
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized.endsWith(".local") ||
    normalized.endsWith(".internal") ||
    normalized === "metadata.google.internal"
  ) {
    return true;
  }
  if (isIP(normalized) !== 0) {
    return isBlockedIpAddress(normalized);
  }
  for (const address of resolvedAddresses) {
    if (isBlockedIpAddress(address)) {
      return true;
    }
  }
  return false;
}

async function defaultDnsLookup(hostname: string): Promise<string[]> {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((record) => record.address);
}

async function fetchWithTimeout(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Request timed out after ${timeoutMs}ms`)), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function searchTavily(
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

async function searchExa(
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

async function searchPerplexity(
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

async function searchBrave(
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

async function searchSearxng(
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

function unwrapDuckDuckGoUrl(rawHref: string): string {
  const decoded = decodeHtmlEntities(rawHref).trim();
  const normalized = decoded.startsWith("//") ? `https:${decoded}` : decoded;
  try {
    const parsed = new URL(normalized);
    if (parsed.hostname.endsWith("duckduckgo.com") && parsed.pathname.startsWith("/l/")) {
      const target = parsed.searchParams.get("uddg");
      if (target) {
        return target;
      }
    }
    return parsed.toString();
  } catch {
    return decoded;
  }
}

function stripHtmlTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

export function parseDuckDuckGoHtmlResults(html: string, maxResults: number): WebSearchResultItem[] {
  const items: WebSearchResultItem[] = [];
  const anchorRegex = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const snippetRegex = /<(?:a|div)[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div)>/gi;

  const anchors: Array<{ href: string; title: string; endIndex: number }> = [];
  let anchorMatch: RegExpExecArray | null;
  while ((anchorMatch = anchorRegex.exec(html)) !== null) {
    anchors.push({
      href: anchorMatch[1] ?? "",
      title: stripHtmlTags(anchorMatch[2] ?? ""),
      endIndex: anchorMatch.index + anchorMatch[0].length,
    });
  }

  for (let position = 0; position < anchors.length && items.length < maxResults; position += 1) {
    const current = anchors[position]!;
    const nextStart = anchors[position + 1]?.endIndex ?? html.length;
    const chunk = html.slice(current.endIndex, Math.min(nextStart, current.endIndex + 2500));
    snippetRegex.lastIndex = 0;
    const snippetMatch = snippetRegex.exec(chunk);
    const url = unwrapDuckDuckGoUrl(current.href);
    if (!url || (!url.startsWith("http://") && !url.startsWith("https://"))) {
      continue;
    }
    items.push({
      title: current.title || url,
      url,
      snippet: snippetMatch ? stripHtmlTags(snippetMatch[1] ?? "") : "",
    });
  }
  return items;
}

async function searchDuckDuckGo(
  input: WebSearchInput,
  maxResults: number,
  fetchImpl: FetchLike,
  timeoutMs: number,
  minIntervalMs: number,
  nowFn: () => number,
): Promise<WebSearchResultItem[]> {
  if (nowFn() < ddgCircuitOpenUntil) {
    throw new Error(
      "DuckDuckGo fallback is cooling down after rate limiting. Configure TAVILY_API_KEY, EXA_API_KEY, PERPLEXITY_API_KEY, BRAVE_API_KEY, or a SearXNG URL in Settings > MCP & Tools.",
    );
  }

  const runRequest = async (): Promise<WebSearchResultItem[]> => {
    if (nowFn() < ddgCircuitOpenUntil) {
      throw new Error(
        "DuckDuckGo fallback is cooling down after rate limiting. Configure a search API key or SearXNG URL in Settings > MCP & Tools.",
      );
    }
    const elapsed = nowFn() - ddgLastRequestAt;
    if (minIntervalMs > 0 && elapsed < minIntervalMs) {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, minIntervalMs - elapsed));
    }
    ddgLastRequestAt = nowFn();

    const searchUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(input.query)}`;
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
    if (response.status === 202 || response.status === 403 || response.status === 429) {
      ddgCircuitOpenUntil = nowFn() + DDG_CIRCUIT_BREAKER_MS;
      throw new Error(
        `DuckDuckGo fallback blocked (HTTP ${response.status}). Circuit breaker open for 5m; configure a search API key or SearXNG URL in Settings > MCP & Tools.`,
      );
    }
    if (!response.ok) {
      throw new Error(`DuckDuckGo search failed (HTTP ${response.status})`);
    }
    const html = await response.text();
    if (/anomaly-modal|captcha|Please complete the following challenge/i.test(html)) {
      ddgCircuitOpenUntil = nowFn() + DDG_CIRCUIT_BREAKER_MS;
      throw new Error(
        "DuckDuckGo returned a bot challenge. Circuit breaker open for 5m; configure a search API key or SearXNG URL in Settings > MCP & Tools.",
      );
    }
    return parseDuckDuckGoHtmlResults(html, maxResults);
  };

  const resultPromise = ddgQueue.then(runRequest, runRequest);
  ddgQueue = resultPromise.then(
    () => undefined,
    () => undefined,
  );
  return resultPromise;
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

  try {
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
    } else {
      rawResults = await searchDuckDuckGo(
        input,
        maxResults,
        fetchImpl,
        timeoutMs,
        config.ddgMinIntervalMs ?? DEFAULT_DDG_MIN_INTERVAL_MS,
        nowFn,
      );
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
    return {
      ok: false,
      provider,
      results: [],
      content: message,
      error: message,
    };
  }
}

function extractMainContentBlock(html: string): string {
  const mainMatch = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(html);
  if (mainMatch?.[1] && stripHtmlTags(mainMatch[1]).length >= 120) {
    return mainMatch[1];
  }
  const articleMatch = /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(html);
  if (articleMatch?.[1] && stripHtmlTags(articleMatch[1]).length >= 120) {
    return articleMatch[1];
  }
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html);
  return bodyMatch?.[1] ?? html;
}

export function htmlToCleanMarkdown(html: string): string {
  let working = html.replace(/<!--[\s\S]*?-->/g, "");
  working = working.replace(
    /<(script|style|noscript|template|svg|iframe|object|embed)\b[^>]*>[\s\S]*?<\/\1>/gi,
    "",
  );
  working = working.replace(
    /<(div|section|span|p)\b[^>]*(?:\bhidden\b|aria-hidden=["']true["']|style=["'][^"']*display\s*:\s*none[^"']*["'])[^>]*>[\s\S]*?<\/\1>/gi,
    "",
  );
  working = extractMainContentBlock(working);
  working = working.replace(/<(nav|footer|aside)\b[^>]*>[\s\S]*?<\/\1>/gi, "");

  working = working.replace(/<pre\b[^>]*>\s*(?:<code\b[^>]*>)?([\s\S]*?)(?:<\/code>)?\s*<\/pre>/gi, (_match, inner: string) => {
    const decoded = decodeHtmlEntities(inner.replace(/<[^>]+>/g, ""));
    return `\n\n\`\`\`\n${decoded.trim()}\n\`\`\`\n\n`;
  });
  working = working.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_match, inner: string) => {
    return `\`${decodeHtmlEntities(inner.replace(/<[^>]+>/g, "")).trim()}\``;
  });
  working = working.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_match, level: string, inner: string) => {
    const hashes = "#".repeat(Math.min(6, Math.max(1, Number.parseInt(level, 10))));
    return `\n\n${hashes} ${stripHtmlTags(inner)}\n\n`;
  });
  working = working.replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_match, href: string, label: string) => {
    const cleanLabel = stripHtmlTags(label);
    const cleanHref = decodeHtmlEntities(href).trim();
    if (!cleanLabel || !cleanHref || cleanHref.startsWith("javascript:")) {
      return cleanLabel;
    }
    return `[${cleanLabel}](${cleanHref})`;
  });
  working = working.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_match, inner: string) => {
    const lines = stripHtmlTags(inner).split(/\n/).filter(Boolean);
    return `\n\n${lines.map((line) => `> ${line}`).join("\n")}\n\n`;
  });
  working = working.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_match, inner: string) => {
    const text = stripHtmlTags(inner);
    return text ? `\n- ${text}` : "";
  });
  working = working.replace(/<br\s*\/?>/gi, "\n");
  working = working.replace(/<\/(p|div|section|tr|ul|ol|table)>/gi, "\n\n");
  working = working.replace(/<\/(th|td)>/gi, " | ");
  working = working.replace(/<[^>]+>/g, "");
  working = decodeHtmlEntities(working);
  working = stripInvisibleUnicode(working);
  working = working
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return working;
}

async function readBoundedResponseText(response: Response, maxRawBytes: number): Promise<string> {
  if (!response.body) {
    const fallback = await response.text();
    return fallback.slice(0, maxRawBytes);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (totalBytes < maxRawBytes) {
      const readChunk = await reader.read();
      if (readChunk.done) {
        break;
      }
      const value = readChunk.value;
      if (!value) {
        continue;
      }
      const remaining = maxRawBytes - totalBytes;
      if (value.byteLength > remaining) {
        chunks.push(value.subarray(0, remaining));
        totalBytes += remaining;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      totalBytes += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(totalBytes);
  let cursor = 0;
  for (const chunk of chunks) {
    combined.set(chunk, cursor);
    cursor += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(combined);
}

async function validatePublicUrl(
  rawUrl: string,
  lookupFn: (hostname: string) => Promise<string[]>,
): Promise<{ ok: true; url: URL } | { ok: false; error: string }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, error: `Invalid URL: ${rawUrl}` };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: `Unsupported URL protocol: ${parsed.protocol}` };
  }
  if (isBlockedSsrfHost(parsed.hostname)) {
    return { ok: false, error: `Blocked private or local host: ${parsed.hostname}` };
  }
  if (isIP(parsed.hostname.replace(/^\[|\]$/g, "")) === 0) {
    try {
      const resolvedAddresses = await lookupFn(parsed.hostname);
      if (isBlockedSsrfHost(parsed.hostname, resolvedAddresses)) {
        return { ok: false, error: `Blocked host resolving to private address: ${parsed.hostname}` };
      }
    } catch (dnsError) {
      const message = dnsError instanceof Error ? dnsError.message : String(dnsError);
      return { ok: false, error: `DNS lookup failed for ${parsed.hostname}: ${message}` };
    }
  }
  return { ok: true, url: parsed };
}

function paginateFetchedContent(
  url: string,
  status: number,
  contentType: string,
  fullText: string,
  offset: number,
  maxChars: number,
  cached: boolean,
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
    totalChars,
    offset: safeOffset,
    hasMore,
    content: `<external_web_content source="${url}" status="${status}">\n${slice}${footer}\n</external_web_content>`,
  };
}

export async function executeWebFetch(
  input: WebFetchInput,
  config: WebFetchConfig = {},
): Promise<WebFetchResponse> {
  const rawUrl = input.url.trim();
  const lookupFn = config.lookupFn ?? defaultDnsLookup;
  const initialValidation = await validatePublicUrl(rawUrl, lookupFn);
  if (!initialValidation.ok) {
    return { ok: false, url: rawUrl, content: initialValidation.error, error: initialValidation.error };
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
            "User-Agent": "batten/1.0",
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
    const isHtml = /text\/html|application\/xhtml\+xml/i.test(contentType) || (!/markdown|plain|json/i.test(contentType) && /<html|<body|<main|<article/i.test(rawBody));
    const cleanText = isHtml ? htmlToCleanMarkdown(rawBody) : stripInvisibleUnicode(rawBody).trim();

    if (response.ok) {
      writeCache(fetchCache, canonicalUrl, cleanText, nowMs);
      writeCache(fetchCache, currentUrl.toString(), cleanText, nowMs);
    }

    if (!response.ok) {
      const errorText = `HTTP ${response.status} fetching ${currentUrl.toString()}\n${cleanText.slice(0, 1200)}`;
      return {
        ok: false,
        url: currentUrl.toString(),
        status: response.status,
        contentType,
        content: errorText,
        error: `HTTP ${response.status}`,
      };
    }

    return paginateFetchedContent(currentUrl.toString(), response.status, contentType, cleanText, offset, maxChars, false);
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
