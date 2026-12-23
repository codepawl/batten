import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";
import { getCachedRenderedMarkdown, renderMarkdownInWorker } from "../lib/markdown-client";
import { safeSetHTML } from "../lib/sanitize";
import { SpinnerIcon } from "./Icons";

interface MarkdownBlockProps {
  markdown: string;
  class?: string;
  loadingLabel?: string;
  loadingLines?: number;
}

const SKELETON_WIDTHS = ["72%", "92%", "58%", "84%", "44%"];

export function MarkdownBlock(props: MarkdownBlockProps) {
  let containerRef: HTMLDivElement | undefined;
  let activeGeneration = 0;
  let hasRendered = false;
  const [isLoading, setIsLoading] = createSignal(false);

  const skeletonWidths = () => {
    const count = Math.max(1, props.loadingLines ?? 3);
    return Array.from({ length: count }, (_, index) => SKELETON_WIDTHS[index % SKELETON_WIDTHS.length]!);
  };

  createEffect(() => {
    const sourceText = props.markdown;
    activeGeneration += 1;
    const currentGeneration = activeGeneration;
    if (!containerRef) {
      return;
    }
    if (!sourceText.trim()) {
      containerRef.textContent = "";
      hasRendered = false;
      setIsLoading(false);
      return;
    }
    const cached = getCachedRenderedMarkdown(sourceText);
    if (cached !== null) {
      void safeSetHTML(containerRef, cached);
      hasRendered = true;
      setIsLoading(false);
      return;
    }
    if (!hasRendered) {
      setIsLoading(true);
    }
    void renderMarkdownInWorker(sourceText).then(async (html) => {
      if (currentGeneration !== activeGeneration || !containerRef) {
        return;
      }
      await safeSetHTML(containerRef, html);
      if (currentGeneration !== activeGeneration) {
        return;
      }
      hasRendered = true;
      setIsLoading(false);
    });
  });

  onCleanup(() => {
    activeGeneration += 1;
  });

  return (
    <>
      <Show when={isLoading()}>
        <div
          data-markdown-loading="true"
          class="flex flex-col gap-1.5 py-0.5"
          aria-busy="true"
        >
          <Show when={props.loadingLabel}>
            <div class="flex items-center gap-1.5 text-[11.5px] text-subtle">
              <SpinnerIcon class="w-3 h-3 shrink-0" />
              <span>{props.loadingLabel}</span>
            </div>
          </Show>
          <For each={skeletonWidths()}>
            {(width) => (
              <div
                class="h-2.5 rounded-[4px] batten-skeleton-bar"
                style={{ width }}
              />
            )}
          </For>
        </div>
      </Show>
      <div
        ref={containerRef}
        class={`batten-prose ${props.class ?? ""} ${isLoading() ? "hidden" : "batten-fade-in"}`}
      />
    </>
  );
}
