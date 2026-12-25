import { Show, type JSX } from "solid-js";
import { CloseIcon } from "./Icons";

export function MasterDetailDialog(props: {
  dialogRef: (element: HTMLDialogElement) => void;
  titleId?: string;
  ariaLabel?: string;
  title: string;
  subtitle?: string;
  headerLeading?: JSX.Element;
  onClose: () => void;
  sidebar?: JSX.Element;
  showSidebar?: boolean;
  sidebarWidthClass?: string;
  dialogSizeClass?: string;
  footerLeading?: JSX.Element;
  footerActions: JSX.Element;
  children: JSX.Element;
}) {
  const hasSidebar = () => props.showSidebar ?? Boolean(props.sidebar);
  const sizeClass = () =>
    props.dialogSizeClass ?? (hasSidebar() ? "w-[700px] sm:h-[500px]" : "w-[520px]");

  return (
    <dialog
      ref={props.dialogRef}
      closedby="any"
      aria-labelledby={props.titleId}
      aria-label={props.ariaLabel}
      onClose={() => props.onClose()}
      class={`m-auto max-w-[calc(100vw-32px)] max-h-[calc(100dvh-48px)] rounded-plate bg-surface border border-line shadow-glass p-0 text-fg overflow-hidden backdrop:bg-fg/20 ${sizeClass()}`}
    >
      <div class="h-full flex flex-col sm:flex-row min-h-0">
        <Show when={hasSidebar()}>
          <aside
            class={`bg-shell p-3 flex sm:flex-col gap-1.5 sm:gap-3 overflow-x-auto sm:overflow-x-hidden sm:overflow-y-auto shrink-0 ${
              props.sidebarWidthClass ?? "sm:w-[208px]"
            }`}
          >
            {props.sidebar}
          </aside>
        </Show>

        <div class="flex-1 min-w-0 bg-surface flex flex-col min-h-0">
          <div class="px-5 pt-4 pb-3 flex items-start justify-between gap-3 shrink-0">
            <div class="flex items-start gap-2.5 min-w-0">
              <Show when={props.headerLeading}>
                <div class="mt-0.5 shrink-0">{props.headerLeading}</div>
              </Show>
              <div class="flex flex-col gap-0.5 min-w-0">
                <h1 id={props.titleId} class="text-[15.5px] font-medium text-fg leading-snug truncate">
                  {props.title}
                </h1>
                <Show when={props.subtitle}>
                  <p class="text-[12px] text-muted leading-snug">{props.subtitle}</p>
                </Show>
              </div>
            </div>
            <button
              type="button"
              aria-label="Close modal"
              onClick={() => props.onClose()}
              class="w-7 h-7 rounded-pill text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors shrink-0"
            >
              <CloseIcon class="w-4 h-4" />
            </button>
          </div>

          <div class="flex-1 min-h-0 overflow-y-auto px-5 py-1 flex flex-col gap-3.5">
            {props.children}
          </div>

          <div class="px-5 py-3.5 flex items-center justify-between gap-3 shrink-0">
            <div class="min-w-0 flex-1 text-[12px] leading-snug">{props.footerLeading}</div>
            <div class="flex items-center gap-2 shrink-0">{props.footerActions}</div>
          </div>
        </div>
      </div>
    </dialog>
  );
}
