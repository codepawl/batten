import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";
import { attachDialogBackdropDismiss } from "../../lib/dismiss";
import { basenameOfPath, battenStore } from "../../state/store";
import { CloseIcon, FolderIcon, PlusIcon } from "../Icons";

export function CreateProjectModal() {
  let dialogRef: HTMLDialogElement | undefined;
  let manualInputRef: HTMLInputElement | undefined;
  const [folders, setFolders] = createSignal<string[]>([]);
  const [projectName, setProjectName] = createSignal("");
  const [nameEdited, setNameEdited] = createSignal(false);
  const [manualInputOpen, setManualInputOpen] = createSignal(false);
  const [manualPathDraft, setManualPathDraft] = createSignal("");
  const [errorMessage, setErrorMessage] = createSignal<string | null>(null);
  const [submitting, setSubmitting] = createSignal(false);

  const closeModal = () => {
    if (submitting()) {
      return;
    }
    battenStore.setState("createProjectModalOpen", false);
  };

  const appendFolders = (rawPaths: readonly string[]) => {
    const next = [...folders()];
    const seen = new Set(
      next.map((entry) => entry.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase()),
    );
    let addedCount = 0;
    for (const rawPath of rawPaths) {
      const trimmed = rawPath.trim();
      if (!trimmed) {
        continue;
      }
      const normalized = trimmed.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
      if (seen.has(normalized)) {
        continue;
      }
      seen.add(normalized);
      next.push(trimmed);
      addedCount += 1;
    }
    if (addedCount === 0) {
      setErrorMessage("Selected folder(s) are already added.");
      return;
    }
    setFolders(next);
    setErrorMessage(null);
    if (!nameEdited() && next[0]) {
      setProjectName(basenameOfPath(next[0]));
    }
  };

  const appendFolder = (rawPath: string) => {
    appendFolders([rawPath]);
  };

  const removeFolder = (indexToRemove: number) => {
    const next = folders().filter((_, index) => index !== indexToRemove);
    setFolders(next);
    setErrorMessage(null);
    if (!nameEdited()) {
      setProjectName(next[0] ? basenameOfPath(next[0]) : "");
    }
  };

  createEffect(() => {
    if (!dialogRef) {
      return;
    }
    if (battenStore.state.createProjectModalOpen) {
      setFolders([]);
      setProjectName("");
      setNameEdited(false);
      setManualInputOpen(false);
      setManualPathDraft("");
      setErrorMessage(null);
      setSubmitting(false);
      if (!dialogRef.open) {
        dialogRef.showModal();
      }
    } else if (dialogRef.open) {
      dialogRef.close();
    }
  });

  createEffect(() => {
    if (!dialogRef || !battenStore.state.createProjectModalOpen) {
      return;
    }
    const cleanup = attachDialogBackdropDismiss(dialogRef, closeModal);
    onCleanup(cleanup);
  });

  const handleAddFolder = async () => {
    if (submitting()) {
      return;
    }
    setErrorMessage(null);
    const list = folders();
    const lastFolder = list[list.length - 1];
    const outcome = await battenStore.pickFolderPaths({
      initialDirectory: lastFolder,
      multiple: true,
    });
    if (outcome.remoteFallback) {
      setManualInputOpen(true);
      queueMicrotask(() => manualInputRef?.focus());
      return;
    }
    if (!outcome.cancelled && outcome.paths.length > 0) {
      appendFolders(outcome.paths);
    }
  };

  const handleCommitManualFolder = () => {
    const trimmed = manualPathDraft().trim();
    if (!trimmed) {
      return;
    }
    appendFolder(trimmed);
    setManualPathDraft("");
    setManualInputOpen(false);
  };

  const handleSubmit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (submitting() || folders().length === 0) {
      return;
    }
    setSubmitting(true);
    setErrorMessage(null);
    try {
      const result = await battenStore.createProject({
        displayName: projectName(),
        folders: folders(),
      });
      if (!result.ok) {
        setErrorMessage(result.error ?? "Failed to create project.");
        return;
      }
      battenStore.setState("createProjectModalOpen", false);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      aria-labelledby="create-project-modal-title"
      onCancel={(event) => {
        if (submitting()) {
          event.preventDefault();
        }
      }}
      onClose={() => {
        if (!submitting()) {
          battenStore.setState("createProjectModalOpen", false);
        }
      }}
      class="m-auto w-[440px] max-w-[calc(100vw-32px)] rounded-plate bg-surface border border-line shadow-glass p-0 text-fg overflow-hidden"
    >
      <form onSubmit={(event) => void handleSubmit(event)} class="p-4 flex flex-col gap-3.5">
        <div class="flex items-center justify-between gap-3">
          <h1 id="create-project-modal-title" class="text-[15px] font-medium text-fg leading-snug">
            Create Project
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

        <div class="flex items-center gap-3">
          <span class="text-[12.5px] font-medium text-muted shrink-0 w-[64px]">
            Location
          </span>
          <div
            title="Remote SSH hosts coming soon"
            class="flex-1 min-w-0 h-9 rounded-pill bg-surface-2/80 border border-line px-3.5 flex items-center justify-between text-[12.5px] text-fg"
          >
            <span class="truncate">This computer</span>
            <span class="text-[11px] text-subtle shrink-0">Local</span>
          </div>
        </div>

        <div class="flex flex-col gap-1.5">
          <span class="text-[12.5px] font-medium text-muted">Select Folder(s)</span>
          <div class="rounded-control border border-line bg-surface-2/40 overflow-hidden flex flex-col">
            <Show when={folders().length > 0}>
              <div class="max-h-[200px] overflow-y-auto p-1 flex flex-col gap-0.5 batten-scroll-contain">
                <For each={folders()}>
                  {(folderPath, index) => (
                    <div class="h-8 px-2.5 rounded-[7px] bg-surface hover:bg-surface-hover flex items-center gap-2.5 min-w-0 transition-colors">
                      <FolderIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                      <span
                        class="flex-1 min-w-0 truncate text-[13px] text-fg"
                        title={folderPath}
                      >
                        {basenameOfPath(folderPath)}/
                      </span>
                      <Show when={folders().length > 1 && index() === 0}>
                        <span class="text-[11px] text-subtle shrink-0">Primary</span>
                      </Show>
                      <button
                        type="button"
                        aria-label={`Remove ${basenameOfPath(folderPath)}`}
                        disabled={submitting()}
                        onClick={() => removeFolder(index())}
                        class="w-5 h-5 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors shrink-0"
                      >
                        <CloseIcon class="w-3 h-3" />
                      </button>
                    </div>
                  )}
                </For>
              </div>
            </Show>

            <button
              type="button"
              disabled={submitting()}
              onClick={() => void handleAddFolder()}
              class="w-full h-9 bg-surface-2/80 hover:bg-surface-hover text-[12.5px] font-medium text-fg flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
            >
              <PlusIcon class="w-3.5 h-3.5 shrink-0" />
              <span>Add Folder(s)</span>
            </button>
          </div>

          <Show when={manualInputOpen()}>
            <div class="flex items-center gap-1.5 pt-0.5">
              <input
                ref={manualInputRef}
                type="text"
                value={manualPathDraft()}
                onInput={(event) => setManualPathDraft(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    handleCommitManualFolder();
                  }
                }}
                placeholder="Path to project directory"
                class="flex-1 min-w-0 h-8 rounded-control border border-line bg-surface px-2.5 font-mono text-[12px] text-fg focus:outline-none focus:border-fg"
              />
              <button
                type="button"
                onClick={handleCommitManualFolder}
                class="h-8 rounded-pill bg-surface-2 hover:bg-surface-hover px-3 text-[12px] font-medium text-fg transition-colors shrink-0"
              >
                Add
              </button>
            </div>
          </Show>
        </div>

        <Show when={folders().length > 0}>
          <div class="flex flex-col gap-1">
            <label for="create-project-name" class="text-[12.5px] font-medium text-muted">
              Project name
            </label>
            <input
              id="create-project-name"
              type="text"
              value={projectName()}
              onInput={(event) => {
                setNameEdited(true);
                setProjectName(event.currentTarget.value);
              }}
              placeholder={basenameOfPath(folders()[0] ?? "")}
              class="h-9 rounded-control border border-line bg-surface px-3 text-[13px] text-fg focus:outline-none focus:border-fg"
            />
          </div>
        </Show>

        <Show when={errorMessage()}>
          {(message) => (
            <p class="m-0 text-[12px] text-bad leading-snug">{message()}</p>
          )}
        </Show>

        <div class="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={submitting()}
            onClick={() => closeModal()}
            class="rounded-pill bg-surface-2 hover:bg-surface-hover px-3.5 py-1.5 text-[12.5px] font-medium text-fg transition-colors disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting() || folders().length === 0}
            class="rounded-pill bg-action text-action-fg px-4 py-1.5 text-[12.5px] font-medium hover:opacity-90 transition-opacity disabled:opacity-40"
          >
            {submitting() ? "Creating..." : "Create Project"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
