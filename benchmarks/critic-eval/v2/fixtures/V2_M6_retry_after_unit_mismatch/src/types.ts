export interface HttpResponseLike {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface HttpTransport {
  send(path: string, body: string): Promise<HttpResponseLike>;
}

export interface RetryConfig {
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

export interface Sleeper {
  sleep(ms: number): Promise<void>;
}
