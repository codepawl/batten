import { describe, expect, test } from "bun:test";
import {
  applyChromiumPerformanceSwitches,
  CHROMIUM_PERFORMANCE_SWITCHES,
  isAllowedNavigationUrl,
  parseDesktopLaunchConfig,
} from "./config";
import { HiddenMemoryReleaser } from "./memory";

describe("desktop config helpers", () => {
  test("applies expected Chromium performance switches", () => {
    const recorded: Array<[string, string | undefined]> = [];
    applyChromiumPerformanceSwitches({
      appendSwitch(name, value) {
        recorded.push([name, value]);
      },
    });
    expect(recorded.length).toBe(CHROMIUM_PERFORMANCE_SWITCHES.length);
    expect(recorded).toContainEqual(["disable-http-cache", undefined]);
    expect(recorded).toContainEqual([
      "js-flags",
      "--max-old-space-size=512",
    ]);
  });

  test("restricts navigation to daemon origin only", () => {
    expect(
      isAllowedNavigationUrl(
        "http://127.0.0.1:4710/settings",
        "http://127.0.0.1:4710",
      ),
    ).toBe(true);
    expect(
      isAllowedNavigationUrl(
        "http://127.0.0.1:4711/",
        "http://127.0.0.1:4710",
      ),
    ).toBe(false);
    expect(
      isAllowedNavigationUrl(
        "https://evil.example/",
        "http://127.0.0.1:4710",
      ),
    ).toBe(false);
    expect(
      isAllowedNavigationUrl(
        "file:///etc/passwd",
        "http://127.0.0.1:4710",
      ),
    ).toBe(false);
  });

  test("parses launch config with overrides and defaults", () => {
    const defaults = parseDesktopLaunchConfig({});
    expect(defaults.port).toBe(4710);
    expect(defaults.daemonUrl).toBe("http://127.0.0.1:4710");
    expect(defaults.hideFlushDelayMs).toBe(120_000);
    expect(defaults.quitOnClose).toBe(false);
    expect(defaults.smokeTest).toBe(false);

    const custom = parseDesktopLaunchConfig(
      {
        BATTEN_DAEMON_URL: "http://127.0.0.1:4888/api/health",
        BATTEN_HIDE_FLUSH_MS: "1500",
        BATTEN_QUIT_ON_CLOSE: "1",
        BATTEN_SMOKE_TEST: "1",
        BATTEN_DAEMON_TOKEN: "abc123",
      },
      ["--data-dir", "/tmp/batten-test"],
    );
    expect(custom.port).toBe(4888);
    expect(custom.daemonUrl).toBe("http://127.0.0.1:4888");
    expect(custom.hideFlushDelayMs).toBe(1500);
    expect(custom.dataDirectory).toBe("/tmp/batten-test");
    expect(custom.quitOnClose).toBe(true);
    expect(custom.smokeTest).toBe(true);
    expect(custom.explicitToken).toBe("abc123");
  });
});

describe("HiddenMemoryReleaser", () => {
  test("cancels scheduled flush when window returns before delay", async () => {
    let flushCount = 0;
    const releaser = new HiddenMemoryReleaser({
      delayMs: 40,
      onFlush: () => {
        flushCount += 1;
      },
    });
    releaser.onHidden();
    expect(releaser.hasPendingTimer).toBe(true);
    await Bun.sleep(15);
    releaser.onShown();
    expect(releaser.hasPendingTimer).toBe(false);
    await Bun.sleep(50);
    expect(flushCount).toBe(0);
    releaser.dispose();
  });

  test("flushes after hidden delay and supports immediate flushNow", async () => {
    let flushCount = 0;
    const releaser = new HiddenMemoryReleaser({
      delayMs: 30,
      onFlush: () => {
        flushCount += 1;
      },
    });
    releaser.onHidden();
    await Bun.sleep(60);
    expect(flushCount).toBe(1);
    releaser.flushNow();
    expect(flushCount).toBe(2);
    releaser.dispose();
  });
});
