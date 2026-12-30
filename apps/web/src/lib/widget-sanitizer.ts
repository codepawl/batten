export {
  WIDGET_CANONICAL_ICONS,
  mapWidgetIconName,
  type WidgetIconKey,
} from "./widget-sanitizer/icons";
export { stripScriptCitations } from "./widget-sanitizer/citations";
export {
  buildWidgetCsp,
  type WidgetCspMeta,
} from "./widget-sanitizer/csp";
export {
  sanitizeWidgetHtmlAndCss,
  type SanitizeWidgetHtmlOptions,
  type SanitizedWidgetResult,
} from "./widget-sanitizer/html-sanitizer";
export {
  resolveHostThemeColors,
  type ResolvedThemePalette,
} from "./widget-sanitizer/theme-probe";
