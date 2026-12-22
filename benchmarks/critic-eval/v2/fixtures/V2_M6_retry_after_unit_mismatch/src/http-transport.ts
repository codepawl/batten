export class TransientHttpError extends Error {
  readonly status: number;
  readonly retryAfter: number | null;

  constructor(status: number, retryAfter: number | null, message: string) {
    super(message);
    this.name = "TransientHttpError";
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

export function parseRetryAfterHeader(rawHeader: string | undefined): number | null {
  if (!rawHeader) {
    return null;
  }
  const trimmed = rawHeader.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const seconds = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(seconds) || seconds < 0) {
    return null;
  }
  return seconds;
}
