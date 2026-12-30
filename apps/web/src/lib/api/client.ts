import type {
  AppSettings,
  ApprovalTelemetrySummary,
  DaemonMetrics,
  HealthResponse,
  TraceEvent,
} from "../types";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message?: string) {
    super(message ?? code);
    this.status = status;
    this.code = code;
  }
}

export function formatApiErrorMessage(code: string, fallbackMessage?: string): string {
  const normalized = code.trim();
  if (normalized === "invalid_token") {
    return "Invalid daemon token. Check the token printed by batten up in your terminal.";
  }
  if (normalized === "invalid_or_expired_pairing_code") {
    return "Invalid or expired pairing code. Generate a new 8-character code and try again.";
  }
  if (normalized === "lan_disabled") {
    return fallbackMessage || "Remote pairing is disabled. Start the daemon with batten up --lan to enable it.";
  }
  if (normalized === "origin_not_allowed") {
    return "This browser origin is not allowed by the daemon. Open the workspace from the URL printed by batten up.";
  }
  if (normalized === "invalid_json" || normalized.startsWith("invalid_json:")) {
    return "Malformed request data. Please check your input and try again.";
  }
  return fallbackMessage || normalized;
}

export async function requestJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  const response = await fetch(url, {
    ...init,
    credentials: "include",
    headers,
  });
  const text = await response.text();
  let parsed: unknown = null;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { error: text };
    }
  }
  if (!response.ok) {
    const errorCode =
      parsed && typeof parsed === "object" && "error" in parsed
        ? String((parsed as { error: unknown }).error)
        : `http_${response.status}`;
    const serverMessage =
      parsed && typeof parsed === "object" && "message" in parsed && typeof (parsed as { message: unknown }).message === "string"
        ? (parsed as { message: string }).message
        : undefined;
    throw new ApiError(
      response.status,
      errorCode,
      formatApiErrorMessage(errorCode, serverMessage),
    );
  }
  return parsed as T;
}

export interface NetworkStatusResponse {
  bindHost: string;
  port: number;
  lanEnabled: boolean;
  lanLockedByCli?: boolean;
  urls: string[];
}

export interface PairingCodeResponse {
  code: string;
  expiresAt: string;
  urls: string[];
}

export function fetchNetworkStatus(): Promise<NetworkStatusResponse> {
  return requestJson<NetworkStatusResponse>("/api/network/status");
}

export function setRemoteAccessEnabled(
  enabled: boolean,
): Promise<NetworkStatusResponse & { settings?: AppSettings }> {
  return requestJson<NetworkStatusResponse & { settings?: AppSettings }>(
    "/api/network/remote-access",
    {
      method: "POST",
      body: JSON.stringify({ enabled }),
    },
  );
}

export function createPairingCode(): Promise<PairingCodeResponse> {
  return requestJson<PairingCodeResponse>("/api/auth/pairing-code", {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function exchangePairingCode(code: string): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>("/api/auth/pair", {
    method: "POST",
    body: JSON.stringify({ code }),
  });
}

export async function extractAndExchangeHashToken(): Promise<boolean> {
  const hash = window.location.hash;
  if (!hash || !hash.includes("token=")) {
    return false;
  }
  const params = new URLSearchParams(hash.slice(1));
  const token = params.get("token");
  if (!token) {
    return false;
  }
  try {
    await createAuthSession(token);
    window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
    return true;
  } catch {
    return false;
  }
}

export async function createAuthSession(token: string): Promise<void> {
  await requestJson<{ ok: boolean }>("/api/auth/session", {
    method: "POST",
    body: JSON.stringify({ token }),
  });
}

export function fetchHealth(): Promise<HealthResponse> {
  return requestJson<HealthResponse>("/api/health");
}

export function fetchMetrics(): Promise<DaemonMetrics> {
  return requestJson<DaemonMetrics>("/api/debug/metrics");
}

export function fetchTraces(
  threadId?: string,
  limit = 100,
): Promise<{ traces: TraceEvent[]; summary?: ApprovalTelemetrySummary }> {
  const params = new URLSearchParams({ limit: String(limit) });
  if (threadId) {
    params.set("threadId", threadId);
  }
  return requestJson<{ traces: TraceEvent[]; summary?: ApprovalTelemetrySummary }>(
    `/api/debug/traces?${params.toString()}`,
  );
}

export function compactStorage(): Promise<{
  ok: boolean;
  databaseBytesBefore: number;
  databaseBytesAfter: number;
}> {
  return requestJson("/api/storage/compact", {
    method: "POST",
  });
}

export async function issueWsTicket(): Promise<string> {
  const data = await requestJson<{ ticket: string }>("/api/auth/ws-ticket", {
    method: "POST",
  });
  return data.ticket;
}

export function connectDaemonSocket(handlers: {
  onOpen: () => void;
  onEvent: (event: Record<string, unknown>) => void;
  onClose: () => void;
}): { close: () => void } {
  let disposed = false;
  let activeSocket: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let retryAttempt = 0;

  const openSocket = async () => {
    if (disposed) {
      return;
    }
    try {
      const ticket = await issueWsTicket();
      if (disposed) {
        return;
      }
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const socket = new WebSocket(`${protocol}//${window.location.host}/ws?ticket=${ticket}`);
      activeSocket = socket;

      socket.onopen = () => {
        retryAttempt = 0;
        handlers.onOpen();
      };

      socket.onmessage = (messageEvent) => {
        try {
          const parsed = JSON.parse(String(messageEvent.data)) as Record<string, unknown>;
          if (parsed["type"] === "event_batch" && Array.isArray(parsed["events"])) {
            for (const nested of parsed["events"]) {
              if (nested && typeof nested === "object") {
                handlers.onEvent(nested as Record<string, unknown>);
              }
            }
            return;
          }
          handlers.onEvent(parsed);
        } catch {
          // Ignore malformed WS frame.
        }
      };

      socket.onclose = () => {
        if (disposed) {
          return;
        }
        handlers.onClose();
        const delayMs = Math.min(8000, 1000 * 2 ** retryAttempt);
        retryAttempt += 1;
        reconnectTimer = setTimeout(() => {
          void openSocket();
        }, delayMs);
      };

      socket.onerror = () => {
        socket.close();
      };
    } catch {
      if (disposed) {
        return;
      }
      handlers.onClose();
      const delayMs = Math.min(8000, 1000 * 2 ** retryAttempt);
      retryAttempt += 1;
      reconnectTimer = setTimeout(() => {
        void openSocket();
      }, delayMs);
    }
  };

  void openSocket();

  return {
    close() {
      disposed = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
      }
      activeSocket?.close();
    },
  };
}
