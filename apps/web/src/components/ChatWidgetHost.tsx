import { createEffect, createMemo, createSignal, For, lazy, onCleanup, Show, Suspense } from "solid-js";
import type { ChatWidgetPayload, WidgetEscalationReason } from "../lib/types";
import {
  capWidgetCtas,
  dedupeWidgetProse,
  evaluateWidgetEscalation,
} from "../lib/widget-escalation";
import type {
  SandboxedWidgetMeasureInfo,
  SandboxedWidgetSanitizeInfo,
  Tier3ChatWidget,
} from "./SandboxedWidgetFrame";

const SandboxedWidgetFrame = lazy(() =>
  import("./SandboxedWidgetFrame").then((mod) => ({ default: mod.SandboxedWidgetFrame })),
);
import { Tier1WidgetView, WidgetIcon } from "./Tier1WidgetView";

export function ChatWidgetHost(props: {
  widget: ChatWidgetPayload;
  mode: "inline" | "inspector";
  surroundingText?: string | null;
  escalated?: boolean;
  escalationReasonLabel?: string | null;
  onEscalate?: (
    reason: WidgetEscalationReason,
    metrics?: { height?: number; width?: number },
  ) => void;
  onOpenInspector?: (widget: ChatWidgetPayload) => void;
  onActionPrompt?: (promptText: string) => void;
}) {
  const [measuredHeight, setMeasuredHeight] = createSignal<number | null>(null);
  const [contentScrollWidth, setContentScrollWidth] = createSignal<number | null>(null);
  const [containerClientWidth, setContainerClientWidth] = createSignal<number | null>(null);
  const [sanitizedHasTabsOrFilters, setSanitizedHasTabsOrFilters] = createSignal(false);
  const [iframeMetrics, setIframeMetrics] = createSignal<SandboxedWidgetMeasureInfo | null>(null);
  const [transitioning, setTransitioning] = createSignal(false);

  let outerSurfaceRef: HTMLDivElement | undefined;
  let measureWrapperRef: HTMLDivElement | undefined;
  let lastNotifiedWidgetId: string | null = null;

  createEffect(() => {
    void props.widget.widgetId;
    setMeasuredHeight(null);
    setContentScrollWidth(null);
    setContainerClientWidth(null);
    setSanitizedHasTabsOrFilters(false);
    setIframeMetrics(null);
    setTransitioning(false);
    lastNotifiedWidgetId = null;
  });

  const visibleSummary = createMemo(() =>
    dedupeWidgetProse(props.widget.title, props.widget.summary, props.surroundingText),
  );

  const visibleActions = createMemo(() => capWidgetCtas(props.widget.actions));

  const effectiveHeight = createMemo<number | null>(() => {
    const domHeight = measuredHeight();
    const frameHeight = iframeMetrics()?.height ?? null;
    if (domHeight === null && frameHeight === null) {
      return null;
    }
    return Math.max(domHeight ?? 0, frameHeight ?? 0);
  });

  const effectiveScrollWidth = createMemo<number | null>(() => {
    const domWidth = contentScrollWidth();
    const frameWidth = iframeMetrics()?.width ?? null;
    if (domWidth === null && frameWidth === null) {
      return null;
    }
    return Math.max(domWidth ?? 0, frameWidth ?? 0);
  });

  const escalationDecision = createMemo(() =>
    evaluateWidgetEscalation({
      widget: props.widget,
      measuredHeight: effectiveHeight(),
      contentScrollWidth: effectiveScrollWidth(),
      containerClientWidth: containerClientWidth(),
      sanitizedHasTabsOrFilters: sanitizedHasTabsOrFilters(),
    }),
  );

  const isInlineEscalated = createMemo(
    () => props.mode === "inline" && (Boolean(props.escalated) || escalationDecision().escalated),
  );

  createEffect(() => {
    if (props.mode !== "inline" || Boolean(props.escalated)) {
      return;
    }
    const decision = escalationDecision();
    if (!decision.escalated) {
      return;
    }
    setTransitioning(true);
    if (lastNotifiedWidgetId === props.widget.widgetId) {
      return;
    }
    lastNotifiedWidgetId = props.widget.widgetId;
    props.onEscalate?.(decision.primaryReason ?? "height_exceeded", {
      height: effectiveHeight() ?? undefined,
      width: effectiveScrollWidth() ?? undefined,
    });
  });

  const measureInlineBounds = () => {
    if (props.mode !== "inline" || !measureWrapperRef || !outerSurfaceRef) {
      return;
    }
    const nextHeight = Math.ceil(measureWrapperRef.scrollHeight);
    const nextScrollWidth = Math.ceil(measureWrapperRef.scrollWidth);
    const nextClientWidth = Math.ceil(outerSurfaceRef.clientWidth);
    if (nextHeight > 0) {
      setMeasuredHeight(nextHeight);
    }
    if (nextScrollWidth > 0) {
      setContentScrollWidth(nextScrollWidth);
    }
    if (nextClientWidth > 0) {
      setContainerClientWidth(nextClientWidth);
    }
  };

  createEffect(() => {
    const inlineActive = props.mode === "inline" && !isInlineEscalated();
    const element = measureWrapperRef;
    if (!inlineActive || !element) {
      return;
    }
    measureInlineBounds();
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(() => {
      measureInlineBounds();
    });
    observer.observe(element);
    if (outerSurfaceRef) {
      observer.observe(outerSurfaceRef);
    }
    onCleanup(() => {
      observer.disconnect();
    });
  });

  const handleFrameSanitized = (info: SandboxedWidgetSanitizeInfo) => {
    setSanitizedHasTabsOrFilters(info.hasTabsOrFilters);
  };

  const handleFrameMeasure = (metrics: SandboxedWidgetMeasureInfo) => {
    setIframeMetrics(metrics);
    measureInlineBounds();
  };

  const chicletMetaLabel = createMemo(() => {
    return (
      props.escalationReasonLabel ??
      escalationDecision().reasonLabel ??
      "Opened in Inspector"
    );
  });

  return (
    <Show
      when={!isInlineEscalated()}
      fallback={
        <div
          data-widget-chiclet={props.widget.widgetId}
          class="batten-widget-chiclet"
        >
          <div class="flex items-center gap-2.5 min-w-0 flex-1">
            <WidgetIcon
              name={props.widget.icon}
              class="w-4 h-4 text-muted shrink-0"
            />
            <div class="flex flex-col min-w-0">
              <span title={props.widget.title} class="text-[13px] font-medium text-fg truncate">
                {props.widget.title}
              </span>
              <span title={chicletMetaLabel()} class="text-[11.5px] text-muted leading-snug">
                {chicletMetaLabel()}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => props.onOpenInspector?.(props.widget)}
            class="px-3.5 py-1.5 rounded-pill bg-action text-action-fg text-[12px] font-medium hover:opacity-90 transition-opacity shrink-0"
          >
            Open
          </button>
        </div>
      }
    >
      <div
        ref={outerSurfaceRef}
        data-widget-id={props.widget.widgetId}
        data-widget-tier={props.widget.tier}
        data-widget-escalated={isInlineEscalated() ? "true" : "false"}
        data-widget-transitioning={transitioning() ? "true" : "false"}
        class={
          props.mode === "inline"
            ? "batten-widget-surface"
            : "batten-widget-inspector-surface"
        }
      >
        <div ref={measureWrapperRef} class="batten-widget-measure">
          <div class="batten-widget-card p-3.5 flex flex-col gap-3">
            <div class="flex items-start gap-2 min-w-0">
              <WidgetIcon
                name={props.widget.icon}
                class="w-4 h-4 text-muted shrink-0 mt-0.5"
              />
              <div class="flex flex-col gap-0.5 min-w-0 flex-1">
                <h3 class="text-[13px] font-medium text-fg leading-snug truncate">
                  {props.widget.title}
                </h3>
                <Show when={visibleSummary() !== null}>
                  <p class="text-[12px] text-muted leading-snug">
                    {visibleSummary()}
                  </p>
                </Show>
              </div>
            </div>

            <Show when={props.widget.tier === 1}>
              <Tier1WidgetView
                primitive={
                  (props.widget as Extract<ChatWidgetPayload, { tier: 1 }>).primitive
                }
                mode={props.mode}
              />
            </Show>

            <Show when={props.widget.tier === 3}>
              <Suspense fallback={null}>
                <SandboxedWidgetFrame
                  widget={props.widget as Tier3ChatWidget}
                  onSanitized={handleFrameSanitized}
                  onMeasure={handleFrameMeasure}
                  onPromptAction={(promptText) => props.onActionPrompt?.(promptText)}
                />
              </Suspense>
            </Show>

            <Show when={visibleActions().length > 0}>
              <div class="flex flex-wrap items-center justify-end gap-1.5 pt-1">
                <For each={visibleActions()}>
                  {(actionItem) => (
                    <button
                      type="button"
                      data-widget-cta={actionItem.variant ?? "primary"}
                      onClick={() =>
                        props.onActionPrompt?.(actionItem.prompt ?? actionItem.label)
                      }
                      class={
                        actionItem.variant === "secondary"
                          ? "px-3 py-1.5 rounded-pill border border-line text-[12px] font-medium text-fg hover:bg-surface-2 transition-colors"
                          : "px-3.5 py-1.5 rounded-pill bg-action text-action-fg text-[12px] font-medium hover:opacity-90 transition-opacity"
                      }
                    >
                      {actionItem.label}
                    </button>
                  )}
                </For>
              </div>
            </Show>
          </div>
        </div>
      </div>
    </Show>
  );
}
