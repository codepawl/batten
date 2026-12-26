import { afterEach, describe, expect, it } from "bun:test";
import {
  acquireOverlayDragLock,
  attachDismissHandlers,
  getActiveOverlayLockCount,
} from "./dismiss";

const originalDocument = globalThis.document;
const originalWindow = globalThis.window;

type ListenerRecord = {
  type: string;
  fn: (event: unknown) => void;
  capture: boolean;
};

function installMockDom() {
  const dataset: Record<string, string> = {};
  const docListeners: ListenerRecord[] = [];
  const winListeners: ListenerRecord[] = [];

  (globalThis as Record<string, unknown>)["document"] = {
    documentElement: {
      dataset,
    },
    addEventListener(type: string, fn: (event: unknown) => void, capture = false) {
      docListeners.push({ type, fn, capture: Boolean(capture) });
    },
    removeEventListener(type: string, fn: (event: unknown) => void, capture = false) {
      const listenerIndex = docListeners.findIndex(
        (entry) => entry.type === type && entry.fn === fn && entry.capture === Boolean(capture),
      );
      if (listenerIndex >= 0) {
        docListeners.splice(listenerIndex, 1);
      }
    },
  };

  (globalThis as Record<string, unknown>)["window"] = {
    addEventListener(type: string, fn: (event: unknown) => void, capture = false) {
      winListeners.push({ type, fn, capture: Boolean(capture) });
    },
    removeEventListener(type: string, fn: (event: unknown) => void, capture = false) {
      const listenerIndex = winListeners.findIndex(
        (entry) => entry.type === type && entry.fn === fn && entry.capture === Boolean(capture),
      );
      if (listenerIndex >= 0) {
        winListeners.splice(listenerIndex, 1);
      }
    },
  };

  const dispatchWindowKeydownFromDescendant = (key: string) => {
    let propagationStopped = false;
    let defaultPrevented = false;
    const event = {
      key,
      get defaultPrevented() {
        return defaultPrevented;
      },
      preventDefault() {
        defaultPrevented = true;
      },
      stopPropagation() {
        propagationStopped = true;
      },
    };
    for (const entry of [...winListeners]) {
      if (entry.type === "keydown" && entry.capture) {
        entry.fn(event);
      }
    }
    if (!propagationStopped) {
      for (const entry of [...winListeners]) {
        if (entry.type === "keydown" && !entry.capture) {
          entry.fn(event);
        }
      }
    }
    return { propagationStopped, defaultPrevented };
  };

  return { dataset, dispatchWindowKeydownFromDescendant };
}

afterEach(() => {
  (globalThis as Record<string, unknown>)["document"] = originalDocument;
  (globalThis as Record<string, unknown>)["window"] = originalWindow;
});

describe("acquireOverlayDragLock", () => {
  it("tracks single and nested locks and releases idempotently", () => {
    const { dataset } = installMockDom();
    expect(getActiveOverlayLockCount()).toBe(0);

    const releaseFirst = acquireOverlayDragLock();
    expect(getActiveOverlayLockCount()).toBe(1);
    expect(dataset["overlayOpen"]).toBe("true");

    const releaseSecond = acquireOverlayDragLock();
    expect(getActiveOverlayLockCount()).toBe(2);
    expect(dataset["overlayOpen"]).toBe("true");

    // Releasing the same handle twice must only decrement once.
    releaseFirst();
    releaseFirst();
    expect(getActiveOverlayLockCount()).toBe(1);
    expect(dataset["overlayOpen"]).toBe("true");

    releaseSecond();
    expect(getActiveOverlayLockCount()).toBe(0);
    expect(dataset["overlayOpen"]).toBeUndefined();
  });
});

describe("attachDismissHandlers", () => {
  it("stops Escape propagation on active popover so bubble listeners (e.g. Settings close) do not fire", () => {
    const { dispatchWindowKeydownFromDescendant } = installMockDom();
    let popoverDismissed = 0;
    let bubbleEscapeCount = 0;

    const handleBubbleKeydown = (event: unknown) => {
      const keyEvent = event as { key: string; defaultPrevented: boolean };
      if (keyEvent.key === "Escape" && !keyEvent.defaultPrevented) {
        bubbleEscapeCount += 1;
      }
    };
    window.addEventListener("keydown", handleBubbleKeydown);

    const detach = attachDismissHandlers(
      () => [],
      () => {
        popoverDismissed += 1;
        detach();
      },
    );

    // First Escape closes only the active popover and does not bubble to Settings.
    const first = dispatchWindowKeydownFromDescendant("Escape");
    expect(first.defaultPrevented).toBe(true);
    expect(first.propagationStopped).toBe(true);
    expect(popoverDismissed).toBe(1);
    expect(bubbleEscapeCount).toBe(0);

    // Second Escape (now with no active popover) reaches the bubble listener.
    const second = dispatchWindowKeydownFromDescendant("Escape");
    expect(second.propagationStopped).toBe(false);
    expect(bubbleEscapeCount).toBe(1);

    window.removeEventListener("keydown", handleBubbleKeydown);
  });
});
