import { SlidingWindowLimiter } from "./limiter";
import type { DispatchRequest, DispatchResult, PayloadValidator } from "./types";

export class RequestDispatcher {
  private readonly limiter: SlidingWindowLimiter;
  private readonly validator: PayloadValidator;
  private readonly execute: (request: DispatchRequest) => Promise<void>;

  constructor(
    limiter: SlidingWindowLimiter,
    validator: PayloadValidator,
    execute: (request: DispatchRequest) => Promise<void> = async () => {},
  ) {
    this.limiter = limiter;
    this.validator = validator;
    this.execute = execute;
  }

  async dispatch(request: DispatchRequest): Promise<DispatchResult> {
    if (!this.limiter.canAccept(request.key)) {
      return { accepted: false, reason: "rate_limited" };
    }
    const valid = await this.validator.validatePayload(request.payload);
    if (!valid) {
      return { accepted: false, reason: "invalid_payload" };
    }
    this.limiter.record(request.key);
    await this.execute(request);
    return { accepted: true, reason: "ok" };
  }
}
