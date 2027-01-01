import { Show } from "solid-js";
import type { PromptHistorySuffix } from "./usePromptHistory";

export function ComposerEditorArea(props: {
  onEditorRef: (el: HTMLDivElement | undefined) => void;
  placeholderText: () => string;
  activeEmptySuggestion: () => string | null;
  activeHistorySuffix: () => PromptHistorySuffix | null;
  onCompositionStart: () => void;
  onCompositionEnd: () => void;
  onBeforeInput: (event: InputEvent) => void;
  onInput: () => void;
  onKeyUp: (event: KeyboardEvent) => void;
  onClick: () => void;
  onPaste: (event: ClipboardEvent) => void;
  onKeyDown: (event: KeyboardEvent) => void;
  onAcceptSuggestion: (text: string) => void;
}) {
  return (
    <>
      <div class="relative min-w-0">
        <div
          ref={props.onEditorRef}
          contentEditable="plaintext-only"
          role="textbox"
          aria-multiline="true"
          aria-label="Message prompt"
          tabIndex={0}
          data-placeholder={props.placeholderText()}
          data-has-suggestion={props.activeEmptySuggestion() ? "true" : undefined}
          onCompositionStart={props.onCompositionStart}
          onCompositionEnd={props.onCompositionEnd}
          onBeforeInput={props.onBeforeInput}
          onInput={props.onInput}
          onKeyUp={props.onKeyUp}
          onClick={props.onClick}
          onPaste={props.onPaste}
          onKeyDown={props.onKeyDown}
          class="batten-prompt-editor w-full bg-transparent text-[13.5px] leading-relaxed text-fg focus:outline-none focus-visible:outline-none"
        />
        <Show when={props.activeEmptySuggestion()}>
          {(suggestion) => (
            <div
              data-prompt-suggestion="true"
              class="pointer-events-none absolute inset-0 flex items-start gap-2 text-[13.5px] leading-relaxed text-fg/30 min-w-0 overflow-hidden"
            >
              <span class="truncate min-w-0">{suggestion()}</span>
              <button
                type="button"
                tabIndex={-1}
                aria-label="Accept suggested prompt"
                title="Insert suggested prompt (Tab or Right Arrow, Esc to dismiss)"
                onMouseDown={(event) => {
                  event.preventDefault();
                  props.onAcceptSuggestion(suggestion());
                }}
                class="pointer-events-auto shrink-0 mt-0.5 rounded-chip border border-line/55 bg-surface-2/45 hover:bg-surface-hover px-1.5 py-px font-mono text-[11px] leading-tight text-fg/35 hover:text-fg/80 transition-colors"
              >
                Tab
              </button>
            </div>
          )}
        </Show>
      </div>
      <Show when={props.activeHistorySuffix()}>
        {(match) => (
          <div
            data-history-suggestion="true"
            class="flex items-center justify-between gap-2 rounded-control bg-surface-2/55 px-2.5 py-1 text-[11.5px] text-muted min-w-0"
          >
            <button
              type="button"
              tabIndex={-1}
              title="Insert matching prompt from history (Tab for all, Ctrl+Right for next word)"
              onMouseDown={(event) => {
                event.preventDefault();
                props.onAcceptSuggestion(match().full);
              }}
              class="min-w-0 truncate text-left hover:text-fg transition-colors"
            >
              <span class="text-subtle">{match().prefix}</span>
              <span class="text-fg/85">{match().suffix}</span>
            </button>
            <span class="shrink-0 font-mono text-[11px] text-subtle">Tab</span>
          </div>
        )}
      </Show>
    </>
  );
}
