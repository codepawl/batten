import { Show } from "solid-js";
import { resolveProjectDisplayDirectory, type ContextMenuState } from "../../../lib/types";
import { basenameOfPath, battenStore } from "../../../state/store";
import {
  CopyIcon,
  FolderIcon,
  PinIcon,
  SettingsIcon,
  TerminalIcon,
  TrashIcon,
} from "../../Icons";

export function ProjectContextMenu(props: {
  menu: ContextMenuState;
  closeMenu: () => void;
  copyText: (value: string, toastLabel: string) => void;
}) {
  const projectKey = () => props.menu.projectKey ?? "";
  const displayProjectDir = () =>
    props.menu.projectDirectory
      ? resolveProjectDisplayDirectory(props.menu.projectDirectory)
      : "";
  const projectLabel = () =>
    props.menu.projectLabel ??
    (props.menu.isGeneral
      ? "General"
      : displayProjectDir()
        ? basenameOfPath(displayProjectDir())
        : "Project");
  const isPinned = () =>
    projectKey().length > 0 && battenStore.state.pinnedProjectKeys.includes(projectKey());
  const latestProjectThread = () =>
    battenStore.state.threads.find((thread) => {
      if (thread.archived) {
        return false;
      }
      if (props.menu.isGeneral || projectKey() === "__general__") {
        return battenStore.isScratchDirectory(thread.workingDirectory);
      }
      return (
        !battenStore.isScratchDirectory(thread.workingDirectory) &&
        resolveProjectDisplayDirectory(thread.workingDirectory)
          .replaceAll("\\", "/")
          .replace(/\/+$/, "")
          .toLowerCase() ===
          projectKey().replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase()
      );
    }) ?? null;

  return (
    <>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          props.closeMenu();
          const key = projectKey();
          if (key) {
            battenStore.togglePinProject(key);
          }
        }}
        class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
      >
        <PinIcon class="w-3.5 h-3.5 text-muted shrink-0" />
        <span>{isPinned() ? "Unpin Project" : "Pin Project"}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => props.copyText(projectLabel(), "Copied project name")}
        class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
      >
        <CopyIcon class="w-3.5 h-3.5 text-muted shrink-0" />
        <span>Copy Project Name</span>
      </button>
      <Show when={!props.menu.isGeneral && props.menu.projectDirectory}>
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            props.closeMenu();
            battenStore.openProjectSettings(props.menu.projectDirectory!);
          }}
          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
        >
          <SettingsIcon class="w-3.5 h-3.5 text-muted shrink-0" />
          <span>Project settings</span>
        </button>
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            props.closeMenu();
            void battenStore.triggerOpenFolderPath(props.menu.projectDirectory!);
          }}
          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
        >
          <FolderIcon class="w-3.5 h-3.5 text-muted shrink-0" />
          <span>Show in File Explorer</span>
        </button>
        <Show when={latestProjectThread()}>
          {(targetThread) => (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                props.closeMenu();
                void battenStore.openThread(targetThread().id).then(() => {
                  battenStore.setState("terminalOpen", true);
                });
              }}
              class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
            >
              <TerminalIcon class="w-3.5 h-3.5 text-muted shrink-0" />
              <span>Open Terminal</span>
            </button>
          )}
        </Show>
      </Show>
      <div class="bg-surface-2/45 rounded-control p-0.5 mt-0.5">
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            props.closeMenu();
            const key = projectKey();
            if (key) {
              battenStore.confirmArchiveProject(key, projectLabel());
            }
          }}
          class="w-full px-2 py-1 min-h-[26px] rounded-control hover:bg-bad/10 flex items-center gap-2 text-left text-bad font-medium"
        >
          <TrashIcon class="w-3.5 h-3.5 shrink-0" />
          <span>Archive Project</span>
        </button>
      </div>
    </>
  );
}
