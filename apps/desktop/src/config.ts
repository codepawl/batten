import { homedir } from "node:os";
import { join } from "node:path";

export interface CommandLineLike {
  appendSwitch: (switchName: string, value?: string) => void;
}

export interface DesktopLaunchConfig {
  port: number;
  daemonUrl: string;
  dataDirectory: string;
  hideFlushDelayMs: number;
  quitOnClose: boolean;
  smokeTest: boolean;
  explicitToken?: string;
}

export const CHROMIUM_PERFORMANCE_SWITCHES: ReadonlyArray<
  readonly [name: string, value?: string]
> = [
  [
    "disable-features",
    "AutofillServerCommunication,Translate,OptimizationHints,MediaRouter",
  ],
  ["disable-http-cache"],
  ["js-flags", "--max-old-space-size=512"],
];

export function applyChromiumPerformanceSwitches(
  commandLine: CommandLineLike,
): void {
  for (const [switchName, value] of CHROMIUM_PERFORMANCE_SWITCHES) {
    if (value !== undefined) {
      commandLine.appendSwitch(switchName, value);
    } else {
      commandLine.appendSwitch(switchName);
    }
  }
}

export function isAllowedNavigationUrl(
  targetUrl: string,
  daemonOrigin: string,
): boolean {
  try {
    const parsedTarget = new URL(targetUrl);
    const parsedOrigin = new URL(daemonOrigin);
    if (
      parsedTarget.protocol !== "http:" &&
      parsedTarget.protocol !== "https:"
    ) {
      return false;
    }
    return parsedTarget.origin === parsedOrigin.origin;
  } catch {
    return false;
  }
}

function readFlagValue(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index < 0) {
    return undefined;
  }
  return argv[index + 1];
}

function parsePositiveInteger(
  raw: string | undefined,
  fallback: number,
): number {
  if (!raw) {
    return fallback;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return Math.trunc(parsed);
}

export function parseDesktopLaunchConfig(
  env: Record<string, string | undefined>,
  argv: readonly string[] = [],
): DesktopLaunchConfig {
  const defaultPort = parsePositiveInteger(
    readFlagValue(argv, "--port") ?? env["BATTEN_PORT"],
    4710,
  );
  const explicitDaemonUrl =
    readFlagValue(argv, "--daemon-url") ?? env["BATTEN_DAEMON_URL"];
  let daemonUrl = `http://127.0.0.1:${defaultPort}`;
  let port = defaultPort;

  if (explicitDaemonUrl && explicitDaemonUrl.trim().length > 0) {
    const parsed = new URL(explicitDaemonUrl.trim());
    daemonUrl = parsed.origin;
    port =
      parsed.port.length > 0
        ? parsePositiveInteger(parsed.port, defaultPort)
        : parsed.protocol === "https:"
          ? 443
          : 80;
  }

  const dataDirectory =
    readFlagValue(argv, "--data-dir") ??
    env["BATTEN_DATA_DIR"] ??
    join(homedir(), ".batten");

  const hideFlushDelayMs = parsePositiveInteger(
    env["BATTEN_HIDE_FLUSH_MS"],
    120_000,
  );

  const quitOnClose =
    env["BATTEN_QUIT_ON_CLOSE"] === "1" || argv.includes("--quit-on-close");
  const smokeTest =
    env["BATTEN_SMOKE_TEST"] === "1" || argv.includes("--smoke-test");
  const explicitToken = env["BATTEN_DAEMON_TOKEN"]?.trim() || undefined;

  return {
    port,
    daemonUrl,
    dataDirectory,
    hideFlushDelayMs,
    quitOnClose,
    smokeTest,
    explicitToken,
  };
}
