import type { Clock } from "./types";

export class SystemClock implements Clock {
  nowMs(): number {
    return Date.now();
  }
}
