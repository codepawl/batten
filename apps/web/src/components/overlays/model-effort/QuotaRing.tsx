import type { QuotaTone } from "../../../lib/quota-indicator";

export function QuotaRing(props: { percent: number; tone: QuotaTone; size?: number }) {
  const clamped = () => Math.max(0, Math.min(100, props.percent));
  const size = () => props.size ?? 16;
  const radius = 7;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = () => circumference * (1 - clamped() / 100);
  const strokeClass = () =>
    props.tone === "bad"
      ? "stroke-bad"
      : props.tone === "warn"
        ? "stroke-warn"
        : "stroke-ok";
  return (
    <svg
      width={size()}
      height={size()}
      viewBox="0 0 18 18"
      class="-rotate-90 shrink-0"
      aria-hidden="true"
    >
      <circle
        cx="9"
        cy="9"
        r={radius}
        fill="none"
        stroke-width="2"
        class="stroke-line"
      />
      <circle
        cx="9"
        cy="9"
        r={radius}
        fill="none"
        stroke-width="2"
        stroke-linecap="round"
        stroke-dasharray={`${circumference}`}
        stroke-dashoffset={`${dashOffset()}`}
        class={strokeClass()}
      />
    </svg>
  );
}
