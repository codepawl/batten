import { createSignal, Show } from "solid-js";
import { exportThread } from "../../../lib/api";
import { resolveProjectDisplayDirectory, type ContextMenuState } from "../../../lib/types";
import { basenameOfPath, battenStore } from "../../../state/store";
import {
  ArchiveIcon,
  ChatIcon,
  ChevronRightIcon,
  CopyIcon,
  EditIcon,
  ExportIcon,
  ForkIcon,
  MoveFolderIcon,
  PinIcon,
  StopCircleIcon,
  TrashIcon,
} from "../../Icons";

export function ThreadContextMenu(props: {
  menu: ContextMenuState;
  submenuFlipLeft: boolean;
  closeMenu: () => void;
  copyText: (value: string, toastLabel: string) => void;
}) {
  const [copySubmenuOpen, setCopySubmenuOpen] = createSignal(false);
  const [exportSubmenuOpen, setExportSubmenuOpen] = createSignal(false);
  const [forkSubmenuOpen, setForkSubmenuOpen] = createSignal(false);

  const threadId = () => props.menu.threadId!;
  const thread = () => battenStore.state.threads.find((entry) => entry.id === threadId());
  const isGeneral = () => {
    const active = thread();
    return active
      ? battenStore.isScratchDirectory(active.workingDirectory)
      : Boolean(props.menu.isGeneral);
  };
  const displayProjectDir = () => {
    const active = thread();
    if (active) {
      return resolveProjectDisplayDirectory(active.workingDirectory);
    }
    return props.menu.projectDirectory
      ? resolveProjectDisplayDirectory(props.menu.projectDirectory)
      : "";
  };
  const projectKey = () => (isGeneral() ? "__general__" : displayProjectDir());
  const projectLabel = () => {
    if (isGeneral()) {
      return "General";
    }
    const dir = displayProjectDir();
    return dir ? basenameOfPath(dir) : props.menu.projectLabel ?? "";
  };
  const isProjectPinned = () => {
    const key = projectKey();
    return key.length > 0 && battenStore.state.pinnedProjectKeys.includes(key);
  };
  const isMarkedUnread = () => battenStore.state.threadStatusById[threadId()] === "done";
  const isRunning = () =>
    battenStore.state.streamingTurn?.threadId === threadId() ||
    Boolean(battenStore.state.runningThreadIds[threadId()]);

  const downloadExport = async (targetThreadId: string, format: "md" | "jsonl") => {
    props.closeMenu();
    try {
      const content = await exportThread(targetThreadId, format);
      const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${targetThreadId}.${format}`;
      link.click();
      URL.revokeObjectURL(url);
      battenStore.showToast(`Exported .${format}`);
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : "Export failed");
    }
  };

  return (
    <>
      <div class="flex flex-col gap-0.5">
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            props.closeMenu();
            battenStore.setState("renameModal", {
              threadId: threadId(),
              currentTitle: thread()?.title ?? "",
            });
          }}
          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
        >
          <EditIcon class="w-3.5 h-3.5 text-muted shrink-0" />
          <span>Rename</span>
        </button>
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            props.closeMenu();
            void battenStore.handleThreadPatch(threadId(), { pinned: !thread()?.pinned });
          }}
          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
        >
          <PinIcon class="w-3.5 h-3.5 text-muted shrink-0" />
          <span>{thread()?.pinned ? "Unpin Conversation" : "Pin Conversation"}</span>
        </button>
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
          <span>{isProjectPinned() ? "Unpin Project" : "Pin Entire Project"}</span>
        </button>
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            props.closeMenu();
            battenStore.toggleThreadUnread(threadId());
          }}
          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
        >
          <ChatIcon class="w-3.5 h-3.5 text-muted shrink-0" />
          <span>{isMarkedUnread() ? "Mark Read" : "Mark Unread"}</span>
        </button>
      </div>

      <div class="flex flex-col gap-0.5 pt-0.5">
        <div
          class="relative"
          onMouseEnter={() => {
            setExportSubmenuOpen(false);
            setForkSubmenuOpen(false);
            setCopySubmenuOpen(true);
          }}
          onMouseLeave={() => setCopySubmenuOpen(false)}
        >
          <button
            type="button"
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={copySubmenuOpen()}
            onClick={() => {
              setExportSubmenuOpen(false);
              setForkSubmenuOpen(false);
              setCopySubmenuOpen(!copySubmenuOpen());
            }}
            class={`w-full px-2 py-1 min-h-[26px] rounded-control flex items-center justify-between text-left text-fg transition-colors ${
              copySubmenuOpen() ? "bg-surface-2" : "hover:bg-surface-2"
            }`}
          >
            <span class="flex items-center gap-2">
              <CopyIcon class="w-3.5 h-3.5 text-muted shrink-0" />
              <span>Copy</span>
            </span>
            <ChevronRightIcon class="w-3 h-3 text-muted shrink-0" />
          </button>
          <Show when={copySubmenuOpen()}>
            <div
              class={`absolute top-0 z-10 ${
                props.submenuFlipLeft ? "right-full pr-2" : "left-full pl-2"
              }`}
            >
              <div
                role="menu"
                class="w-[164px] rounded-card bg-surface border border-glass-border ring-1 ring-glass-ring shadow-glass p-1 flex flex-col gap-0.5 text-[12px] leading-[1.25]"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => props.copyText(thread()?.title ?? "", "Copied conversation name")}
                  class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 text-left text-fg"
                >
                  Conversation Name
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => props.copyText(threadId(), "Copied conversation ID")}
                  class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 text-left text-fg"
                >
                  Conversation ID
                </button>
                <Show when={!isGeneral()}>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => props.copyText(projectLabel(), "Copied project name")}
                    class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 text-left text-fg"
                  >
                    Project Name
                  </button>
                </Show>
                <Show when={!isGeneral() && displayProjectDir()}>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => props.copyText(displayProjectDir(), "Copied project path")}
                    class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 text-left text-fg"
                  >
                    Project Path
                  </button>
                </Show>
              </div>
            </div>
          </Show>
        </div>

        <div
          class="relative"
          onMouseEnter={() => {
            setCopySubmenuOpen(false);
            setForkSubmenuOpen(false);
            setExportSubmenuOpen(true);
          }}
          onMouseLeave={() => setExportSubmenuOpen(false)}
        >
          <button
            type="button"
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={exportSubmenuOpen()}
            onClick={() => {
              setCopySubmenuOpen(false);
              setForkSubmenuOpen(false);
              setExportSubmenuOpen(!exportSubmenuOpen());
            }}
            class={`w-full px-2 py-1 min-h-[26px] rounded-control flex items-center justify-between text-left text-fg transition-colors ${
              exportSubmenuOpen() ? "bg-surface-2" : "hover:bg-surface-2"
            }`}
          >
            <span class="flex items-center gap-2">
              <ExportIcon class="w-3.5 h-3.5 text-muted shrink-0" />
              <span>Export</span>
            </span>
            <ChevronRightIcon class="w-3 h-3 text-muted shrink-0" />
          </button>
          <Show when={exportSubmenuOpen()}>
            <div
              class={`absolute top-0 z-10 ${
                props.submenuFlipLeft ? "right-full pr-2" : "left-full pl-2"
              }`}
            >
              <div
                role="menu"
                class="w-[164px] rounded-card bg-surface border border-glass-border ring-1 ring-glass-ring shadow-glass p-1 flex flex-col gap-0.5 text-[12px] leading-[1.25]"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void downloadExport(threadId(), "md")}
                  class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 text-left text-fg"
                >
                  Export Markdown
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void downloadExport(threadId(), "jsonl")}
                  class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 text-left text-fg"
                >
                  Export JSONL
                </button>
              </div>
            </div>
          </Show>
        </div>

        <div
          class="relative"
          onMouseEnter={() => {
            setCopySubmenuOpen(false);
            setExportSubmenuOpen(false);
            setForkSubmenuOpen(true);
          }}
          onMouseLeave={() => setForkSubmenuOpen(false)}
        >
          <button
            type="button"
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={forkSubmenuOpen()}
            onClick={() => {
              setCopySubmenuOpen(false);
              setExportSubmenuOpen(false);
              setForkSubmenuOpen(!forkSubmenuOpen());
            }}
            class="w-full px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center justify-between text-left text-fg transition-colors"
          >
            <span class="flex items-center gap-2">
              <ForkIcon class="w-3.5 h-3.5 text-muted shrink-0" />
              <span>Fork</span>
            </span>
            <ChevronRightIcon class="w-3 h-3 text-muted shrink-0" />
          </button>
          <Show when={forkSubmenuOpen()}>
            <div
              class={`absolute top-0 z-10 ${
                props.submenuFlipLeft ? "right-full pr-2" : "left-full pl-2"
              }`}
            >
              <div
                role="menu"
                class="w-[184px] rounded-card bg-surface border border-glass-border ring-1 ring-glass-ring shadow-glass p-1 flex flex-col gap-0.5 text-[12px] leading-[1.25] whitespace-nowrap"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    props.closeMenu();
                    void battenStore.handleQuickFork({
                      threadId: threadId(),
                      workspaceMode: "current",
                    });
                  }}
                  class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 text-left text-fg transition-colors"
                >
                  Fork in Current Folder
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={isGeneral()}
                  title={
                    isGeneral()
                      ? "Requires a Git repository"
                      : "Creates a separate Git worktree so file edits stay isolated."
                  }
                  onClick={() => {
                    props.closeMenu();
                    void battenStore.handleQuickFork({
                      threadId: threadId(),
                      workspaceMode: "auto-worktree",
                    });
                  }}
                  class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 disabled:opacity-45 disabled:hover:bg-transparent disabled:cursor-not-allowed text-left text-fg transition-colors"
                >
                  Fork in New Git Worktree
                </button>
              </div>
            </div>
          </Show>
        </div>
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            props.closeMenu();
            void battenStore.moveThreadToPickedFolder(threadId());
          }}
          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
        >
          <MoveFolderIcon class="w-3.5 h-3.5 text-muted shrink-0" />
          <span>Move to Project</span>
        </button>
      </div>

      <div class="bg-surface-2/45 rounded-control p-0.5 flex flex-col gap-0.5 mt-0.5">
        <Show when={isRunning()}>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              props.closeMenu();
              void battenStore.stopThreadTurn(threadId());
            }}
            class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-hover flex items-center gap-2 text-left text-fg"
          >
            <StopCircleIcon class="w-3.5 h-3.5 text-muted shrink-0" />
            <span>Stop</span>
          </button>
        </Show>
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            props.closeMenu();
            void battenStore.handleThreadPatch(threadId(), { archived: true });
          }}
          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-hover flex items-center gap-2 text-left text-fg"
        >
          <ArchiveIcon class="w-3.5 h-3.5 text-muted shrink-0" />
          <span>Archive</span>
        </button>
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            props.closeMenu();
            battenStore.confirmDeleteThread(threadId());
          }}
          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-bad/10 flex items-center gap-2 text-left text-bad font-medium"
        >
          <TrashIcon class="w-3.5 h-3.5 shrink-0" />
          <span>Delete</span>
        </button>
      </div>
    </>
  );
}
