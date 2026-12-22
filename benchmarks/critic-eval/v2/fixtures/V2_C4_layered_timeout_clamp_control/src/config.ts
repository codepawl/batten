import type { RetryBudgetConfig } from "./types";

export function validateBudgetConfig(config: RetryBudgetConfig): void {
  const fields: Array<[string, number]> = [
    ["maxAttempts", config.maxAttempts],
    ["perAttemptMs", config.perAttemptMs],
    ["baseDelayMs", config.baseDelayMs],
    ["totalBudgetMs", config.totalBudgetMs],
  ];
  for (const [name, value] of fields) {
    if (!Number.isInteger(value) || value < 1) {
      throw new Error(`${name} must be a positive integer`);
    }
  }
}
