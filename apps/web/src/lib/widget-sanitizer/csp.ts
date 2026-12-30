export interface WidgetCspMeta {
  connectDomains?: string[];
  resourceDomains?: string[];
}

function sanitizeConnectOrigin(rawEntry: string): string | null {
  const trimmed = rawEntry.trim();
  if (!trimmed || trimmed.includes("*")) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password) {
    return null;
  }
  if (parsed.protocol === "https:") {
    return parsed.origin;
  }
  if (parsed.protocol === "http:") {
    const hostname = parsed.hostname.toLowerCase();
    if (hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]" || hostname === "::1") {
      return parsed.origin;
    }
    return null;
  }
  return null;
}

export function buildWidgetCsp(
  allowedConnectOrigins?: readonly string[],
  cspMeta?: WidgetCspMeta,
): string {
  const sanitizedAllowed: string[] = [];
  const seenAllowed = new Set<string>();
  for (const entry of allowedConnectOrigins ?? []) {
    if (typeof entry !== "string") {
      continue;
    }
    const origin = sanitizeConnectOrigin(entry);
    if (origin && !seenAllowed.has(origin)) {
      seenAllowed.add(origin);
      sanitizedAllowed.push(origin);
    }
  }

  let effectiveOrigins = sanitizedAllowed;
  if (cspMeta && Array.isArray(cspMeta.connectDomains)) {
    const metaOrigins = new Set<string>();
    for (const domainEntry of cspMeta.connectDomains) {
      if (typeof domainEntry !== "string") {
        continue;
      }
      const origin = sanitizeConnectOrigin(domainEntry);
      if (origin) {
        metaOrigins.add(origin);
      }
    }
    effectiveOrigins = sanitizedAllowed.filter((origin) => metaOrigins.has(origin));
  }

  const connectSrc = effectiveOrigins.length > 0 ? effectiveOrigins.join(" ") : "'none'";
  return [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    "img-src data: blob:",
    "font-src data:",
    `connect-src ${connectSrc}`,
    "form-action 'none'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ].join("; ") + ";";
}
