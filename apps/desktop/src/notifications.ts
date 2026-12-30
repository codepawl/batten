import { existsSync } from "node:fs";
import { type BrowserWindow, Notification } from "electron";

export const SHOW_NOTIFICATION_CHANNEL = "batten:show-notification";
const NOTIFICATION_RESPONSE_CHANNEL = "batten:notification-response";

export interface DesktopNotificationPayload {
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

export interface NotificationHandlerOptions {
  getMainWindow: () => BrowserWindow | null;
  focusMainWindow: () => void;
  resolveAssetPath: (filename: string) => string;
}

export function createShowNotificationHandler(
  options: NotificationHandlerOptions,
): (_event: unknown, rawPayload: unknown) => boolean {
  const activeNotifications = new Map<string, Notification>();

  return (_event: unknown, rawPayload: unknown): boolean => {
    if (!Notification.isSupported() || !rawPayload || typeof rawPayload !== "object") {
      return false;
    }
    const payload = rawPayload as DesktopNotificationPayload;
    const id =
      typeof payload.id === "string" && payload.id.trim().length > 0
        ? payload.id.trim()
        : `batten-${Date.now()}`;
    const iconFile = process.platform === "win32" ? "icon.ico" : "icon.png";
    const iconPath = options.resolveAssetPath(iconFile);
    const actions = Array.isArray(payload.actions) ? payload.actions.slice(0, 4) : [];
    const metadata = {
      id,
      kind: payload.kind,
      threadId: payload.threadId,
      approvalId: payload.approvalId,
      questionId: payload.questionId,
    };
    const sendResponse = (response: Record<string, unknown>) => {
      const mainWindow = options.getMainWindow();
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
        options.focusMainWindow();
        sendResponse({ type: "click" });
        releaseNotification();
      });

      notification.on("action", (details, legacyIndex) => {
        const resolvedIndex =
          typeof details?.actionIndex === "number" ? details.actionIndex : legacyIndex;
        const chosen = actions[resolvedIndex];
        if (chosen?.id === "open") {
          options.focusMainWindow();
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
  };
}
