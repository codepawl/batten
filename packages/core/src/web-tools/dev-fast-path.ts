import { stripHtmlTags } from "./html-markdown";
import { BATTEN_USER_AGENT, fetchWithTimeout } from "./ssrf-and-http";
import type { FetchLike, WebSearchResultItem } from "./types";

let cachedGhAuthToken: { token: string | null; checkedAt: number } | null = null;

export async function readCachedGhAuthToken(): Promise<string | null> {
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

export async function tryDevFastPath(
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
