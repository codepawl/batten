let activeOverlayCount = 0;

function syncOverlayDataset(): void {
  if (typeof document === "undefined") {
    return;
  }
  if (activeOverlayCount > 0) {
    document.documentElement.dataset.overlayOpen = "true";
  } else {
    delete document.documentElement.dataset.overlayOpen;
  }
}

export function getActiveOverlayLockCount(): number {
  return activeOverlayCount;
}

export function acquireOverlayDragLock(): () => void {
  activeOverlayCount += 1;
  syncOverlayDataset();
  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    activeOverlayCount = Math.max(0, activeOverlayCount - 1);
    syncOverlayDataset();
  };
}

export function attachDismissHandlers(
  getElements: () => Array<HTMLElement | undefined | null>,
  onDismiss: () => void,
): () => void {
  const releaseDragLock = acquireOverlayDragLock();

  const containsTarget = (target: EventTarget | null): boolean => {
    if (!(target instanceof Node)) {
      return false;
    }
    return getElements().some((element) => Boolean(element && element.contains(target)));
  };

  const handlePointerDown = (event: PointerEvent) => {
    if (!containsTarget(event.target)) {
      onDismiss();
    }
  };

  const handleFocusIn = (event: FocusEvent) => {
    if (!containsTarget(event.target)) {
      onDismiss();
    }
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onDismiss();
    }
  };

  const handleWindowBlur = () => {
    onDismiss();
  };

  document.addEventListener("pointerdown", handlePointerDown, true);
  document.addEventListener("focusin", handleFocusIn, true);
  window.addEventListener("keydown", handleKeyDown, true);
  window.addEventListener("blur", handleWindowBlur);

  return () => {
    releaseDragLock();
    document.removeEventListener("pointerdown", handlePointerDown, true);
    document.removeEventListener("focusin", handleFocusIn, true);
    window.removeEventListener("keydown", handleKeyDown, true);
    window.removeEventListener("blur", handleWindowBlur);
  };
}

export function attachDialogBackdropDismiss(
  dialog: HTMLDialogElement,
  onDismiss: () => void,
): () => void {
  // Open <dialog> drag release is handled natively by CSS via html:has(dialog[open]).
  let pressedOutside = false;

  const isOutsideDialog = (event: PointerEvent): boolean => {
    const rect = dialog.getBoundingClientRect();
    return (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    );
  };

  const handlePointerDown = (event: PointerEvent) => {
    pressedOutside = isOutsideDialog(event);
  };

  const handlePointerUp = (event: PointerEvent) => {
    if (pressedOutside && isOutsideDialog(event)) {
      onDismiss();
    }
    pressedOutside = false;
  };

  dialog.addEventListener("pointerdown", handlePointerDown);
  dialog.addEventListener("pointerup", handlePointerUp);

  return () => {
    dialog.removeEventListener("pointerdown", handlePointerDown);
    dialog.removeEventListener("pointerup", handlePointerUp);
  };
}
