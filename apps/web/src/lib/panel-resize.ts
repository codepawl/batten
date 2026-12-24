export type PanelSide = "left" | "right";

export interface PanelBounds {
  defaultWidth: number;
  minWidth: number;
  maxWidth: number;
  collapseThreshold: number;
  storageKey: string;
}

export const LEFT_PANEL: PanelBounds = {
  defaultWidth: 254,
  minWidth: 200,
  maxWidth: 420,
  collapseThreshold: 148,
  storageKey: "batten-sidebar-width",
};

export const RIGHT_PANEL: PanelBounds = {
  defaultWidth: 448,
  minWidth: 300,
  maxWidth: 720,
  collapseThreshold: 210,
  storageKey: "batten-inspector-width",
};

export const MIN_CENTER_WIDTH = 360;
const PANEL_LAYOUT_GUTTER = 44;

export function getPanelBounds(side: PanelSide): PanelBounds {
  return side === "left" ? LEFT_PANEL : RIGHT_PANEL;
}

export function clampStoredPanelWidth(side: PanelSide, width: number): number {
  const bounds = getPanelBounds(side);
  if (!Number.isFinite(width)) {
    return bounds.defaultWidth;
  }
  return Math.round(Math.min(bounds.maxWidth, Math.max(bounds.minWidth, width)));
}

export function clampPanelWidth(
  side: PanelSide,
  width: number,
  viewportWidth: number,
  otherPanelWidth: number,
): number {
  const bounds = getPanelBounds(side);
  const dynamicMax = Math.max(
    bounds.minWidth,
    Math.min(
      bounds.maxWidth,
      viewportWidth - otherPanelWidth - MIN_CENTER_WIDTH - PANEL_LAYOUT_GUTTER,
    ),
  );
  if (!Number.isFinite(width)) {
    return Math.min(bounds.defaultWidth, dynamicMax);
  }
  return Math.round(Math.min(dynamicMax, Math.max(bounds.minWidth, width)));
}

export function evaluatePanelDrag(
  side: PanelSide,
  rawWidth: number,
  viewportWidth: number,
  otherPanelWidth: number,
): { width: number; willCollapse: boolean } {
  const bounds = getPanelBounds(side);
  if (rawWidth <= bounds.collapseThreshold) {
    return {
      width: bounds.minWidth,
      willCollapse: true,
    };
  }
  return {
    width: clampPanelWidth(side, rawWidth, viewportWidth, otherPanelWidth),
    willCollapse: false,
  };
}

export function readStoredPanelWidth(side: PanelSide): number {
  const bounds = getPanelBounds(side);
  try {
    if (typeof localStorage === "undefined") {
      return bounds.defaultWidth;
    }
    const raw = localStorage.getItem(bounds.storageKey);
    if (!raw) {
      return bounds.defaultWidth;
    }
    return clampStoredPanelWidth(side, Number(raw));
  } catch {
    return bounds.defaultWidth;
  }
}

export function persistPanelWidth(side: PanelSide, width: number): void {
  const bounds = getPanelBounds(side);
  try {
    if (typeof localStorage === "undefined") {
      return;
    }
    localStorage.setItem(bounds.storageKey, String(clampStoredPanelWidth(side, width)));
  } catch {
    // Ignore storage errors.
  }
}
