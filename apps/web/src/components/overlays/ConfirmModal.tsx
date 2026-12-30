import { createEffect, createSignal, onCleanup, onMount, Show } from "solid-js";
import { attachDialogBackdropDismiss } from "../../lib/dismiss";
import { battenStore } from "../../state/store";
import { CloseIcon } from "../Icons";

export function ConfirmModal() {
  let dialogRef: HTMLDialogElement | undefined;
  let cancelButtonRef: HTMLButtonElement | undefined;
  const [submitting, setSubmitting] = createSignal(false);
  const [checkboxChecked, setCheckboxChecked] = createSignal(false);

  const closeModal = () => {
    if (submitting()) {
      return;
    }
    if (dialogRef?.open) {
      dialogRef.close();
    }
    battenStore.setState("confirmModal", null);
  };

  onMount(() => {
    if (!dialogRef) {
      return;
    }
    const cleanup = attachDialogBackdropDismiss(dialogRef, closeModal);
    onCleanup(cleanup);
  });

  createEffect(() => {
    const active = battenStore.state.confirmModal;
    if (active) {
      setSubmitting(false);
      setCheckboxChecked(Boolean(active.checkboxDefaultChecked));
      if (dialogRef && !dialogRef.open) {
        dialogRef.showModal();
      }
      queueMicrotask(() => {
        cancelButtonRef?.focus();
      });
    } else if (dialogRef?.open) {
      dialogRef.close();
    }
  });

  const handleConfirm = async () => {
    const active = battenStore.state.confirmModal;
    if (!active || submitting()) {
      return;
    }
    setSubmitting(true);
    try {
      await active.onConfirm({ checkboxChecked: checkboxChecked() });
    } finally {
      setSubmitting(false);
      if (dialogRef?.open) {
        dialogRef.close();
      }
      battenStore.setState("confirmModal", null);
    }
  };

  const isDanger = () => (battenStore.state.confirmModal?.tone ?? "danger") === "danger";

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      aria-labelledby="confirm-modal-title"
      aria-describedby="confirm-modal-description"
      onCancel={(event) => {
        if (submitting()) {
          event.preventDefault();
        }
      }}
      onClose={() => {
        if (!submitting()) {
          battenStore.setState("confirmModal", null);
        }
      }}
      class="m-auto w-[420px] max-w-[calc(100vw-32px)] rounded-plate bg-surface border border-line shadow-glass p-0 text-fg overflow-hidden"
    >
      <div class="p-4 flex flex-col gap-3">
        <div class="flex items-start justify-between gap-3">
          <h1 id="confirm-modal-title" class="text-[15px] font-medium text-fg leading-snug">
            {battenStore.state.confirmModal?.title ?? ""}
          </h1>
          <button
            type="button"
            aria-label="Close modal"
            disabled={submitting()}
            onClick={() => closeModal()}
            class="w-6 h-6 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors disabled:opacity-50 shrink-0"
          >
            <CloseIcon class="w-3.5 h-3.5" />
          </button>
        </div>
        <p id="confirm-modal-description" class="text-[13px] text-muted leading-relaxed break-words">
          {battenStore.state.confirmModal?.description ?? ""}
        </p>
        <Show when={battenStore.state.confirmModal?.checkboxLabel}>
          {(label) => (
            <label class="flex items-center gap-2 text-[12.5px] text-muted hover:text-fg cursor-pointer select-none pt-0.5">
              <input
                type="checkbox"
                checked={checkboxChecked()}
                disabled={submitting()}
                onChange={(event) => setCheckboxChecked(event.currentTarget.checked)}
                class="w-3.5 h-3.5 rounded-[4px] accent-fg"
              />
              <span>{label()}</span>
            </label>
          )}
        </Show>
        <div class="flex items-center justify-end gap-2 pt-1">
          <button
            ref={cancelButtonRef}
            type="button"
            disabled={submitting()}
            onClick={() => closeModal()}
            class="rounded-pill bg-surface-2 hover:bg-surface-hover px-3.5 py-1.5 text-[12.5px] font-medium text-fg transition-colors disabled:opacity-50"
          >
            {battenStore.state.confirmModal?.cancelLabel ?? "Cancel"}
          </button>
          <button
            type="button"
            disabled={submitting()}
            onClick={() => void handleConfirm()}
            class={`rounded-pill px-4 py-1.5 text-[12.5px] font-medium transition-opacity disabled:opacity-50 ${
              isDanger()
                ? "bg-bad text-white hover:opacity-90"
                : "bg-action text-action-fg hover:opacity-90"
            }`}
          >
            {submitting() ? "Working..." : (battenStore.state.confirmModal?.confirmLabel ?? "Confirm")}
          </button>
        </div>
      </div>
    </dialog>
  );
}
