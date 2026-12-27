export const AUTO_SCROLL_REENGAGE_PX = 32;
export const JUMP_TO_BOTTOM_THRESHOLD_PX = 80;
const SCROLL_DIRECTION_EPSILON_PX = 2;
const RESIZE_SCROLL_EPSILON_PX = 1;

export interface ScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

export interface AutoScrollSnapshot {
  pinned: boolean;
  showJumpToBottom: boolean;
}

export interface AutoScrollResizeResult {
  shouldScroll: boolean;
  showJumpToBottom: boolean;
}

function computeDistanceFromBottom(metrics: ScrollMetrics): number {
  return Math.max(0, metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight);
}

export interface AutoScrollOptions {
  requireUserIntentToUnpin?: boolean;
}

export function createAutoScrollController(options: AutoScrollOptions = {}) {
  const requireUserIntentToUnpin = Boolean(options.requireUserIntentToUnpin);
  let pinned = true;
  let lastScrollTop = 0;
  let lastScrollHeight = 0;
  let userInteracting = false;
  let showJumpToBottom = false;

  const updateJumpVisibility = (distanceFromBottom: number) => {
    showJumpToBottom = !pinned && distanceFromBottom > JUMP_TO_BOTTOM_THRESHOLD_PX;
  };

  const snapshot = (): AutoScrollSnapshot => ({
    pinned,
    showJumpToBottom,
  });

  return {
    isPinned(): boolean {
      return pinned;
    },

    shouldAutoScroll(): boolean {
      return pinned && !userInteracting;
    },

    shouldShowJumpToBottom(): boolean {
      return showJumpToBottom;
    },

    onUserScrollUp(): AutoScrollSnapshot {
      pinned = false;
      return snapshot();
    },

    setUserInteracting(active: boolean, metrics?: ScrollMetrics): AutoScrollSnapshot {
      userInteracting = active;
      if (!active && metrics) {
        const distanceFromBottom = computeDistanceFromBottom(metrics);
        lastScrollTop = metrics.scrollTop;
        lastScrollHeight = metrics.scrollHeight;
        if (distanceFromBottom <= AUTO_SCROLL_REENGAGE_PX) {
          pinned = true;
        }
        updateJumpVisibility(distanceFromBottom);
      }
      return snapshot();
    },

    onScroll(metrics: ScrollMetrics): AutoScrollSnapshot {
      const distanceFromBottom = computeDistanceFromBottom(metrics);
      const scrolledUp = metrics.scrollTop < lastScrollTop - SCROLL_DIRECTION_EPSILON_PX;
      const contentShrank = metrics.scrollHeight < lastScrollHeight - SCROLL_DIRECTION_EPSILON_PX;
      lastScrollTop = metrics.scrollTop;
      lastScrollHeight = metrics.scrollHeight;

      if (scrolledUp && !contentShrank) {
        if (!requireUserIntentToUnpin || userInteracting) {
          pinned = false;
        }
      } else if (distanceFromBottom <= AUTO_SCROLL_REENGAGE_PX) {
        pinned = true;
      }

      updateJumpVisibility(distanceFromBottom);
      return snapshot();
    },

    onContentResize(metrics: ScrollMetrics): AutoScrollResizeResult {
      const distanceFromBottom = computeDistanceFromBottom(metrics);
      updateJumpVisibility(distanceFromBottom);
      return {
        shouldScroll: pinned && !userInteracting && distanceFromBottom > RESIZE_SCROLL_EPSILON_PX,
        showJumpToBottom,
      };
    },

    recordProgrammaticScroll(metrics: ScrollMetrics): void {
      lastScrollTop = metrics.scrollTop;
      lastScrollHeight = metrics.scrollHeight;
      showJumpToBottom = false;
    },

    pinToBottom(): AutoScrollSnapshot {
      pinned = true;
      showJumpToBottom = false;
      return snapshot();
    },

    unpin(): AutoScrollSnapshot {
      pinned = false;
      return snapshot();
    },
  };
}
