import { describe, expect, test } from "bun:test";
import {
  AUTO_SCROLL_REENGAGE_PX,
  createAutoScrollController,
  JUMP_TO_BOTTOM_THRESHOLD_PX,
} from "./chat-autoscroll";

describe("createAutoScrollController", () => {
  test("stays pinned across async content growth even when distance exceeds threshold", () => {
    const controller = createAutoScrollController();
    controller.recordProgrammaticScroll({
      scrollTop: 400,
      scrollHeight: 1000,
      clientHeight: 600,
    });

    // Content grows by 220px before scrollTop catches up.
    const scrollState = controller.onScroll({
      scrollTop: 400,
      scrollHeight: 1220,
      clientHeight: 600,
    });
    expect(scrollState.pinned).toBe(true);
    expect(scrollState.showJumpToBottom).toBe(false);

    const resizeResult = controller.onContentResize({
      scrollTop: 400,
      scrollHeight: 1220,
      clientHeight: 600,
    });
    expect(resizeResult.shouldScroll).toBe(true);
    expect(resizeResult.showJumpToBottom).toBe(false);
  });

  test("does not falsely unpin when content shrinkage clamps scrollTop upward", () => {
    const controller = createAutoScrollController();
    controller.recordProgrammaticScroll({
      scrollTop: 600,
      scrollHeight: 1200,
      clientHeight: 600,
    });

    // Collapsing a Thought process block shrinks scrollHeight by 200px, clamping scrollTop.
    const afterShrink = controller.onScroll({
      scrollTop: 400,
      scrollHeight: 1000,
      clientHeight: 600,
    });
    expect(afterShrink.pinned).toBe(true);
    expect(controller.shouldAutoScroll()).toBe(true);
  });

  test("onUserScrollUp immediately unpins and blocks auto-scroll while content grows", () => {
    const controller = createAutoScrollController();
    controller.recordProgrammaticScroll({
      scrollTop: 500,
      scrollHeight: 1100,
      clientHeight: 600,
    });

    const unpinned = controller.onUserScrollUp();
    expect(unpinned.pinned).toBe(false);
    expect(controller.shouldAutoScroll()).toBe(false);

    const resizeResult = controller.onContentResize({
      scrollTop: 320,
      scrollHeight: 1400,
      clientHeight: 600,
    });
    expect(resizeResult.shouldScroll).toBe(false);
    expect(resizeResult.showJumpToBottom).toBe(true);
  });

  test("scrollbar drag upward unpins and user interaction pauses auto-scroll until release", () => {
    const controller = createAutoScrollController();
    controller.recordProgrammaticScroll({
      scrollTop: 500,
      scrollHeight: 1100,
      clientHeight: 600,
    });

    controller.setUserInteracting(true);
    expect(controller.shouldAutoScroll()).toBe(false);

    const duringGrow = controller.onContentResize({
      scrollTop: 500,
      scrollHeight: 1300,
      clientHeight: 600,
    });
    expect(duringGrow.shouldScroll).toBe(false);

    // Drag upward without scrollHeight shrinking -> unpins.
    const draggedUp = controller.onScroll({
      scrollTop: 350,
      scrollHeight: 1300,
      clientHeight: 600,
    });
    expect(draggedUp.pinned).toBe(false);

    // Releasing mid-thread keeps it unpinned.
    const releasedMid = controller.setUserInteracting(false, {
      scrollTop: 350,
      scrollHeight: 1300,
      clientHeight: 600,
    });
    expect(releasedMid.pinned).toBe(false);
    expect(releasedMid.showJumpToBottom).toBe(true);

    // Releasing near bottom re-pins cleanly.
    controller.setUserInteracting(true);
    const releasedBottom = controller.setUserInteracting(false, {
      scrollTop: 700 - AUTO_SCROLL_REENGAGE_PX,
      scrollHeight: 1300,
      clientHeight: 600,
    });
    expect(releasedBottom.pinned).toBe(true);
    expect(releasedBottom.showJumpToBottom).toBe(false);
  });

  test("scrolling back within re-engage distance re-pins and hides jump button", () => {
    const controller = createAutoScrollController();
    controller.recordProgrammaticScroll({
      scrollTop: 600,
      scrollHeight: 1200,
      clientHeight: 600,
    });
    controller.onScroll({
      scrollTop: 300,
      scrollHeight: 1200,
      clientHeight: 600,
    });
    expect(controller.isPinned()).toBe(false);
    expect(controller.shouldShowJumpToBottom()).toBe(true);

    const backToBottom = controller.onScroll({
      scrollTop: 600 - AUTO_SCROLL_REENGAGE_PX,
      scrollHeight: 1200,
      clientHeight: 600,
    });
    expect(backToBottom.pinned).toBe(true);
    expect(backToBottom.showJumpToBottom).toBe(false);
  });

  test("jump button only appears when unpinned and distance exceeds threshold", () => {
    const controller = createAutoScrollController();
    controller.recordProgrammaticScroll({
      scrollTop: 600,
      scrollHeight: 1200,
      clientHeight: 600,
    });

    const justUnpinned = controller.onScroll({
      scrollTop: 600 - JUMP_TO_BOTTOM_THRESHOLD_PX,
      scrollHeight: 1200,
      clientHeight: 600,
    });
    expect(justUnpinned.pinned).toBe(false);
    expect(justUnpinned.showJumpToBottom).toBe(false);

    const pastThreshold = controller.onScroll({
      scrollTop: 600 - JUMP_TO_BOTTOM_THRESHOLD_PX - 1,
      scrollHeight: 1200,
      clientHeight: 600,
    });
    expect(pastThreshold.pinned).toBe(false);
    expect(pastThreshold.showJumpToBottom).toBe(true);
  });

  test("pinToBottom and unpin transition state deterministically", () => {
    const controller = createAutoScrollController();
    expect(controller.isPinned()).toBe(true);

    const unpinned = controller.unpin();
    expect(unpinned.pinned).toBe(false);
    expect(controller.shouldAutoScroll()).toBe(false);

    const repinned = controller.pinToBottom();
    expect(repinned.pinned).toBe(true);
    expect(repinned.showJumpToBottom).toBe(false);
    expect(controller.shouldAutoScroll()).toBe(true);
  });

  test("requireUserIntentToUnpin prevents false unpin on collapse-then-grow clamped scroll events", () => {
    const controller = createAutoScrollController({ requireUserIntentToUnpin: true });
    controller.recordProgrammaticScroll({
      scrollTop: 600,
      scrollHeight: 1200,
      clientHeight: 600,
    });

    // Thinking block collapses (clamping scrollTop to 392) and new streaming text grows scrollHeight
    // to 1320 before the delayed scroll event arrives.
    const lateClampedEvent = controller.onScroll({
      scrollTop: 392,
      scrollHeight: 1320,
      clientHeight: 600,
    });
    expect(lateClampedEvent.pinned).toBe(true);
    expect(controller.shouldAutoScroll()).toBe(true);

    // Explicit scrollbar drag upward still unpins immediately.
    controller.setUserInteracting(true);
    const draggedUp = controller.onScroll({
      scrollTop: 260,
      scrollHeight: 1320,
      clientHeight: 600,
    });
    expect(draggedUp.pinned).toBe(false);
  });
});
