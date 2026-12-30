import { Show } from "solid-js";
import type { ContextMenuState } from "../../../lib/types";
import { battenStore } from "../../../state/store";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  CopyIcon,
  ExternalIcon,
  FolderIcon,
  PinIcon,
  PlusIcon,
  RetryIcon,
  UndoIcon,
} from "../../Icons";
import { getPlatformRevealLabel } from "../shared";

export function InspectorTabContextMenu(props: {
  menu: ContextMenuState;
  closeMenu: () => void;
  copyText: (value: string, toastLabel: string) => void;
}) {
  const isEmptyStrip = () => Boolean(props.menu.inspectorTabEmptyStrip);
  const tabId = () => props.menu.inspectorTabId ?? "";
  const tabKind = () => props.menu.inspectorTabKind;
  const tabPinned = () => Boolean(props.menu.inspectorTabPinned);
  const tabFilePath = () => props.menu.inspectorTabFilePath ?? "";
  const canCloseOthers = () => Boolean(props.menu.inspectorTabCanCloseOthers);
  const canCloseRight = () => Boolean(props.menu.inspectorTabCanCloseRight);
  const canMoveLeft = () => Boolean(props.menu.inspectorTabCanMoveLeft);
  const canMoveRight = () => Boolean(props.menu.inspectorTabCanMoveRight);
  const hasClosedHistory = () => battenStore.state.closedInspectorTabs.length > 0;
  const revealLabel = getPlatformRevealLabel();

  return (
    <Show
      when={!isEmptyStrip() && tabId()}
      fallback={
        <>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              props.closeMenu();
              battenStore.openInspectorNewTab();
            }}
            class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
          >
            <PlusIcon class="w-3.5 h-3.5 text-muted shrink-0" />
            <span>New Tab</span>
          </button>
          <Show when={hasClosedHistory()}>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                props.closeMenu();
                battenStore.reopenClosedInspectorTab();
              }}
              class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
            >
              <UndoIcon class="w-3.5 h-3.5 text-muted shrink-0" />
              <span>Reopen Closed Tab</span>
            </button>
          </Show>
          <div class="bg-surface-2/45 rounded-control p-0.5 flex flex-col gap-0.5 mt-0.5">
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                props.closeMenu();
                battenStore.resetInspectorTabs();
              }}
              class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-hover flex items-center gap-2 text-left text-fg"
            >
              <RetryIcon class="w-3.5 h-3.5 text-muted shrink-0" />
              <span>Reset Default Tabs</span>
            </button>
          </div>
        </>
      }
    >
      <Show when={tabKind() !== "new-tab"}>
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            props.closeMenu();
            void battenStore.reloadInspectorTab(tabId());
          }}
          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
        >
          <RetryIcon class="w-3.5 h-3.5 text-muted shrink-0" />
          <span>Reload Tab</span>
        </button>
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            props.closeMenu();
            battenStore.togglePinInspectorTab(tabId());
          }}
          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
        >
          <PinIcon class="w-3.5 h-3.5 text-muted shrink-0" />
          <span>{tabPinned() ? "Unpin Tab" : "Pin Tab"}</span>
        </button>
        <button
          type="button"
          role="menuitem"
          disabled={!canMoveLeft()}
          onClick={() => {
            props.closeMenu();
            battenStore.moveInspectorTab(tabId(), -1);
          }}
          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 disabled:opacity-40 disabled:pointer-events-none flex items-center gap-2 text-left text-fg"
        >
          <ChevronLeftIcon class="w-3.5 h-3.5 text-muted shrink-0" />
          <span>Move Left</span>
        </button>
        <button
          type="button"
          role="menuitem"
          disabled={!canMoveRight()}
          onClick={() => {
            props.closeMenu();
            battenStore.moveInspectorTab(tabId(), 1);
          }}
          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 disabled:opacity-40 disabled:pointer-events-none flex items-center gap-2 text-left text-fg"
        >
          <ChevronRightIcon class="w-3.5 h-3.5 text-muted shrink-0" />
          <span>Move Right</span>
        </button>
      </Show>
      <Show when={tabKind() === "file" && tabFilePath()}>
        <div class="bg-surface-2/45 rounded-control p-0.5 flex flex-col gap-0.5 mt-0.5">
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              props.closeMenu();
              void battenStore.triggerRevealFile(tabFilePath(), "reveal");
            }}
            class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-hover flex items-center gap-2 text-left text-fg"
          >
            <FolderIcon class="w-3.5 h-3.5 text-muted shrink-0" />
            <span>{revealLabel}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              props.closeMenu();
              void battenStore.triggerRevealFile(tabFilePath(), "open");
            }}
            class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-hover flex items-center gap-2 text-left text-fg"
          >
            <ExternalIcon class="w-3.5 h-3.5 text-muted shrink-0" />
            <span>Open in Default App</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => props.copyText(tabFilePath(), "Copied path")}
            class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-hover flex items-center gap-2 text-left text-fg"
          >
            <CopyIcon class="w-3.5 h-3.5 text-muted shrink-0" />
            <span>Copy Path</span>
          </button>
        </div>
      </Show>
      <div class="bg-surface-2/45 rounded-control p-0.5 flex flex-col gap-0.5 mt-0.5">
        <button
          type="button"
          role="menuitem"
          disabled={tabPinned()}
          onClick={() => {
            props.closeMenu();
            battenStore.closeInspectorTab(tabId());
          }}
          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-hover disabled:opacity-40 disabled:pointer-events-none flex items-center gap-2 text-left text-fg"
        >
          <CloseIcon class="w-3.5 h-3.5 text-muted shrink-0" />
          <span>Close Tab</span>
        </button>
        <button
          type="button"
          role="menuitem"
          disabled={!canCloseOthers()}
          onClick={() => {
            props.closeMenu();
            battenStore.closeOtherInspectorTabs(tabId());
          }}
          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-hover disabled:opacity-40 disabled:pointer-events-none flex items-center gap-2 text-left text-fg"
        >
          <span class="w-3.5 shrink-0" />
          <span>Close Other Tabs</span>
        </button>
        <button
          type="button"
          role="menuitem"
          disabled={!canCloseRight()}
          onClick={() => {
            props.closeMenu();
            battenStore.closeInspectorTabsToRight(tabId());
          }}
          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-hover disabled:opacity-40 disabled:pointer-events-none flex items-center gap-2 text-left text-fg"
        >
          <span class="w-3.5 shrink-0" />
          <span>Close Tabs to the Right</span>
        </button>
        <Show when={hasClosedHistory()}>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              props.closeMenu();
              battenStore.reopenClosedInspectorTab();
            }}
            class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-hover flex items-center gap-2 text-left text-fg"
          >
            <UndoIcon class="w-3.5 h-3.5 text-muted shrink-0" />
            <span>Reopen Closed Tab</span>
          </button>
        </Show>
      </div>
    </Show>
  );
}
