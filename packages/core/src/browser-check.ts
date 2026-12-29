import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface BrowserCheckInput {
  url: string;
  mobileCheck?: boolean;
  allowExternal?: boolean;
  timeoutMs?: number;
  width?: number;
  height?: number;
  includeScreenshotBase64?: boolean;
}

export interface BrowserCheckResult {
  ok: boolean;
  url: string;
  title: string;
  consoleErrors: string[];
  pageErrors: string[];
  desktopOverflowPx: number;
  mobileOverflowPx: number | null;
  screenshotBase64: string | null;
  browserPath: string | null;
  error?: string;
}

export function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    const hostname = parsed.hostname.toLowerCase();
    return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1" || hostname === "[::1]";
  } catch {
    return false;
  }
}

export function detectChromiumExecutable(): string | null {
  const candidates: string[] =
    process.platform === "win32"
      ? [
          "C:/Program Files/Google/Chrome/Application/chrome.exe",
          "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
          "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
          "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
        ]
      : process.platform === "darwin"
        ? [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Chromium.app/Contents/MacOS/Chromium",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
          ]
        : [
            "/usr/bin/google-chrome",
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
          ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function buildChromiumHeadlessArgs(debugPort: number): string[] {
  const baseArgs = [
    `--remote-debugging-port=${debugPort}`,
    "--headless=new",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-audio-output",
  ];
  if (process.platform === "win32") {
    baseArgs.push("--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist");
  }
  return baseArgs;
}

interface CdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { message?: string };
}

class MinimalCdpClient {
  private readonly socket: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }
  >();
  private readonly eventListeners: Array<(method: string, params: Record<string, unknown>) => void> = [];

  private constructor(socket: WebSocket) {
    this.socket = socket;
    this.socket.addEventListener("message", (event) => {
      try {
        const parsed = JSON.parse(String(event.data)) as CdpMessage;
        if (typeof parsed.id === "number") {
          const waiter = this.pending.get(parsed.id);
          if (!waiter) {
            return;
          }
          this.pending.delete(parsed.id);
          if (parsed.error) {
            waiter.reject(new Error(parsed.error.message ?? "CDP command failed"));
          } else {
            waiter.resolve(parsed.result ?? {});
          }
          return;
        }
        if (parsed.method) {
          const params = parsed.params ?? {};
          for (const listener of this.eventListeners) {
            listener(parsed.method, params);
          }
        }
      } catch {
        // Ignore malformed CDP frames.
      }
    });
  }

  static connect(wsUrl: string, timeoutMs = 5000): Promise<MinimalCdpClient> {
    return new Promise((resolvePromise, rejectPromise) => {
      const socket = new WebSocket(wsUrl);
      const timer = setTimeout(() => {
        socket.close();
        rejectPromise(new Error("Timed out connecting to CDP WebSocket."));
      }, timeoutMs);
      socket.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          resolvePromise(new MinimalCdpClient(socket));
        },
        { once: true },
      );
      socket.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          rejectPromise(new Error("CDP WebSocket connection failed."));
        },
        { once: true },
      );
    });
  }

  onEvent(listener: (method: string, params: Record<string, unknown>) => void): void {
    this.eventListeners.push(listener);
  }

  send(method: string, params: Record<string, unknown> = {}, timeoutMs = 8000): Promise<Record<string, unknown>> {
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectPromise(new Error(`CDP '${method}' timed out after ${timeoutMs}ms.`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolvePromise(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          rejectPromise(error);
        },
      });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    try {
      this.socket.close();
    } catch {
      // Ignore already-closed socket.
    }
  }
}

async function waitForDevToolsTarget(port: number, timeoutMs: number): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (response.ok) {
        const targets = (await response.json()) as Array<{ type?: string; webSocketDebuggerUrl?: string }>;
        const pageTarget = targets.find((target) => target.type === "page" && target.webSocketDebuggerUrl);
        if (pageTarget?.webSocketDebuggerUrl) {
          return pageTarget.webSocketDebuggerUrl;
        }
      }
    } catch {
      // Browser still starting up.
    }
    await Bun.sleep(100);
  }
  throw new Error("Timed out waiting for headless browser DevTools endpoint.");
}

