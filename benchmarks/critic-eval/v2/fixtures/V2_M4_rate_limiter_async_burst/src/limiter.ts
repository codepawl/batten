import type { Clock } from "./types";

export class SlidingWindowLimiter {
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly clock: Clock;
  private readonly history = new Map<string, number[]>();

  constructor(maxRequests: number, windowMs: number, clock: Clock) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
    this.clock = clock;
  }

  private prune(key: string, nowMs: number): number[] {
    const cutoff = nowMs - this.windowMs;
    const recent = (this.history.get(key) ?? []).filter((timestamp) => timestamp > cutoff);
    this.history.set(key, recent);
    return recent;
  }

  canAccept(key: string): boolean {
    const recent = this.prune(key, this.clock.nowMs());
    return recent.length < this.maxRequests;
  }

  record(key: string): void {
    const nowMs = this.clock.nowMs();
    const recent = this.prune(key, nowMs);
    recent.push(nowMs);
  }
}
