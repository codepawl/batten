import { describe, expect, test } from "bun:test";
import {
  buildChromiumHeadlessArgs,
  detectChromiumExecutable,
  isLoopbackUrl,
  runBrowserCheck,
} from "./browser-check";

describe("browser-check", () => {
  test("restricts URLs to loopback by default and builds cross-OS headless args", async () => {
    expect(isLoopbackUrl("http://127.0.0.1:4710/")).toBe(true);
    expect(isLoopbackUrl("http://localhost:3000/app")).toBe(true);
    expect(isLoopbackUrl("http://[::1]:5173")).toBe(true);
    expect(isLoopbackUrl("https://example.com")).toBe(false);
    expect(isLoopbackUrl("file:///etc/passwd")).toBe(false);

    const args = buildChromiumHeadlessArgs(9222);
    expect(args).toContain("--remote-debugging-port=9222");
    expect(args).toContain("--disable-audio-output");
    if (process.platform === "win32") {
      expect(args).toContain("--use-angle=d3d11");
    }

    const blocked = await runBrowserCheck({ url: "https://example.com" });
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toContain("loopback");
  });

  test("captures localhost title, overflow metrics, and PNG when Chrome is installed", async () => {
    if (!detectChromiumExecutable()) {
      return;
    }
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        return new Response("<!doctype html><html><head><title>Batten Probe</title></head><body><h1>OK</h1></body></html>", {
          headers: { "content-type": "text/html" },
        });
      },
    });
    try {
      const result = await runBrowserCheck({
        url: `http://127.0.0.1:${server.port}/`,
        mobileCheck: true,
        includeScreenshotBase64: true,
        timeoutMs: 20_000,
      });
      if (!result.ok) {
        throw new Error(
          `browser_check failed: ${result.error ?? ""} console=${JSON.stringify(result.consoleErrors)} page=${JSON.stringify(result.pageErrors)}`,
        );
      }
      expect(result.ok).toBe(true);
      expect(result.title).toBe("Batten Probe");
      expect(result.consoleErrors).toEqual([]);
      expect(result.pageErrors).toEqual([]);
      expect(result.desktopOverflowPx).toBe(0);
      expect(result.mobileOverflowPx).toBe(0);
      expect((result.screenshotBase64 ?? "").length).toBeGreaterThan(200);
    } finally {
      server.stop(true);
    }
  }, 25_000);
});
