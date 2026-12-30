import * as nodeModule from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { app, type BrowserWindow, type Tray } from "electron";
import {
  applyChromiumPerformanceSwitches,
  parseDesktopLaunchConfig,
} from "./config";
import { ensureDaemonRunning, type DaemonHandle } from "./daemon-launcher";
import { registerDesktopIpcHandlers } from "./ipc-handlers";
import { HiddenMemoryReleaser } from "./memory";
import { createDesktopNetBridge, type DesktopNetBridgeHandle } from "./net-bridge";
import { createDesktopMainWindow, createDesktopTray } from "./window-and-tray";

const __dirname = dirname(fileURLToPath(import.meta.url));
const bootStartedAt = Date.now();
const MEMORY_RELEASE_CHANNEL = "batten:release-memory";

if (process.platform === "win32") {
  app.setAppUserModelId("com.codepawl.batten");
}

try {
  const enableCache = (
    nodeModule as unknown as {
      enableCompileCache?: (cacheDirectory: string) => unknown;
    }
  ).enableCompileCache;
  if (typeof enableCache === "function") {
    enableCache(join(app.getPath("userData"), "v8-compile-cache"));
  }
} catch {
  // V8 compile cache is an optimization and should never block launch.
}

const config = parseDesktopLaunchConfig(process.env, process.argv.slice(1));
applyChromiumPerformanceSwitches(app.commandLine);

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let daemonHandle: DaemonHandle | null = null;
let desktopNetBridge: DesktopNetBridgeHandle | null = null;
let isQuitting = false;

function resolveAssetPath(filename: string): string {
  return join(__dirname, "..", "assets", filename);
}

function getTotalWorkingSetKb(): number {
  let totalKb = 0;
  for (const metric of app.getAppMetrics()) {
    totalKb += metric.memory.workingSetSize;
  }
  return Math.round(totalKb);
}

function focusMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
}

async function releaseRendererMemory(): Promise<void> {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  mainWindow.webContents.send(MEMORY_RELEASE_CHANNEL);
  try {
    await mainWindow.webContents.session.clearCache();
  } catch {
    // Ignore cache clear failure during shutdown.
  }
}

const memoryReleaser = new HiddenMemoryReleaser({
  delayMs: config.hideFlushDelayMs,
  onFlush: () => {
    void releaseRendererMemory();
  },
});

async function runSmokeSequence(
  window: BrowserWindow,
  handle: DaemonHandle,
): Promise<void> {
  const loadMs = Date.now() - bootStartedAt;
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 1500));
  const title = await window.webContents.executeJavaScript("document.title");
  const hasDesktopBridge = await window.webContents.executeJavaScript(
    "Boolean(window.battenDesktop && window.battenDesktop.isDesktop)",
  );
  const beforeKb = getTotalWorkingSetKb();
  const flushPromise = new Promise<void>((resolvePromise) => {
    setTimeout(resolvePromise, config.hideFlushDelayMs + 900);
  });
  window.hide();
  await flushPromise;
  const afterKb = getTotalWorkingSetKb();
  const processCount = app.getAppMetrics().length;

  console.log(
    `[batten-desktop-smoke] ${JSON.stringify({
      ok: true,
      loadMs,
      title,
      hasDesktopBridge,
      daemonOrigin: handle.daemonOrigin,
      spawnedDaemon: handle.spawned,
      processCount,
      beforeKb,
      afterKb,
      deltaKb: afterKb - beforeKb,
    })}`,
  );
  isQuitting = true;
  app.quit();
}

const hasLock = config.smokeTest ? true : app.requestSingleInstanceLock();
if (!hasLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    focusMainWindow();
  });

  const { stopSleepBlocker } = registerDesktopIpcHandlers({
    getMainWindow: () => mainWindow,
    focusMainWindow,
    releaseRendererMemory,
    resolveAssetPath,
  });

  app.on("before-quit", (event) => {
    if (isQuitting && daemonHandle === null) {
      return;
    }
    if (!isQuitting) {
      isQuitting = true;
    }
    memoryReleaser.dispose();
    stopSleepBlocker();
    if (desktopNetBridge) {
      const bridgeToStop = desktopNetBridge;
      desktopNetBridge = null;
      if (daemonHandle) {
        const daemonOrigin = daemonHandle.daemonOrigin;
        const authToken = new URL(daemonHandle.bootstrapUrl).hash.replace(/^#token=/, "");
        void fetch(`${daemonOrigin}/api/desktop/bridge`, {
          method: "DELETE",
          headers: authToken ? { Authorization: `Bearer ${decodeURIComponent(authToken)}` } : {},
        }).catch(() => {});
      }
      void bridgeToStop.stop();
    }
    if (tray) {
      tray.destroy();
      tray = null;
    }
    if (daemonHandle) {
      const handleToStop = daemonHandle;
      daemonHandle = null;
      if (handleToStop.spawned) {
        event.preventDefault();
        void handleToStop.stop().finally(() => {
          app.quit();
        });
      }
    }
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin" || isQuitting || config.quitOnClose) {
      app.quit();
    }
  });

  app.on("activate", () => {
    focusMainWindow();
  });

  void app
    .whenReady()
    .then(async () => {
      daemonHandle = await ensureDaemonRunning({
        config,
        isPackaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        appDir: __dirname,
      });
      if (!config.smokeTest) {
        try {
          desktopNetBridge = await createDesktopNetBridge();
          const rawToken = new URL(daemonHandle.bootstrapUrl).hash.replace(/^#token=/, "");
          const decodedToken = decodeURIComponent(rawToken);
          await fetch(`${daemonHandle.daemonOrigin}/api/desktop/bridge`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...(decodedToken ? { Authorization: `Bearer ${decodedToken}` } : {}),
            },
            body: JSON.stringify({
              url: desktopNetBridge.url,
              secret: desktopNetBridge.secret,
            }),
          }).catch(() => {});
        } catch {
          // Bridge is optional and never blocks desktop startup.
        }
      }
      tray = createDesktopTray({
        getMainWindow: () => mainWindow,
        focusMainWindow,
        memoryReleaser,
        resolveAssetPath,
        onQuitRequested: () => {
          isQuitting = true;
        },
      });
      mainWindow = createDesktopMainWindow({
        handle: daemonHandle,
        appDir: __dirname,
        config,
        memoryReleaser,
        resolveAssetPath,
        getIsQuitting: () => isQuitting,
        getTray: () => tray,
        getDaemonHandle: () => daemonHandle,
        onQuitRequested: () => {
          isQuitting = true;
        },
        onClosed: () => {
          mainWindow = null;
        },
      });

      if (config.smokeTest) {
        mainWindow.webContents.once("did-finish-load", () => {
          if (mainWindow && daemonHandle) {
            void runSmokeSequence(mainWindow, daemonHandle);
          }
        });
      }

      await mainWindow.loadURL(daemonHandle.bootstrapUrl);
    })
    .catch((error) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[batten-desktop] startup failed: ${message}`);
      process.exitCode = 1;
      isQuitting = true;
      app.quit();
    });
}
