export type TurnErrorCategory =
  | "auth"
  | "endpoint"
  | "quota"
  | "network"
  | "server"
  | "policy"
  | "unknown";

export interface ClassifiedTurnError {
  code: string;
  httpStatus: number | null;
  title: string;
  summary: string;
  hint: string;
  category: TurnErrorCategory;
}

export interface ErrorDebugReportInput {
  classified: ClassifiedTurnError;
  rawMessage: string;
  appVersion?: string;
  buildId?: string;
  providerLabel: string;
  providerId?: string | null;
  driver?: string | null;
  endpoint?: string | null;
  model?: string | null;
  threadId?: string | null;
  branchId?: string | null;
  nodeId?: string | null;
  timestamp?: string | null;
}

const HTTP_STATUS_PATTERN = /\b(?:HTTP\s+|failed\s*\()(\d{3})\b/i;
const QUOTA_PATTERN =
  /\b(quota|rate[\s_-]?limit|insufficient_quota|usage limit|credit balance|billing|exceeded your current quota)\b/i;
const NETWORK_PATTERN =
  /\b(econnrefused|enotfound|etimedout|econnreset|failed to fetch|fetch failed|network error|unable to connect)\b/i;
const TIMEOUT_PATTERN = /\b(timed?\s*out|timeout|aborted)\b/i;
const AUTH_PATTERN = /\b(unauthorized|invalid[\s_-]?api[\s_-]?key|authentication|unauthenticated|forbidden)\b/i;
const APPROVAL_PATTERN = /\b(approval denied|blocked by user|denied by user)\b/i;

export function redactSecrets(text: string): string {
  return text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [REDACTED]")
    .replace(/\b(?:nuc_ak|nuc_oc|sk|pk|AIza|ghp|gho|xoxb)_[A-Za-z0-9_-]{8,}\b/g, "[REDACTED_KEY]")
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, "[REDACTED_KEY]");
}

function extractEmbeddedJsonMessage(rawText: string): string | null {
  const startIndex = rawText.indexOf("{");
  const endIndex = rawText.lastIndexOf("}");
  if (startIndex < 0 || endIndex <= startIndex) {
    return null;
  }
  const candidate = rawText.slice(startIndex, endIndex + 1);
  try {
    const parsed = JSON.parse(candidate) as Record<string, unknown>;
    if (typeof parsed["message"] === "string" && parsed["message"].trim()) {
      return parsed["message"].trim();
    }
    const nestedError = parsed["error"];
    if (typeof nestedError === "string" && nestedError.trim()) {
      return nestedError.trim();
    }
    if (
      nestedError &&
      typeof nestedError === "object" &&
      typeof (nestedError as Record<string, unknown>)["message"] === "string"
    ) {
      const nestedMessage = String((nestedError as Record<string, unknown>)["message"]).trim();
      if (nestedMessage) {
        return nestedMessage;
      }
    }
    if (typeof parsed["detail"] === "string" && parsed["detail"].trim()) {
      return parsed["detail"].trim();
    }
  } catch {
    return null;
  }
  return null;
}

