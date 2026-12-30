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
