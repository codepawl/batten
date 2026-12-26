import { createEffect, createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import themeTokensCss from "@codepawlhq/theme/tokens.css?raw";
import { fetchMcpUiResource } from "../lib/api";
import type { ChatWidgetPayload } from "../lib/types";
import { WIDGET_MAX_PRIMARY_CTAS } from "../lib/widget-escalation";
import {
  resolveHostThemeColors,
  sanitizeWidgetHtmlAndCss,
  type ResolvedThemePalette,
  type WidgetCspMeta,
} from "../lib/widget-sanitizer";

export type Tier3ChatWidget = Extract<ChatWidgetPayload, { tier: 3 }>;

export interface SandboxedWidgetSanitizeInfo {
  hasTabsOrFilters: boolean;
  primaryCtaCount: number;
  cappedCtaCount: number;
}

export interface SandboxedWidgetMeasureInfo {
  width: number;
  height: number;
}

const RESIZE_DEBOUNCE_MS = 50;

function serializeForInlineScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
}

function escapeHtmlAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function buildHostCssVariablesRecord(palette: ResolvedThemePalette): Record<string, string> {
  return {
    "--bg": palette.bg,
    "--surface": palette.surface,
    "--surface-2": palette.surface2,
    "--fg": palette.fg,
    "--muted": palette.muted,
    "--subtle": palette.subtle,
    "--line": palette.line,
    "--action": palette.action,
    "--action-fg": palette.actionFg,
    "--ok": palette.ok,
    "--warn": palette.warn,
    "--bad": palette.bad,
    "--info": palette.info,
    "--chart-1": palette.chart1,
    "--chart-2": palette.chart2,
    "--chart-3": palette.chart3,
    "--chart-4": palette.chart4,
    "--chart-5": palette.chart5,
  };
}

function buildHostThemeStyleCss(palette: ResolvedThemePalette): string {
  return [
    ":root {",
    `  --chart-1: ${palette.chart1};`,
    `  --chart-2: ${palette.chart2};`,
    `  --chart-3: ${palette.chart3};`,
    `  --chart-4: ${palette.chart4};`,
    `  --chart-5: ${palette.chart5};`,
    "}",
  ].join("\n");
}

