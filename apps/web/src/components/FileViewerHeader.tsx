import { createEffect, createMemo, For, Show } from "solid-js";
import { buildFileBreadcrumbs } from "../lib/file-breadcrumbs";
import { battenStore } from "../state/store";
import { FileTypeIcon } from "./FileTypeIcon";
import {
  ChevronRightIcon,
  CloseIcon,
  CopyIcon,
  ExternalIcon,
  FolderIcon,
  WrapTextIcon,
} from "./Icons";

export function FileViewerHeader(props: {
  displayPath: string;
  fullPath: string;
  workspaceDir: string | null;
  isMarkdown: boolean;
  canQuickEdit: boolean;
  showWrapToggle: boolean;
  panelMode: "read" | "edit";
  isDirty: boolean;
  wrapLines: boolean;
  lineRangeLabel: string;
  revealLabel: string;
  onChangeMode: (next: "read" | "edit") => void;
  onToggleWrap: () => void;
  onCopyPath: () => void;
  onReveal: () => void;
  onOpenExternal: () => void;
  onClose: () => void;
}) {
  let breadcrumbRef: HTMLDivElement | undefined;

  const segments = createMemo(() =>
    buildFileBreadcrumbs({
      displayPath: props.displayPath,
      fullPath: props.fullPath,
      workspaceDir: props.workspaceDir,
    }),
  );

  createEffect(() => {
    void props.fullPath;
    void segments();
    queueMicrotask(() => {
      if (breadcrumbRef) {
        breadcrumbRef.scrollLeft = 0;
      }
    });
  });

  return (
    <div class="shrink-0 flex flex-col">
      <div class="px-3 py-1.5 min-h-[40px] flex items-center justify-between gap-2 bg-surface-2/30">
        <div class="flex items-center gap-1 min-w-0">
          <Show when={props.canQuickEdit}>
            <div
              role="group"
              aria-label="File view mode"
              data-file-mode-pill="true"
              class="flex items-center gap-0.5 p-0.5 rounded-pill bg-surface-2/80"
            >
              <button
                type="button"
                data-file-mode="read"
                aria-pressed={props.panelMode === "read"}
                onClick={() => props.onChangeMode("read")}
                class={`px-2 py-0.5 rounded-pill text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  props.panelMode === "read"
                    ? "bg-surface text-fg shadow-viewport"
                    : "text-muted hover:text-fg"
                }`}
              >
                {props.isMarkdown ? "Preview" : "View"}
              </button>
              <button
                type="button"
                data-file-mode="edit"
                aria-pressed={props.panelMode === "edit"}
                onClick={() => props.onChangeMode("edit")}
                class={`px-2 py-0.5 rounded-pill text-[11px] font-medium transition-colors whitespace-nowrap inline-flex items-center gap-1 cursor-pointer ${
                  props.panelMode === "edit"
                    ? "bg-surface text-fg shadow-viewport"
                    : "text-muted hover:text-fg"
                }`}
              >
                <span>Edit</span>
                <Show when={props.isDirty}>
                  <span class="w-1.5 h-1.5 rounded-full bg-warn shrink-0" />
                </Show>
              </button>
            </div>
          </Show>
        </div>

        <div class="flex items-center gap-1 shrink-0">
          <Show when={props.showWrapToggle}>
            <button
              type="button"
              data-file-wrap-toggle="true"
              aria-label="Toggle word wrap"
              aria-pressed={props.wrapLines}
              title={props.wrapLines ? "Disable word wrap" : "Wrap long lines"}
              onClick={() => props.onToggleWrap()}
              class={`w-7 h-7 rounded-control flex items-center justify-center transition-colors cursor-pointer ${
                props.wrapLines
                  ? "bg-surface-hover text-fg"
                  : "text-muted hover:text-fg hover:bg-surface-2"
              }`}
            >
              <WrapTextIcon class="w-3.5 h-3.5" />
            </button>
          </Show>
          <button
            type="button"
            aria-label="Copy path"
            title={`Copy path: ${props.fullPath}`}
            onClick={() => props.onCopyPath()}
            class="w-7 h-7 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors cursor-pointer"
          >
            <CopyIcon class="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            aria-label={props.revealLabel}
            title={props.revealLabel}
            onClick={() => props.onReveal()}
            class="w-7 h-7 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors cursor-pointer"
          >
            <FolderIcon class="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            aria-label="Open in default app"
            title="Open in default app"
            onClick={() => props.onOpenExternal()}
            class="w-7 h-7 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors cursor-pointer"
          >
            <ExternalIcon class="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            aria-label="Close file viewer"
            title="Close file"
            onClick={() => props.onClose()}
            class="w-7 h-7 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors cursor-pointer"
          >
            <CloseIcon class="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <Show when={segments().length > 0}>
        <div
          ref={breadcrumbRef}
          role="navigation"
          aria-label="File path breadcrumbs"
          data-file-breadcrumbs="true"
          class="px-3 pt-1.5 pb-1 flex items-center gap-1 text-[12px] min-w-0 overflow-hidden"
        >
          <For each={segments()}>
            {(segment, index) => (
              <>
                <Show when={index() > 0}>
                  <ChevronRightIcon class="w-3 h-3 text-subtle shrink-0" />
                </Show>
                <Show
                  when={!segment.isFile}
                  fallback={
                    <span
                      title={segment.fullPath}
                      class="inline-flex items-center gap-1.5 min-w-0 shrink-0 max-w-[65%]"
                    >
                      <FileTypeIcon path={props.displayPath} class="w-3.5 h-3.5 shrink-0" />
                      <span class="font-medium text-fg truncate">
                        {segment.label}
                      </span>
                      <Show when={props.lineRangeLabel}>
                        <span class="font-mono text-[11px] text-muted tabular-nums whitespace-nowrap shrink-0">
                          {props.lineRangeLabel}
                        </span>
                      </Show>
                    </span>
                  }
                >
                  <button
                    type="button"
                    title={`Open folder: ${segment.fullPath}`}
                    onClick={() => void battenStore.triggerRevealFile(segment.fullPath, "open")}
                    class="text-muted hover:text-fg transition-colors whitespace-nowrap min-w-[20px] truncate cursor-pointer"
                  >
                    {segment.label}
                  </button>
                </Show>
              </>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}
