import { existsSync } from "node:fs";
import * as nodeModule from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  Notification,
  powerSaveBlocker,
  shell,
  Tray,
} from "electron";
import {
  applyChromiumPerformanceSwitches,
  isAllowedNavigationUrl,
  parseDesktopLaunchConfig,
} from "./config";
import { ensureDaemonRunning, type DaemonHandle } from "./daemon-launcher";
import { HiddenMemoryReleaser } from "./memory";
import { createDesktopNetBridge, type DesktopNetBridgeHandle } from "./net-bridge";

const __dirname = dirname(fileURLToPath(import.meta.url));
const bootStartedAt = Date.now();
const MEMORY_RELEASE_CHANNEL = "batten:release-memory";
const REQUEST_MEMORY_RELEASE_CHANNEL = "batten:request-memory-release";
const WINDOW_MINIMIZE_CHANNEL = "batten:window-minimize";
const WINDOW_TOGGLE_MAXIMIZE_CHANNEL = "batten:window-toggle-maximize";
const WINDOW_CLOSE_CHANNEL = "batten:window-close";
const WINDOW_IS_MAXIMIZED_CHANNEL = "batten:window-is-maximized";
const WINDOW_MAXIMIZED_CHANGED_CHANNEL = "batten:window-maximized-changed";
const APP_NAVIGATE_CHANNEL = "batten:app-navigate";
const SET_ZOOM_FACTOR_CHANNEL = "batten:set-zoom-factor";
const SET_PREVENT_SLEEP_CHANNEL = "batten:set-prevent-sleep";
const WINDOW_FOCUS_CHANNEL = "batten:window-focus";
const SHOW_NOTIFICATION_CHANNEL = "batten:show-notification";
const NOTIFICATION_RESPONSE_CHANNEL = "batten:notification-response";
const PICK_FOLDERS_CHANNEL = "batten:pick-folders";

interface DesktopNotificationPayload {
  id: string;
  title: string;
  body: string;
  kind: "turn_completed" | "approval" | "question" | "test";
  threadId?: string;
  approvalId?: string;
  questionId?: string;
  actions?: Array<{ id: string; text: string }>;
  hasReply?: boolean;
  replyPlaceholder?: string;
}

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
let sleepBlockerId: number | null = null;
let isQuitting = false;
const activeNotifications = new Map<string, Notification>();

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

