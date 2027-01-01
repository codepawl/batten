export interface ResolvedThemePalette {
  mode: "light" | "dark";
  bg: string;
  surface: string;
  surface2: string;
  fg: string;
  muted: string;
  subtle: string;
  line: string;
  action: string;
  actionFg: string;
  ok: string;
  warn: string;
  bad: string;
  info: string;
  chart1: string;
  chart2: string;
  chart3: string;
  chart4: string;
  chart5: string;
}

const LIGHT_FALLBACK_PALETTE: ResolvedThemePalette = {
  mode: "light",
  bg: "#ffffff",
  surface: "#ffffff",
  surface2: "#d4d4d8",
  fg: "#0d0d0d",
  muted: "#6e6e77",
  subtle: "#6e6e77",
  line: "#d4d4d8",
  action: "#181818",
  actionFg: "#ffffff",
  ok: "#2e7d4f",
  warn: "#b26a00",
  bad: "#c0392b",
  info: "#1d63b8",
  chart1: "#c83226",
  chart2: "#1d63b8",
  chart3: "#2e7d4f",
  chart4: "#b26a00",
  chart5: "#c0392b",
};

const DARK_FALLBACK_PALETTE: ResolvedThemePalette = {
  mode: "dark",
  bg: "#111114",
  surface: "#18181c",
  surface2: "#222226",
  fg: "#ffffff",
  muted: "#8a8a96",
  subtle: "#8a8a96",
  line: "#222226",
  action: "#ffffff",
  actionFg: "#0d0d0d",
  ok: "#5fc48a",
  warn: "#f0b34a",
  bad: "#ee7a6c",
  info: "#6cb2ff",
  chart1: "#f05248",
  chart2: "#6cb2ff",
  chart3: "#5fc48a",
  chart4: "#f0b34a",
  chart5: "#ee7a6c",
};

function resolveThemeMode(doc?: Document): "light" | "dark" {
  const datasetTheme = doc?.documentElement?.dataset?.theme;
  if (datasetTheme === "dark" || datasetTheme === "light") {
    return datasetTheme;
  }
  const attrTheme = doc?.documentElement?.getAttribute?.("data-theme");
  if (attrTheme === "dark" || attrTheme === "light") {
    return attrTheme;
  }
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    if (window.matchMedia("(prefers-color-scheme: dark)").matches) {
      return "dark";
    }
  }
  return "light";
}

function createCanvasColorProbe(doc?: Document): ((rawColor: string) => string) | null {
  const targetDocument = doc ?? (typeof document !== "undefined" ? document : undefined);
  if (!targetDocument || typeof targetDocument.createElement !== "function") {
    return null;
  }
  try {
    const canvasElement = targetDocument.createElement("canvas");
    if (!canvasElement || typeof canvasElement.getContext !== "function") {
      return null;
    }
    canvasElement.width = 1;
    canvasElement.height = 1;
    const context = canvasElement.getContext("2d");
    if (!context) {
      return null;
    }
    return (rawColor: string) => {
      const trimmed = rawColor.trim();
      if (!trimmed) {
        return trimmed;
      }
      context.fillStyle = "#000000";
      context.fillStyle = trimmed;
      return String(context.fillStyle);
    };
  } catch {
    return null;
  }
}

function readComputedColor(
  computedStyle: CSSStyleDeclaration | null,
  propertyName: string,
  fallbackValue: string,
  probeColor: ((rawColor: string) => string) | null,
): string {
  const rawValue = computedStyle?.getPropertyValue(propertyName)?.trim() ?? "";
  const candidate = rawValue || fallbackValue;
  if (!probeColor) {
    return candidate;
  }
  return probeColor(candidate);
}

export function resolveHostThemeColors(doc?: Document): ResolvedThemePalette {
  const targetDocument = doc ?? (typeof document !== "undefined" ? document : undefined);
  const mode = resolveThemeMode(targetDocument);
  const fallback = mode === "dark" ? DARK_FALLBACK_PALETTE : LIGHT_FALLBACK_PALETTE;

  let computedStyle: CSSStyleDeclaration | null = null;
  if (
    targetDocument?.documentElement &&
    typeof window !== "undefined" &&
    typeof window.getComputedStyle === "function"
  ) {
    try {
      computedStyle = window.getComputedStyle(targetDocument.documentElement);
    } catch {
      computedStyle = null;
    }
  } else if (
    targetDocument?.defaultView &&
    targetDocument.documentElement &&
    typeof targetDocument.defaultView.getComputedStyle === "function"
  ) {
    try {
      computedStyle = targetDocument.defaultView.getComputedStyle(targetDocument.documentElement);
    } catch {
      computedStyle = null;
    }
  }

  const probeColor = createCanvasColorProbe(targetDocument);

  return {
    mode,
    bg: readComputedColor(computedStyle, "--bg", fallback.bg, probeColor),
    surface: readComputedColor(computedStyle, "--surface", fallback.surface, probeColor),
    surface2: readComputedColor(computedStyle, "--surface-2", fallback.surface2, probeColor),
    fg: readComputedColor(computedStyle, "--fg", fallback.fg, probeColor),
    muted: readComputedColor(computedStyle, "--muted", fallback.muted, probeColor),
    subtle: readComputedColor(computedStyle, "--subtle", fallback.subtle, probeColor),
    line: readComputedColor(computedStyle, "--line", fallback.line, probeColor),
    action: readComputedColor(computedStyle, "--action", fallback.action, probeColor),
    actionFg: readComputedColor(computedStyle, "--action-fg", fallback.actionFg, probeColor),
    ok: readComputedColor(computedStyle, "--ok", fallback.ok, probeColor),
    warn: readComputedColor(computedStyle, "--warn", fallback.warn, probeColor),
    bad: readComputedColor(computedStyle, "--bad", fallback.bad, probeColor),
    info: readComputedColor(computedStyle, "--info", fallback.info, probeColor),
    chart1: readComputedColor(computedStyle, "--chart-1", fallback.chart1, probeColor),
    chart2: readComputedColor(computedStyle, "--chart-2", fallback.chart2, probeColor),
    chart3: readComputedColor(computedStyle, "--chart-3", fallback.chart3, probeColor),
    chart4: readComputedColor(computedStyle, "--chart-4", fallback.chart4, probeColor),
    chart5: readComputedColor(computedStyle, "--chart-5", fallback.chart5, probeColor),
  };
}
