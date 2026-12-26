import type {
  ChatWidgetPayload,
  WidgetCtaAction,
  WidgetEscalationReason,
} from "./types";

export const INLINE_WIDGET_MAX_HEIGHT_PX = 450;
export const INLINE_WIDGET_MAX_TABLE_COLUMNS = 4;
export const WIDGET_MAX_PRIMARY_CTAS = 2;

export function capWidgetCtas(
  actions?: readonly WidgetCtaAction[] | null,
): WidgetCtaAction[] {
  if (!actions || actions.length === 0) {
    return [];
  }
  const capped: WidgetCtaAction[] = [];
  let primaryCount = 0;
  for (const action of actions) {
    const isPrimary = action.variant !== "secondary";
    if (isPrimary) {
      if (primaryCount >= WIDGET_MAX_PRIMARY_CTAS) {
        continue;
      }
      primaryCount += 1;
    }
    capped.push(action);
  }
  return capped;
}

function normalizeProseForComparison(rawText: string): string {
  return rawText
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[#*_~>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function dedupeWidgetProse(
  widgetTitle: string,
  widgetSummary?: string | null,
  surroundingMarkdown?: string | null,
): string | null {
  if (!widgetSummary) {
    return null;
  }
  const trimmedSummary = widgetSummary.trim();
  if (!trimmedSummary) {
    return null;
  }
  const normalizedSummary = normalizeProseForComparison(trimmedSummary);
  if (!normalizedSummary) {
    return null;
  }

  const normalizedTitle = normalizeProseForComparison(widgetTitle);
  if (normalizedTitle && normalizedSummary === normalizedTitle) {
    return null;
  }

  if (surroundingMarkdown && surroundingMarkdown.trim().length > 0) {
    const normalizedSurrounding = normalizeProseForComparison(surroundingMarkdown);
    if (normalizedSurrounding === normalizedSummary) {
      return null;
    }
    const candidateBlocks = surroundingMarkdown
      .split(/\r?\n+/)
      .flatMap((line) => line.split(/(?<=[.!?])\s+/));
    for (const candidateBlock of candidateBlocks) {
      const normalizedCandidate = normalizeProseForComparison(candidateBlock);
      if (normalizedCandidate && normalizedCandidate === normalizedSummary) {
        return null;
      }
    }
    const summaryWordCount = normalizedSummary.split(" ").filter(Boolean).length;
    if (
      (normalizedSummary.length >= 16 || summaryWordCount >= 3) &&
      normalizedSurrounding.includes(normalizedSummary)
    ) {
      return null;
    }
  }

  return trimmedSummary;
}

export interface EvaluateWidgetEscalationInput {
  widget: ChatWidgetPayload;
  measuredHeight?: number | null;
  contentScrollWidth?: number | null;
  containerClientWidth?: number | null;
  sanitizedHasTabsOrFilters?: boolean;
  manuallyEscalated?: boolean;
}

export interface WidgetEscalationDecision {
  escalated: boolean;
  reasons: WidgetEscalationReason[];
  primaryReason: WidgetEscalationReason | null;
  reasonLabel: string | null;
}

function buildEscalationReasonLabel(
  primaryReason: WidgetEscalationReason | null,
  widget: ChatWidgetPayload,
  measuredHeight?: number | null,
): string | null {
  if (!primaryReason) {
    return null;
  }
  if (primaryReason === "wide_table") {
    if (widget.tier === 1 && widget.primitive.kind === "comparison_table") {
      return `Opened in Inspector (${widget.primitive.columns.length} columns)`;
    }
    if (widget.tier === 1 && widget.primitive.kind === "decision_matrix") {
      return `Opened in Inspector (${widget.primitive.options.length} options)`;
    }
    return "Opened in Inspector (wide table)";
  }
  if (primaryReason === "tabs_or_filters") {
    return "Opened in Inspector (interactive filters)";
  }
  if (primaryReason === "height_exceeded") {
    if (typeof measuredHeight === "number" && Number.isFinite(measuredHeight)) {
      return `Opened in Inspector (${Math.ceil(measuredHeight)}px height)`;
    }
    return "Opened in Inspector (tall view)";
  }
  if (primaryReason === "width_hint_wide" || primaryReason === "horizontal_overflow") {
    return "Opened in Inspector (wide view)";
  }
  return "Opened in Inspector";
}

export function evaluateWidgetEscalation(
  input: EvaluateWidgetEscalationInput,
): WidgetEscalationDecision {
  const { widget } = input;
  const reasons: WidgetEscalationReason[] = [];

  if (
    widget.tier === 1 &&
    widget.primitive.kind === "comparison_table" &&
    widget.primitive.columns.length > INLINE_WIDGET_MAX_TABLE_COLUMNS
  ) {
    reasons.push("wide_table");
  } else if (
    widget.tier === 1 &&
    widget.primitive.kind === "decision_matrix" &&
    widget.primitive.options.length > INLINE_WIDGET_MAX_TABLE_COLUMNS
  ) {
    reasons.push("wide_table");
  }

  if (widget.tier === 3 && widget.widthHint === "wide") {
    reasons.push("width_hint_wide");
  }

  if (
    typeof input.contentScrollWidth === "number" &&
    typeof input.containerClientWidth === "number" &&
    Number.isFinite(input.contentScrollWidth) &&
    Number.isFinite(input.containerClientWidth) &&
    input.containerClientWidth > 0 &&
    input.contentScrollWidth > input.containerClientWidth + 2
  ) {
    reasons.push("horizontal_overflow");
  }

  if (Boolean(widget.hasTabsOrFilters) || Boolean(input.sanitizedHasTabsOrFilters)) {
    reasons.push("tabs_or_filters");
  }

  if (
    typeof input.measuredHeight === "number" &&
    Number.isFinite(input.measuredHeight) &&
    input.measuredHeight > INLINE_WIDGET_MAX_HEIGHT_PX
  ) {
    reasons.push("height_exceeded");
  }

  if (Boolean(input.manuallyEscalated)) {
    reasons.push("manual");
  }

  const primaryReason = reasons[0] ?? null;
  return {
    escalated: reasons.length > 0,
    reasons,
    primaryReason,
    reasonLabel: buildEscalationReasonLabel(primaryReason, widget, input.measuredHeight),
  };
}
