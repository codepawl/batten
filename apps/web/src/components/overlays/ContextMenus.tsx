import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import { acquireOverlayDragLock } from "../../lib/dismiss";
import { battenStore } from "../../state/store";
import { FileContextMenu } from "./context-menus/FileContextMenu";
import { InspectorTabContextMenu } from "./context-menus/InspectorTabContextMenu";
import { MessageContextMenu } from "./context-menus/MessageContextMenu";
import { ProjectContextMenu } from "./context-menus/ProjectContextMenu";
import { ThreadContextMenu } from "./context-menus/ThreadContextMenu";
import { readCssZoom } from "./shared";

export function ContextMenus() {
  const menu = () => battenStore.state.contextMenu;
  const [menuSize, setMenuSize] = createSignal<{ width: number; height: number }>({
    width: 220,
    height: 168,
  });
  let menuContainerElement: HTMLDivElement | undefined;
  const closeMenu = () => {
    battenStore.setState("contextMenu", null);
  };

  createEffect(() => {
    const activeMenu = menu();
    if (!activeMenu) {
      return;
    }
    queueMicrotask(() => {
      if (!menuContainerElement) {
        return;
      }
      const measuredWidth = menuContainerElement.offsetWidth || 220;
      const measuredHeight = menuContainerElement.offsetHeight || 168;
      setMenuSize({ width: measuredWidth, height: measuredHeight });
    });
    const releaseDragLock = acquireOverlayDragLock();
    const handleKeyDown = (event: KeyboardEvent) => {
      const lowered = event.key.toLowerCase();
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const items = Array.from(
          menuContainerElement?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [],
        );
        if (items.length === 0) {
          return;
        }
        event.preventDefault();
        const activeIndex = items.indexOf(document.activeElement as HTMLButtonElement);
        const delta = event.key === "ArrowDown" ? 1 : -1;
        const nextIndex = activeIndex < 0
          ? (delta > 0 ? 0 : items.length - 1)
          : (activeIndex + delta + items.length) % items.length;
        items[nextIndex]?.focus();
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeMenu();
        return;
      }
      if (activeMenu.kind === "thread" && activeMenu.threadId) {
        const thread = battenStore.state.threads.find(
          (entry) => entry.id === activeMenu.threadId,
        );
        if (lowered === "p") {
          event.preventDefault();
          closeMenu();
          void battenStore.handleThreadPatch(activeMenu.threadId, { pinned: !thread?.pinned });
        } else if (lowered === "r") {
          event.preventDefault();
          closeMenu();
          battenStore.setState("renameModal", {
            threadId: activeMenu.threadId,
            currentTitle: thread?.title ?? "",
          });
        } else if (lowered === "a") {
          event.preventDefault();
          closeMenu();
          void battenStore.handleThreadPatch(activeMenu.threadId, { archived: true });
        }
        return;
      }
      if (activeMenu.kind === "project") {
        if (lowered === "o" && !activeMenu.isGeneral && activeMenu.projectDirectory) {
          event.preventDefault();
          closeMenu();
          void battenStore.triggerOpenFolderPath(activeMenu.projectDirectory);
        }
      }
    };
    const handleBlur = () => closeMenu();
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("blur", handleBlur);
    onCleanup(() => {
      releaseDragLock();
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("blur", handleBlur);
    });
  });

  return (
    <Show when={menu()}>
      {(current) => {
        const edgeMargin = 8;
        const toCssPx = (visualPx: number) => visualPx / readCssZoom();
        const viewportWidthCss = () => window.innerWidth / readCssZoom();
        const viewportHeightCss = () => window.innerHeight / readCssZoom();
        const menuLeft = () => {
          const { width } = menuSize();
          const viewWidth = viewportWidthCss();
          const anchor = current().anchorRect;
          if (anchor && current().x >= anchor.right) {
            const rightCandidate = toCssPx(anchor.right) + 4;
            if (rightCandidate + width <= viewWidth - edgeMargin) {
              return rightCandidate;
            }
            return Math.max(edgeMargin, toCssPx(anchor.left) - 4 - width);
          }
          const cursorX = toCssPx(current().x);
          if (!anchor && cursorX + width > viewWidth - edgeMargin) {
            return Math.max(edgeMargin, cursorX - width);
          }
          return Math.max(edgeMargin, Math.min(cursorX, viewWidth - width - edgeMargin));
        };
        const menuTop = () => {
          const { height } = menuSize();
          const viewHeight = viewportHeightCss();
          const bottomReserve = current().kind === "message" ? 112 : edgeMargin;
          const anchor = current().anchorRect;
          if (anchor && current().y >= anchor.bottom) {
            const belowCandidate = toCssPx(anchor.bottom) + 6;
            if (belowCandidate + height <= viewHeight - bottomReserve) {
              return belowCandidate;
            }
            return Math.max(edgeMargin, toCssPx(anchor.top) - 6 - height);
          }
          const cursorY = toCssPx(current().y);
          if (!anchor && cursorY + height > viewHeight - bottomReserve) {
            return Math.max(edgeMargin, cursorY - height);
          }
          return Math.max(edgeMargin, Math.min(cursorY, viewHeight - height - bottomReserve));
        };
        const positionStyle = () => ({
          left: `${Math.round(menuLeft())}px`,
          top: `${Math.round(menuTop())}px`,
        });
        const submenuFlipLeft = () => menuLeft() + menuSize().width + 176 > viewportWidthCss() - 8;
        const copyText = (value: string, toastLabel: string) => {
          closeMenu();
          void navigator.clipboard?.writeText(value);
          battenStore.showToast(toastLabel);
        };

        return (
          <div
            class="fixed inset-0 z-50"
            onPointerDown={() => closeMenu()}
            onClick={() => closeMenu()}
            onContextMenu={(event) => {
              event.preventDefault();
              closeMenu();
            }}
          >
            <div
              ref={(element) => {
                menuContainerElement = element;
                queueMicrotask(() => {
                  if (!menuContainerElement) {
                    return;
                  }
                  setMenuSize({
                    width: menuContainerElement.offsetWidth || 186,
                    height: menuContainerElement.offsetHeight || 168,
                  });
                });
              }}
              role="menu"
              style={positionStyle()}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
              class="fixed w-[186px] rounded-card bg-surface border border-glass-border ring-1 ring-glass-ring shadow-glass p-1 flex flex-col gap-0.5 text-[12px] leading-[1.25]"
            >
              <Show when={current().kind === "thread" && current().threadId}>
                <ThreadContextMenu
                  menu={current()}
                  submenuFlipLeft={submenuFlipLeft()}
                  closeMenu={closeMenu}
                  copyText={copyText}
                />
              </Show>

              <Show when={current().kind === "project"}>
                <ProjectContextMenu
                  menu={current()}
                  closeMenu={closeMenu}
                  copyText={copyText}
                />
              </Show>

              <Show when={current().kind === "message" && current().messageNodeId}>
                <MessageContextMenu
                  menu={current()}
                  closeMenu={closeMenu}
                  copyText={copyText}
                />
              </Show>

              <Show when={current().kind === "file" && current().filePath}>
                <FileContextMenu
                  menu={current()}
                  closeMenu={closeMenu}
                  copyText={copyText}
                />
              </Show>

              <Show when={current().kind === "inspector-tab"}>
                <InspectorTabContextMenu
                  menu={current()}
                  closeMenu={closeMenu}
                  copyText={copyText}
                />
              </Show>
            </div>
          </div>
        );
      }}
    </Show>
  );
}
