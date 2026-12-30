import { createEffect, onCleanup, onMount } from "solid-js";
import { createAutoScrollController, type ScrollMetrics } from "../../lib/chat-autoscroll";
import { StreamingMarkdown } from "../StreamingMarkdown";

export interface StreamingThinkingPanelProps {
  turnId: string;
  reasoning: string;
  active: boolean;
}

export function StreamingThinkingPanel(props: StreamingThinkingPanelProps) {
  let containerRef: HTMLDivElement | undefined;
  let innerContentRef: HTMLDivElement | undefined;
  const thinkingScroll = createAutoScrollController({ requireUserIntentToUnpin: true });
  let scrollRafId: number | null = null;
  let lastTouchY: number | null = null;
  let releasePointerListeners: (() => void) | null = null;
  let previousTurnId = props.turnId;

  const readMetrics = (): ScrollMetrics | null => {
    if (!containerRef) {
      return null;
    }
    return {
      scrollTop: containerRef.scrollTop,
      scrollHeight: containerRef.scrollHeight,
      clientHeight: containerRef.clientHeight,
    };
  };

  const cancelPendingScroll = () => {
    if (scrollRafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(scrollRafId);
    }
    scrollRafId = null;
  };

  const scrollToBottomNow = () => {
    if (!containerRef) {
      return;
    }
    containerRef.scrollTop = containerRef.scrollHeight;
    const updatedMetrics = readMetrics();
    if (updatedMetrics) {
      thinkingScroll.recordProgrammaticScroll(updatedMetrics);
    }
  };

  const scheduleScrollToBottom = () => {
    if (!thinkingScroll.shouldAutoScroll()) {
      return;
    }
    if (
      (typeof document !== "undefined" && document.hidden) ||
      typeof requestAnimationFrame !== "function"
    ) {
      scrollToBottomNow();
      return;
    }
    if (scrollRafId !== null) {
      return;
    }
    scrollRafId = requestAnimationFrame(() => {
      scrollRafId = null;
      if (thinkingScroll.shouldAutoScroll()) {
        scrollToBottomNow();
      }
    });
  };

  const cleanupPointerListeners = () => {
    if (releasePointerListeners) {
      releasePointerListeners();
      releasePointerListeners = null;
    }
  };

  if (typeof document !== "undefined") {
    const handleVisibilityChange = () => {
      if (document.hidden) {
        cancelPendingScroll();
      } else if (thinkingScroll.shouldAutoScroll()) {
        scrollToBottomNow();
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    onCleanup(() => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    });
  }

  onMount(() => {
    thinkingScroll.pinToBottom();
    scrollToBottomNow();
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const resizeObserver = new ResizeObserver(() => {
      const metrics = readMetrics();
      if (!metrics) {
        return;
      }
      const result = thinkingScroll.onContentResize(metrics);
      if (result.shouldScroll) {
        scheduleScrollToBottom();
      }
    });
    if (innerContentRef) {
      resizeObserver.observe(innerContentRef);
    }
    if (containerRef) {
      resizeObserver.observe(containerRef);
    }
    onCleanup(() => {
      resizeObserver.disconnect();
    });
  });

  onCleanup(() => {
    cancelPendingScroll();
    cleanupPointerListeners();
  });

  createEffect(() => {
    const currentTurnId = props.turnId;
    void props.reasoning;
    if (currentTurnId !== previousTurnId) {
      previousTurnId = currentTurnId;
      thinkingScroll.pinToBottom();
    }
    if (thinkingScroll.shouldAutoScroll()) {
      scheduleScrollToBottom();
    }
  });

  const handleScroll = () => {
    const metrics = readMetrics();
    if (!metrics) {
      return;
    }
    thinkingScroll.onScroll(metrics);
  };

  const handleWheel = (event: WheelEvent) => {
    if (!containerRef) {
      return;
    }
    const canScrollUp = containerRef.scrollTop > 0;
    const canScrollDown =
      containerRef.scrollTop + containerRef.clientHeight < containerRef.scrollHeight - 1;
    if (event.deltaY < 0) {
      if (canScrollUp) {
        event.stopPropagation();
        cancelPendingScroll();
        thinkingScroll.onUserScrollUp();
      }
    } else if (event.deltaY > 0 && canScrollDown) {
      event.stopPropagation();
    }
  };

  const handleTouchStart = (event: TouchEvent) => {
    lastTouchY = event.touches[0]?.clientY ?? null;
    thinkingScroll.setUserInteracting(true);
    cancelPendingScroll();
  };

  const handleTouchMove = (event: TouchEvent) => {
    const currentY = event.touches[0]?.clientY ?? null;
    if (lastTouchY !== null && currentY !== null && currentY - lastTouchY > 4) {
      cancelPendingScroll();
      thinkingScroll.onUserScrollUp();
    }
    lastTouchY = currentY;
  };

  const handleTouchEnd = () => {
    lastTouchY = null;
    const metrics = readMetrics();
    thinkingScroll.setUserInteracting(false, metrics ?? undefined);
  };

  const handlePointerDown = (event: PointerEvent) => {
    if (!containerRef) {
      return;
    }
    const rect = containerRef.getBoundingClientRect();
    const isOnScrollbar = event.clientX >= rect.right - 20;
    if (!isOnScrollbar) {
      return;
    }
    event.stopPropagation();
    cancelPendingScroll();
    cleanupPointerListeners();
    thinkingScroll.setUserInteracting(true);
    const finishInteraction = () => {
      cleanupPointerListeners();
      const metrics = readMetrics();
      thinkingScroll.setUserInteracting(false, metrics ?? undefined);
    };
    window.addEventListener("pointerup", finishInteraction, { once: true });
    window.addEventListener("pointercancel", finishInteraction, { once: true });
    releasePointerListeners = () => {
      window.removeEventListener("pointerup", finishInteraction);
      window.removeEventListener("pointercancel", finishInteraction);
    };
  };

  return (
    <div
      ref={containerRef}
      data-thinking-scroll="true"
      class="batten-thinking-guide pl-3.5 ml-1.5 py-0.5 max-h-52 overflow-y-auto batten-scroll-contain"
      onScroll={handleScroll}
      onWheel={handleWheel}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onPointerDown={handlePointerDown}
    >
      <div ref={innerContentRef}>
        <StreamingMarkdown
          markdown={props.reasoning}
          active={props.active}
          class="batten-thinking-prose"
        />
      </div>
    </div>
  );
}
