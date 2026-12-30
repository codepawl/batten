import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { FetchLike } from "./types";

export const BATTEN_USER_AGENT = "batten/1.0 (https://codepawl.com)";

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

export async function defaultDnsLookup(hostname: string): Promise<string[]> {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((record) => record.address);
}

export async function fetchWithTimeout(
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

export async function readBoundedResponseText(response: Response, maxRawBytes: number): Promise<string> {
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

export async function validatePublicUrl(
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
