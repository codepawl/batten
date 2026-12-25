import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { isIP } from "node:net";

export interface BridgeFetchRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  maxBytes?: number;
}

export interface BridgeFetchResponse {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  bodyBase64: string;
}

export interface DesktopNetBridgeOptions {
  fetchFn?: (request: BridgeFetchRequest) => Promise<BridgeFetchResponse>;
  renderSpaFn?: (url: string, timeoutMs: number) => Promise<string | null>;
}

export interface DesktopNetBridgeHandle {
  url: string;
  secret: string;
  stop: () => Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 18_000;
const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;
const DEFAULT_SPA_TIMEOUT_MS = 10_000;
const SPA_RECYCLE_AFTER = 5;
const SPA_PARTITION = "batten-spa-ephemeral";

function isBlockedIpv4(address: string): boolean {
  const parts = address.split(".").map((part) => Number.parseInt(part, 10));
  if (parts.length !== 4 || parts.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    return true;
  }
  const first = parts[0]!;
  const second = parts[1]!;
  if (first === 0 || first === 10 || first === 127) return true;
  if (first === 169 && second === 254) return true;
  if (first === 172 && second >= 16 && second <= 31) return true;
  if (first === 192 && second === 168) return true;
  if (first === 100 && second >= 64 && second <= 127) return true;
  return false;
}

export function isBlockedBridgeHost(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return true;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return true;
  }
  const hostname = parsed.hostname.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (
    !hostname ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal")
  ) {
    return true;
  }
  const version = isIP(hostname);
  if (version === 4) {
    return isBlockedIpv4(hostname);
  }
  if (version === 6) {
    if (hostname === "::" || hostname === "::1") return true;
    if (hostname.startsWith("::ffff:")) {
      const mapped = hostname.slice("::ffff:".length);
      return isIP(mapped) === 4 ? isBlockedIpv4(mapped) : true;
    }
    const firstHextet = Number.parseInt(hostname.split(":")[0] || "0", 16);
    if (Number.isNaN(firstHextet)) return true;
    return (firstHextet & 0xfe00) === 0xfc00 || (firstHextet & 0xffc0) === 0xfe80;
  }
  return false;
}

function readJsonRequest(request: IncomingMessage, maxBytes = 1024 * 1024): Promise<Record<string, unknown>> {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks: Buffer[] = [];
    let total = 0;
    request.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        rejectPromise(new Error("Request body too large"));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolvePromise((text ? JSON.parse(text) : {}) as Record<string, unknown>);
      } catch (error) {
        rejectPromise(error);
      }
    });
    request.on("error", rejectPromise);
  });
}

function sendJson(response: ServerResponse, status: number, payload: unknown): void {
  const serialized = JSON.stringify(payload);
  response.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(serialized),
  });
  response.end(serialized);
}

function isAuthorized(request: IncomingMessage, expectedSecret: string): boolean {
  const header = request.headers.authorization ?? "";
  if (!header.startsWith("Bearer ")) {
    return false;
  }
  const provided = Buffer.from(header.slice(7).trim(), "utf8");
  const expected = Buffer.from(expectedSecret, "utf8");
  if (provided.length !== expected.length) {
    return false;
  }
  return timingSafeEqual(provided, expected);
}

async function readBoundedBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  if (!response.body) {
    const arrayBuffer = await response.arrayBuffer();
    return new Uint8Array(arrayBuffer).subarray(0, maxBytes);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const next = await reader.read();
      if (next.done) break;
      if (!next.value) continue;
      const remaining = maxBytes - total;
      if (next.value.byteLength > remaining) {
        chunks.push(next.value.subarray(0, remaining));
        total += remaining;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(next.value);
      total += next.value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let cursor = 0;
  for (const chunk of chunks) {
    combined.set(chunk, cursor);
    cursor += chunk.byteLength;
  }
  return combined;
}

async function loadElectronModule(): Promise<typeof import("electron")> {
  return import("electron");
}

function createElectronSpaRenderer(): {
  render: (url: string, timeoutMs: number) => Promise<string | null>;
  dispose: () => void;
} {
  let pooledWindow: import("electron").BrowserWindow | null = null;
  let renderCount = 0;
  let filtersInstalled = false;
  let queue: Promise<void> = Promise.resolve();

  const destroyPool = (): void => {
    if (pooledWindow && !pooledWindow.isDestroyed()) {
      pooledWindow.destroy();
    }
    pooledWindow = null;
    renderCount = 0;
  };

  const renderSingle = async (url: string, timeoutMs: number): Promise<string | null> => {
    const { BrowserWindow, session } = await loadElectronModule();
    const spaSession = session.fromPartition(SPA_PARTITION);
    if (!filtersInstalled) {
      filtersInstalled = true;
      spaSession.webRequest.onBeforeRequest((details, callback) => {
        const resourceType = details.resourceType;
        if (
          resourceType === "image" ||
          resourceType === "media" ||
          resourceType === "font" ||
          /google-analytics|googletagmanager|doubleclick|segment\.io|hotjar/i.test(details.url)
        ) {
          callback({ cancel: true });
          return;
        }
        callback({});
      });
    }

    if (!pooledWindow || pooledWindow.isDestroyed()) {
      pooledWindow = new BrowserWindow({
        show: false,
        width: 1280,
        height: 800,
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          backgroundThrottling: false,
          partition: SPA_PARTITION,
        },
      });
      pooledWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    }

    const activeWindow = pooledWindow;
    const boundedTimeout = Math.min(15_000, Math.max(2_000, timeoutMs));
    try {
      await Promise.race([
        (async () => {
          await activeWindow.loadURL(url);
          await new Promise((resolvePromise) => setTimeout(resolvePromise, 1_200));
        })(),
        new Promise<never>((_resolve, reject) =>
          setTimeout(() => reject(new Error("SPA render timed out")), boundedTimeout),
        ),
      ]);
      const html = (await activeWindow.webContents.executeJavaScript(
        "document.documentElement ? document.documentElement.outerHTML : ''",
        true,
      )) as unknown;
      return typeof html === "string" && html.length > 0 ? html : null;
    } catch {
      return null;
    } finally {
      renderCount += 1;
      if (renderCount >= SPA_RECYCLE_AFTER) {
        destroyPool();
        await spaSession.clearStorageData().catch(() => {});
        await spaSession.clearCache().catch(() => {});
      }
    }
  };

  return {
    render: (url: string, timeoutMs: number): Promise<string | null> => {
      const next = queue.then(
        () => renderSingle(url, timeoutMs),
        () => renderSingle(url, timeoutMs),
      );
      queue = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    },
    dispose: destroyPool,
  };
}

