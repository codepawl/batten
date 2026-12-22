export interface DispatchRequest {
  key: string;
  payload: unknown;
}

export interface DispatchResult {
  accepted: boolean;
  reason: "ok" | "invalid_payload" | "rate_limited";
}

export interface Clock {
  nowMs(): number;
}

export interface PayloadValidator {
  validatePayload(payload: unknown): Promise<boolean>;
}
