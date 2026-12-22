import { createEffect, onCleanup } from "solid-js";
import { renderMarkdownInWorker } from "../lib/markdown-client";
import { safeSetHTML } from "../lib/sanitize";

interface MarkdownBlockProps {
  markdown: string;
  class?: string;
}

export function MarkdownBlock(props: MarkdownBlockProps) {
  let containerRef: HTMLDivElement | undefined;
  let activeGeneration = 0;

  createEffect(() => {
    const sourceText = props.markdown;
    activeGeneration += 1;
    const currentGeneration = activeGeneration;
    if (!containerRef) {
      return;
    }
    if (!sourceText.trim()) {
      containerRef.textContent = "";
      return;
    }
    void renderMarkdownInWorker(sourceText).then((html) => {
      if (currentGeneration !== activeGeneration || !containerRef) {
        return;
      }
      return safeSetHTML(containerRef, html);
    });
  });

  onCleanup(() => {
    activeGeneration += 1;
  });

  return <div ref={containerRef} class={`batten-prose ${props.class ?? ""}`} />;
}
