import type { ExecutionMode, RuntimeProfile } from "../../lib/types";

export const PERMISSION_OPTIONS: Array<{
  mode: ExecutionMode;
  label: string;
  description: string;
  danger?: boolean;
}> = [
  { mode: "plan", label: "Plan", description: "Read-only inspection" },
  { mode: "ask", label: "Ask", description: "Confirm edits & commands" },
  { mode: "auto", label: "Auto", description: "Safe reversible actions" },
  {
    mode: "accept-edits",
    label: "Full access",
    description: "Skip prompts, guards stay on",
    danger: true,
  },
];

export function formatCompactCount(value: number): string {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(value >= 100_000 ? 0 : 1).replace(/\.0$/, "")}k`;
  }
  return value.toLocaleString();
}

export function formatAverageDuration(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    return "n/a";
  }
  if (durationMs < 1000) {
    return `${Math.round(durationMs)}ms`;
  }
  return `${(durationMs / 1000).toFixed(1).replace(/\.0$/, "")}s`;
}

export function isLocalProfile(profile: RuntimeProfile): boolean {
  if (profile.driver !== "native-llm" || !profile.baseUrl) {
    return false;
  }
  try {
    const parsed = new URL(profile.baseUrl);
    const hostname = parsed.hostname.toLowerCase();
    return (
      hostname === "127.0.0.1" ||
      hostname === "localhost" ||
      hostname === "::1" ||
      hostname === "[::1]"
    );
  } catch {
    return false;
  }
}

export function formatShortProviderLabel(fullName: string): string {
  return fullName
    .replace(/\s*\(Local\)\s*$/i, "")
    .replace(/\s+Server$/i, "")
    .replace(/\s+API$/i, "")
    .trim();
}

export function readCssZoom(): number {
  if (typeof document === "undefined") {
    return 1;
  }
  const rawZoom = Number.parseFloat(document.documentElement.style.zoom || "1");
  return Number.isFinite(rawZoom) && rawZoom > 0 ? rawZoom : 1;
}

export function getPlatformRevealLabel(): string {
  const platform =
    typeof navigator !== "undefined" ? navigator.platform || navigator.userAgent : "";
  if (/mac|iphone|ipad|ipod/i.test(platform)) {
    return "Reveal in Finder";
  }
  if (/win/i.test(platform)) {
    return "Reveal in Explorer";
  }
  return "Show in Files";
}

export function syncScrollStripFade(
  strip: HTMLDivElement | undefined,
  setLeft: (value: boolean) => void,
  setRight: (value: boolean) => void,
): void {
  if (!strip) {
    setLeft(false);
    setRight(false);
    return;
  }
  const maxScroll = strip.scrollWidth - strip.clientWidth;
  setLeft(strip.scrollLeft > 2);
  setRight(maxScroll - strip.scrollLeft > 2);
}

export function handleStripWheel(event: WheelEvent): void {
  const strip = event.currentTarget as HTMLDivElement;
  if (
    strip.scrollWidth <= strip.clientWidth ||
    Math.abs(event.deltaY) <= Math.abs(event.deltaX)
  ) {
    return;
  }
  strip.scrollLeft += event.deltaY;
  event.preventDefault();
}
