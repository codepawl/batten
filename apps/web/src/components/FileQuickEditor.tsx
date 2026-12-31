import { createMemo, For, Show } from "solid-js";

export function FileQuickEditor(props: {
  value: string;
  wrapLines: boolean;
  saving: boolean;
  dirty: boolean;
  conflictError: string | null;
  onInput: (next: string) => void;
  onSave: (force?: boolean) => void;
  onDiscard: () => void;
  onReloadFromDisk: () => void;
}) {
  let gutterRef: HTMLDivElement | undefined;
  let textareaRef: HTMLTextAreaElement | undefined;

  const lineNumbers = createMemo(() => {
    const count = Math.max(1, props.value.replace(/\r\n/g, "\n").split("\n").length);
    return Array.from({ length: count }, (_, idx) => idx + 1);
  });

  const handleScroll = () => {
    if (gutterRef && textareaRef) {
      gutterRef.scrollTop = textareaRef.scrollTop;
    }
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      if (!props.saving) {
        props.onSave();
      }
      return;
    }
    if (event.key === "Tab" && !event.shiftKey && textareaRef) {
      event.preventDefault();
      const start = textareaRef.selectionStart;
      const end = textareaRef.selectionEnd;
      const next = `${props.value.slice(0, start)}  ${props.value.slice(end)}`;
      props.onInput(next);
      queueMicrotask(() => {
        if (textareaRef) {
          textareaRef.selectionStart = start + 2;
          textareaRef.selectionEnd = start + 2;
        }
      });
    }
  };

  return (
    <div class="flex-1 min-h-0 flex flex-col p-3 gap-2">
      <Show when={props.conflictError}>
        <div
          data-file-conflict-bar="true"
          class="shrink-0 rounded-control bg-warn/10 px-3 py-2 flex items-center justify-between gap-2 text-[12px]"
        >
          <span class="text-warn font-medium min-w-0 truncate">{props.conflictError}</span>
          <div class="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => props.onReloadFromDisk()}
              class="px-2.5 py-1 rounded-pill bg-surface text-fg text-[11px] font-medium hover:bg-surface-hover transition-colors cursor-pointer"
            >
              Reload
            </button>
            <button
              type="button"
              disabled={props.saving}
              onClick={() => props.onSave(true)}
              class="px-2.5 py-1 rounded-pill bg-warn text-action-fg text-[11px] font-medium hover:opacity-90 transition-opacity cursor-pointer"
            >
              Overwrite
            </button>
          </div>
        </div>
      </Show>

      <div class="flex-1 min-h-0 flex overflow-hidden rounded-card bg-code-bg border border-line text-[12px] font-mono leading-[1.55]">
        <Show when={!props.wrapLines}>
          <div
            ref={gutterRef}
            aria-hidden="true"
            class="w-11 py-2 pr-2.5 text-right text-subtle select-none shrink-0 overflow-hidden tabular-nums text-[11px] leading-[1.68]"
          >
            <For each={lineNumbers()}>
              {(num) => <div>{num}</div>}
            </For>
          </div>
        </Show>
        <textarea
          ref={textareaRef}
          data-file-quick-editor="true"
          aria-label="Quick edit file content"
          spellcheck={false}
          value={props.value}
          onInput={(event) => props.onInput(event.currentTarget.value)}
          onScroll={handleScroll}
          onKeyDown={handleKeyDown}
          wrap={props.wrapLines ? "soft" : "off"}
          class={`flex-1 min-w-0 h-full resize-none bg-transparent text-fg text-[12px] font-mono leading-[1.55] py-2 focus:outline-none focus-visible:outline-none batten-scroll-contain ${
            props.wrapLines
              ? "px-3.5 overflow-x-hidden overflow-y-auto whitespace-pre-wrap break-words"
              : "pr-3 pl-1 overflow-auto whitespace-pre"
          }`}
        />
      </div>

      <Show when={props.dirty || props.saving}>
        <div
          data-file-save-bar="true"
          class="shrink-0 flex items-center justify-between gap-2 px-1 text-[11.5px]"
        >
          <span class="flex items-center gap-1.5 text-muted">
            <span class="w-1.5 h-1.5 rounded-full bg-warn shrink-0" />
            <span>{props.saving ? "Saving..." : "Unsaved changes"}</span>
          </span>
          <div class="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={props.saving}
              onClick={() => props.onDiscard()}
              class="px-2.5 py-1 rounded-pill text-[11.5px] font-medium text-muted hover:text-fg hover:bg-surface-2 transition-colors cursor-pointer"
            >
              Discard
            </button>
            <button
              type="button"
              data-file-save-btn="true"
              disabled={props.saving}
              onClick={() => props.onSave()}
              class="px-3 py-1 rounded-pill bg-action text-action-fg text-[11.5px] font-medium hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer"
            >
              {props.saving ? "Saving..." : "Save (Ctrl+S)"}
            </button>
          </div>
        </div>
      </Show>
    </div>
  );
}
