import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  app,
  BrowserWindow,
  Menu,
  nativeImage,
  nativeTheme,
  shell,
  Tray,
} from "electron";
import { isAllowedNavigationUrl, type DesktopLaunchConfig } from "./config";
import type { DaemonHandle } from "./daemon-launcher";
import type { HiddenMemoryReleaser } from "./memory";

const WINDOW_MAXIMIZED_CHANGED_CHANNEL = "batten:window-maximized-changed";
const APP_NAVIGATE_CHANNEL = "batten:app-navigate";

export interface TrayOptions {
  getMainWindow: () => BrowserWindow | null;
  focusMainWindow: () => void;
  memoryReleaser: HiddenMemoryReleaser;
  resolveAssetPath: (filename: string) => string;
  onQuitRequested: () => void;
}

export function createDesktopTray(options: TrayOptions): Tray | null {
  const iconFile =
    process.platform === "darwin" ? "trayTemplate.png" : "tray-icon.png";
  const iconPath = options.resolveAssetPath(iconFile);
  if (!existsSync(iconPath)) {
    return null;
  }
  const image = nativeImage.createFromPath(iconPath);
  if (process.platform === "darwin") {
    image.setTemplateImage(true);
  }
  const tray = new Tray(image);
  tray.setToolTip("batten");
  const contextMenu = Menu.buildFromTemplate([
    {
      label: "Open batten",
      click: () => options.focusMainWindow(),
    },
    {
      label: "Release memory now",
      click: () => options.memoryReleaser.flushNow(),
    },
    { type: "separator" },
    {
      label: "Quit batten",
      click: () => {
        options.onQuitRequested();
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(contextMenu);
  tray.on("click", () => {
    const mainWindow = options.getMainWindow();
    if (!mainWindow || mainWindow.isDestroyed()) {
      return;
    }
    if (mainWindow.isVisible()) {
      mainWindow.hide();
    } else {
      options.focusMainWindow();
    }
  });
  return tray;
}

export interface MainWindowOptions {
  handle: DaemonHandle;
  appDir: string;
  config: DesktopLaunchConfig;
  memoryReleaser: HiddenMemoryReleaser;
  resolveAssetPath: (filename: string) => string;
  getIsQuitting: () => boolean;
  getTray: () => Tray | null;
  getDaemonHandle: () => DaemonHandle | null;
  onQuitRequested: () => void;
  onClosed: () => void;
}

export function createDesktopMainWindow(options: MainWindowOptions): BrowserWindow {
  const windowIconPath = options.resolveAssetPath(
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
      preload: join(options.appDir, "preload.cjs"),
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
    if (!isAllowedNavigationUrl(targetUrl, options.handle.daemonOrigin)) {
      event.preventDefault();
    }
  });

  window.on("ready-to-show", () => {
    if (!options.config.smokeTest) {
      window.show();
    }
  });

  window.on("hide", () => options.memoryReleaser.onHidden());
  window.on("minimize", () => options.memoryReleaser.onHidden());
  window.on("show", () => options.memoryReleaser.onShown());
  window.on("restore", () => options.memoryReleaser.onShown());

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
    const tray = options.getTray();
    if (options.getIsQuitting() || options.config.quitOnClose || tray === null) {
      return;
    }
    if (allowCloseChecked) {
      allowCloseChecked = false;
      return;
    }
    // Check live daemon setting before hiding to tray (default: close cleanly to avoid idle crons).
    event.preventDefault();
    const daemonHandle = options.getDaemonHandle();
    const daemonOrigin = daemonHandle?.daemonOrigin;
    const rawToken = daemonHandle
      ? new URL(daemonHandle.bootstrapUrl).hash.replace(/^#token=/, "")
      : "";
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
          options.getTray()?.setToolTip("batten: background schedules active");
          window.hide();
        } else {
          options.getTray()?.setToolTip("batten");
          options.onQuitRequested();
          app.quit();
        }
      })
      .catch(() => {
        options.onQuitRequested();
        app.quit();
      });
  });

  window.on("closed", () => {
    options.onClosed();
  });

  return window;
}
