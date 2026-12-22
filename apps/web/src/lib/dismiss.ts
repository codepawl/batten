export function attachDismissHandlers(
  getElements: () => Array<HTMLElement | undefined | null>,
  onDismiss: () => void,
): () => void {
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
