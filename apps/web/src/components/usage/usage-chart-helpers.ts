import { createSignal, onCleanup, onMount } from "solid-js";
import type { UsageWindow } from "../../lib/types";

export type PlotMetric = "tokens" | "turns" | "latency";

export const METRIC_CHOICES: Array<{ value: PlotMetric; label: string }> = [
  { value: "tokens", label: "Tokens" },
  { value: "turns", label: "Turns" },
  { value: "latency", label: "Latency" },
];

export const CHART_SERIES_COLORS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
];

export function formatCompactNumber(value: number): string {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  }
  return `${Math.round(value).toLocaleString()}`;
}

export function formatDurationCompact(durationMs: number): string {
  if (durationMs < 1_000) {
    return `${Math.round(durationMs)}ms`;
  }
  return `${(durationMs / 1_000).toFixed(1).replace(/\.0$/, "")}s`;
}

export function formatShortDate(iso: string, windowKind: UsageWindow): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  if (windowKind === "24h") {
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  }
  return date.toLocaleDateString([], { month: "short", day: "numeric", timeZone: "UTC" });
}

export function formatFullDate(iso: string, windowKind: UsageWindow): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  if (windowKind === "24h") {
    return date.toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  }
  return date.toLocaleDateString([], {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

export function formatPercentShare(value: number, total: number): string {
  if (total <= 0 || value <= 0) {
    return "0%";
  }
  const percent = (value / total) * 100;
  if (percent < 0.1) {
    return "<0.1%";
  }
  return `${percent.toFixed(1).replace(/\.0$/, "")}%`;
}

export function chooseSparseTicks(count: number): number[] {
  if (count <= 0) {
    return [];
  }
  if (count === 1) {
    return [0];
  }
  if (count === 2) {
    return [0, 1];
  }
  return [0, Math.floor((count - 1) / 2), count - 1];
}

export function computeNiceMax(rawMax: number, minimum = 3): number {
  if (rawMax <= minimum) {
    return minimum;
  }
  const stepCount = 3;
  const roughStep = rawMax / stepCount;
  const magnitude = 10 ** Math.floor(Math.log10(roughStep));
  const normalized = roughStep / magnitude;
  let niceUnit = 1;
  if (normalized > 5) {
    niceUnit = 10;
  } else if (normalized > 2) {
    niceUnit = 5;
  } else if (normalized > 1.5) {
    niceUnit = 2;
  } else if (normalized > 1) {
    niceUnit = 1.5;
  }
  return Math.ceil(niceUnit * magnitude) * stepCount;
}

export function useMeasuredWidth(defaultWidth = 640): {
  width: () => number;
  setContainer: (element: HTMLDivElement | undefined) => void;
} {
  const [measuredWidth, setMeasuredWidth] = createSignal(defaultWidth);
  let observer: ResizeObserver | null = null;
  let currentElement: HTMLDivElement | undefined;

  const updateWidth = () => {
    if (!currentElement) {
      return;
    }
    const nextWidth = Math.round(currentElement.clientWidth);
    if (nextWidth > 120) {
      setMeasuredWidth(nextWidth);
    }
  };

  onMount(() => {
    updateWidth();
  });

  onCleanup(() => {
    observer?.disconnect();
    observer = null;
  });

  const setContainer = (element: HTMLDivElement | undefined) => {
    observer?.disconnect();
    currentElement = element;
    if (!element) {
      return;
    }
    updateWidth();
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(updateWidth);
      observer.observe(element);
    }
  };

  return { width: measuredWidth, setContainer };
}
