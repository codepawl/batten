import {
  createHash,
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
const SESSION_TTL_MILLISECONDS = 24 * 60 * 60 * 1000;
const WS_TICKET_TTL_MILLISECONDS = 30 * 1000;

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
    if (!isLoopbackHost) {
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
  private readonly sessions = new Map<string, number>();
  private readonly wsTickets = new Map<string, number>();

  constructor(masterToken: string) {
    this.masterToken = masterToken;
  }

  verifyMasterToken(candidate: string | null): boolean {
    if (!candidate || candidate.trim().length === 0) {
      return false;
    }
    return constantTimeEqual(candidate.trim(), this.masterToken);
  }

  createSession(): { sessionId: string; cookieHeader: string } {
    this.pruneExpired();
    const sessionId = randomBytes(24).toString("hex");
    this.sessions.set(sessionId, Date.now() + SESSION_TTL_MILLISECONDS);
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
    const expiresAt = this.sessions.get(sessionId);
    if (!expiresAt || expiresAt <= Date.now()) {
      this.sessions.delete(sessionId);
      return false;
    }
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
    for (const [sessionId, expiresAt] of this.sessions) {
      if (expiresAt <= now) {
        this.sessions.delete(sessionId);
      }
    }
    for (const [ticket, expiresAt] of this.wsTickets) {
      if (expiresAt <= now) {
        this.wsTickets.delete(ticket);
      }
    }
  }
}
