export function stripInvisibleUnicode(text: string): string {
  return text.replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, "");
}

export function decodeHtmlEntities(input: string): string {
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

export function stripHtmlTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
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