function createTray(): void {
  const iconFile =
    process.platform === "darwin" ? "trayTemplate.png" : "tray-icon.png";
  const iconPath = resolveAssetPath(iconFile);
  if (!existsSync(iconPath)) {
    return;
  }
  const image = nativeImage.createFromPath(iconPath);
  if (process.platform === "darwin") {
    image.setTemplateImage(true);
  }
  tray = new Tray(image);
  tray.setToolTip("batten");
  const contextMenu = Menu.buildFromTemplate([
    {
      label: "Open batten",
      click: () => focusMainWindow(),
    },
    {
      label: "Release memory now",
      click: () => memoryReleaser.flushNow(),
    },
    { type: "separator" },
    {
      label: "Quit batten",
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(contextMenu);
  tray.on("click", () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return;
    }
    if (mainWindow.isVisible()) {
      mainWindow.hide();
    } else {
      focusMainWindow();
    }
  });
}

function createMainWindow(handle: DaemonHandle): BrowserWindow {
  const windowIconPath = resolveAssetPath(
    process.platform === "win32" ? "icon.ico" : "icon.png",
  );
  const window = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 620,
    frame: false,
    resizable: true,
    maximizable: true,
    minimizable: true,
    show: false,
    title: "batten",
    icon: existsSync(windowIconPath) ? windowIconPath : undefined,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#111114" : "#f6f6f7",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: true,
      spellcheck: false,
      preload: join(__dirname, "preload.cjs"),
    },
  });

  window.setMenuBarVisibility(false);

  window.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        void shell.openExternal(url);
      }
    } catch {
      // Ignore invalid external URLs.
    }
    return { action: "deny" };
  });

  window.webContents.on("will-navigate", (event, targetUrl) => {
    if (!isAllowedNavigationUrl(targetUrl, handle.daemonOrigin)) {
      event.preventDefault();
    }
  });

  window.on("ready-to-show", () => {
    if (!config.smokeTest) {
      window.show();
    }
  });

  window.on("hide", () => memoryReleaser.onHidden());
  window.on("minimize", () => memoryReleaser.onHidden());
  window.on("show", () => memoryReleaser.onShown());
  window.on("restore", () => memoryReleaser.onShown());

  const emitMaximizedState = (): void => {
    if (!window.isDestroyed()) {
      window.webContents.send(
        WINDOW_MAXIMIZED_CHANGED_CHANNEL,
        window.isMaximized() || window.isFullScreen(),
      );
    }
  };
  window.on("maximize", emitMaximizedState);
  window.on("unmaximize", emitMaximizedState);
  window.on("enter-full-screen", emitMaximizedState);
  window.on("leave-full-screen", emitMaximizedState);

  window.on("app-command", (_event, command) => {
    if (window.isDestroyed()) {
      return;
    }
    if (command === "browser-backward") {
      window.webContents.send(APP_NAVIGATE_CHANNEL, -1);
    } else if (command === "browser-forward") {
      window.webContents.send(APP_NAVIGATE_CHANNEL, 1);
    }
  });

  window.on("swipe", (_event, direction) => {
    if (window.isDestroyed()) {
      return;
    }
    if (direction === "left") {
      window.webContents.send(APP_NAVIGATE_CHANNEL, -1);
    } else if (direction === "right") {
      window.webContents.send(APP_NAVIGATE_CHANNEL, 1);
    }
  });

  let allowCloseChecked = false;
  window.on("close", (event) => {
    if (isQuitting || config.quitOnClose || tray === null) {
      return;
    }
    if (allowCloseChecked) {
      allowCloseChecked = false;
      return;
    }
    // Check live daemon setting before hiding to tray (default: close cleanly to avoid idle crons).
    event.preventDefault();
    const daemonOrigin = daemonHandle?.daemonOrigin;
    const rawToken = daemonHandle ? new URL(daemonHandle.bootstrapUrl).hash.replace(/^#token=/, "") : "";
    const authHeader: Record<string, string> = rawToken
      ? { Authorization: `Bearer ${decodeURIComponent(rawToken)}` }
      : {};
    if (!daemonOrigin) {
      allowCloseChecked = true;
      window.close();
      return;
    }
    void fetch(`${daemonOrigin}/api/settings`, { headers: authHeader })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        const enabled = Boolean(
          (data as { settings?: { backgroundCronWhenClosed?: boolean } } | null)?.settings
            ?.backgroundCronWhenClosed,
        );
        if (enabled) {
          tray?.setToolTip("batten: background schedules active");
          window.hide();
        } else {
          tray?.setToolTip("batten");
          isQuitting = true;
          app.quit();
        }
      })
      .catch(() => {
        isQuitting = true;
        app.quit();
      });
  });

  window.on("closed", () => {
    mainWindow = null;
  });

  return window;
}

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

  ipcMain.handle(REQUEST_MEMORY_RELEASE_CHANNEL, async () => {
    await releaseRendererMemory();
  });

  ipcMain.handle(WINDOW_MINIMIZE_CHANNEL, () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.minimize();
    }
  });

  ipcMain.handle(WINDOW_TOGGLE_MAXIMIZE_CHANNEL, () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return;
    }
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow.maximize();
    }
  });

  ipcMain.handle(WINDOW_CLOSE_CHANNEL, () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.close();
    }
  });

  ipcMain.handle(WINDOW_IS_MAXIMIZED_CHANNEL, () =>
    Boolean(
      mainWindow &&
        !mainWindow.isDestroyed() &&
        (mainWindow.isMaximized() || mainWindow.isFullScreen()),
    ),
  );

  ipcMain.handle(SET_ZOOM_FACTOR_CHANNEL, (_event, rawFactor: unknown) => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return;
    }
    const numeric = typeof rawFactor === "number" && Number.isFinite(rawFactor) ? rawFactor : 1;
    const clamped = Math.max(0.75, Math.min(1.5, Math.round(numeric * 100) / 100));
    mainWindow.webContents.setZoomFactor(clamped);
  });

  ipcMain.handle(SET_PREVENT_SLEEP_CHANNEL, (_event, rawEnabled: unknown) => {
    const enabled = Boolean(rawEnabled);
    if (enabled) {
      if (sleepBlockerId === null || !powerSaveBlocker.isStarted(sleepBlockerId)) {
        sleepBlockerId = powerSaveBlocker.start("prevent-app-suspension");
      }
      return true;
    }
    if (sleepBlockerId !== null && powerSaveBlocker.isStarted(sleepBlockerId)) {
      powerSaveBlocker.stop(sleepBlockerId);
    }
    sleepBlockerId = null;
    return false;
  });

  ipcMain.handle(WINDOW_FOCUS_CHANNEL, () => {
    focusMainWindow();
  });

  ipcMain.handle(PICK_FOLDERS_CHANNEL, async (_event, rawOptions: unknown) => {
    const options =
      rawOptions && typeof rawOptions === "object"
        ? (rawOptions as { defaultPath?: string; multiple?: boolean; title?: string })
        : {};
    const properties: Array<"openDirectory" | "createDirectory" | "multiSelections"> = [
      "openDirectory",
      "createDirectory",
    ];
    if (options.multiple) {
      properties.push("multiSelections");
    }
    const defaultPath =
      typeof options.defaultPath === "string" && existsSync(options.defaultPath)
        ? options.defaultPath
        : undefined;
    const targetWindow = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
    const dialogOptions = {
      title:
        options.title ||
        (options.multiple ? "Select project folders" : "Choose project folder"),
      defaultPath,
      properties,
    };
    const result = targetWindow
      ? await dialog.showOpenDialog(targetWindow, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions);
    return {
      cancelled: result.canceled,
      paths: result.canceled ? [] : result.filePaths,
    };
  });

  ipcMain.handle(SHOW_NOTIFICATION_CHANNEL, (_event, rawPayload: unknown) => {
    if (!Notification.isSupported() || !rawPayload || typeof rawPayload !== "object") {
      return false;
    }
    const payload = rawPayload as DesktopNotificationPayload;
    const id = typeof payload.id === "string" && payload.id.trim().length > 0
      ? payload.id.trim()
      : `batten-${Date.now()}`;
    const iconFile = process.platform === "win32" ? "icon.ico" : "icon.png";
    const iconPath = resolveAssetPath(iconFile);
    const actions = Array.isArray(payload.actions) ? payload.actions.slice(0, 4) : [];
    const metadata = {
      id,
      kind: payload.kind,
      threadId: payload.threadId,
      approvalId: payload.approvalId,
      questionId: payload.questionId,
    };
    const sendResponse = (response: Record<string, unknown>) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(NOTIFICATION_RESPONSE_CHANNEL, {
          ...metadata,
          ...response,
        });
      }
    };

    try {
      const notification = new Notification({
        id,
        title: payload.title || "batten",
        body: payload.body || "",
        icon: existsSync(iconPath) ? iconPath : undefined,
        actions: actions.map((action) => ({ type: "button" as const, text: action.text })),
        hasReply: Boolean(payload.hasReply),
        replyPlaceholder: payload.replyPlaceholder,
      });

      const releaseNotification = () => {
        activeNotifications.delete(id);
      };

      notification.on("click", () => {
        focusMainWindow();
        sendResponse({ type: "click" });
        releaseNotification();
      });

      notification.on("action", (details, legacyIndex) => {
        const resolvedIndex =
          typeof details?.actionIndex === "number" ? details.actionIndex : legacyIndex;
        const chosen = actions[resolvedIndex];
        if (chosen?.id === "open") {
          focusMainWindow();
        }
        sendResponse({
          type: "action",
          actionId: chosen?.id,
          actionText: chosen?.text,
        });
        releaseNotification();
      });

      notification.on("reply", (details, legacyReply) => {
        const rawText = typeof details?.reply === "string" ? details.reply : legacyReply ?? "";
        const text = rawText.trim();
        if (text.length > 0) {
          sendResponse({ type: "reply", text });
        }
        releaseNotification();
      });

      notification.on("close", () => {
        releaseNotification();
      });

      activeNotifications.set(id, notification);
      notification.show();
      return true;
    } catch {
      activeNotifications.delete(id);
      return false;
    }
  });

  app.on("before-quit", (event) => {
    if (isQuitting && daemonHandle === null) {
      return;
    }
    if (!isQuitting) {
      isQuitting = true;
    }
    memoryReleaser.dispose();
    if (sleepBlockerId !== null && powerSaveBlocker.isStarted(sleepBlockerId)) {
      powerSaveBlocker.stop(sleepBlockerId);
      sleepBlockerId = null;
    }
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
      createTray();
      mainWindow = createMainWindow(daemonHandle);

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
