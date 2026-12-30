import { createSignal, onCleanup, onMount } from "solid-js";
import { createAutoScrollController, type ScrollMetrics } from "../../lib/chat-autoscroll";

export interface UseChatAutoScrollOptions {
  getScrollElement: () => HTMLDivElement | undefined;
  getContentWrapper: () => HTMLDivElement | undefined;
  onAfterScrollToBottom?: () => void;
  onScrollPositionChange?: () => void;
}

export function useChatAutoScroll(options: UseChatAutoScrollOptions) {
  const autoScroll = createAutoScrollController({ requireUserIntentToUnpin: true });
  const [showJumpToBottom, setShowJumpToBottom] = createSignal(false);
  let autoScrollRafId: number | null = null;
  let lastTouchY: number | null = null;
  let releasePointerListeners: (() => void) | null = null;

  const readScrollMetrics = (): ScrollMetrics | null => {
    const scrollElement = options.getScrollElement();
    if (!scrollElement) {
      return null;
    }
    return {
      scrollTop: scrollElement.scrollTop,
      scrollHeight: scrollElement.scrollHeight,
      clientHeight: scrollElement.clientHeight,
    };
  };

  const cancelPendingAutoScroll = () => {
    if (autoScrollRafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(autoScrollRafId);
    }
    autoScrollRafId = null;
  };

  const scrollToBottomNow = () => {
    const scrollElement = options.getScrollElement();
    if (!scrollElement) {
      return;
    }
    scrollElement.scrollTop = scrollElement.scrollHeight;
    const updatedMetrics = readScrollMetrics();
    if (updatedMetrics) {
      autoScroll.recordProgrammaticScroll(updatedMetrics);
    }
    setShowJumpToBottom(false);
    options.onAfterScrollToBottom?.();
  };

  const scheduleStickToBottom = () => {
    if (!autoScroll.shouldAutoScroll()) {
      return;
    }
    if (
      (typeof document !== "undefined" && document.hidden) ||
      typeof requestAnimationFrame !== "function"
    ) {
      scrollToBottomNow();
      return;
    }
    if (autoScrollRafId !== null) {
      return;
    }
    autoScrollRafId = requestAnimationFrame(() => {
      autoScrollRafId = null;
      if (autoScroll.shouldAutoScroll()) {
        scrollToBottomNow();
      }
    });
  };

  const pinAndScrollToBottom = () => {
    autoScroll.pinToBottom();
    setShowJumpToBottom(false);
    scheduleStickToBottom();
  };

  const pinAndScrollToBottomNow = () => {
    autoScroll.pinToBottom();
    scrollToBottomNow();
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
        cancelPendingAutoScroll();
      } else if (autoScroll.shouldAutoScroll()) {
        scrollToBottomNow();
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    onCleanup(() => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    });
  }

  onMount(() => {
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const resizeObserver = new ResizeObserver(() => {
      const metrics = readScrollMetrics();
      if (!metrics) {
        return;
      }
      const result = autoScroll.onContentResize(metrics);
      setShowJumpToBottom(result.showJumpToBottom);
      if (result.shouldScroll) {
        scheduleStickToBottom();
      }
    });
    const contentWrapper = options.getContentWrapper();
    const scrollElement = options.getScrollElement();
    if (contentWrapper) {
      resizeObserver.observe(contentWrapper);
    }
    if (scrollElement) {
      resizeObserver.observe(scrollElement);
    }
    onCleanup(() => {
      resizeObserver.disconnect();
    });
  });

  onCleanup(() => {
    cancelPendingAutoScroll();
    cleanupPointerListeners();
  });

  const handleScroll = () => {
    const metrics = readScrollMetrics();
    if (!metrics) {
      return;
    }
    const nextState = autoScroll.onScroll(metrics);
    setShowJumpToBottom(nextState.showJumpToBottom);
    options.onScrollPositionChange?.();
  };

  const handleWheel = (event: WheelEvent) => {
    const scrollElement = options.getScrollElement();
    if (event.deltaY < 0 && scrollElement && scrollElement.scrollTop > 0) {
      cancelPendingAutoScroll();
      autoScroll.onUserScrollUp();
    }
  };

  const handleScrollKeyDown = (event: KeyboardEvent) => {
    const scrollElement = options.getScrollElement();
    if (
      (event.key === "PageUp" || event.key === "ArrowUp" || event.key === "Home") &&
      scrollElement &&
      scrollElement.scrollTop > 0 &&
      event.target === scrollElement
    ) {
      cancelPendingAutoScroll();
      autoScroll.onUserScrollUp();
    }
  };

  const handleTouchStart = (event: TouchEvent) => {
    lastTouchY = event.touches[0]?.clientY ?? null;
    autoScroll.setUserInteracting(true);
    cancelPendingAutoScroll();
  };

  const handleTouchMove = (event: TouchEvent) => {
    const currentY = event.touches[0]?.clientY ?? null;
    if (lastTouchY !== null && currentY !== null && currentY - lastTouchY > 4) {
      cancelPendingAutoScroll();
      autoScroll.onUserScrollUp();
    }
    lastTouchY = currentY;
  };

  const handleTouchEnd = () => {
    lastTouchY = null;
    const metrics = readScrollMetrics();
    const nextState = autoScroll.setUserInteracting(false, metrics ?? undefined);
    setShowJumpToBottom(nextState.showJumpToBottom);
  };

  const handlePointerDown = (event: PointerEvent) => {
    const scrollElement = options.getScrollElement();
    if (!scrollElement) {
      return;
    }
    const rect = scrollElement.getBoundingClientRect();
    if (event.clientX < rect.right - 20) {
      return;
    }
    cancelPendingAutoScroll();
    cleanupPointerListeners();
    autoScroll.setUserInteracting(true);
    const finishInteraction = () => {
      cleanupPointerListeners();
      const metrics = readScrollMetrics();
      const nextState = autoScroll.setUserInteracting(false, metrics ?? undefined);
      setShowJumpToBottom(nextState.showJumpToBottom);
    };
    window.addEventListener("pointerup", finishInteraction, { once: true });
    window.addEventListener("pointercancel", finishInteraction, { once: true });
    releasePointerListeners = () => {
      window.removeEventListener("pointerup", finishInteraction);
      window.removeEventListener("pointercancel", finishInteraction);
    };
  };

  const unpinForJump = () => {
    cancelPendingAutoScroll();
    autoScroll.unpin();
  };

  return {
    showJumpToBottom,
    shouldAutoScroll: () => autoScroll.shouldAutoScroll(),
    scheduleStickToBottom,
    pinAndScrollToBottom,
    pinAndScrollToBottomNow,
    unpinForJump,
    handleScroll,
    handleWheel,
    handleScrollKeyDown,
    handleTouchStart,
    handleTouchMove,
    handleTouchEnd,
    handlePointerDown,
  };
}
