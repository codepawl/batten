import type { RetryConfig } from "./types";

export function computeRetryDelay(
  attempt: number,
  config: RetryConfig,
  serverHint?: number | null,
): number {
  const exponentialMs = Math.min(config.maxDelayMs, config.baseDelayMs * 2 ** Math.max(0, attempt));
  if (typeof serverHint === "number" && Number.isFinite(serverHint) && serverHint > 0) {
    return Math.min(config.maxDelayMs, Math.max(exponentialMs, serverHint));
  }
  return exponentialMs;
}
