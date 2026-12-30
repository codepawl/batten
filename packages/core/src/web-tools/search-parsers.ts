import { decodeHtmlEntities, stripHtmlTags } from "./html-markdown";
import type { WebSearchResultItem } from "./types";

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

export function parseExaMcpTextPayload(rawText: string, maxResults: number): WebSearchResultItem[] {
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
