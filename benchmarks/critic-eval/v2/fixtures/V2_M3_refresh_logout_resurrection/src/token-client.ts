import type { AuthToken, TokenRefreshClient } from "./types";

export class DelayedTokenRefreshClient implements TokenRefreshClient {
  private readonly delayMs: number;
  private counter = 0;

  constructor(delayMs = 25) {
    this.delayMs = delayMs;
  }

  async refresh(refreshToken: string): Promise<AuthToken> {
    await Bun.sleep(this.delayMs);
    this.counter += 1;
    return {
      accessToken: `access-${this.counter}-from-${refreshToken}`,
      refreshToken: `refresh-${this.counter}`,
      expiresAtMs: Date.now() + 60_000,
    };
  }
}
