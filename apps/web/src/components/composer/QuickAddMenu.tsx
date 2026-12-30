import { createEffect, onCleanup, Show } from "solid-js";
import { attachDismissHandlers } from "../../lib/dismiss";
import { battenStore } from "../../state/store";
import {
  AtSignIcon,
  FolderIcon,
  PaperclipIcon,
  PlugIcon,
  PlusIcon,
  SlashSquareIcon,
} from "../Icons";

export function QuickAddMenu(props: {
  placement: "top" | "bottom";
  popoverPlacementClass: () => string;
  mcpServerCount: () => number;
  onBeforeOpen: () => void;
  onAttachFiles: () => void;
  onPickFolder: () => void;
  onInsertTrigger: (symbol: "@" | "/") => void;
}) {
  let quickAddButtonRef: HTMLButtonElement | undefined;
  let quickAddMenuRef: HTMLDivElement | undefined;

  createEffect(() => {
    if (!battenStore.state.quickAddOpen) {
      return;
    }
    const cleanup = attachDismissHandlers(
      () => [quickAddButtonRef, quickAddMenuRef],
      () => battenStore.setState("quickAddOpen", false),
    );
    onCleanup(cleanup);
  });

  return (
    <div class="flex items-center gap-1.5 relative shrink-0">
      <button
        ref={quickAddButtonRef}
        type="button"
        aria-label="Add context"
        title="Add context (files, folders, mentions, actions)"
        aria-expanded={battenStore.state.quickAddOpen}
        onClick={() => {
          const next = !battenStore.state.quickAddOpen;
          props.onBeforeOpen();
          battenStore.closeAllPopovers(next ? "quickAdd" : undefined);
          battenStore.setState("quickAddOpen", next);
        }}
        class="w-7 h-7 rounded-pill bg-surface-2 hover:bg-surface-hover text-fg flex items-center justify-center transition-colors"
      >
        <PlusIcon class="w-4 h-4" />
      </button>

      <Show when={battenStore.state.quickAddOpen}>
        <div
          ref={quickAddMenuRef}
          class={`absolute left-0 z-40 w-[196px] rounded-card bg-surface/97 backdrop-blur-[16px] border border-glass-border ring-1 ring-glass-ring shadow-glass p-1 flex flex-col gap-0.5 overflow-y-auto ${
            props.placement === "bottom" ? "max-h-[240px]" : "max-h-[min(360px,calc(60dvh-56px))]"
          } ${props.popoverPlacementClass()}`}
        >
          <div class="px-2 py-1 text-[11px] font-medium text-subtle">Add Context</div>
          <button
            type="button"
            title="Attach files or images"
            onClick={() => {
              battenStore.setState("quickAddOpen", false);
              props.onAttachFiles();
            }}
            class="w-full px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-[12px] leading-[1.25] text-fg transition-colors text-left"
          >
            <PaperclipIcon class="w-3.5 h-3.5 text-muted shrink-0" />
            <span>Files</span>
          </button>
          <button
            type="button"
            title="Reference a folder path"
            onClick={() => props.onPickFolder()}
            class="w-full px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-[12px] leading-[1.25] text-fg transition-colors text-left"
          >
            <FolderIcon class="w-3.5 h-3.5 text-muted shrink-0" />
            <span>Folder</span>
          </button>
          <button
            type="button"
            title="Mention workspace files, threads, or MCP servers (@)"
            onClick={() => props.onInsertTrigger("@")}
            class="w-full px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-[12px] leading-[1.25] text-fg transition-colors text-left"
          >
            <AtSignIcon class="w-3.5 h-3.5 text-muted shrink-0" />
            <span>Mentions</span>
          </button>
          <button
            type="button"
            title="Insert a slash action or skill (/)"
            onClick={() => props.onInsertTrigger("/")}
            class="w-full px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-[12px] leading-[1.25] text-fg transition-colors text-left"
          >
            <SlashSquareIcon class="w-3.5 h-3.5 text-muted shrink-0" />
            <span>Actions</span>
          </button>

          <div class="pt-0.5 mt-0.5">
            <button
              type="button"
              title="Manage MCP servers and tools in Settings"
              onClick={() => {
                battenStore.setState("quickAddOpen", false);
                battenStore.openSettings("mcp");
              }}
              class="w-full px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center justify-between gap-2 text-[12px] leading-[1.25] text-fg transition-colors text-left"
            >
              <span class="flex items-center gap-2 min-w-0">
                <PlugIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                <span>MCP &amp; Tools</span>
              </span>
              <Show when={props.mcpServerCount() > 0}>
                <span class="font-mono text-[11px] text-subtle tabular-nums">
                  {props.mcpServerCount()}
                </span>
              </Show>
            </button>
          </div>
        </div>
      </Show>
    </div>
  );
}
