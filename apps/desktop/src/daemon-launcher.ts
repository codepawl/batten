import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { DesktopLaunchConfig } from "./config";

export interface DaemonHandle {
  daemonOrigin: string;
  bootstrapUrl: string;
  spawned: boolean;
  stop: () => Promise<void>;
}

export interface EnsureDaemonOptions {
  config: DesktopLaunchConfig;
  isPackaged: boolean;
  resourcesPath: string;
  appDir: string;
  healthTimeoutMs?: number;
}

export async function probeDaemonHealth(
  daemonOrigin: string,
  timeoutMs = 1500,
): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${daemonOrigin}/api/health`, {
      signal: controller.signal,
    });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function readDaemonToken(
  config: DesktopLaunchConfig,
): string | undefined {
  if (config.explicitToken) {
    return config.explicitToken;
  }
  const tokenPath = join(config.dataDirectory, "daemon.token");
  if (!existsSync(tokenPath)) {
    return undefined;
  }
  const token = readFileSync(tokenPath, "utf8").trim();
  return token.length > 0 ? token : undefined;
}

function buildBootstrapUrl(
  daemonOrigin: string,
  token: string | undefined,
): string {
  return token ? `${daemonOrigin}/#token=${encodeURIComponent(token)}` : `${daemonOrigin}/`;
}

async function waitForDaemon(
  daemonOrigin: string,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await probeDaemonHealth(daemonOrigin, 1000)) {
      return;
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 150));
  }
  throw new Error(`Timed out waiting for batten daemon at ${daemonOrigin}`);
}

function stopChildProcess(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.killed) {
    return Promise.resolve();
  }
  return new Promise((resolvePromise) => {
    const forceTimer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Ignore already-exited process.
      }
      resolvePromise();
    }, 3000);
    child.once("exit", () => {
      clearTimeout(forceTimer);
      resolvePromise();
    });
    try {
      child.kill("SIGTERM");
    } catch {
      clearTimeout(forceTimer);
      resolvePromise();
    }
  });
}

export async function ensureDaemonRunning(
  options: EnsureDaemonOptions,
): Promise<DaemonHandle> {
  const { config, isPackaged, resourcesPath, appDir } = options;
  const daemonOrigin = config.daemonUrl;

  if (await probeDaemonHealth(daemonOrigin, 1200)) {
    const token = readDaemonToken(config);
    return {
      daemonOrigin,
      bootstrapUrl: buildBootstrapUrl(daemonOrigin, token),
      spawned: false,
      stop: async () => {},
    };
  }

  const exeSuffix = process.platform === "win32" ? ".exe" : "";
  const packagedCliPath = join(resourcesPath, "bin", `batten-cli${exeSuffix}`);
  const packagedWebDir = join(resourcesPath, "web");
  const packagedTemplatesDir = join(resourcesPath, "templates", "providers");
  const packagedGuardPath = join(
    resourcesPath,
    "bin",
    `batten-exec${exeSuffix}`,
  );

  let command: string;
  let args: string[];
  const env: NodeJS.ProcessEnv = { ...process.env };

  if (isPackaged && existsSync(packagedCliPath)) {
    command = packagedCliPath;
    args = [
      "up",
      "--port",
      String(config.port),
      "--bind",
      "127.0.0.1",
      "--no-open",
      "--data-dir",
      config.dataDirectory,
      "--static-dir",
      packagedWebDir,
    ];
    if (existsSync(packagedTemplatesDir)) {
      env["BATTEN_TEMPLATES_DIR"] = packagedTemplatesDir;
    }
    if (existsSync(packagedGuardPath)) {
      env["BATTEN_GUARD_BIN"] = packagedGuardPath;
    }
  } else {
    const repoRoot = resolve(appDir, "../../..");
    const cliEntry = join(repoRoot, "apps", "cli", "src", "main.ts");
    const bunExecutable = process.env["BUN_BINARY"]?.trim() || "bun";
    command = bunExecutable;
    args = [
      "run",
      cliEntry,
      "up",
      "--port",
      String(config.port),
      "--bind",
      "127.0.0.1",
      "--no-open",
      "--data-dir",
      config.dataDirectory,
    ];
  }

  const child = spawn(command, args, {
    env,
    stdio: "ignore",
    windowsHide: true,
  });
  let earlyExitError: Error | null = null;
  child.once("error", (error) => {
    earlyExitError = error;
  });
  child.once("exit", (code, signal) => {
    if (code !== 0 && code !== null) {
      earlyExitError = new Error(
        `batten daemon exited early with code ${code}${signal ? ` (${signal})` : ""}`,
      );
    }
  });

  try {
    const deadline = Date.now() + (options.healthTimeoutMs ?? 15_000);
    while (Date.now() < deadline) {
      if (earlyExitError) {
        throw earlyExitError;
      }
      if (await probeDaemonHealth(daemonOrigin, 1000)) {
        break;
      }
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 150));
    }
    if (!(await probeDaemonHealth(daemonOrigin, 1000))) {
      await waitForDaemon(daemonOrigin, 1000);
    }
  } catch (error) {
    await stopChildProcess(child);
    throw error;
  }

  const token = readDaemonToken(config);
  return {
    daemonOrigin,
    bootstrapUrl: buildBootstrapUrl(daemonOrigin, token),
    spawned: true,
    stop: () => stopChildProcess(child),
  };
}
