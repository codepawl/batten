import { describe, expect, test } from "bun:test";
import {
  clampPanelWidth,
  clampStoredPanelWidth,
  evaluatePanelDrag,
  LEFT_PANEL,
  RIGHT_PANEL,
} from "./panel-resize";

describe("panel-resize", () => {
  test("clamps left and right widths to configured bounds and preserves center width", () => {
    expect(clampStoredPanelWidth("left", 100)).toBe(LEFT_PANEL.minWidth);
    expect(clampStoredPanelWidth("left", 900)).toBe(LEFT_PANEL.maxWidth);
    expect(clampStoredPanelWidth("right", 100)).toBe(RIGHT_PANEL.minWidth);
    expect(clampStoredPanelWidth("right", 1200)).toBe(RIGHT_PANEL.maxWidth);

    // Tight viewport forces dynamic max so center keeps at least 360px.
    const tightRightMax = clampPanelWidth("right", 700, 1024, 254);
    expect(tightRightMax).toBeLessThan(700);
    expect(1024 - 254 - tightRightMax).toBeGreaterThanOrEqual(360);
  });

  test("arms collapse when dragged at or past threshold and keeps minWidth safe", () => {
    const leftCollapse = evaluatePanelDrag("left", LEFT_PANEL.collapseThreshold, 1440, 448);
    expect(leftCollapse.willCollapse).toBe(true);
    expect(leftCollapse.width).toBe(LEFT_PANEL.minWidth);

    const leftKeep = evaluatePanelDrag("left", LEFT_PANEL.collapseThreshold + 2, 1440, 448);
    expect(leftKeep.willCollapse).toBe(false);
    expect(leftKeep.width).toBe(LEFT_PANEL.minWidth);

    const rightCollapse = evaluatePanelDrag("right", RIGHT_PANEL.collapseThreshold - 20, 1440, 254);
    expect(rightCollapse.willCollapse).toBe(true);
    expect(rightCollapse.width).toBe(RIGHT_PANEL.minWidth);

    const rightKeep = evaluatePanelDrag("right", 520, 1440, 254);
    expect(rightKeep.willCollapse).toBe(false);
    expect(rightKeep.width).toBe(520);
  });
});
