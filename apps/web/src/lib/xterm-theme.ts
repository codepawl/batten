import type { ITheme } from "@xterm/xterm";

let colorCanvasContext: CanvasRenderingContext2D | null | undefined;

function getColorCanvasContext(): CanvasRenderingContext2D | null {
  if (colorCanvasContext !== undefined) {
    return colorCanvasContext;
  }
  if (typeof document === "undefined") {
    colorCanvasContext = null;
    return null;
  }
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    colorCanvasContext = canvas.getContext("2d", { willReadFrequently: true });
  } catch {
    colorCanvasContext = null;
  }
  return colorCanvasContext;
}

function toHexByte(value: number): string {
  return Math.max(0, Math.min(255, Math.round(value)))
    .toString(16)
    .padStart(2, "0");
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) {
    return [128, 128, 128];
  }
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function mixHex(baseHex: string, targetHex: string, baseWeight: number): string {
  const [br, bg, bb] = hexToRgb(baseHex);
  const [tr, tg, tb] = hexToRgb(targetHex);
  const w = Math.max(0, Math.min(1, baseWeight));
  const inv = 1 - w;
  return `#${toHexByte(br * w + tr * inv)}${toHexByte(bg * w + tg * inv)}${toHexByte(bb * w + tb * inv)}`;
}

/**
 * Resolves any CSS color (including oklch(), color-mix(), var()) to a concrete #rrggbb
 * string so @xterm/addon-webgl always receives sRGB colors it can parse cleanly.
 */
export function resolveCssColorToHex(cssColor: string, fallback: string): string {
  const trimmed = cssColor.trim();
  if (!trimmed) {
    return fallback;
  }
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) {
    return trimmed;
  }
  const ctx = getColorCanvasContext();
  if (!ctx) {
    return fallback;
  }
  try {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = "#000000";
    ctx.fillStyle = trimmed;
    const normalized = ctx.fillStyle;
    if (typeof normalized === "string" && /^#[0-9a-f]{6}$/i.test(normalized)) {
      return normalized;
    }
    ctx.fillRect(0, 0, 1, 1);
    const data = ctx.getImageData(0, 0, 1, 1).data;
    return `#${toHexByte(data[0] ?? 0)}${toHexByte(data[1] ?? 0)}${toHexByte(data[2] ?? 0)}`;
  } catch {
    return fallback;
  }
}

export function isDarkAppTheme(): boolean {
  if (typeof document === "undefined") {
    return false;
  }
  const explicit = document.documentElement.getAttribute("data-theme");
  if (explicit === "dark") {
    return true;
  }
  if (explicit === "light") {
    return false;
  }
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  }
  return false;
}

export function resolveMonoFontFamily(): string {
  if (typeof document === "undefined" || typeof getComputedStyle !== "function") {
    return "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
  }
  const raw = getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim();
  return raw || "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
}

function readTokenHex(tokenName: string, fallback: string): string {
  if (typeof document === "undefined" || typeof getComputedStyle !== "function") {
    return fallback;
  }
  const value = getComputedStyle(document.documentElement).getPropertyValue(tokenName).trim();
  return resolveCssColorToHex(value, fallback);
}

/**
 * Derives the xterm.js ANSI 16-color theme directly from active app CSS tokens so both
 * light and dark themes stay harmonized while preserving 24-bit truecolor ANSI output.
 */
export function buildXtermTheme(): ITheme {
  const dark = isDarkAppTheme();
  const baseBg = dark ? "#000000" : "#ffffff";
  const baseFg = dark ? "#ffffff" : "#000000";

  const background = readTokenHex("--surface", baseBg);
  const foreground = readTokenHex("--fg", baseFg);
  const muted = readTokenHex("--muted", mixHex(foreground, background, 0.55));
  const selectionHex = readTokenHex("--surface-hover", mixHex(foreground, background, 0.14));

  const red = readTokenHex("--bad", readTokenHex("--chart-5", foreground));
  const green = readTokenHex("--ok", readTokenHex("--chart-3", foreground));
  const yellow = readTokenHex("--warn", readTokenHex("--chart-1", foreground));
  const blue = readTokenHex("--info", readTokenHex("--chart-2", foreground));
  const magenta = readTokenHex("--chart-4", mixHex(red, blue, 0.5));
  const cyan = resolveCssColorToHex(
    "oklch(72% 0.14 205)",
    mixHex(green, blue, 0.5),
  );
  const lightCyan = resolveCssColorToHex(
    "oklch(50% 0.12 205)",
    mixHex(green, blue, 0.5),
  );

  const brightTarget = dark ? "#ffffff" : foreground;
  const brightMix = dark ? 0.68 : 0.85;
  const ansiCyan = dark ? cyan : lightCyan;

  return {
    background,
    foreground,
    cursor: foreground,
    cursorAccent: background,
    selectionBackground: `${selectionHex}cc`,
    black: dark ? mixHex(background, foreground, 0.88) : mixHex(foreground, background, 0.9),
    red,
    green,
    yellow,
    blue,
    magenta,
    cyan: ansiCyan,
    white: dark ? mixHex(foreground, background, 0.86) : muted,
    brightBlack: muted,
    brightRed: mixHex(red, brightTarget, brightMix),
    brightGreen: mixHex(green, brightTarget, brightMix),
    brightYellow: mixHex(yellow, brightTarget, brightMix),
    brightBlue: mixHex(blue, brightTarget, brightMix),
    brightMagenta: mixHex(magenta, brightTarget, brightMix),
    brightCyan: mixHex(ansiCyan, brightTarget, brightMix),
    brightWhite: dark ? "#ffffff" : foreground,
  };
}
