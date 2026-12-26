import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  Show,
} from "solid-js";
import { Portal } from "solid-js/web";
import { attachDismissHandlers } from "../lib/dismiss";
import { CheckIcon, ChevronDownIcon } from "./Icons";

export interface SelectOption {
  value: string;
  label: string;
}

const MENU_MAX_HEIGHT_PX = 280;
const MENU_EDGE_GAP_PX = 12;
const MENU_TRIGGER_GAP_PX = 6;
const MENU_MIN_WIDTH_PX = 176;
const MENU_MAX_WIDTH_PX = 340;

export function SelectControl(props: {
  ariaLabel: string;
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  variant?: "pill" | "field";
  align?: "start" | "end";
  class?: string;
}) {
  let triggerRef: HTMLButtonElement | undefined;
  let menuRef: HTMLDivElement | undefined;
  const [open, setOpen] = createSignal(false);
  const [highlightedIndex, setHighlightedIndex] = createSignal(0);
  const [menuStyle, setMenuStyle] = createSignal<Record<string, string>>({});

  const variant = () => props.variant ?? "pill";
  const effectiveAlign = () => props.align ?? (variant() === "pill" ? "end" : "start");
  const selectedIndex = createMemo(() =>
    Math.max(
      0,
      props.options.findIndex((option) => option.value === props.value),
    ),
  );
  const selectedLabel = createMemo(() => {
    const matched = props.options.find((option) => option.value === props.value);
    return matched?.label ?? props.options[0]?.label ?? "";
  });

  const wrapperClass = () =>
    variant() === "field"
      ? `relative inline-flex items-center w-full ${props.class ?? ""}`.trim()
      : `relative inline-flex items-center shrink-0 ${props.class ?? ""}`.trim();

  const triggerClass = () => {
    const base =
      variant() === "field"
        ? "batten-select h-9 w-full rounded-control pl-3 pr-8 text-[12.5px] font-normal cursor-pointer flex items-center justify-between gap-2 text-left"
        : "batten-select h-8 w-full rounded-pill pl-3 pr-8 text-[12.5px] font-medium whitespace-nowrap cursor-pointer flex items-center gap-2 text-left";
    return base;
  };

  const updateMenuPosition = () => {
    if (!triggerRef || typeof window === "undefined") {
      return;
    }
    const rawZoom = Number.parseFloat(document.documentElement.style.zoom || "1");
    const zoom = Number.isFinite(rawZoom) && rawZoom > 0 ? rawZoom : 1;
    const rect = triggerRef.getBoundingClientRect();
    const viewportHeight = window.innerHeight / zoom;
    const viewportWidth = window.innerWidth / zoom;

    const top = rect.top / zoom;
    const bottom = rect.bottom / zoom;
    const left = rect.left / zoom;
    const right = rect.right / zoom;
    const triggerWidth = rect.width / zoom;

    const estimatedMenuHeight = Math.min(
      MENU_MAX_HEIGHT_PX,
      Math.max(48, props.options.length * 32 + 12),
    );
    const spaceBelow = viewportHeight - bottom - MENU_EDGE_GAP_PX - MENU_TRIGGER_GAP_PX;
    const spaceAbove = top - MENU_EDGE_GAP_PX - MENU_TRIGGER_GAP_PX;

    const openUpward = spaceBelow < Math.min(estimatedMenuHeight, 200) && spaceAbove > spaceBelow;
    const availableHeight = Math.max(120, Math.min(MENU_MAX_HEIGHT_PX, openUpward ? spaceAbove : spaceBelow));

    const minWidth = Math.min(
      MENU_MAX_WIDTH_PX,
      Math.max(triggerWidth, MENU_MIN_WIDTH_PX),
    );
    const maxWidth = Math.min(MENU_MAX_WIDTH_PX, Math.max(160, viewportWidth - MENU_EDGE_GAP_PX * 2));

    const style: Record<string, string> = {
      position: "fixed",
      "z-index": "90",
      "min-width": `${Math.round(minWidth)}px`,
      "max-width": `${Math.round(maxWidth)}px`,
      "max-height": `${Math.round(availableHeight)}px`,
      "overflow-y": "auto",
    };

    if (openUpward) {
      style["bottom"] = `${Math.round(viewportHeight - top + MENU_TRIGGER_GAP_PX)}px`;
      style["top"] = "auto";
    } else {
      style["top"] = `${Math.round(bottom + MENU_TRIGGER_GAP_PX)}px`;
      style["bottom"] = "auto";
    }

    if (effectiveAlign() === "end") {
      const clampedRight = Math.max(MENU_EDGE_GAP_PX, viewportWidth - right);
      style["right"] = `${Math.round(clampedRight)}px`;
      style["left"] = "auto";
    } else {
      const clampedLeft = Math.min(
        Math.max(MENU_EDGE_GAP_PX, left),
        Math.max(MENU_EDGE_GAP_PX, viewportWidth - minWidth - MENU_EDGE_GAP_PX),
      );
      style["left"] = `${Math.round(clampedLeft)}px`;
      style["right"] = "auto";
    }

    setMenuStyle(style);
  };

  const scrollHighlightedIntoView = () => {
    const activeButton = menuRef?.querySelector<HTMLElement>(
      `[data-select-option-index="${highlightedIndex()}"]`,
    );
    activeButton?.scrollIntoView({ block: "nearest" });
  };

  let ignoreOptionPointerHover = false;

  const openMenu = () => {
    ignoreOptionPointerHover = false;
    setHighlightedIndex(selectedIndex());
    updateMenuPosition();
    setOpen(true);
    queueMicrotask(() => {
      scrollHighlightedIntoView();
    });
  };

  const closeMenu = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) {
      triggerRef?.focus();
    }
  };

  const chooseOption = (option: SelectOption) => {
    closeMenu(true);
    if (option.value !== props.value) {
      props.onChange(option.value);
    }
  };

  createEffect(() => {
    if (!open()) {
      return;
    }
    const cleanupDismiss = attachDismissHandlers(
      () => [menuRef, triggerRef],
      () => closeMenu(false),
    );
    const handleRelayout = () => {
      updateMenuPosition();
    };
    window.addEventListener("resize", handleRelayout);
    window.addEventListener("scroll", handleRelayout, true);
    onCleanup(() => {
      cleanupDismiss();
      window.removeEventListener("resize", handleRelayout);
      window.removeEventListener("scroll", handleRelayout, true);
    });
  });

  const handleKeyDown = (event: KeyboardEvent) => {
    const count = props.options.length;
    if (count === 0) {
      return;
    }
    if (!open()) {
      if (
        event.key === "ArrowDown" ||
        event.key === "ArrowUp" ||
        event.key === "Enter" ||
        event.key === " "
      ) {
        event.preventDefault();
        openMenu();
      }
      return;
    }

    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      ignoreOptionPointerHover = true;
      setHighlightedIndex((previous) => (previous + 1) % count);
      queueMicrotask(scrollHighlightedIntoView);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      ignoreOptionPointerHover = true;
      setHighlightedIndex((previous) => (previous - 1 + count) % count);
      queueMicrotask(scrollHighlightedIntoView);
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      ignoreOptionPointerHover = true;
      setHighlightedIndex(0);
      queueMicrotask(scrollHighlightedIntoView);
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      ignoreOptionPointerHover = true;
      setHighlightedIndex(count - 1);
      queueMicrotask(scrollHighlightedIntoView);
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      const option = props.options[highlightedIndex()];
      if (option) {
        chooseOption(option);
      }
      return;
    }
    if (event.key === "Tab") {
      closeMenu(false);
    }
  };

  return (
    <div class={wrapperClass()}>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-label={props.ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open()}
        data-open={open() ? "true" : undefined}
        onPointerDown={(event) => {
          event.currentTarget.dataset.pointerFocus = "true";
        }}
        onKeyDown={(event) => {
          if (event.key === "Tab") {
            delete event.currentTarget.dataset.pointerFocus;
          }
          handleKeyDown(event);
        }}
        onBlur={() => {
          if (triggerRef) {
            delete triggerRef.dataset.pointerFocus;
          }
        }}
        onClick={() => {
          if (open()) {
            closeMenu(false);
          } else {
            openMenu();
          }
        }}
        class={triggerClass()}
      >
        <span class="truncate min-w-0">{selectedLabel()}</span>
      </button>
      <ChevronDownIcon
        class={`batten-select-chevron w-3.5 h-3.5 text-muted absolute right-2.5 pointer-events-none transition-transform duration-150 ${
          open() ? "rotate-180" : ""
        }`}
      />
      <Show when={open()}>
        <Portal>
          <div
            ref={menuRef}
            role="listbox"
            aria-label={props.ariaLabel}
            style={menuStyle()}
            onKeyDown={handleKeyDown}
            onPointerMove={() => {
              ignoreOptionPointerHover = false;
            }}
            class="rounded-card border border-glass-border bg-surface/97 backdrop-blur-[16px] shadow-glass p-1 flex flex-col gap-0.5 text-fg"
          >
            <For each={props.options}>
              {(option, index) => {
                const isSelected = () => option.value === props.value;
                const isHighlighted = () => index() === highlightedIndex();
                return (
                  <button
                    type="button"
                    role="option"
                    aria-selected={isSelected()}
                    data-select-option-index={index()}
                    onMouseEnter={() => {
                      if (!ignoreOptionPointerHover) {
                        setHighlightedIndex(index());
                      }
                    }}
                    onClick={() => chooseOption(option)}
                    class={`w-full px-2 py-1 min-h-[26px] rounded-control text-[12px] leading-[1.25] text-left flex items-center justify-between gap-2.5 cursor-pointer ${
                      isSelected()
                        ? "bg-surface-hover font-medium text-fg"
                        : isHighlighted()
                          ? "bg-surface-2 text-fg"
                          : "text-fg hover:bg-surface-2"
                    }`}
                  >
                    <span class="truncate min-w-0">{option.label}</span>
                    <Show when={isSelected()}>
                      <CheckIcon class="w-3.5 h-3.5 text-fg shrink-0" />
                    </Show>
                  </button>
                );
              }}
            </For>
          </div>
        </Portal>
      </Show>
    </div>
  );
}
