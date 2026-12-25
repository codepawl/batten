export const UI_ZOOM_MIN = 0.75;
export const UI_ZOOM_MAX = 1.5;
export const UI_ZOOM_STEP = 0.1;
export const UI_ZOOM_PRESETS = [0.8, 0.9, 1, 1.1, 1.25, 1.5] as const;

export function clampUiZoom(value: number): number {
  if (!Number.isFinite(value)) {
    return 1;
  }
  const rounded = Math.round(value * 100) / 100;
  return Math.max(UI_ZOOM_MIN, Math.min(UI_ZOOM_MAX, rounded));
}

export function stepUiZoom(current: number, direction: 1 | -1): number {
  const safeCurrent = clampUiZoom(current);
  const next = Math.round((safeCurrent + direction * UI_ZOOM_STEP) * 10) / 10;
  return clampUiZoom(next);
}

export function formatUiZoomPercent(value: number): string {
  return `${Math.round(clampUiZoom(value) * 100)}%`;
}

export function applyUiZoomPreference(factor: number): void {
  const clamped = clampUiZoom(factor);
  if (typeof window === "undefined" || typeof document === "undefined") {
    return;
  }
  const desktopBridge = (window as { battenDesktop?: { setZoomFactor?: (next: number) => Promise<void> } })
    .battenDesktop;
  if (desktopBridge && typeof desktopBridge.setZoomFactor === "function") {
    document.documentElement.style.zoom = "";
    document.documentElement.style.removeProperty("--batten-ui-zoom");
    void desktopBridge.setZoomFactor(clamped);
    return;
  }
  document.documentElement.style.zoom = clamped === 1 ? "" : String(clamped);
  if (clamped === 1) {
    document.documentElement.style.removeProperty("--batten-ui-zoom");
  } else {
    document.documentElement.style.setProperty("--batten-ui-zoom", String(clamped));
  }
}
