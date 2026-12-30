import { createEffect, createSignal, onCleanup } from "solid-js";
import { attachDialogBackdropDismiss } from "../../lib/dismiss";
import { basenameOfPath, battenStore } from "../../state/store";
import { CloseIcon } from "../Icons";

export function MoveFolderModal() {
  let dialogRef: HTMLDialogElement | undefined;
  let inputRef: HTMLInputElement | undefined;
  const [directoryDraft, setDirectoryDraft] = createSignal("");

  const closeModal = () => battenStore.setState("moveFolderModal", null);

  createEffect(() => {
    if (!dialogRef) {
      return;
    }
    const modal = battenStore.state.moveFolderModal;
    if (modal) {
      setDirectoryDraft(modal.currentDirectory);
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
    if (!dialogRef || !battenStore.state.moveFolderModal) {
      return;
    }
    const cleanup = attachDialogBackdropDismiss(dialogRef, closeModal);
    onCleanup(cleanup);
  });

  const handleSubmit = async (event: SubmitEvent) => {
    event.preventDefault();
    const modal = battenStore.state.moveFolderModal;
    const trimmed = directoryDraft().trim();
    if (!modal || !trimmed) {
      return;
    }
    closeModal();
    if (modal.mode === "new-thread" || !modal.threadId) {
      battenStore.openNewThread(trimmed);
      void battenStore.refreshProjects();
      battenStore.showToast(`Opened ${basenameOfPath(trimmed)}`);
      return;
    }
    await battenStore.requestMoveThread({
      threadId: modal.threadId,
      targetDirectory: trimmed,
    });
  };

  const isOpenFolderMode = () => battenStore.state.moveFolderModal?.mode === "new-thread";

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      aria-labelledby="move-folder-modal-title"
      onClose={() => closeModal()}
      class="m-auto w-[420px] max-w-[calc(100vw-32px)] rounded-plate bg-surface border border-line shadow-glass p-0 text-fg overflow-hidden"
    >
      <form onSubmit={(event) => void handleSubmit(event)} class="p-4 flex flex-col gap-3">
        <div class="flex items-center justify-between">
          <h1 id="move-folder-modal-title" class="text-[15px] font-medium text-fg">
            {isOpenFolderMode() ? "Open project folder" : "Move to project folder"}
          </h1>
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
          value={directoryDraft()}
          onInput={(event) => setDirectoryDraft(event.currentTarget.value)}
          placeholder="Path to project directory"
          class="h-9 rounded-control border border-line bg-surface px-3 font-mono text-[12.5px] text-fg focus:outline-none focus:border-fg"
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
            {isOpenFolderMode() ? "Open" : "Move"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
