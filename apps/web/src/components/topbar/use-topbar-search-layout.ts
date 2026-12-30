import { createEffect, createSignal, onCleanup, onMount } from "solid-js";
import { computeCenteredSearchLayout, type CenteredSearchLayout } from "../../lib/topbar-search-layout";
import { battenStore } from "../../state/store";

export function useTopbarSearchLayout() {
  const [searchLayout, setSearchLayout] = createSignal<CenteredSearchLayout | null>(null);
  let headerRef: HTMLElement | undefined;
  let leftControlsRef: HTMLDivElement | undefined;
  let rightControlsRef: HTMLDivElement | undefined;
  let observedCenterPane: HTMLElement | null = null;
  let layoutObserver: ResizeObserver | undefined;

  const measureSearchLayout = () => {
    if (
      typeof window === "undefined" ||
      window.innerWidth < 768 ||
      !headerRef ||
      !leftControlsRef ||
      !rightControlsRef
    ) {
      setSearchLayout((previous) => (previous === null ? previous : null));
      return;
    }
    const centerPane = document.querySelector<HTMLElement>('[data-center-pane="true"]');
    if (centerPane && centerPane !== observedCenterPane && layoutObserver) {
      if (observedCenterPane) {
        layoutObserver.unobserve(observedCenterPane);
      }
      layoutObserver.observe(centerPane);
      observedCenterPane = centerPane;
    }
    if (!centerPane) {
      setSearchLayout((previous) => (previous === null ? previous : null));
      return;
    }
    const paneRect = centerPane.getBoundingClientRect();
    if (paneRect.width <= 0) {
      setSearchLayout((previous) => (previous === null ? previous : null));
      return;
    }
    const rawZoom = Number.parseFloat(document.documentElement.style.zoom || "1");
    const zoom = Number.isFinite(rawZoom) && rawZoom > 0 ? rawZoom : 1;
    const headerRect = headerRef.getBoundingClientRect();
    const leftRect = leftControlsRef.getBoundingClientRect();
    const rightRect = rightControlsRef.getBoundingClientRect();
    const next = computeCenteredSearchLayout({
      headerWidth: headerRect.width / zoom,
      leftControlsRight: (leftRect.right - headerRect.left) / zoom,
      rightControlsLeft: (rightRect.left - headerRect.left) / zoom,
      centerPaneLeft: (paneRect.left - headerRect.left) / zoom,
      centerPaneWidth: paneRect.width / zoom,
    });
    setSearchLayout((previous) => {
      if (previous === null && next === null) {
        return previous;
      }
      if (previous && next && previous.left === next.left && previous.width === next.width) {
        return previous;
      }
      return next;
    });
  };

  onMount(() => {
    if (typeof ResizeObserver !== "undefined") {
      layoutObserver = new ResizeObserver(() => measureSearchLayout());
      if (headerRef) {
        layoutObserver.observe(headerRef);
      }
      if (leftControlsRef) {
        layoutObserver.observe(leftControlsRef);
      }
      if (rightControlsRef) {
        layoutObserver.observe(rightControlsRef);
      }
    }
    window.addEventListener("resize", measureSearchLayout);
    queueMicrotask(measureSearchLayout);
    onCleanup(() => {
      window.removeEventListener("resize", measureSearchLayout);
      layoutObserver?.disconnect();
      layoutObserver = undefined;
      observedCenterPane = null;
    });
  });

  createEffect(() => {
    void battenStore.state.sidebarOpen;
    void battenStore.state.sidebarWidth;
    void battenStore.state.inspectorOpen;
    void battenStore.state.inspectorWidth;
    void battenStore.state.view;
    void battenStore.state.activeThreadId;
    void battenStore.state.settings.uiZoom;
    queueMicrotask(measureSearchLayout);
  });

  return {
    searchLayout,
    setHeaderRef: (element: HTMLElement | undefined) => {
      headerRef = element;
    },
    setLeftControlsRef: (element: HTMLDivElement | undefined) => {
      leftControlsRef = element;
    },
    setRightControlsRef: (element: HTMLDivElement | undefined) => {
      rightControlsRef = element;
    },
  };
}
