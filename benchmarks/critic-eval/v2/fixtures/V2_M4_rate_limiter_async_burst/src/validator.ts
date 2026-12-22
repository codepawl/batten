import type { PayloadValidator } from "./types";

export class AsyncPayloadValidator implements PayloadValidator {
  private readonly delayMs: number;

  constructor(delayMs = 10) {
    this.delayMs = delayMs;
  }

  async validatePayload(payload: unknown): Promise<boolean> {
    await Bun.sleep(this.delayMs);
    return payload !== null && typeof payload === "object" && !Array.isArray(payload);
  }
}