function buildBridgeScript(initialPalette: ResolvedThemePalette): string {
  const serializedPalette = serializeForInlineScript(initialPalette);
  return `<script>
(function () {
  var themeListeners = [];
  window.__battenTheme = ${serializedPalette};

  function applyPalette(palette) {
    if (!palette || typeof palette !== "object") {
      return;
    }
    window.__battenTheme = palette;
    var root = document.documentElement;
    if (palette.mode === "dark" || palette.mode === "light") {
      root.setAttribute("data-theme", palette.mode);
    }
    var mapping = {
      "--bg": palette.bg,
      "--surface": palette.surface,
      "--surface-2": palette.surface2,
      "--fg": palette.fg,
      "--muted": palette.muted,
      "--subtle": palette.subtle,
      "--line": palette.line,
      "--action": palette.action,
      "--action-fg": palette.actionFg,
      "--ok": palette.ok,
      "--warn": palette.warn,
      "--bad": palette.bad,
      "--info": palette.info,
      "--chart-1": palette.chart1,
      "--chart-2": palette.chart2,
      "--chart-3": palette.chart3,
      "--chart-4": palette.chart4,
      "--chart-5": palette.chart5
    };
    var keys = Object.keys(mapping);
    for (var index = 0; index < keys.length; index += 1) {
      var key = keys[index];
      if (mapping[key]) {
        root.style.setProperty(key, mapping[key]);
      }
    }
    for (var listenerIndex = 0; listenerIndex < themeListeners.length; listenerIndex += 1) {
      try {
        themeListeners[listenerIndex](palette);
      } catch (_error) {
        // Ignore widget listener failures.
      }
    }
    try {
      window.dispatchEvent(new CustomEvent("batten:theme", { detail: palette }));
      document.dispatchEvent(new CustomEvent("batten:theme", { detail: palette }));
    } catch (_error) {
      // Ignore event errors.
    }
  }

  window.batten = window.batten || {};
  window.batten.getTheme = function () {
    return window.__battenTheme;
  };
  window.batten.onThemeChange = function (callback) {
    if (typeof callback === "function") {
      themeListeners.push(callback);
      callback(window.__battenTheme);
    }
  };

  window.addEventListener("message", function (event) {
    if (event.source !== window.parent) {
      return;
    }
    var payload = event.data;
    if (!payload || typeof payload !== "object") {
      return;
    }
    if (payload.method === "batten:theme" && payload.params) {
      applyPalette(payload.params);
      return;
    }
    if (payload.method === "ui/notifications/host-context-changed" && payload.params) {
      var nextTheme = payload.params.theme;
      if (nextTheme === "dark" || nextTheme === "light") {
        document.documentElement.setAttribute("data-theme", nextTheme);
      }
      var variables = payload.params.styles && payload.params.styles.variables;
      if (variables && typeof variables === "object") {
        var rootStyle = document.documentElement.style;
        var variableKeys = Object.keys(variables);
        for (var index = 0; index < variableKeys.length; index += 1) {
          var varKey = variableKeys[index];
          rootStyle.setProperty(varKey, String(variables[varKey]));
        }
      }
    }
  });

  var resizeTimer = null;
  function emitSize() {
    if (!document.body) {
      return;
    }
    var measuredHeight = Math.ceil(
      Math.max(document.body.scrollHeight || 0, document.body.offsetHeight || 0),
    );
    var measuredWidth = Math.ceil(
      Math.max(document.documentElement.scrollWidth || 0, document.body.scrollWidth || 0),
    );
    window.parent.postMessage(
      {
        jsonrpc: "2.0",
        method: "ui/notifications/size-changed",
        params: { width: measuredWidth, height: measuredHeight },
      },
      "*",
    );
  }

  function scheduleSizeEmit() {
    if (resizeTimer !== null) {
      clearTimeout(resizeTimer);
    }
    resizeTimer = setTimeout(function () {
      resizeTimer = null;
      emitSize();
    }, ${RESIZE_DEBOUNCE_MS});
  }

  function startObserving() {
    emitSize();
    if (typeof ResizeObserver !== "undefined" && document.body) {
      var observer = new ResizeObserver(scheduleSizeEmit);
      observer.observe(document.body);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", startObserving);
  } else {
    startObserving();
  }
  window.addEventListener("load", scheduleSizeEmit);
})();
</script>`;
}

