import { createEffect, createSignal, onCleanup } from "solid-js";
import { attachDialogBackdropDismiss } from "../../lib/dismiss";
import { battenStore } from "../../state/store";
import { CloseIcon } from "../Icons";

export function RenameThreadModal() {
  let dialogRef: HTMLDialogElement | undefined;
  let inputRef: HTMLInputElement | undefined;
  const [titleDraft, setTitleDraft] = createSignal("");

  const closeModal = () => battenStore.setState("renameModal", null);

  createEffect(() => {
    if (!dialogRef) {
      return;
    }
    const modal = battenStore.state.renameModal;
    if (modal) {
      setTitleDraft(modal.currentTitle);
      if (!dialogRef.open) {
        dialogRef.showModal();
      }
      queueMicrotask(() => {
        inputRef?.focus();
        inputRef?.select();
      });
    } else if (dialogRef.open) {
      dialogRef.close();
    }
  });

  createEffect(() => {
    if (!dialogRef || !battenStore.state.renameModal) {
      return;
    }
    const cleanup = attachDialogBackdropDismiss(dialogRef, closeModal);
    onCleanup(cleanup);
  });

  const handleSubmit = async (event: SubmitEvent) => {
    event.preventDefault();
    const modal = battenStore.state.renameModal;
    const trimmed = titleDraft().trim();
    if (!modal || !trimmed) {
      return;
    }
    closeModal();
    await battenStore.handleThreadPatch(modal.threadId, { title: trimmed });
  };

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      aria-labelledby="rename-modal-title"
      onClose={() => closeModal()}
      class="m-auto w-[400px] max-w-[calc(100vw-32px)] rounded-plate bg-surface border border-line shadow-glass p-0 text-fg overflow-hidden"
    >
      <form onSubmit={(event) => void handleSubmit(event)} class="p-4 flex flex-col gap-3">
        <div class="flex items-center justify-between">
          <h1 id="rename-modal-title" class="text-[15px] font-medium text-fg">Rename thread</h1>
          <button
            type="button"
            aria-label="Close modal"
            onClick={() => closeModal()}
            class="w-6 h-6 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
          >
            <CloseIcon class="w-3.5 h-3.5" />
          </button>
        </div>
        <input
          ref={inputRef}
          type="text"
          value={titleDraft()}
          onInput={(event) => setTitleDraft(event.currentTarget.value)}
          placeholder="Thread title"
          class="h-9 rounded-control border border-line bg-surface px-3 text-[13px] text-fg focus:outline-none focus:border-fg"
        />
        <div class="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => closeModal()}
            class="rounded-pill bg-surface-2 hover:bg-surface-hover px-3.5 py-1.5 text-[12.5px] font-medium text-fg transition-colors"
          >
            Cancel
          </button>
          <button
            type="submit"
            class="rounded-pill bg-action text-action-fg px-4 py-1.5 text-[12.5px] font-medium hover:opacity-90 transition-opacity"
          >
            Save
          </button>
        </div>
      </form>
    </dialog>
  );
}
