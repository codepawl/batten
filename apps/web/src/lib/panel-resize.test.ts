import { describe, expect, test } from "bun:test";
import {
  BOTH_PANELS_MIN_WIDTH,
  clampPanelWidth,
  clampStoredPanelWidth,
  evaluatePanelDrag,
  LEFT_PANEL,
  MIN_CENTER_WIDTH,
  reconcileBothPanelWidths,
  resolveResponsivePanelTransition,
  resolveResponsivePanelVisibility,
  RIGHT_PANEL,
} from "./panel-resize";

describe("panel-resize", () => {
  test("clamps left and right widths to configured bounds and viewport ratios", () => {
    expect(clampStoredPanelWidth("left", 100)).toBe(LEFT_PANEL.minWidth);
    expect(clampStoredPanelWidth("left", 900)).toBe(LEFT_PANEL.maxWidth);
    expect(LEFT_PANEL.maxWidth).toBe(340);
    expect(clampStoredPanelWidth("right", 100)).toBe(RIGHT_PANEL.minWidth);
    expect(clampStoredPanelWidth("right", 1200)).toBe(RIGHT_PANEL.maxWidth);
    expect(RIGHT_PANEL.maxWidth).toBe(560);
    expect(MIN_CENTER_WIDTH).toBe(480);

    // Ratio caps apply even on wide viewports when dragging.
    expect(clampPanelWidth("left", 400, 1000, 0)).toBe(300);
    expect(clampPanelWidth("right", 560, 1100, 0)).toBe(495);

    // Tight viewport forces dynamic max so center keeps at least 480px.
    const tightRightMax = clampPanelWidth("right", 560, 1180, 254);
    expect(tightRightMax).toBeLessThan(560);
    expect(1180 - 254 - tightRightMax).toBeGreaterThanOrEqual(MIN_CENTER_WIDTH);
  });

  test("reconciles both open panels without crushing the center column", () => {
    const tight = reconcileBothPanelWidths({
      viewportWidth: 1180,
      sidebarOpen: true,
      inspectorOpen: true,
      sidebarWidth: 340,
      inspectorWidth: 560,
    });
    expect(tight.sidebarWidth).toBeLessThanOrEqual(340);
    expect(tight.inspectorWidth).toBeLessThanOrEqual(531);
    expect(1180 - tight.sidebarWidth - tight.inspectorWidth - 44).toBeGreaterThanOrEqual(
      MIN_CENTER_WIDTH,
    );

    const cramped = reconcileBothPanelWidths({
      viewportWidth: 1024,
      sidebarOpen: true,
      inspectorOpen: true,
      sidebarWidth: 340,
      inspectorWidth: 560,
    });
    expect(cramped.inspectorWidth).toBe(RIGHT_PANEL.minWidth);
    expect(cramped.sidebarWidth).toBe(LEFT_PANEL.minWidth);

    const spacious = reconcileBothPanelWidths({
      viewportWidth: 1440,
      sidebarOpen: true,
      inspectorOpen: true,
      sidebarWidth: 280,
      inspectorWidth: 460,
    });
    expect(spacious).toEqual({ sidebarWidth: 280, inspectorWidth: 460 });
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

  test("hides left sidebar before right inspector on compact desktop widths", () => {
    expect(BOTH_PANELS_MIN_WIDTH).toBe(1024);

    expect(
      resolveResponsivePanelVisibility({
        viewportWidth: 960,
        sidebarOpen: true,
        inspectorOpen: true,
        inspectorVisible: true,
        previousSidebarOpen: true,
        previousInspectorOpen: true,
      }),
    ).toEqual({ sidebarOpen: false, inspectorOpen: true });

    expect(
      resolveResponsivePanelVisibility({
        viewportWidth: 960,
        sidebarOpen: true,
        inspectorOpen: true,
        inspectorVisible: true,
        previousSidebarOpen: false,
        previousInspectorOpen: true,
      }),
    ).toEqual({ sidebarOpen: true, inspectorOpen: false });

    expect(
      resolveResponsivePanelVisibility({
        viewportWidth: 960,
        sidebarOpen: true,
        inspectorOpen: true,
        inspectorVisible: true,
        previousSidebarOpen: true,
        previousInspectorOpen: false,
      }),
    ).toEqual({ sidebarOpen: false, inspectorOpen: true });

    expect(
      resolveResponsivePanelVisibility({
        viewportWidth: 960,
        sidebarOpen: true,
        inspectorOpen: true,
        inspectorVisible: false,
        previousSidebarOpen: true,
        previousInspectorOpen: true,
      }),
    ).toEqual({ sidebarOpen: true, inspectorOpen: true });

    expect(
      resolveResponsivePanelVisibility({
        viewportWidth: 640,
        sidebarOpen: true,
        inspectorOpen: true,
        inspectorVisible: true,
        previousSidebarOpen: true,
        previousInspectorOpen: true,
        crossedIntoMobile: true,
      }),
    ).toEqual({ sidebarOpen: false, inspectorOpen: false });
  });

  test("auto-collapses sidebar at compact widths and restores it on desktop widen", () => {
    const collapsed = resolveResponsivePanelTransition({
      viewportWidth: 768,
      sidebarOpen: true,
      inspectorOpen: true,
      inspectorVisible: true,
      previousSidebarOpen: true,
      previousInspectorOpen: true,
      sidebarAutoCollapsed: false,
    });
    expect(collapsed).toEqual({
      sidebarOpen: false,
      inspectorOpen: true,
      sidebarAutoCollapsed: true,
    });

    const restored = resolveResponsivePanelTransition({
      viewportWidth: 1280,
      sidebarOpen: collapsed.sidebarOpen,
      inspectorOpen: collapsed.inspectorOpen,
      inspectorVisible: true,
      previousSidebarOpen: collapsed.sidebarOpen,
      previousInspectorOpen: collapsed.inspectorOpen,
      sidebarAutoCollapsed: collapsed.sidebarAutoCollapsed,
    });
    expect(restored).toEqual({
      sidebarOpen: true,
      inspectorOpen: true,
      sidebarAutoCollapsed: false,
    });

    const manualClosedStayClosed = resolveResponsivePanelTransition({
      viewportWidth: 1280,
      sidebarOpen: false,
      inspectorOpen: true,
      inspectorVisible: true,
      previousSidebarOpen: false,
      previousInspectorOpen: true,
      sidebarAutoCollapsed: false,
    });
    expect(manualClosedStayClosed).toEqual({
      sidebarOpen: false,
      inspectorOpen: true,
      sidebarAutoCollapsed: false,
    });

    const mobileCollapsed = resolveResponsivePanelTransition({
      viewportWidth: 390,
      sidebarOpen: true,
      inspectorOpen: false,
      inspectorVisible: false,
      previousSidebarOpen: true,
      previousInspectorOpen: false,
      sidebarAutoCollapsed: false,
      crossedIntoMobile: true,
    });
    expect(mobileCollapsed).toEqual({
      sidebarOpen: false,
      inspectorOpen: false,
      sidebarAutoCollapsed: true,
    });

    const restoredFromMobile = resolveResponsivePanelTransition({
      viewportWidth: 1280,
      sidebarOpen: false,
      inspectorOpen: false,
      inspectorVisible: false,
      previousSidebarOpen: false,
      previousInspectorOpen: false,
      sidebarAutoCollapsed: true,
    });
    expect(restoredFromMobile).toEqual({
      sidebarOpen: true,
      inspectorOpen: false,
      sidebarAutoCollapsed: false,
    });
  });
});
