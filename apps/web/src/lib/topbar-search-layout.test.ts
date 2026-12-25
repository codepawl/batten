import { describe, expect, test } from "bun:test";
import { computeCenteredSearchLayout } from "./topbar-search-layout";

describe("computeCenteredSearchLayout", () => {
  test("centers search box dead-on the center panel when left sidebar is open", () => {
    const result = computeCenteredSearchLayout({
      headerWidth: 1280,
      leftControlsRight: 132,
      rightControlsLeft: 1120,
      centerPaneLeft: 274,
      centerPaneWidth: 994,
    });
    expect(result).not.toBeNull();
    const center = result!.left + result!.width / 2;
    const paneCenter = 274 + 994 / 2;
    expect(Math.abs(center - paneCenter)).toBeLessThanOrEqual(1);
    expect(result!.width).toBe(470);
    expect(result!.left).toBeGreaterThanOrEqual(132 + 16);
    expect(result!.left + result!.width).toBeLessThanOrEqual(1120 - 16);
  });

  test("shrinks width symmetrically to stay centered without touching right desktop controls", () => {
    const result = computeCenteredSearchLayout({
      headerWidth: 1280,
      leftControlsRight: 140,
      rightControlsLeft: 1008,
      centerPaneLeft: 274,
      centerPaneWidth: 994,
    });
    expect(result).not.toBeNull();
    const center = result!.left + result!.width / 2;
    const paneCenter = 274 + 994 / 2;
    expect(Math.abs(center - paneCenter)).toBeLessThanOrEqual(1);
    expect(result!.left + result!.width).toBeLessThanOrEqual(1008 - 16);
    expect(result!.width).toBeLessThan(470);
    expect(result!.width).toBeGreaterThanOrEqual(280);
  });

  test("centers accurately with asymmetric left and right panels open", () => {
    const result = computeCenteredSearchLayout({
      headerWidth: 1440,
      leftControlsRight: 140,
      rightControlsLeft: 1260,
      centerPaneLeft: 276,
      centerPaneWidth: 706,
    });
    expect(result).not.toBeNull();
    const center = result!.left + result!.width / 2;
    const paneCenter = 276 + 706 / 2;
    expect(Math.abs(center - paneCenter)).toBeLessThanOrEqual(1);
    expect(result!.width).toBe(470);
  });

  test("clamps safely inside control corridor on compact asymmetric viewports", () => {
    const result = computeCenteredSearchLayout({
      headerWidth: 960,
      leftControlsRight: 132,
      rightControlsLeft: 790,
      centerPaneLeft: 12,
      centerPaneWidth: 558,
    });
    expect(result).not.toBeNull();
    expect(result!.left).toBeGreaterThanOrEqual(132 + 16);
    expect(result!.left + result!.width).toBeLessThanOrEqual(790 - 16);
  });

  test("returns null when corridor is too narrow or pane is hidden", () => {
    expect(
      computeCenteredSearchLayout({
        headerWidth: 400,
        leftControlsRight: 160,
        rightControlsLeft: 240,
        centerPaneLeft: 0,
        centerPaneWidth: 400,
      }),
    ).toBeNull();

    expect(
      computeCenteredSearchLayout({
        headerWidth: 1280,
        leftControlsRight: 132,
        rightControlsLeft: 1120,
        centerPaneLeft: 0,
        centerPaneWidth: 0,
      }),
    ).toBeNull();
  });
});
