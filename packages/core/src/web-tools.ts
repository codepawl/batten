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

export type WebSearchResolvedProvider = Exclude<WebSearchProvider, "auto"> | "free_router";

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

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
  suggestedCapabilities?: string[];
}

export interface WebSearchConfig {
  provider?: WebSearchProvider;
  searxngUrl?: string | null;
  env?: Record<string, string | undefined>;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  ddgMinIntervalMs?: number;
  minEngineIntervalMs?: number;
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
  renderedSpa?: boolean;
  content: string;
  error?: string;
  suggestedCapabilities?: string[];
}

export interface WebFetchConfig {
  fetchImpl?: FetchLike;
  lookupFn?: (hostname: string) => Promise<string[]>;
  renderSpaHtml?: (url: string) => Promise<string | null>;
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
const DEFAULT_ENGINE_MIN_INTERVAL_MS = 1_500;
const ENGINE_COOLDOWN_MS = 15 * 60 * 1000;
const FREE_ENGINE_ORDER = ["brave_html", "duckduckgo", "bing_rss"] as const;
type FreeSearchEngine = (typeof FREE_ENGINE_ORDER)[number];

const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";
const BATTEN_USER_AGENT = "batten/1.0 (https://codepawl.com)";

const searchCache = new Map<string, CacheEntry<WebSearchResponse>>();
const fetchCache = new Map<string, CacheEntry<string>>();
const engineCooldownUntil = new Map<string, number>();
const engineLastRequestAt = new Map<string, number>();
const engineQueues = new Map<string, Promise<void>>();

export function clearWebToolCaches(): void {
  searchCache.clear();
  fetchCache.clear();
  engineCooldownUntil.clear();
  engineLastRequestAt.clear();
  engineQueues.clear();
}

export function getFreeSearchEngineCooldowns(nowMs = Date.now()): Record<string, number> {
  const active: Record<string, number> = {};
  for (const [engine, until] of engineCooldownUntil.entries()) {
    if (until > nowMs) {
      active[engine] = until - nowMs;
    }
  }
  return active;
}

function isEngineCoolingDown(engine: string, nowMs: number): boolean {
  const until = engineCooldownUntil.get(engine) ?? 0;
  return nowMs < until;
}

function tripEngineCooldown(engine: string, nowMs: number): void {
  engineCooldownUntil.set(engine, nowMs + ENGINE_COOLDOWN_MS);
}

async function runPacedForEngine<Result>(
  engine: string,
  minIntervalMs: number,
  nowFn: () => number,
  task: () => Promise<Result>,
): Promise<Result> {
  const previousQueue = engineQueues.get(engine) ?? Promise.resolve();
  const execution = async (): Promise<Result> => {
    const elapsed = nowFn() - (engineLastRequestAt.get(engine) ?? 0);
    if (minIntervalMs > 0 && elapsed < minIntervalMs) {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, minIntervalMs - elapsed));
    }
    engineLastRequestAt.set(engine, nowFn());
    return task();
  };
  const nextPromise = previousQueue.then(execution, execution);
  engineQueues.set(
    engine,
    nextPromise.then(
      () => undefined,
      () => undefined,
    ),
  );
  return nextPromise;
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

export function rewriteGithubBlobUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname.toLowerCase() !== "github.com") {
      return rawUrl;
    }
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (segments.length >= 5 && segments[2] === "blob") {
      const owner = segments[0]!;
      const repository = segments[1]!;
      const rest = segments.slice(3).join("/");
      return `https://raw.githubusercontent.com/${owner}/${repository}/${rest}`;
    }
    return rawUrl;
  } catch {
    return rawUrl;
  }
}

