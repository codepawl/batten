import { createEffect, createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import { fetchMcpUiResource } from "../../../lib/api";
import { WIDGET_MAX_PRIMARY_CTAS } from "../../../lib/widget-escalation";
import { resolveHostThemeColors, type WidgetCspMeta } from "../../../lib/widget-sanitizer";
import {
  buildHostCssVariablesRecord,
  buildSandboxedSrcdoc,
  extractPromptFromParams,
  RESIZE_DEBOUNCE_MS,
  type SandboxedWidgetMeasureInfo,
  type SandboxedWidgetSanitizeInfo,
  type Tier3ChatWidget,
} from "./srcdoc";

export type {
  SandboxedWidgetMeasureInfo,
  SandboxedWidgetSanitizeInfo,
  Tier3ChatWidget,
};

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
