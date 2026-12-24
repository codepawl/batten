import { afterEach, describe, expect, it } from "bun:test";
import { acquireOverlayDragLock, getActiveOverlayLockCount } from "./dismiss";

const originalDocument = globalThis.document;

function installMockDocument() {
  const dataset: Record<string, string> = {};
  (globalThis as Record<string, unknown>)["document"] = {
    documentElement: {
      dataset,
    },
  };
  return dataset;
}

afterEach(() => {
  (globalThis as Record<string, unknown>)["document"] = originalDocument;
});

describe("acquireOverlayDragLock", () => {
  it("tracks single and nested locks and releases idempotently", () => {
    const dataset = installMockDocument();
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
