import { describe, expect, test } from "bun:test";
import {
  clampUiZoom,
  formatUiZoomPercent,
  stepUiZoom,
  UI_ZOOM_MAX,
  UI_ZOOM_MIN,
} from "./ui-zoom";

describe("ui-zoom helpers", () => {
  test("clamps values into [0.75, 1.5] and handles non-finite inputs", () => {
    expect(clampUiZoom(0.2)).toBe(UI_ZOOM_MIN);
    expect(clampUiZoom(2.5)).toBe(UI_ZOOM_MAX);
    expect(clampUiZoom(Number.NaN)).toBe(1);
    expect(clampUiZoom(1.1234)).toBe(1.12);
  });

  test("steps cleanly by 0.1 without float drift and respects bounds", () => {
    expect(stepUiZoom(1, 1)).toBe(1.1);
    expect(stepUiZoom(1.1, 1)).toBe(1.2);
    expect(stepUiZoom(1, -1)).toBe(0.9);
    expect(stepUiZoom(1.5, 1)).toBe(1.5);
    expect(stepUiZoom(0.75, -1)).toBe(0.75);
  });

  test("formats percentages cleanly", () => {
    expect(formatUiZoomPercent(1)).toBe("100%");
    expect(formatUiZoomPercent(1.25)).toBe("125%");
    expect(formatUiZoomPercent(0.8)).toBe("80%");
    expect(formatUiZoomPercent(0.5)).toBe("75%");
  });
});
