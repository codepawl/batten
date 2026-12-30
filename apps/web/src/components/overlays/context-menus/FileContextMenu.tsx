import { Show } from "solid-js";
import type { ContextMenuState } from "../../../lib/types";
import { battenStore } from "../../../state/store";
import { CopyIcon, ExternalIcon, EyeIcon, FolderIcon } from "../../Icons";
import { getPlatformRevealLabel } from "../shared";

export function FileContextMenu(props: {
  menu: ContextMenuState;
  closeMenu: () => void;
  copyText: (value: string, toastLabel: string) => void;
}) {
  const filePath = () => props.menu.filePath!;
  const fileLine = () => props.menu.fileLine ?? null;
  const fileLineEnd = () => props.menu.fileLineEnd ?? null;
  const relativePath = () => {
    const activeThread = battenStore.state.threads.find(
      (thread) => thread.id === (props.menu.threadId ?? battenStore.state.activeThreadId),
    );
    const workingDir =
      activeThread?.workingDirectory?.replaceAll("\\", "/").replace(/\/+$/, "") ?? "";
    const normalizedFile = filePath().replaceAll("\\", "/");
    const isInsideWorkspace = Boolean(
      workingDir && normalizedFile.toLowerCase().startsWith(`${workingDir.toLowerCase()}/`),
    );
    return isInsideWorkspace ? normalizedFile.slice(workingDir.length + 1) : null;
  };
  const revealLabel = getPlatformRevealLabel();

  return (
    <>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          props.closeMenu();
          void battenStore.openFileLink(filePath(), {
            line: fileLine(),
            lineEnd: fileLineEnd(),
            threadId: props.menu.threadId,
          });
        }}
        class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
      >
        <EyeIcon class="w-3.5 h-3.5 text-muted shrink-0" />
        <span>Open in Side Panel</span>
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          props.closeMenu();
          void battenStore.triggerRevealFile(filePath(), "reveal");
        }}
        class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
      >
        <FolderIcon class="w-3.5 h-3.5 text-muted shrink-0" />
        <span>{revealLabel}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          props.closeMenu();
          void battenStore.triggerRevealFile(filePath(), "open");
        }}
        class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
      >
        <ExternalIcon class="w-3.5 h-3.5 text-muted shrink-0" />
        <span>Open in Default App</span>
      </button>
      <div class="bg-surface-2/45 rounded-control p-0.5 flex flex-col gap-0.5 mt-0.5">
        <button
          type="button"
          role="menuitem"
          onClick={() => props.copyText(filePath(), "Copied path")}
          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
        >
          <CopyIcon class="w-3.5 h-3.5 text-muted shrink-0" />
          <span>Copy Path</span>
        </button>
        <Show when={relativePath()}>
          {(rel) => (
            <button
              type="button"
              role="menuitem"
              onClick={() => props.copyText(rel(), "Copied relative path")}
              class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
            >
              <CopyIcon class="w-3.5 h-3.5 text-muted shrink-0" />
              <span>Copy Relative Path</span>
            </button>
          )}
        </Show>
      </div>
    </>
  );
}
