import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";
import { normalizeRunnableCommand } from "../lib/code-block-run";
import { fileNameFromPath } from "../lib/image-annotations";
import { getCachedRenderedMarkdown, renderMarkdownInWorker } from "../lib/markdown-client";
import { safeSetHTML } from "../lib/sanitize";
import { battenStore } from "../state/store";

interface MarkdownBlockProps {
  markdown: string;
  class?: string;
  loadingLabel?: string;
  loadingLines?: number;
}

const SKELETON_WIDTHS = ["72%", "92%", "58%", "84%", "44%"];
const CODE_SKELETON_INDENTS = ["0px", "12px", "24px", "12px", "0px"];

export function MarkdownBlock(props: MarkdownBlockProps) {
  let containerRef: HTMLDivElement | undefined;
  let activeGeneration = 0;
  let hasRendered = false;
  const [isLoading, setIsLoading] = createSignal(false);
  const [animateReveal, setAnimateReveal] = createSignal(false);

  const skeletonRows = () => {
    const count = Math.max(1, props.loadingLines ?? 3);
    const useCodeIndents = count >= 4;
    return Array.from({ length: count }, (_, index) => ({
      width: SKELETON_WIDTHS[index % SKELETON_WIDTHS.length]!,
      marginLeft: useCodeIndents
        ? CODE_SKELETON_INDENTS[index % CODE_SKELETON_INDENTS.length]!
        : "0px",
    }));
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
      setAnimateReveal(false);
      return;
    }
    const cached = getCachedRenderedMarkdown(sourceText);
    if (cached !== null) {
      void safeSetHTML(containerRef, cached);
      hasRendered = true;
      setIsLoading(false);
      setAnimateReveal(false);
      return;
    }
    if (!hasRendered) {
      setIsLoading(true);
      setAnimateReveal(true);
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
            <span class="text-[11.5px] batten-shimmer-text self-start">
              {props.loadingLabel!.replace(/\.\.\.$/, "")}
            </span>
          </Show>
          <For each={skeletonRows()}>
            {(row) => (
              <div
                class="h-2.5 rounded-[4px] batten-skeleton-bar"
                style={{ width: row.width, "margin-left": row.marginLeft }}
              />
            )}
          </For>
        </div>
      </Show>
      <div
        ref={containerRef}
        onClick={(event) => {
          const target = event.target as HTMLElement | null;
          const actionButton = target?.closest<HTMLButtonElement>("button[data-code-action]");
          if (actionButton) {
            event.preventDefault();
            event.stopPropagation();
            const action = actionButton.getAttribute("data-code-action");
            const wrapper = actionButton.closest<HTMLElement>(".batten-code-block");
            const rawCode =
              wrapper?.querySelector("pre code")?.textContent ??
              wrapper?.querySelector("pre")?.textContent ??
              "";
            const labelEl = actionButton.querySelector("span");
            const flashLabel = (nextText: string, resetText: string, durationMs = 1400) => {
              if (!labelEl) {
                return;
              }
              labelEl.textContent = nextText;
              window.setTimeout(() => {
                if (labelEl.isConnected) {
                  labelEl.textContent = resetText;
                }
              }, durationMs);
            };
            if (action === "copy") {
              if (navigator.clipboard?.writeText) {
                void navigator.clipboard
                  .writeText(rawCode)
                  .then(() => flashLabel("Copied", "Copy"))
                  .catch(() => battenStore.showToast("Failed to copy code"));
              }
              return;
            }
            if (action === "run") {
              const command = normalizeRunnableCommand(rawCode);
              if (command) {
                battenStore.runCommandInTerminal(command, { stageOnly: event.shiftKey });
                flashLabel(event.shiftKey ? "Pasted" : "Sent", "Run", 1200);
              }
              return;
            }
          }
          const fileAnchor = target?.closest<HTMLElement>("a.batten-file-link[data-file-path]");
          if (fileAnchor) {
            event.preventDefault();
            event.stopPropagation();
            const filePath = fileAnchor.getAttribute("data-file-path")?.trim();
            if (filePath) {
              const isDirectory =
                fileAnchor.getAttribute("data-file-kind") === "directory" ||
                /[\\/]+$/.test(filePath);
              if (isDirectory) {
                void battenStore.triggerRevealFile(filePath, "open");
                return;
              }
              const rawLine = fileAnchor.getAttribute("data-file-line");
              const rawLineEnd = fileAnchor.getAttribute("data-file-line-end");
              const line = rawLine ? Number.parseInt(rawLine, 10) : null;
              const lineEnd = rawLineEnd ? Number.parseInt(rawLineEnd, 10) : null;
              void battenStore.openFileLink(filePath, {
                line: line && Number.isFinite(line) ? line : null,
                lineEnd: lineEnd && Number.isFinite(lineEnd) ? lineEnd : null,
              });
            }
            return;
          }
          if (target && target.tagName === "IMG") {
            const imageElement = target as HTMLImageElement;
            const imageSource = imageElement.currentSrc || imageElement.src;
            if (imageSource) {
              battenStore.openImageAnnotator({
                sourceKey: `markdown-${imageSource}`,
                src: imageSource,
                name: imageElement.alt?.trim() || fileNameFromPath(imageSource) || "image",
              });
            }
          }
        }}
        onContextMenu={(event) => {
          const target = event.target as HTMLElement | null;
          const fileAnchor = target?.closest<HTMLElement>("a.batten-file-link[data-file-path]");
          if (!fileAnchor) {
            return;
          }
          const filePath = fileAnchor.getAttribute("data-file-path")?.trim();
          if (!filePath) {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          const rawLine = fileAnchor.getAttribute("data-file-line");
          const rawLineEnd = fileAnchor.getAttribute("data-file-line-end");
          const line = rawLine ? Number.parseInt(rawLine, 10) : null;
          const lineEnd = rawLineEnd ? Number.parseInt(rawLineEnd, 10) : null;
          battenStore.openFileContextMenu({
            x: event.clientX,
            y: event.clientY,
            filePath,
            fileLine: line && Number.isFinite(line) ? line : null,
            fileLineEnd: lineEnd && Number.isFinite(lineEnd) ? lineEnd : null,
            fileLabel: fileAnchor.textContent?.trim() || filePath,
          });
        }}
        class={`batten-prose ${props.class ?? ""} ${isLoading() ? "hidden" : animateReveal() ? "batten-fade-in" : ""}`}
      />
    </>
  );
}