function buildSandboxedSrcdoc(params: {
  rawHtml: string;
  kind: Tier3ChatWidget["kind"];
  allowedConnectOrigins?: readonly string[];
  cspMeta?: WidgetCspMeta;
  initialPalette: ResolvedThemePalette;
}): {
  srcdoc: string;
  csp: string;
  hasTabsOrFilters: boolean;
  primaryCtaCount: number;
  cappedCtaCount: number;
} {
  const sanitized = sanitizeWidgetHtmlAndCss(params.rawHtml, {
    allowedConnectOrigins: params.allowedConnectOrigins,
    cspMeta: params.cspMeta,
  });

  const bodyContent =
    params.kind === "svg" && !/^\s*(?:<!doctype|<html\b|<body\b)/i.test(sanitized.html)
      ? `<div class="batten-svg-frame">${sanitized.html}</div>`
      : sanitized.html;

  const baseCss = [
    themeTokensCss,
    buildHostThemeStyleCss(params.initialPalette),
    "*, *::before, *::after { box-sizing: border-box; }",
    "html, body { height: auto; min-height: 0; margin: 0; padding: 0; overflow: hidden; background: transparent; color: var(--fg); font-family: var(--font-text); }",
    ".batten-svg-frame { display: flex; justify-content: center; align-items: center; width: 100%; overflow-x: auto; }",
    ".batten-svg-frame svg { max-width: 100%; height: auto; display: block; }",
    '[data-widget-cta-capped="true"] { display: none !important; }',
  ].join("\n");

  const metaCsp = sanitized.csp.replace(/\bframe-ancestors\s+[^;]+;?\s*/gi, "").trim();
  const cspMetaTag = `<meta http-equiv="Content-Security-Policy" content="${escapeHtmlAttribute(metaCsp)}">`;
  const headInjection = [
    `<meta charset="utf-8">`,
    cspMetaTag,
    `<style>${baseCss}</style>`,
    buildBridgeScript(params.initialPalette),
  ].join("\n");

  let finalDocument: string;
  if (/<html\b/i.test(bodyContent)) {
    let updated = bodyContent;
    if (/<html\b([^>]*)>/i.test(updated)) {
      updated = updated.replace(/<html\b([^>]*)>/i, (_full, attrs: string) => {
        if (/data-theme\s*=/i.test(attrs)) {
          return `<html${attrs}>`;
        }
        return `<html${attrs} data-theme="${params.initialPalette.mode}">`;
      });
    }
    if (/<head\b[^>]*>/i.test(updated)) {
      updated = updated.replace(/<head\b[^>]*>/i, (openTag) => `${openTag}\n${headInjection}`);
    } else {
      updated = updated.replace(/<html\b[^>]*>/i, (openTag) => `${openTag}\n<head>\n${headInjection}\n</head>`);
    }
    if (/<\/body>/i.test(updated)) {
      updated = updated.replace(
        /<\/body>/i,
        `<style>html, body { height: auto !important; min-height: 0 !important; margin: 0; overflow: hidden !important; }</style>\n</body>`,
      );
    }
    finalDocument = updated;
  } else {
    finalDocument = [
      "<!doctype html>",
      `<html data-theme="${params.initialPalette.mode}">`,
      "<head>",
      headInjection,
      "</head>",
      "<body>",
      bodyContent,
      "<style>html, body { height: auto !important; min-height: 0 !important; margin: 0; overflow: hidden !important; }</style>",
      "</body>",
      "</html>",
    ].join("\n");
  }

  return {
    srcdoc: finalDocument,
    csp: sanitized.csp,
    hasTabsOrFilters: sanitized.hasTabsOrFilters,
    primaryCtaCount: sanitized.primaryCtaCount,
    cappedCtaCount: sanitized.cappedCtaCount,
  };
}

function extractPromptFromParams(params: Record<string, unknown> | undefined): string | null {
  if (!params) {
    return null;
  }
  if (typeof params["prompt"] === "string" && params["prompt"].trim().length > 0) {
    return params["prompt"].trim();
  }
  if (typeof params["text"] === "string" && params["text"].trim().length > 0) {
    return params["text"].trim();
  }
  const content = params["content"];
  if (typeof content === "string" && content.trim().length > 0) {
    return content.trim();
  }
  if (Array.isArray(content)) {
    const textChunks: string[] = [];
    for (const part of content) {
      if (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string") {
        const piece = ((part as { text: string }).text ?? "").trim();
        if (piece.length > 0) {
          textChunks.push(piece);
        }
      }
    }
    if (textChunks.length > 0) {
      return textChunks.join("\n");
    }
  }
  return null;
}

