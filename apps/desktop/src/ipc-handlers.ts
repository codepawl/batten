import { existsSync } from "node:fs";
import { type BrowserWindow, dialog, ipcMain, powerSaveBlocker } from "electron";
import {
  createShowNotificationHandler,
  SHOW_NOTIFICATION_CHANNEL,
} from "./notifications";

const REQUEST_MEMORY_RELEASE_CHANNEL = "batten:request-memory-release";
const WINDOW_MINIMIZE_CHANNEL = "batten:window-minimize";
const WINDOW_TOGGLE_MAXIMIZE_CHANNEL = "batten:window-toggle-maximize";
const WINDOW_CLOSE_CHANNEL = "batten:window-close";
const WINDOW_IS_MAXIMIZED_CHANNEL = "batten:window-is-maximized";
const SET_ZOOM_FACTOR_CHANNEL = "batten:set-zoom-factor";
const SET_PREVENT_SLEEP_CHANNEL = "batten:set-prevent-sleep";
const WINDOW_FOCUS_CHANNEL = "batten:window-focus";
const PICK_FOLDERS_CHANNEL = "batten:pick-folders";

export interface DesktopIpcHandlerOptions {
  getMainWindow: () => BrowserWindow | null;
  focusMainWindow: () => void;
  releaseRendererMemory: () => Promise<void>;
  resolveAssetPath: (filename: string) => string;
}

export interface DesktopIpcControls {
  stopSleepBlocker: () => void;
}

export function registerDesktopIpcHandlers(
  options: DesktopIpcHandlerOptions,
): DesktopIpcControls {
  let sleepBlockerId: number | null = null;

  const stopSleepBlocker = (): void => {
    if (sleepBlockerId !== null && powerSaveBlocker.isStarted(sleepBlockerId)) {
      powerSaveBlocker.stop(sleepBlockerId);
      sleepBlockerId = null;
    }
  };

  ipcMain.handle(REQUEST_MEMORY_RELEASE_CHANNEL, async () => {
    await options.releaseRendererMemory();
  });

  ipcMain.handle(WINDOW_MINIMIZE_CHANNEL, () => {
    const mainWindow = options.getMainWindow();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.minimize();
    }
  });

  ipcMain.handle(WINDOW_TOGGLE_MAXIMIZE_CHANNEL, () => {
    const mainWindow = options.getMainWindow();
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
    const mainWindow = options.getMainWindow();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.close();
    }
  });

  ipcMain.handle(WINDOW_IS_MAXIMIZED_CHANNEL, () => {
    const mainWindow = options.getMainWindow();
    return Boolean(
      mainWindow &&
        !mainWindow.isDestroyed() &&
        (mainWindow.isMaximized() || mainWindow.isFullScreen()),
    );
  });

  ipcMain.handle(SET_ZOOM_FACTOR_CHANNEL, (_event, rawFactor: unknown) => {
    const mainWindow = options.getMainWindow();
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
    stopSleepBlocker();
    return false;
  });

  ipcMain.handle(WINDOW_FOCUS_CHANNEL, () => {
    options.focusMainWindow();
  });

  ipcMain.handle(PICK_FOLDERS_CHANNEL, async (_event, rawOptions: unknown) => {
    const pickerOptions =
      rawOptions && typeof rawOptions === "object"
        ? (rawOptions as { defaultPath?: string; multiple?: boolean; title?: string })
        : {};
    const properties: Array<"openDirectory" | "createDirectory" | "multiSelections"> = [
      "openDirectory",
      "createDirectory",
    ];
    if (pickerOptions.multiple) {
      properties.push("multiSelections");
    }
    const defaultPath =
      typeof pickerOptions.defaultPath === "string" && existsSync(pickerOptions.defaultPath)
        ? pickerOptions.defaultPath
        : undefined;
    const mainWindow = options.getMainWindow();
    const targetWindow = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
    const dialogOptions = {
      title:
        pickerOptions.title ||
        (pickerOptions.multiple ? "Select project folders" : "Choose project folder"),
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

  ipcMain.handle(
    SHOW_NOTIFICATION_CHANNEL,
    createShowNotificationHandler({
      getMainWindow: options.getMainWindow,
      focusMainWindow: options.focusMainWindow,
      resolveAssetPath: options.resolveAssetPath,
    }),
  );

  return { stopSleepBlocker };
}