export function isLikelySpaShell(rawHtml: string, cleanMarkdown: string): boolean {
  if (cleanMarkdown.trim().length >= 300) {
    return false;
  }
  return /<div[^>]*id=["'](?:root|app|__next)["']|__NEXT_DATA__|__NUXT__|enable JavaScript|Please turn JavaScript on|requires JavaScript/i.test(
    rawHtml,
  );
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

function stripHtmlTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function unwrapCdata(text: string): string {
  return text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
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
    if (/duckduckgo\.com\/y\.js/i.test(url)) {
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

export function parseDuckDuckGoLiteResults(html: string, maxResults: number): WebSearchResultItem[] {
  const items: WebSearchResultItem[] = [];
  const linkRegex = /<a[^>]*class=['"][^'"]*result-link[^'"]*['"][^>]*href=['"]([^'"]+)['"][^>]*>([\s\S]*?)<\/a>/gi;
  const snippetRegex = /<td[^>]*class=['"][^'"]*result-snippet[^'"]*['"][^>]*>([\s\S]*?)<\/td>/gi;

  const anchors: Array<{ href: string; title: string; endIndex: number }> = [];
  let linkMatch: RegExpExecArray | null;
  while ((linkMatch = linkRegex.exec(html)) !== null) {
    anchors.push({
      href: linkMatch[1] ?? "",
      title: stripHtmlTags(linkMatch[2] ?? ""),
      endIndex: linkMatch.index + linkMatch[0].length,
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
    if (/duckduckgo\.com\/y\.js/i.test(url)) {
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

export function parseBraveHtmlResults(html: string, maxResults: number): WebSearchResultItem[] {
  const items: WebSearchResultItem[] = [];
  const seenUrls = new Set<string>();
  const webBlockRegex = /<div[^>]*data-type=["']web["'][^>]*>([\s\S]*?)(?=<div[^>]*data-type=["']|$)/gi;
  const blocks: string[] = [];
  let blockMatch: RegExpExecArray | null;
  while ((blockMatch = webBlockRegex.exec(html)) !== null) {
    blocks.push(blockMatch[1] ?? "");
  }
  const sourceChunks = blocks.length > 0 ? blocks : [html];

  for (const chunk of sourceChunks) {
    if (items.length >= maxResults) {
      break;
    }
    const anchorRegex = /<a[^>]*href=["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let selectedUrl = "";
    let selectedTitle = "";
    let anchorEnd = 0;
    let anchorMatch: RegExpExecArray | null;
    while ((anchorMatch = anchorRegex.exec(chunk)) !== null) {
      const candidateUrl = decodeHtmlEntities(anchorMatch[1] ?? "").trim();
      if (/^https?:\/\/(?:[\w-]+\.)?search\.brave\.com\b/i.test(candidateUrl)) {
        continue;
      }
      if (/^https?:\/\/(?:[\w-]+\.)?brave\.com\/(?:search|settings|help)/i.test(candidateUrl)) {
        continue;
      }
      const titleMatch = /class=["'][^"']*title[^"']*["'][^>]*>([\s\S]*?)<\//i.exec(anchorMatch[2] ?? "");
      const candidateTitle = stripHtmlTags(titleMatch?.[1] ?? anchorMatch[2] ?? "");
      if (candidateTitle.length < 3) {
        continue;
      }
      selectedUrl = candidateUrl;
      selectedTitle = candidateTitle;
      anchorEnd = anchorMatch.index + anchorMatch[0].length;
      break;
    }
    if (!selectedUrl || seenUrls.has(selectedUrl)) {
      continue;
    }
    seenUrls.add(selectedUrl);
    const tail = chunk.slice(anchorEnd, Math.min(chunk.length, anchorEnd + 3000));
    const snippetMatch = /class=["'][^"']*(?:snippet-description|generic-snippet|content)[^"']*["'][^>]*>([\s\S]*?)<\/(?:div|p|span)>/i.exec(
      tail,
    );
    items.push({
      title: selectedTitle,
      url: selectedUrl,
      snippet: snippetMatch ? stripHtmlTags(snippetMatch[1] ?? "") : "",
    });
  }
  return items;
}

export function parseBingRssResults(xml: string, maxResults: number): WebSearchResultItem[] {
  const items: WebSearchResultItem[] = [];
  const itemRegex = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let itemMatch: RegExpExecArray | null;
  while ((itemMatch = itemRegex.exec(xml)) !== null && items.length < maxResults) {
    const block = itemMatch[1] ?? "";
    const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(block);
    const linkMatch = /<link\b[^>]*>([\s\S]*?)<\/link>/i.exec(block);
    const descriptionMatch = /<description\b[^>]*>([\s\S]*?)<\/description>/i.exec(block);
    const url = decodeHtmlEntities(unwrapCdata(linkMatch?.[1] ?? "")).trim();
    if (!url || (!url.startsWith("http://") && !url.startsWith("https://"))) {
      continue;
    }
    const title = stripHtmlTags(unwrapCdata(titleMatch?.[1] ?? "")) || url;
    const snippet = stripHtmlTags(unwrapCdata(descriptionMatch?.[1] ?? ""));
    items.push({ title, url, snippet });
  }
  return items;
}

function parseExaMcpTextPayload(rawText: string, maxResults: number): WebSearchResultItem[] {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return [];
  }
  try {
    const parsed = JSON.parse(trimmed) as {
      results?: Array<{ title?: string; url?: string; text?: string; highlights?: string[] }>;
    };
    if (Array.isArray(parsed.results)) {
      return parsed.results
        .filter((entry) => typeof entry.url === "string" && entry.url.length > 0)
        .slice(0, maxResults)
        .map((entry) => ({
          title: entry.title ?? entry.url ?? "",
          url: entry.url ?? "",
          snippet: entry.highlights?.[0] ?? entry.text?.slice(0, 320) ?? "",
        }));
    }
  } catch {
    // Parse Exa's plain-text structured blocks below.
  }

  const blocks = trimmed.split(/(?=^Title:\s)/gm);
  const items: WebSearchResultItem[] = [];
  for (const block of blocks) {
    if (items.length >= maxResults) {
      break;
    }
    const titleMatch = /^Title:\s*(.+)$/m.exec(block);
    const urlMatch = /^URL:\s*(https?:\/\/\S+)/m.exec(block);
    if (!urlMatch?.[1]) {
      continue;
    }
    const textMatch = /^(?:Text|Highlights?):\s*([\s\S]+)/m.exec(block);
    items.push({
      title: titleMatch?.[1]?.trim() || urlMatch[1],
      url: urlMatch[1].trim(),
      snippet: textMatch?.[1]?.replace(/\s+/g, " ").trim().slice(0, 320) ?? "",
    });
  }
  return items;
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

async function searchExaMcp(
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

async function searchBraveHtml(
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

async function searchDuckDuckGo(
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

async function searchBingRss(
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

async function tryDevFastPath(
  query: string,
  maxResults: number,
  fetchImpl: FetchLike,
  timeoutMs: number,
): Promise<{ provider: string; results: WebSearchResultItem[] } | null> {
  const siteMatch = /\bsite:([^\s]+)/i.exec(query);
  if (!siteMatch?.[1]) {
    return null;
  }
  const siteHost = siteMatch[1].toLowerCase().replace(/^www\./, "");
  const cleanQuery = query.replace(siteMatch[0], "").trim();
  if (!cleanQuery) {
    return null;
  }

  try {
    if (siteHost === "developer.mozilla.org") {
      const response = await fetchWithTimeout(
        fetchImpl,
        `https://developer.mozilla.org/api/v1/search?q=${encodeURIComponent(cleanQuery)}`,
        { method: "GET", headers: { Accept: "application/json", "User-Agent": BATTEN_USER_AGENT } },
        timeoutMs,
      );
      if (!response.ok) return null;
      const payload = (await response.json()) as {
        documents?: Array<{ title?: string; mdn_url?: string; summary?: string }>;
      };
      return {
        provider: "mdn",
        results: (payload.documents ?? []).slice(0, maxResults).map((entry) => ({
          title: entry.title ?? "",
          url: entry.mdn_url ? `https://developer.mozilla.org${entry.mdn_url}` : "https://developer.mozilla.org",
          snippet: entry.summary ?? "",
        })),
      };
    }

    if (siteHost === "news.ycombinator.com") {
      const response = await fetchWithTimeout(
        fetchImpl,
        `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(cleanQuery)}&hitsPerPage=${maxResults}`,
        { method: "GET", headers: { Accept: "application/json", "User-Agent": BATTEN_USER_AGENT } },
        timeoutMs,
      );
      if (!response.ok) return null;
      const payload = (await response.json()) as {
        hits?: Array<{ title?: string; url?: string; objectID?: string; story_text?: string }>;
      };
      return {
        provider: "hn_algolia",
        results: (payload.hits ?? []).slice(0, maxResults).map((entry) => ({
          title: entry.title ?? "Hacker News item",
          url: entry.url || `https://news.ycombinator.com/item?id=${entry.objectID ?? ""}`,
          snippet: entry.story_text ? stripHtmlTags(entry.story_text).slice(0, 280) : "",
        })),
      };
    }

    if (siteHost === "en.wikipedia.org") {
      const response = await fetchWithTimeout(
        fetchImpl,
        `https://en.wikipedia.org/w/rest.php/v1/search/page?q=${encodeURIComponent(cleanQuery)}&limit=${maxResults}`,
        { method: "GET", headers: { Accept: "application/json", "User-Agent": BATTEN_USER_AGENT } },
        timeoutMs,
      );
      if (!response.ok) return null;
      const payload = (await response.json()) as {
        pages?: Array<{ title?: string; key?: string; excerpt?: string }>;
      };
      return {
        provider: "wikipedia",
        results: (payload.pages ?? []).slice(0, maxResults).map((entry) => ({
          title: entry.title ?? entry.key ?? "",
          url: `https://en.wikipedia.org/wiki/${encodeURIComponent(entry.key ?? entry.title ?? "")}`,
          snippet: entry.excerpt ? stripHtmlTags(entry.excerpt) : "",
        })),
      };
    }

    if (siteHost === "npmjs.com") {
      const response = await fetchWithTimeout(
        fetchImpl,
        `https://registry.npmjs.org/-/v1/search?text=${encodeURIComponent(cleanQuery)}&size=${maxResults}`,
        { method: "GET", headers: { Accept: "application/json", "User-Agent": BATTEN_USER_AGENT } },
        timeoutMs,
      );
      if (!response.ok) return null;
      const payload = (await response.json()) as {
        objects?: Array<{ package?: { name?: string; description?: string; links?: { npm?: string } } }>;
      };
      return {
        provider: "npm",
        results: (payload.objects ?? []).slice(0, maxResults).map((entry) => ({
          title: entry.package?.name ?? "",
          url: entry.package?.links?.npm ?? `https://www.npmjs.com/package/${entry.package?.name ?? ""}`,
          snippet: entry.package?.description ?? "",
        })),
      };
    }

    if (siteHost === "crates.io") {
      const response = await fetchWithTimeout(
        fetchImpl,
        `https://crates.io/api/v1/crates?q=${encodeURIComponent(cleanQuery)}&per_page=${maxResults}`,
        { method: "GET", headers: { Accept: "application/json", "User-Agent": BATTEN_USER_AGENT } },
        timeoutMs,
      );
      if (!response.ok) return null;
      const payload = (await response.json()) as {
        crates?: Array<{ name?: string; description?: string }>;
      };
      return {
        provider: "crates",
        results: (payload.crates ?? []).slice(0, maxResults).map((entry) => ({
          title: entry.name ?? "",
          url: `https://crates.io/crates/${entry.name ?? ""}`,
          snippet: entry.description ?? "",
        })),
      };
    }

    if (siteHost === "arxiv.org") {
      const response = await fetchWithTimeout(
        fetchImpl,
        `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(cleanQuery)}&max_results=${maxResults}`,
        { method: "GET", headers: { Accept: "application/atom+xml", "User-Agent": BATTEN_USER_AGENT } },
        timeoutMs,
      );
      if (!response.ok) return null;
      const xmlText = await response.text();
      const entries = xmlText.split(/<entry>/i).slice(1, maxResults + 1);
      const results: WebSearchResultItem[] = entries.map((chunk) => {
        const titleMatch = /<title>([\s\S]*?)<\/title>/i.exec(chunk);
        const idMatch = /<id>([\s\S]*?)<\/id>/i.exec(chunk);
        const summaryMatch = /<summary>([\s\S]*?)<\/summary>/i.exec(chunk);
        return {
          title: (titleMatch?.[1] ?? "arXiv paper").replace(/\s+/g, " ").trim(),
          url: (idMatch?.[1] ?? "https://arxiv.org").trim(),
          snippet: (summaryMatch?.[1] ?? "").replace(/\s+/g, " ").trim().slice(0, 280),
        };
      });
      return { provider: "arxiv", results };
    }

    if (siteHost === "pypi.org") {
      const pkgSlug = cleanQuery.split(/\s+/)[0] ?? cleanQuery;
      const response = await fetchWithTimeout(
        fetchImpl,
        `https://pypi.org/pypi/${encodeURIComponent(pkgSlug)}/json`,
        { method: "GET", headers: { Accept: "application/json", "User-Agent": BATTEN_USER_AGENT } },
        timeoutMs,
      );
      if (!response.ok) return null;
      const payload = (await response.json()) as {
        info?: { name?: string; version?: string; summary?: string; home_page?: string; project_url?: string };
      };
      if (!payload.info?.name) return null;
      return {
        provider: "pypi",
        results: [
          {
            title: `${payload.info.name} ${payload.info.version ?? ""}`.trim(),
            url: payload.info.project_url ?? `https://pypi.org/project/${encodeURIComponent(payload.info.name)}/`,
            snippet: payload.info.summary ?? "",
          },
        ],
      };
    }

    if (siteHost === "stackoverflow.com" || siteHost === "stackexchange.com") {
      const response = await fetchWithTimeout(
        fetchImpl,
        `https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=relevance&site=stackoverflow&pagesize=${maxResults}&q=${encodeURIComponent(cleanQuery)}`,
        { method: "GET", headers: { Accept: "application/json", "User-Agent": BATTEN_USER_AGENT } },
        timeoutMs,
      );
      if (!response.ok) return null;
      const payload = (await response.json()) as {
        items?: Array<{ title?: string; link?: string; score?: number; is_answered?: boolean; answer_count?: number }>;
      };
      return {
        provider: "stackexchange",
        results: (payload.items ?? []).slice(0, maxResults).map((entry) => ({
          title: entry.title ? stripHtmlTags(entry.title) : "Stack Overflow question",
          url: entry.link ?? "https://stackoverflow.com",
          snippet: `Score ${entry.score ?? 0}, ${entry.answer_count ?? 0} answers${entry.is_answered ? " (answered)" : ""}`,
        })),
      };
    }

    if (siteHost === "github.com") {
      const ghToken = await readCachedGhAuthToken();
      if (!ghToken) {
        return null;
      }
      const response = await fetchWithTimeout(
        fetchImpl,
        `https://api.github.com/search/code?q=${encodeURIComponent(cleanQuery)}&per_page=${maxResults}`,
        {
          method: "GET",
          headers: {
            Accept: "application/vnd.github+json",
            Authorization: `Bearer ${ghToken}`,
            "User-Agent": BATTEN_USER_AGENT,
          },
        },
        timeoutMs,
      );
      if (!response.ok) return null;
      const payload = (await response.json()) as {
        items?: Array<{ name?: string; path?: string; html_url?: string; repository?: { full_name?: string } }>;
      };
      return {
        provider: "github_code_search",
        results: (payload.items ?? []).slice(0, maxResults).map((entry) => ({
          title: `${entry.repository?.full_name ?? ""}:${entry.path ?? entry.name ?? ""}`.replace(/^:/, ""),
          url: entry.html_url ?? "https://github.com",
          snippet: `Matched file ${entry.path ?? entry.name ?? ""}`,
        })),
      };
    }
  } catch {
    return null;
  }
  return null;
}

let cachedGhAuthToken: { token: string | null; checkedAt: number } | null = null;
async function readCachedGhAuthToken(): Promise<string | null> {
  const now = Date.now();
  if (cachedGhAuthToken && now - cachedGhAuthToken.checkedAt < 10 * 60 * 1000) {
    return cachedGhAuthToken.token;
  }
  const ghBinary = Bun.which("gh");
  if (!ghBinary) {
    cachedGhAuthToken = { token: null, checkedAt: now };
    return null;
  }
  try {
    const proc = Bun.spawn([ghBinary, "auth", "token"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      proc.exited,
    ]);
    const token = exitCode === 0 ? stdout.trim() || null : null;
    cachedGhAuthToken = { token, checkedAt: now };
    return token;
  } catch {
    cachedGhAuthToken = { token: null, checkedAt: now };
    return null;
  }
}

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
