import type { TraceEvent } from "./types";

export type TraceStatus = "ok" | "warn" | "bad" | "neutral";
export type TraceFilterMode = "all" | "slow" | "issues";

export interface FormattedTraceRow {
  status: TraceStatus;
  outcomeLabel: string;
  title: string;
  subtitle: string;
  durationLabel: string;
}

export const SLOW_TRACE_THRESHOLD_MS = 50;

const BAD_OUTCOME_RE = /^(?:deny|denied|block|blocked|error|fail|failed|rejected)$/i;
const WARN_OUTCOME_RE = /^(?:ask|ask_user|cancel|cancelled|canceled|timeout|timed_out|nudge|warn|warning|fallback)$/i;
const OK_OUTCOME_RE = /^(?:allow|allowed|ok|pass|passed|done|complete|completed|cached|hit)$/i;

const OUTCOME_LABELS: Record<string, string> = {
  allow: "Allow",
  allowed: "Allow",
  ask: "Ask",
  ask_user: "Ask",
  cancel: "Cancelled",
  cancelled: "Cancelled",
  canceled: "Cancelled",
  deny: "Deny",
  denied: "Deny",
  block: "Blocked",
  blocked: "Blocked",
  error: "Error",
  fail: "Failed",
  failed: "Failed",
  rejected: "Rejected",
  done: "Done",
  complete: "Done",
  completed: "Done",
  pass: "Pass",
  passed: "Pass",
  nudge: "Nudge",
  timeout: "Timeout",
  timed_out: "Timeout",
  cached: "Cached",
  hit: "Cached",
  fallback: "Fallback",
};

function humanizeToken(raw: string): string {
  const cleaned = raw.trim().replaceAll("_", " ");
  if (!cleaned) {
    return "";
  }
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

export function formatTraceDuration(durationMs?: number): string {
  if (durationMs === undefined || !Number.isFinite(durationMs)) {
    return "";
  }
  if (durationMs >= 1000) {
    return `${(durationMs / 1000).toFixed(2)}s`;
  }
  if (durationMs >= 10) {
    return `${Math.round(durationMs)}ms`;
  }
  if (durationMs >= 0.1) {
    return `${durationMs.toFixed(1)}ms`;
  }
  if (durationMs > 0) {
    return "<0.1ms";
  }
  return "0ms";
}

export function classifyTraceStatus(entry: TraceEvent): TraceStatus {
  if (entry.error && entry.error.trim().length > 0) {
    return "bad";
  }
  const outcome = (entry.outcome ?? "").trim();
  if (BAD_OUTCOME_RE.test(outcome)) {
    return "bad";
  }
  if (WARN_OUTCOME_RE.test(outcome)) {
    return "warn";
  }
  if (OK_OUTCOME_RE.test(outcome)) {
    return "ok";
  }
  return "neutral";
}

export function formatTraceOutcomeLabel(entry: TraceEvent): string {
  const outcome = (entry.outcome ?? "").trim().toLowerCase();
  if (outcome) {
    return OUTCOME_LABELS[outcome] ?? humanizeToken(outcome);
  }
  if (entry.error && entry.error.trim().length > 0) {
    return "Error";
  }
  return humanizeToken(entry.kind);
}

function splitTrailingParen(text: string): { main: string; paren: string } {
  const match = text.trim().match(/^(.+?)\s*\(([^()]+)\)\s*$/);
  if (!match) {
    return { main: text.trim(), paren: "" };
  }
  return { main: (match[1] ?? "").trim(), paren: (match[2] ?? "").trim() };
}

function shortenJudgeModelName(name: string): string {
  return name.replace(/^Mistralai\s+/i, "").trim();
}

export function formatTraceRow(entry: TraceEvent): FormattedTraceRow {
  const status = classifyTraceStatus(entry);
  const outcomeLabel = formatTraceOutcomeLabel(entry);
  const durationLabel = formatTraceDuration(entry.durationMs);
  const detail = (entry.detail ?? "").trim();
  const rule = (entry.rule ?? "").trim();
  const error = (entry.error ?? "").trim();

  if (entry.kind === "approval_decision") {
    const { main, paren } = splitTrailingParen(detail);
    const title = main || rule || "Approval check";
    let subtitle = "";
    if (rule && paren) {
      subtitle = `${rule} (${paren})`;
    } else if (rule) {
      subtitle = rule;
    } else if (paren) {
      subtitle = paren;
    } else if (error) {
      subtitle = error;
    }
    return { status, outcomeLabel, title, subtitle, durationLabel };
  }

  if (entry.kind === "classifier_call") {
    const { main, paren } = splitTrailingParen(detail);
    const shortName = shortenJudgeModelName(main || rule || "classifier");
    const title = `Judge ${shortName}`;
    const subtitle = error || paren || "Safety classifier";
    return { status, outcomeLabel, title, subtitle, durationLabel };
  }

  if (entry.kind === "driver_turn") {
    const lastSegment = detail.split("/").filter(Boolean).pop() ?? detail;
    const title = lastSegment ? `Turn ${lastSegment}` : "Model turn";
    const subtitle = error || detail || rule || "Driver turn";
    return { status, outcomeLabel, title, subtitle, durationLabel };
  }

  const title = humanizeToken(entry.kind) || "Trace event";
  const subtitle = [rule, detail, error].filter(Boolean).join(" - ");
  return { status, outcomeLabel, title, subtitle, durationLabel };
}

export function computeLogBarWidthPercent(durationMs: number | undefined, maxMs: number): number {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < SLOW_TRACE_THRESHOLD_MS) {
    return 0;
  }
  const ceiling = Math.max(maxMs, SLOW_TRACE_THRESHOLD_MS + 1);
  const ratio = Math.log10(durationMs) / Math.log10(ceiling);
  return Math.max(12, Math.min(100, Math.round(ratio * 100)));
}

export function matchesTraceFilter(entry: TraceEvent, filter: TraceFilterMode): boolean {
  if (filter === "all") {
    return true;
  }
  if (filter === "slow") {
    return typeof entry.durationMs === "number" && entry.durationMs >= SLOW_TRACE_THRESHOLD_MS;
  }
  const status = classifyTraceStatus(entry);
  return status === "warn" || status === "bad";
}