function isHtmlErrorBody(rawText: string): boolean {
  return /<!doctype\s+html|<html\b|<!--\[if\b/i.test(rawText);
}

function extractHtmlTitle(rawText: string): string | null {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(rawText);
  const title = match?.[1]?.replace(/\s+/g, " ").trim();
  return title ? title.slice(0, 140) : null;
}

function cleanPlainSummary(rawText: string, fallback: string): string {
  if (isHtmlErrorBody(rawText)) {
    const title = extractHtmlTitle(rawText);
    return title ? redactSecrets(title) : fallback;
  }
  const jsonMessage = extractEmbeddedJsonMessage(rawText);
  if (jsonMessage) {
    return redactSecrets(jsonMessage);
  }
  const stripped = redactSecrets(rawText.replace(/\s+/g, " ").trim());
  if (!stripped) {
    return fallback;
  }
  return stripped.length > 220 ? `${stripped.slice(0, 217)}...` : stripped;
}

export function classifyTurnError(rawMessage: string): ClassifiedTurnError {
  const trimmed = rawMessage.trim();
  const statusMatch = HTTP_STATUS_PATTERN.exec(trimmed);
  const httpStatus = statusMatch ? Number(statusMatch[1]) : null;
  const embeddedMessage = extractEmbeddedJsonMessage(trimmed);

  if (APPROVAL_PATTERN.test(trimmed)) {
    return {
      code: "ERR_APPROVAL_DENIED",
      httpStatus,
      title: "Action denied",
      summary: cleanPlainSummary(trimmed, "The action was denied before completion."),
      hint: "Approve the action or adjust permissions in Settings if you want to run it.",
      category: "policy",
    };
  }

  if (QUOTA_PATTERN.test(trimmed)) {
    return {
      code: httpStatus === 429 ? "ERR_HTTP_429" : "ERR_QUOTA_LIMIT",
      httpStatus,
      title: "Usage limit reached",
      summary: cleanPlainSummary(trimmed, "This provider rejected the request due to quota or rate limits."),
      hint: "Check Usage limits or switch to another model.",
      category: "quota",
    };
  }

  if (httpStatus === 404) {
    return {
      code: "ERR_HTTP_404",
      httpStatus: 404,
      title: "Endpoint or model not found",
      summary: embeddedMessage
        ? `Server returned 404: ${redactSecrets(embeddedMessage)}.`
        : "The provider returned 404 Not Found.",
      hint: "Check the selected model name and API base URL in Provider settings.",
      category: "endpoint",
    };
  }

  if (httpStatus === 401 || httpStatus === 403 || AUTH_PATTERN.test(trimmed)) {
    return {
      code: httpStatus ? `ERR_HTTP_${httpStatus}` : "ERR_HTTP_401",
      httpStatus,
      title: "Authentication failed",
      summary: embeddedMessage
        ? `Server rejected credentials: ${redactSecrets(embeddedMessage)}.`
        : cleanPlainSummary(trimmed, "The provider rejected the API key or token."),
      hint: "Verify your API key in Provider settings and run Test connection.",
      category: "auth",
    };
  }

  if (httpStatus === 504 || httpStatus === 522 || httpStatus === 524) {
    return {
      code: `ERR_HTTP_${httpStatus}`,
      httpStatus,
      title: "Provider timed out",
      summary:
        httpStatus === 524
          ? "The provider gateway timed out before the model started responding (HTTP 524)."
          : `The provider gateway timed out (HTTP ${httpStatus}).`,
      hint: "Retry the turn, lower reasoning effort, or switch to another model.",
      category: "server",
    };
  }

  if (httpStatus !== null && httpStatus >= 500 && httpStatus <= 599) {
    return {
      code: `ERR_HTTP_${httpStatus}`,
      httpStatus,
      title: "Provider server error",
      summary: embeddedMessage
        ? `Server returned ${httpStatus}: ${redactSecrets(embeddedMessage)}.`
        : cleanPlainSummary(trimmed, `The provider returned HTTP ${httpStatus}.`),
      hint: "Try again in a moment or switch to another model.",
      category: "server",
    };
  }

  if (TIMEOUT_PATTERN.test(trimmed)) {
    return {
      code: "ERR_TIMEOUT",
      httpStatus,
      title: "Request timed out",
      summary: cleanPlainSummary(trimmed, "The provider did not respond in time."),
      hint: "Retry the turn or check that the provider endpoint is responsive.",
      category: "network",
    };
  }

  if (NETWORK_PATTERN.test(trimmed)) {
    return {
      code: "ERR_NETWORK",
      httpStatus,
      title: "Connection failed",
      summary: cleanPlainSummary(trimmed, "Could not reach the provider endpoint."),
      hint: "Check that the local server is running or verify the API base URL.",
      category: "network",
    };
  }

  if (httpStatus !== null) {
    return {
      code: `ERR_HTTP_${httpStatus}`,
      httpStatus,
      title: "Request failed",
      summary: cleanPlainSummary(trimmed, `The provider returned HTTP ${httpStatus}.`),
      hint: "Inspect Debug details or copy the report for troubleshooting.",
      category: "unknown",
    };
  }

  return {
    code: "ERR_TURN_FAILED",
    httpStatus: null,
    title: "Turn failed",
    summary: cleanPlainSummary(
      trimmed,
      "The assistant stopped unexpectedly before completing this reply.",
    ),
    hint: "Retry the turn, switch models, or copy Debug details for troubleshooting.",
    category: "unknown",
  };
}

export function formatErrorDebugReport(input: ErrorDebugReportInput): string {
  const lines: string[] = [
    "batten error report",
    `code: ${input.classified.code}`,
    `title: ${input.classified.title}`,
  ];
  if (input.classified.httpStatus !== null) {
    lines.push(`http_status: ${input.classified.httpStatus}`);
  }
  if (input.appVersion) {
    lines.push(`app_version: ${input.appVersion}${input.buildId ? ` (${input.buildId})` : ""}`);
  }
  lines.push(`provider: ${input.providerLabel}${input.providerId ? ` (${input.providerId})` : ""}`);
  if (input.driver) {
    lines.push(`driver: ${input.driver}`);
  }
  if (input.endpoint) {
    lines.push(`endpoint: ${input.endpoint}`);
  }
  if (input.model) {
    lines.push(`model: ${input.model}`);
  }
  if (input.threadId) {
    lines.push(`thread_id: ${input.threadId}`);
  }
  if (input.branchId) {
    lines.push(`branch_id: ${input.branchId}`);
  }
  if (input.nodeId) {
    lines.push(`node_id: ${input.nodeId}`);
  }
  if (input.timestamp) {
    lines.push(`timestamp: ${input.timestamp}`);
  }
  lines.push(`raw_error: ${redactSecrets(input.rawMessage.trim() || input.classified.summary)}`);
  return lines.join("\n");
}