export async function runBrowserCheck(input: BrowserCheckInput): Promise<BrowserCheckResult> {
  const browserPath = detectChromiumExecutable();
  if (!input.allowExternal && !isLoopbackUrl(input.url)) {
    return {
      ok: false,
      url: input.url,
      title: "",
      consoleErrors: [],
      pageErrors: [],
      desktopOverflowPx: 0,
      mobileOverflowPx: null,
      screenshotBase64: null,
      browserPath,
      error: "browser_check only allows loopback URLs (localhost, 127.0.0.1, ::1) by default.",
    };
  }
  if (!browserPath) {
    return {
      ok: false,
      url: input.url,
      title: "",
      consoleErrors: [],
      pageErrors: [],
      desktopOverflowPx: 0,
      mobileOverflowPx: null,
      screenshotBase64: null,
      browserPath: null,
      error: "No local Chrome, Chromium, or Edge binary found.",
    };
  }

  const debugPort = 20_000 + Math.floor(Math.random() * 20_000);
  const timeoutMs = Math.max(2000, Math.min(30_000, input.timeoutMs ?? 12_000));
  const width = Math.max(320, Math.min(2560, Math.trunc(input.width ?? 1280)));
  const height = Math.max(320, Math.min(2000, Math.trunc(input.height ?? 800)));

  const userDataDir = mkdtempSync(join(tmpdir(), "batten-cdp-"));
  const subprocess = Bun.spawn(
    [
      browserPath,
      ...buildChromiumHeadlessArgs(debugPort),
      `--user-data-dir=${userDataDir}`,
      "about:blank",
    ],
    { stdin: "ignore", stdout: "ignore", stderr: "ignore" },
  );

  let client: MinimalCdpClient | null = null;
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  try {
    const wsUrl = await waitForDevToolsTarget(debugPort, Math.min(8000, timeoutMs));
    client = await MinimalCdpClient.connect(wsUrl, 5000);

    client.onEvent((method, params) => {
      if (method === "Runtime.consoleAPICalled" && params["type"] === "error") {
        const args = Array.isArray(params["args"]) ? params["args"] : [];
        const text = args
          .map((arg) => {
            if (!arg || typeof arg !== "object") return String(arg);
            const record = arg as Record<string, unknown>;
            return String(record["value"] ?? record["description"] ?? "");
          })
          .filter(Boolean)
          .join(" ");
        if (text) {
          consoleErrors.push(text);
        }
      } else if (method === "Runtime.exceptionThrown") {
        const details = params["exceptionDetails"] as { text?: string; exception?: { description?: string } } | undefined;
        const message = details?.exception?.description ?? details?.text ?? "Unhandled exception";
        pageErrors.push(message);
      }
    });

    await client.send("Runtime.enable");
    await client.send("Page.enable");
    await client.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await client.send("Page.navigate", { url: input.url });
    await Bun.sleep(900);

    const desktopEval = await client.send("Runtime.evaluate", {
      expression: "JSON.stringify({ title: document.title, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth })",
      returnByValue: true,
    });
    const desktopRaw = String((desktopEval["result"] as { value?: unknown } | undefined)?.value ?? "{}");
    const desktopParsed = JSON.parse(desktopRaw) as { title?: string; overflow?: number };
    const desktopOverflowPx = Math.max(0, Math.round(desktopParsed.overflow ?? 0));

    let screenshotBase64: string | null = null;
    if (input.includeScreenshotBase64 !== false) {
      const shot = await client.send("Page.captureScreenshot", { format: "png" });
      screenshotBase64 = typeof shot["data"] === "string" ? shot["data"] : null;
    }

    let mobileOverflowPx: number | null = null;
    if (input.mobileCheck !== false) {
      await client.send("Emulation.setDeviceMetricsOverride", {
        width: 390,
        height: 844,
        deviceScaleFactor: 1,
        mobile: true,
      });
      await Bun.sleep(300);
      const mobileEval = await client.send("Runtime.evaluate", {
        expression: "document.documentElement.scrollWidth - document.documentElement.clientWidth",
        returnByValue: true,
      });
      const overflowVal = Number((mobileEval["result"] as { value?: unknown } | undefined)?.value ?? 0);
      mobileOverflowPx = Math.max(0, Math.round(overflowVal));
    }

    return {
      ok: consoleErrors.length === 0 && pageErrors.length === 0,
      url: input.url,
      title: desktopParsed.title ?? "",
      consoleErrors,
      pageErrors,
      desktopOverflowPx,
      mobileOverflowPx,
      screenshotBase64,
      browserPath,
    };
  } catch (checkError) {
    return {
      ok: false,
      url: input.url,
      title: "",
      consoleErrors,
      pageErrors,
      desktopOverflowPx: 0,
      mobileOverflowPx: null,
      screenshotBase64: null,
      browserPath,
      error: checkError instanceof Error ? checkError.message : String(checkError),
    };
  } finally {
    client?.close();
    try {
      subprocess.kill();
    } catch {
      // Ignore already-exited browser.
    }
    await subprocess.exited.catch(() => {});
    try {
      rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup of transient browser profile.
    }
  }
}
