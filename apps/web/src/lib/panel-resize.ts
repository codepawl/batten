export type PanelSide = "left" | "right";

export interface PanelBounds {
  defaultWidth: number;
  minWidth: number;
  maxWidth: number;
  maxViewportRatio: number;
  collapseThreshold: number;
  storageKey: string;
}

export const LEFT_PANEL: PanelBounds = {
  defaultWidth: 254,
  minWidth: 200,
  maxWidth: 340,
  maxViewportRatio: 0.3,
  collapseThreshold: 148,
  storageKey: "batten-sidebar-width",
};

export const RIGHT_PANEL: PanelBounds = {
  defaultWidth: 448,
  minWidth: 300,
  maxWidth: 560,
  maxViewportRatio: 0.45,
  collapseThreshold: 210,
  storageKey: "batten-inspector-width",
};

export const MIN_CENTER_WIDTH = 480;
export const MOBILE_BREAKPOINT = 768;
const PANEL_LAYOUT_GUTTER = 44;
export const BOTH_PANELS_MIN_WIDTH =
  LEFT_PANEL.minWidth + RIGHT_PANEL.minWidth + MIN_CENTER_WIDTH + PANEL_LAYOUT_GUTTER;

export function resolveResponsivePanelVisibility(input: {
  viewportWidth: number;
  sidebarOpen: boolean;
  inspectorOpen: boolean;
  inspectorVisible: boolean;
  previousSidebarOpen: boolean;
  previousInspectorOpen: boolean;
  crossedIntoMobile?: boolean;
}): { sidebarOpen: boolean; inspectorOpen: boolean } {
  if (input.crossedIntoMobile) {
    return {
      sidebarOpen: false,
      inspectorOpen: false,
    };
  }
  if (
    input.viewportWidth < BOTH_PANELS_MIN_WIDTH &&
    input.sidebarOpen &&
    input.inspectorVisible
  ) {
    if (
      input.sidebarOpen &&
      !input.previousSidebarOpen &&
      input.previousInspectorOpen
    ) {
      return {
        sidebarOpen: true,
        inspectorOpen: false,
      };
    }
    return {
      sidebarOpen: false,
      inspectorOpen: input.inspectorOpen,
    };
  }
  return {
    sidebarOpen: input.sidebarOpen,
    inspectorOpen: input.inspectorOpen,
  };
}

export function resolveResponsivePanelTransition(input: {
  viewportWidth: number;
  sidebarOpen: boolean;
  inspectorOpen: boolean;
  inspectorVisible: boolean;
  previousSidebarOpen: boolean;
  previousInspectorOpen: boolean;
  sidebarAutoCollapsed: boolean;
  crossedIntoMobile?: boolean;
}): { sidebarOpen: boolean; inspectorOpen: boolean; sidebarAutoCollapsed: boolean } {
  const base = resolveResponsivePanelVisibility(input);

  if (!base.sidebarOpen && input.sidebarOpen) {
    return {
      sidebarOpen: false,
      inspectorOpen: base.inspectorOpen,
      sidebarAutoCollapsed: true,
    };
  }

  if (
    input.sidebarAutoCollapsed &&
    !base.sidebarOpen &&
    !input.crossedIntoMobile &&
    (input.viewportWidth >= BOTH_PANELS_MIN_WIDTH ||
      (input.viewportWidth >= MOBILE_BREAKPOINT && !input.inspectorVisible))
  ) {
    return {
      sidebarOpen: true,
      inspectorOpen: base.inspectorOpen,
      sidebarAutoCollapsed: false,
    };
  }

  return {
    sidebarOpen: base.sidebarOpen,
    inspectorOpen: base.inspectorOpen,
    sidebarAutoCollapsed: base.sidebarOpen ? false : input.sidebarAutoCollapsed,
  };
}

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
  const ratioCap = Math.floor(viewportWidth * bounds.maxViewportRatio);
  const dynamicMax = Math.max(
    bounds.minWidth,
    Math.min(
      bounds.maxWidth,
      ratioCap,
      viewportWidth - otherPanelWidth - MIN_CENTER_WIDTH - PANEL_LAYOUT_GUTTER,
    ),
  );
  if (!Number.isFinite(width)) {
    return Math.min(bounds.defaultWidth, dynamicMax);
  }
  return Math.round(Math.min(dynamicMax, Math.max(bounds.minWidth, width)));
}

export function reconcileBothPanelWidths(input: {
  viewportWidth: number;
  sidebarOpen: boolean;
  inspectorOpen: boolean;
  sidebarWidth: number;
  inspectorWidth: number;
}): { sidebarWidth: number; inspectorWidth: number } {
  const { viewportWidth, sidebarOpen, inspectorOpen } = input;
  if (!sidebarOpen && !inspectorOpen) {
    return {
      sidebarWidth: input.sidebarWidth,
      inspectorWidth: input.inspectorWidth,
    };
  }
  if (sidebarOpen && !inspectorOpen) {
    return {
      sidebarWidth: clampPanelWidth("left", input.sidebarWidth, viewportWidth, 0),
      inspectorWidth: input.inspectorWidth,
    };
  }
  if (!sidebarOpen && inspectorOpen) {
    return {
      sidebarWidth: input.sidebarWidth,
      inspectorWidth: clampPanelWidth("right", input.inspectorWidth, viewportWidth, 0),
    };
  }

  const leftCap = Math.max(
    LEFT_PANEL.minWidth,
    Math.min(LEFT_PANEL.maxWidth, Math.floor(viewportWidth * LEFT_PANEL.maxViewportRatio)),
  );
  const rightCap = Math.max(
    RIGHT_PANEL.minWidth,
    Math.min(RIGHT_PANEL.maxWidth, Math.floor(viewportWidth * RIGHT_PANEL.maxViewportRatio)),
  );
  let nextLeft = Math.round(Math.min(leftCap, Math.max(LEFT_PANEL.minWidth, input.sidebarWidth)));
  let nextRight = Math.round(
    Math.min(rightCap, Math.max(RIGHT_PANEL.minWidth, input.inspectorWidth)),
  );

  const overflow =
    nextLeft + nextRight + MIN_CENTER_WIDTH + PANEL_LAYOUT_GUTTER - viewportWidth;
  if (overflow > 0) {
    const rightShrink = Math.min(overflow, nextRight - RIGHT_PANEL.minWidth);
    nextRight -= rightShrink;
    const remainingOverflow = overflow - rightShrink;
    if (remainingOverflow > 0) {
      const leftShrink = Math.min(remainingOverflow, nextLeft - LEFT_PANEL.minWidth);
      nextLeft -= leftShrink;
    }
  }

  return {
    sidebarWidth: nextLeft,
    inspectorWidth: nextRight,
  };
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
