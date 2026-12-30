export type ProviderQuotaStatus =
  | "available"
  | "not_configured"
  | "local"
  | "unsupported"
  | "error";

export interface QuotaBucket {
  id: string;
  groupLabel?: string;
  label: string;
  remainingPercent: number;
  resetAt: string | null;
  disabled?: boolean;
  note?: string | null;
}

export interface ProviderQuotaSnapshot {
  profileId: string;
  displayName: string;
  driver: string;
  ready: boolean;
  status: ProviderQuotaStatus;
  planLabel: string | null;
  reason: string | null;
  buckets: QuotaBucket[];
  fetchedAt: string;
}

export interface ParsedQuotaResult {
  planLabel: string | null;
  buckets: QuotaBucket[];
}

export interface ProbeQuotaOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export const DEFAULT_TIMEOUT_MS = 5_000;

export const STATUS_SORT_ORDER: Record<ProviderQuotaStatus, number> = {
  available: 0,
  local: 1,
  unsupported: 2,
  error: 3,
  not_configured: 4,
};
