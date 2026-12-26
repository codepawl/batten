export type WidgetGuideTopic =
  | "all"
  | "layout"
  | "svg"
  | "canvas"
  | "tokens"
  | "csp";

const GUIDE_SECTIONS: Record<Exclude<WidgetGuideTopic, "all">, string> = {
  tokens: [
    "[Theme Tokens]",
    "- Use @codepawlhq/theme CSS variables only: --bg, --surface, --surface-2, --surface-hover, --fg, --muted, --subtle, --line, --action, --action-fg, --ok, --warn, --bad, --info, --chart-1 through --chart-5.",
    "- Never hardcode literal hex (#...), rgb(...), or oklch(...) colors in widget HTML or CSS.",
    "- Follow CodePawl achromatic minimal chrome: avoid decorative status pills, dots, or badge clutter.",
  ].join("\n"),
  layout: [
    "[Layout Budget & Escalation]",
    "- Keep inline widgets <= 450px tall with height: auto and zero nested vertical scrollbars.",
    "- Never use position: fixed or 100vh/100dvh/100svh/100lvh; use auto, %, or explicit <= 450px sizing.",
    "- Render at most 2 primary CTA buttons (actions <= 2) and avoid repeating prose already stated in the surrounding message.",
    "- Set widthHint: 'wide' for wide multi-column layouts (> 4 columns) and hasTabsOrFilters: true for tabbed or filtered widgets so they escalate cleanly to InspectorPane.",
  ].join("\n"),
  canvas: [
    "[Canvas Theme Sync]",
    "- Canvas2D fillStyle and strokeStyle cannot resolve CSS var(...) expressions directly.",
    "- Read resolved colors from window.__battenTheme (for example palette.fg, palette.muted, palette.line, palette.chart1..chart5) on initial render.",
    "- Subscribe to window.addEventListener('batten:theme', (event) => redraw(event.detail)) so light/dark theme switches redraw immediately without reloading the iframe.",
  ].join("\n"),
  svg: [
    "[Responsive SVG]",
    "- Include a viewBox, width='100%', and explicit semantic fill/stroke values backed by var(--chart-1)..var(--chart-5), var(--fg), and var(--line).",
    "- Keep SVG markup self-contained without external <image href> URLs or <script> tags.",
  ].join("\n"),
  csp: [
    "[CSP & Sanitization]",
    "- Default CSP enforces connect-src 'none', frame-ancestors 'none', form-action 'none', and base-uri 'none'.",
    "- Omit allowedConnectOrigins unless the widget genuinely fetches from a specific https:// origin.",
    "- Never emit <meta http-equiv='Content-Security-Policy'>, <base>, <iframe>, <object>, <embed>, javascript: URLs, or LLM citation markers inside scripts.",
  ].join("\n"),
};

export function getWidgetGuide(topic: string = "all"): string {
  const normalized = topic.trim().toLowerCase() as WidgetGuideTopic;
  if (normalized !== "all" && normalized in GUIDE_SECTIONS) {
    return GUIDE_SECTIONS[normalized];
  }
  return [
    GUIDE_SECTIONS.tokens,
    GUIDE_SECTIONS.layout,
    GUIDE_SECTIONS.canvas,
    GUIDE_SECTIONS.svg,
    GUIDE_SECTIONS.csp,
  ].join("\n\n");
}
