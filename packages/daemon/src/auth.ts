import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

export const SESSION_COOKIE_NAME = "batten_session";
const SESSION_TTL_MILLISECONDS = 30 * 24 * 60 * 60 * 1000;
const WS_TICKET_TTL_MILLISECONDS = 30 * 1000;
const PAIRING_CODE_TTL_MILLISECONDS = 2 * 60 * 1000;

export function isPrivateOrTailscaleHost(hostname: string): boolean {
  const cleaned = hostname.trim().replace(/^\[|\]$/g, "");
  if (cleaned === "127.0.0.1" || cleaned === "localhost" || cleaned === "::1") {
    return true;
  }
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(cleaned);
  if (!ipv4Match) {
    return false;
  }
  const first = Number(ipv4Match[1]);
  const second = Number(ipv4Match[2]);
  if (first === 10) {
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

function digestValue(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

export function constantTimeEqual(left: string, right: string): boolean {
  return timingSafeEqual(digestValue(left), digestValue(right));
}

export function loadOrCreateDaemonToken(tokenPath: string): string {
  if (existsSync(tokenPath)) {
    const existing = readFileSync(tokenPath, "utf8").trim();
    if (existing.length >= 32) {
      return existing;
    }
  }
  mkdirSync(dirname(tokenPath), { recursive: true });
  const generated = randomBytes(32).toString("hex");
  writeFileSync(tokenPath, generated, { encoding: "utf8", mode: 0o600 });
  return generated;
}

export function parseCookieHeader(
  headerValue: string | null,
): Map<string, string> {
  const cookies = new Map<string, string>();
  if (!headerValue) {
    return cookies;
  }
  for (const rawPair of headerValue.split(";")) {
    const equalsIndex = rawPair.indexOf("=");
    if (equalsIndex <= 0) {
      continue;
    }
    const name = rawPair.slice(0, equalsIndex).trim();
    const value = rawPair.slice(equalsIndex + 1).trim();
    if (name.length > 0) {
      cookies.set(name, value);
    }
  }
  return cookies;
}

export function isAllowedOrigin(
  originHeader: string | null,
  explicitAllowedOrigins: string[],
  boundPort: number,
  requestOrigin?: string | null,
  allowLanOrigins = false,
): boolean {
  if (!originHeader) {
    return true;
  }
  if (explicitAllowedOrigins.includes(originHeader)) {
    return true;
  }
  if (requestOrigin && originHeader === requestOrigin) {
    return true;
  }
  try {
    const parsedUrl = new URL(originHeader);
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      return false;
    }
    const isLoopbackHost =
      parsedUrl.hostname === "127.0.0.1" ||
      parsedUrl.hostname === "localhost" ||
      parsedUrl.hostname === "[::1]";
    const isAllowedHost =
      isLoopbackHost || (allowLanOrigins && isPrivateOrTailscaleHost(parsedUrl.hostname));
    if (!isAllowedHost) {
      return false;
    }
    const effectivePort =
      parsedUrl.port.length > 0
        ? Number(parsedUrl.port)
        : parsedUrl.protocol === "https:"
          ? 443
          : 80;
    return effectivePort === boundPort;
  } catch {
    return false;
  }
}

export class DaemonAuthManager {
  private readonly masterToken: string;
  private readonly sessionSigningKey: Buffer;
  private readonly wsTickets = new Map<string, number>();
  private readonly pairingCodes = new Map<string, number>();

  constructor(masterToken: string) {
    this.masterToken = masterToken;
    this.sessionSigningKey = createHash("sha256")
      .update(`batten-session-v1:${masterToken}`, "utf8")
      .digest();
  }

  verifyMasterToken(candidate: string | null): boolean {
    if (!candidate || candidate.trim().length === 0) {
      return false;
    }
    return constantTimeEqual(candidate.trim(), this.masterToken);
  }

  createSession(): { sessionId: string; cookieHeader: string } {
    this.pruneExpired();
    const expiresAt = Date.now() + SESSION_TTL_MILLISECONDS;
    const nonce = randomBytes(16).toString("hex");
    const payload = `v1.${expiresAt}.${nonce}`;
    const signature = createHmac("sha256", this.sessionSigningKey)
      .update(payload, "utf8")
      .digest("hex");
    const sessionId = `${payload}.${signature}`;
    const maxAgeSeconds = Math.floor(SESSION_TTL_MILLISECONDS / 1000);
    return {
      sessionId,
      cookieHeader: `${SESSION_COOKIE_NAME}=${sessionId}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}`,
    };
  }

  hasValidSession(request: Request): boolean {
    this.pruneExpired();
    const authorization = request.headers.get("authorization");
    if (authorization && authorization.toLowerCase().startsWith("bearer ")) {
      const bearerToken = authorization.slice(7).trim();
      if (this.verifyMasterToken(bearerToken)) {
        return true;
      }
    }
    const cookies = parseCookieHeader(request.headers.get("cookie"));
    const sessionId = cookies.get(SESSION_COOKIE_NAME);
    if (!sessionId) {
      return false;
    }
    return this.verifySignedSession(sessionId);
  }

  private verifySignedSession(sessionId: string): boolean {
    const parts = sessionId.split(".");
    if (parts.length !== 4) {
      return false;
    }
    const version = parts[0] ?? "";
    const rawExpiry = parts[1] ?? "";
    const nonce = parts[2] ?? "";
    const signature = parts[3] ?? "";
    if (version !== "v1" || nonce.length === 0 || signature.length === 0) {
      return false;
    }
    const expiresAt = Number(rawExpiry);
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      return false;
    }
    const payload = `${version}.${rawExpiry}.${nonce}`;
    const expectedSignature = createHmac("sha256", this.sessionSigningKey)
      .update(payload, "utf8")
      .digest("hex");
    return constantTimeEqual(signature, expectedSignature);
  }

  createPairingCode(): { code: string; expiresAt: string } {
    this.pruneExpired();
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const entropy = randomBytes(8);
    let code = "";
    for (let index = 0; index < 8; index += 1) {
      code += alphabet[entropy[index]! % alphabet.length];
    }
    const expiresAtMs = Date.now() + PAIRING_CODE_TTL_MILLISECONDS;
    this.pairingCodes.set(code, expiresAtMs);
    return { code, expiresAt: new Date(expiresAtMs).toISOString() };
  }

  consumePairingCode(candidate: string | null): boolean {
    this.pruneExpired();
    if (!candidate) {
      return false;
    }
    const normalized = candidate.trim().toUpperCase();
    const expiresAt = this.pairingCodes.get(normalized);
    if (expiresAt === undefined || Date.now() > expiresAt) {
      this.pairingCodes.delete(normalized);
      return false;
    }
    this.pairingCodes.delete(normalized);
    return true;
  }

  issueWsTicket(): { ticket: string; expiresInMs: number } {
    this.pruneExpired();
    const ticket = randomBytes(24).toString("hex");
    this.wsTickets.set(ticket, Date.now() + WS_TICKET_TTL_MILLISECONDS);
    return { ticket, expiresInMs: WS_TICKET_TTL_MILLISECONDS };
  }

  consumeWsTicket(ticket: string | null): boolean {
    this.pruneExpired();
    if (!ticket) {
      return false;
    }
    const expiresAt = this.wsTickets.get(ticket);
    this.wsTickets.delete(ticket);
    if (!expiresAt || expiresAt <= Date.now()) {
      return false;
    }
    return true;
  }

  private pruneExpired(): void {
    const now = Date.now();
    for (const [ticket, expiresAt] of this.wsTickets) {
      if (expiresAt <= now) {
        this.wsTickets.delete(ticket);
      }
    }
    for (const [code, expiresAt] of this.pairingCodes) {
      if (expiresAt <= now) {
        this.pairingCodes.delete(code);
      }
    }
  }
}
