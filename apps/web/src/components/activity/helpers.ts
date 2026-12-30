export type CadencePreset = "5m" | "15m" | "1h" | "daily" | "once5m" | "custom";

export function formatRemainingTime(targetIso: string | null, nowMs: number): string {
  if (!targetIso) {
    return "0s";
  }
  const targetMs = Date.parse(targetIso);
  if (!Number.isFinite(targetMs)) {
    return "0s";
  }
  const remainingSeconds = Math.max(0, Math.ceil((targetMs - nowMs) / 1000));
  if (remainingSeconds < 60) {
    return `${remainingSeconds}s`;
  }
  const minutes = Math.floor(remainingSeconds / 60);
  const seconds = remainingSeconds % 60;
  if (minutes < 60) {
    return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  const remainderMinutes = minutes % 60;
  return remainderMinutes > 0 ? `${hours}h ${remainderMinutes}m` : `${hours}h`;
}

export function formatExpiryLabel(
  expiresAt: string | null | undefined,
  nowMs: number,
): string {
  if (!expiresAt) {
    return "";
  }
  const targetMs = Date.parse(expiresAt);
  if (!Number.isFinite(targetMs)) {
    return "";
  }
  if (targetMs <= nowMs) {
    return "expired";
  }
  return `exp ${formatRemainingTime(expiresAt, nowMs)}`;
}

export function outcomeTone(outcome: string | null | undefined): string {
  if (outcome === "ok") {
    return "text-ok";
  }
  if (outcome === "error") {
    return "text-bad";
  }
  return "text-muted";
}
