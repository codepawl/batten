import { computeRetryDelay } from "./backoff";
import { parseRetryAfterHeader, TransientHttpError } from "./http-transport";
import type { HttpTransport, RetryConfig, Sleeper } from "./types";

const DEFAULT_SLEEPER: Sleeper = {
  sleep: (ms) => Bun.sleep(ms),
};

export class RpcClient {
  private readonly transport: HttpTransport;
  private readonly retryConfig: RetryConfig;
  private readonly sleeper: Sleeper;

  constructor(transport: HttpTransport, retryConfig: RetryConfig, sleeper: Sleeper = DEFAULT_SLEEPER) {
    this.transport = transport;
    this.retryConfig = retryConfig;
    this.sleeper = sleeper;
  }

  async call(path: string, body: string): Promise<string> {
    for (let attempt = 0; attempt <= this.retryConfig.maxRetries; attempt += 1) {
      const response = await this.transport.send(path, body);
      if (response.status >= 200 && response.status < 300) {
        return response.body;
      }

      if (response.status === 429 || response.status === 503) {
        const retryAfter = parseRetryAfterHeader(response.headers["retry-after"]);
        const error = new TransientHttpError(
          response.status,
          retryAfter,
          `Transient HTTP ${response.status}`,
        );
        if (attempt >= this.retryConfig.maxRetries) {
          throw error;
        }
        const delayMs = computeRetryDelay(attempt, this.retryConfig, error.retryAfter);
        await this.sleeper.sleep(delayMs);
        continue;
      }

      throw new Error(`HTTP ${response.status}: ${response.body}`);
    }

    throw new Error("Retry loop exhausted");
  }
}