export async function createDesktopNetBridge(
  options: DesktopNetBridgeOptions = {},
): Promise<DesktopNetBridgeHandle> {
  const secret = randomBytes(32).toString("hex");
  const spaPool = options.renderSpaFn ? null : createElectronSpaRenderer();

  const defaultFetchFn = async (payload: BridgeFetchRequest): Promise<BridgeFetchResponse> => {
    const { net } = await loadElectronModule();
    const timeoutMs = Math.min(30_000, Math.max(1_000, payload.timeoutMs ?? DEFAULT_TIMEOUT_MS));
    const maxBytes = Math.min(DEFAULT_MAX_BYTES, Math.max(1_024, payload.maxBytes ?? DEFAULT_MAX_BYTES));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("Bridge fetch timed out")), timeoutMs);
    try {
      const response = await net.fetch(payload.url, {
        method: payload.method ?? "GET",
        headers: payload.headers,
        body: payload.body,
        redirect: "manual",
        signal: controller.signal,
      });
      const bytes = await readBoundedBytes(response, maxBytes);
      const responseHeaders: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        responseHeaders[key] = value;
      });
      return {
        status: response.status,
        statusText: response.statusText,
        headers: responseHeaders,
        bodyBase64: Buffer.from(bytes).toString("base64"),
      };
    } finally {
      clearTimeout(timer);
    }
  };

  const server = createServer(async (request, response) => {
    if (!isAuthorized(request, secret)) {
      sendJson(response, 401, { error: "unauthorized" });
      return;
    }
    if (request.method === "POST" && request.url === "/fetch") {
      try {
        const body = await readJsonRequest(request);
        const targetUrl = typeof body["url"] === "string" ? body["url"].trim() : "";
        if (!targetUrl || isBlockedBridgeHost(targetUrl)) {
          sendJson(response, 403, { error: "blocked_host" });
          return;
        }
        const fetchImpl = options.fetchFn ?? defaultFetchFn;
        const headers =
          body["headers"] && typeof body["headers"] === "object"
            ? (body["headers"] as Record<string, string>)
            : undefined;
        const outcome = await fetchImpl({
          url: targetUrl,
          method: typeof body["method"] === "string" ? body["method"] : "GET",
          headers,
          body: typeof body["body"] === "string" ? body["body"] : undefined,
          timeoutMs: typeof body["timeoutMs"] === "number" ? body["timeoutMs"] : DEFAULT_TIMEOUT_MS,
          maxBytes: typeof body["maxBytes"] === "number" ? body["maxBytes"] : DEFAULT_MAX_BYTES,
        });
        sendJson(response, 200, outcome);
      } catch (fetchError) {
        const message = fetchError instanceof Error ? fetchError.message : String(fetchError);
        sendJson(response, 502, { error: message });
      }
      return;
    }

    if (request.method === "POST" && request.url === "/render-spa") {
      try {
        const body = await readJsonRequest(request);
        const targetUrl = typeof body["url"] === "string" ? body["url"].trim() : "";
        if (!targetUrl || isBlockedBridgeHost(targetUrl)) {
          sendJson(response, 403, { error: "blocked_host" });
          return;
        }
        const timeoutMs =
          typeof body["timeoutMs"] === "number" ? body["timeoutMs"] : DEFAULT_SPA_TIMEOUT_MS;
        const html = options.renderSpaFn
          ? await options.renderSpaFn(targetUrl, timeoutMs)
          : await spaPool!.render(targetUrl, timeoutMs);
        sendJson(response, 200, { html });
      } catch (renderError) {
        const message = renderError instanceof Error ? renderError.message : String(renderError);
        sendJson(response, 502, { error: message });
      }
      return;
    }

    sendJson(response, 404, { error: "not_found" });
  });

  await new Promise<void>((resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", rejectPromise);
      resolvePromise();
    });
  });

  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    secret,
    stop: async () => {
      spaPool?.dispose();
      await new Promise<void>((resolvePromise) => {
        server.close(() => resolvePromise());
      });
    },
  };
}