export function SandboxedWidgetFrame(props: {
  widget: Tier3ChatWidget;
  onMeasure?: (metrics: SandboxedWidgetMeasureInfo) => void;
  onSanitized?: (info: SandboxedWidgetSanitizeInfo) => void;
  onPromptAction?: (promptText: string) => void;
}) {
  const [loadedHtml, setLoadedHtml] = createSignal<string | null>(null);
  const [loadedCspMeta, setLoadedCspMeta] = createSignal<WidgetCspMeta | undefined>(undefined);
  const [loadingResource, setLoadingResource] = createSignal(false);
  const [resourceError, setResourceError] = createSignal<string | null>(null);
  const [retryCounter, setRetryCounter] = createSignal(0);
  const [frameHeight, setFrameHeight] = createSignal(180);

  let iframeRef: HTMLIFrameElement | undefined;
  let resizeTimer: ReturnType<typeof setTimeout> | null = null;
  let forwardedPromptCount = 0;

  createEffect(() => {
    const widget = props.widget;
    void retryCounter();
    forwardedPromptCount = 0;

    if (widget.kind !== "mcp_app") {
      setLoadedHtml(widget.html ?? "");
      setLoadedCspMeta(undefined);
      setLoadingResource(false);
      setResourceError(null);
      return;
    }

    if (!widget.serverName || !widget.resourceUri) {
      setLoadedHtml(null);
      setLoadingResource(false);
      setResourceError("Missing MCP server name or ui:// resource URI.");
      return;
    }

    let cancelled = false;
    setLoadingResource(true);
    setResourceError(null);
    setLoadedHtml(null);

    void fetchMcpUiResource(widget.serverName, widget.resourceUri)
      .then((response) => {
        if (cancelled) {
          return;
        }
        setLoadedHtml(response.html);
        setLoadedCspMeta(response.cspMeta);
        setLoadingResource(false);
      })
      .catch((error: unknown) => {
        if (cancelled) {
          return;
        }
        const message =
          error instanceof Error ? error.message : "Failed to load MCP widget resource.";
        setResourceError(message);
        setLoadingResource(false);
      });

    onCleanup(() => {
      cancelled = true;
    });
  });

  const builtDocument = createMemo(() => {
    const html = loadedHtml();
    if (html === null) {
      return null;
    }
    const initialPalette = resolveHostThemeColors(
      typeof document !== "undefined" ? document : undefined,
    );
    return buildSandboxedSrcdoc({
      rawHtml: html,
      kind: props.widget.kind,
      allowedConnectOrigins: props.widget.allowedConnectOrigins,
      cspMeta: loadedCspMeta(),
      initialPalette,
    });
  });

  createEffect(() => {
    const built = builtDocument();
    if (!built) {
      return;
    }
    props.onSanitized?.({
      hasTabsOrFilters: built.hasTabsOrFilters,
      primaryCtaCount: built.primaryCtaCount,
      cappedCtaCount: built.cappedCtaCount,
    });
  });

  const postToIframe = (message: Record<string, unknown>) => {
    const targetWindow = iframeRef?.contentWindow;
    if (!targetWindow) {
      return;
    }
    targetWindow.postMessage(message, "*");
  };

  const pushCurrentThemeToIframe = () => {
    if (!iframeRef?.contentWindow) {
      return;
    }
    const palette = resolveHostThemeColors(
      typeof document !== "undefined" ? document : undefined,
    );
    postToIframe({
      jsonrpc: "2.0",
      method: "ui/notifications/host-context-changed",
      params: {
        theme: palette.mode,
        styles: {
          variables: buildHostCssVariablesRecord(palette),
        },
      },
    });
    postToIframe({
      jsonrpc: "2.0",
      method: "batten:theme",
      params: palette,
    });
  };

  onMount(() => {
    const handleWindowMessage = (event: MessageEvent) => {
      if (!iframeRef || event.source !== iframeRef.contentWindow) {
        return;
      }
      const message = event.data;
      if (!message || typeof message !== "object") {
        return;
      }
      const rpc = message as {
        jsonrpc?: unknown;
        id?: unknown;
        method?: unknown;
        params?: Record<string, unknown>;
      };
      if (rpc.jsonrpc !== "2.0" || typeof rpc.method !== "string") {
        return;
      }

      const hasRequestId = rpc.id !== undefined && rpc.id !== null;

      if (rpc.method === "ui/initialize") {
        if (!hasRequestId) {
          return;
        }
        const palette = resolveHostThemeColors(document);
        postToIframe({
          jsonrpc: "2.0",
          id: rpc.id,
          result: {
            protocolVersion: "2026-01-26",
            hostInfo: { name: "batten", version: "0.1.0" },
            hostCapabilities: {
              openLinks: {},
              message: { text: {} },
            },
            hostContext: {
              theme: palette.mode,
              styles: {
                variables: buildHostCssVariablesRecord(palette),
              },
            },
          },
        });
        return;
      }

      if (rpc.method === "ui/notifications/initialized") {
        postToIframe({
          jsonrpc: "2.0",
          method: "ui/notifications/tool-input",
          params: {
            arguments: props.widget.initialData ?? {},
          },
        });
        if (props.widget.initialData !== undefined) {
          postToIframe({
            jsonrpc: "2.0",
            method: "ui/notifications/tool-result",
            params: {
              structuredContent: props.widget.initialData,
            },
          });
        }
        return;
      }

      if (rpc.method === "ui/notifications/size-changed") {
        const rawHeight = Number(rpc.params?.["height"]);
        const rawWidth = Number(rpc.params?.["width"]);
        const nextHeight =
          Number.isFinite(rawHeight) && rawHeight > 0 ? Math.ceil(rawHeight) : 0;
        const nextWidth =
          Number.isFinite(rawWidth) && rawWidth > 0 ? Math.ceil(rawWidth) : 0;

        if (resizeTimer !== null) {
          clearTimeout(resizeTimer);
        }
        resizeTimer = setTimeout(() => {
          resizeTimer = null;
          if (nextHeight > 0) {
            setFrameHeight(Math.max(48, nextHeight));
          }
          props.onMeasure?.({ width: nextWidth, height: nextHeight });
        }, RESIZE_DEBOUNCE_MS);
        return;
      }

      if (rpc.method === "ui/message" || rpc.method === "ui/send-prompt") {
        const promptText = extractPromptFromParams(rpc.params);
        if (promptText && forwardedPromptCount < WIDGET_MAX_PRIMARY_CTAS) {
          forwardedPromptCount += 1;
          props.onPromptAction?.(promptText);
        }
        if (hasRequestId) {
          postToIframe({
            jsonrpc: "2.0",
            id: rpc.id,
            result: {},
          });
        }
        return;
      }

      if (rpc.method === "ui/open-link") {
        const rawUrl = typeof rpc.params?.["url"] === "string" ? rpc.params["url"] : "";
        let parsedUrl: URL | null = null;
        try {
          parsedUrl = new URL(rawUrl);
        } catch {
          parsedUrl = null;
        }
        if (!parsedUrl || parsedUrl.protocol !== "https:") {
          if (hasRequestId) {
            postToIframe({
              jsonrpc: "2.0",
              id: rpc.id,
              error: {
                code: -32602,
                message: "Only https:// URLs are allowed",
              },
            });
          }
          return;
        }
        window.open(parsedUrl.toString(), "_blank", "noopener,noreferrer");
        if (hasRequestId) {
          postToIframe({
            jsonrpc: "2.0",
            id: rpc.id,
            result: {},
          });
        }
        return;
      }

      if (hasRequestId) {
        postToIframe({
          jsonrpc: "2.0",
          id: rpc.id,
          error: {
            code: -32601,
            message: "Method not found",
          },
        });
      }
    };

    window.addEventListener("message", handleWindowMessage);

    const themeObserver = new MutationObserver(() => {
      pushCurrentThemeToIframe();
    });
    if (typeof document !== "undefined" && document.documentElement) {
      themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-theme"],
      });
    }

    const mediaQuery =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-color-scheme: dark)")
        : null;
    const handleMediaChange = () => {
      pushCurrentThemeToIframe();
    };
    mediaQuery?.addEventListener("change", handleMediaChange);

    onCleanup(() => {
      window.removeEventListener("message", handleWindowMessage);
      themeObserver.disconnect();
      mediaQuery?.removeEventListener("change", handleMediaChange);
      if (resizeTimer !== null) {
        clearTimeout(resizeTimer);
        resizeTimer = null;
      }
    });
  });

  return (
    <div class="w-full min-w-0">
      <Show when={loadingResource()}>
        <div class="py-6 px-3 flex flex-col gap-2">
          <div class="h-3 w-1/3 rounded-chip batten-skeleton-bar" />
          <div class="h-24 w-full rounded-control batten-skeleton-bar" />
        </div>
      </Show>

      <Show when={!loadingResource() && resourceError() !== null}>
        <div class="rounded-control border border-line bg-surface-2/50 p-3 flex items-center justify-between gap-3">
          <span class="text-[12.5px] text-bad truncate">{resourceError()}</span>
          <button
            type="button"
            onClick={() => setRetryCounter((previous) => previous + 1)}
            class="px-3 py-1 rounded-pill border border-line text-[12px] font-medium text-fg hover:bg-surface-2 shrink-0"
          >
            Retry
          </button>
        </div>
      </Show>

      <Show when={!loadingResource() && resourceError() === null && builtDocument() !== null}>
        <iframe
          ref={iframeRef}
          sandbox="allow-scripts"
          title={props.widget.title}
          srcdoc={builtDocument()!.srcdoc}
          style={{ height: `${frameHeight()}px` }}
          class="batten-widget-iframe"
        />
      </Show>
    </div>
  );
}
