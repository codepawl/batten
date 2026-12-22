export interface RetryBudgetConfig {
  maxAttempts: number;
  perAttemptMs: number;
  baseDelayMs: number;
  totalBudgetMs: number;
}

export interface ClockAdapter {
  nowMs(): number;
  sleep(ms: number): Promise<void>;
}
