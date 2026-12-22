import { computeExponentialDelay } from "./backoff";
import { validateBudgetConfig } from "./config";
import type { ClockAdapter, RetryBudgetConfig } from "./types";

export async function runWithTotalBudget<T>(
  config: RetryBudgetConfig,
  clock: ClockAdapter,
  operation: (attemptTimeoutMs: number, attemptNumber: number) => Promise<T>,
): Promise<T> {
  validateBudgetConfig(config);
  const deadlineMs = clock.nowMs() + config.totalBudgetMs;
  let lastError: unknown;

  for (let attempt = 1; attempt <= config.maxAttempts; attempt += 1) {
    const remainingMs = deadlineMs - clock.nowMs();
    if (remainingMs <= 0) {
      break;
    }
    const attemptTimeoutMs = Math.min(config.perAttemptMs, remainingMs);
    try {
      return await operation(attemptTimeoutMs, attempt);
    } catch (error) {
      lastError = error;
      if (attempt >= config.maxAttempts) {
        break;
      }
      const afterFailureRemainingMs = deadlineMs - clock.nowMs();
      if (afterFailureRemainingMs <= 0) {
        break;
      }
      const rawDelayMs = computeExponentialDelay(config.baseDelayMs, attempt);
      const boundedDelayMs = Math.min(rawDelayMs, afterFailureRemainingMs);
      await clock.sleep(boundedDelayMs);
    }
  }

  throw lastError instanceof Error ? lastError : new Error("Retry budget exhausted");
}
