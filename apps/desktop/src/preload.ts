import { contextBridge, ipcRenderer } from "electron";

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

contextBridge.exposeInMainWorld("battenDesktop", {
  isDesktop: true,
  platform: process.platform,
  onMemoryRelease(callback: () => void): () => void {
    const listener = (): void => {
      callback();
    };
    ipcRenderer.on(MEMORY_RELEASE_CHANNEL, listener);
    return () => {
      ipcRenderer.removeListener(MEMORY_RELEASE_CHANNEL, listener);
    };
  },
  requestMemoryRelease(): Promise<void> {
    return ipcRenderer.invoke(REQUEST_MEMORY_RELEASE_CHANNEL) as Promise<void>;
  },
  minimizeWindow(): Promise<void> {
    return ipcRenderer.invoke(WINDOW_MINIMIZE_CHANNEL) as Promise<void>;
  },
  toggleMaximizeWindow(): Promise<void> {
    return ipcRenderer.invoke(WINDOW_TOGGLE_MAXIMIZE_CHANNEL) as Promise<void>;
  },
  closeWindow(): Promise<void> {
    return ipcRenderer.invoke(WINDOW_CLOSE_CHANNEL) as Promise<void>;
  },
  isWindowMaximized(): Promise<boolean> {
    return ipcRenderer.invoke(WINDOW_IS_MAXIMIZED_CHANNEL) as Promise<boolean>;
  },
  onWindowMaximizedChange(callback: (maximized: boolean) => void): () => void {
    const listener = (_event: unknown, maximized: boolean): void => {
      callback(Boolean(maximized));
    };
    ipcRenderer.on(WINDOW_MAXIMIZED_CHANGED_CHANNEL, listener);
    return () => {
      ipcRenderer.removeListener(WINDOW_MAXIMIZED_CHANGED_CHANNEL, listener);
    };
  },
  onAppNavigate(callback: (delta: -1 | 1) => void): () => void {
    const listener = (_event: unknown, delta: number): void => {
      callback(delta < 0 ? -1 : 1);
    };
    ipcRenderer.on(APP_NAVIGATE_CHANNEL, listener);
    return () => {
      ipcRenderer.removeListener(APP_NAVIGATE_CHANNEL, listener);
    };
  },
  setZoomFactor(factor: number): Promise<void> {
    return ipcRenderer.invoke(SET_ZOOM_FACTOR_CHANNEL, factor) as Promise<void>;
  },
  setPreventSleep(enabled: boolean): Promise<boolean> {
    return ipcRenderer.invoke(SET_PREVENT_SLEEP_CHANNEL, enabled) as Promise<boolean>;
  },
  focusWindow(): Promise<void> {
    return ipcRenderer.invoke(WINDOW_FOCUS_CHANNEL) as Promise<void>;
  },
  pickFolders(options?: {
    defaultPath?: string;
    multiple?: boolean;
    title?: string;
  }): Promise<{ cancelled: boolean; paths: string[] }> {
    return ipcRenderer.invoke(PICK_FOLDERS_CHANNEL, options ?? {}) as Promise<{
      cancelled: boolean;
      paths: string[];
    }>;
  },
  showNotification(payload: {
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
  }): Promise<boolean> {
    return ipcRenderer.invoke(SHOW_NOTIFICATION_CHANNEL, payload) as Promise<boolean>;
  },
  onNotificationResponse(
    callback: (response: {
      id: string;
      type: "click" | "action" | "reply";
      kind: "turn_completed" | "approval" | "question" | "test";
      threadId?: string;
      approvalId?: string;
      questionId?: string;
      actionId?: string;
      actionText?: string;
      text?: string;
    }) => void,
  ): () => void {
    const listener = (_event: unknown, payload: unknown): void => {
      if (payload && typeof payload === "object") {
        callback(payload as Parameters<typeof callback>[0]);
      }
    };
    ipcRenderer.on(NOTIFICATION_RESPONSE_CHANNEL, listener);
    return () => {
      ipcRenderer.removeListener(NOTIFICATION_RESPONSE_CHANNEL, listener);
    };
  },
});
