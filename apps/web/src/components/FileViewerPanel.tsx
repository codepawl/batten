import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { buildRawFileUrl } from "../lib/api";
import { highlightCodeLinesInWorker, type SyntaxToken } from "../lib/markdown-client";
import { isMacPlatform } from "../lib/platform";
import { inferCodeFenceLang } from "../lib/timeline-groups";
import { basenameOfPath, battenStore } from "../state/store";
import { FileTypeIcon } from "./FileTypeIcon";
import { CloseIcon, CopyIcon, ExternalIcon, FolderIcon, WrapTextIcon } from "./Icons";
import { MarkdownBlock } from "./MarkdownBlock";

function getRevealLabel(): string {
  if (isMacPlatform()) {
    return "Reveal in Finder";
  }
  if (typeof navigator !== "undefined" && /win/i.test(navigator.platform || navigator.userAgent)) {
    return "Reveal in Explorer";
  }
  return "Show in Files";
}

function formatByteSize(bytes: number | undefined): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) {
    return "";
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1).replace(/\.0$/, "")} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, "")} MB`;
}

function formatLineRangeLabel(line: number | null | undefined, lineEnd: number | null | undefined): string {
  if (!line || line <= 0) {
    return "";
  }
  if (lineEnd && lineEnd > line) {
    return `L${line}-${lineEnd}`;
  }
  return `L${line}`;
}

const FILE_VIEWER_WRAP_STORAGE_KEY = "batten:file-viewer-wrap";

function readInitialFileWrap(): boolean {
  if (typeof window === "undefined") {
    return true;
  }
  try {
    const raw = window.localStorage.getItem(FILE_VIEWER_WRAP_STORAGE_KEY);
    if (raw === "false") {
      return false;
    }
    if (raw === "true") {
      return true;
    }
  } catch {
    // Ignore storage read errors.
  }
  return true;
}

export function FileViewerPanel() {
  const [markdownMode, setMarkdownMode] = createSignal<"preview" | "source">("preview");
  const [tokensByLine, setTokensByLine] = createSignal<SyntaxToken[][]>([]);
  const [wrapLines, setWrapLines] = createSignal<boolean>(readInitialFileWrap());
  let lastScrolledKey = "";
  let lineContainerRef: HTMLDivElement | undefined;

  const toggleWrapLines = () => {
    setWrapLines((previous) => {
      const next = !previous;
      try {
        window.localStorage.setItem(FILE_VIEWER_WRAP_STORAGE_KEY, String(next));
      } catch {
        // Ignore storage write errors.
      }
      return next;
    });
  };

  const fileView = () => battenStore.state.activeFileView;
  const targetPath = createMemo(() => {
    const view = fileView();
    return view ? (view.fullPath || view.path) : "";
  });
  const displayName = createMemo(() => {
    const view = fileView();
    if (!view) {
      return "";
    }
    return view.name || basenameOfPath(view.path);
  });
  const lineRangeLabel = createMemo(() => {
    const view = fileView();
    return view ? formatLineRangeLabel(view.line, view.lineEnd) : "";
  });
  const codeLines = createMemo(() => {
    const view = fileView();
    if (!view || view.isBinary || view.isImage || view.error) {
      return [];
    }
    return view.content.replace(/\r\n/g, "\n").split("\n");
  });

  createEffect(() => {
    const view = fileView();
    if (!view) {
      setTokensByLine([]);
      lastScrolledKey = "";
      return;
    }
    // Default markdown files to rendered Preview unless a specific line jump was requested.
    setMarkdownMode(view.isMarkdown && !view.line ? "preview" : view.isMarkdown ? "source" : "source");
    lastScrolledKey = "";
  });

  createEffect(() => {
    const view = fileView();
    const lines = codeLines();
    if (!view || view.isBinary || view.isImage || view.error || lines.length === 0) {
      setTokensByLine([]);
      return;
    }
    if (view.isMarkdown && markdownMode() === "preview") {
      return;
    }
    const lang = inferCodeFenceLang(view.path);
    const plainFallback = lines.map((line) => [{ content: line }]);
    setTokensByLine(plainFallback);
    if (lang === "text") {
      return;
    }
    let cancelled = false;
    void highlightCodeLinesInWorker(lang, lines).then((highlighted) => {
      if (!cancelled && highlighted.length > 0) {
        setTokensByLine(highlighted);
      }
    });
    onCleanup(() => {
      cancelled = true;
    });
  });

  createEffect(() => {
    const view = fileView();
    const mode = markdownMode();
    if (!view || !view.line || (view.isMarkdown && mode === "preview")) {
      return;
    }
    const scrollKey = `${view.fullPath || view.path}:${view.line}:${view.lineEnd ?? ""}:${mode}`;
    if (scrollKey === lastScrolledKey) {
      return;
    }
    const targetLine = view.line;
    queueMicrotask(() => {
      const row = lineContainerRef?.querySelector<HTMLElement>(`[data-line-number="${targetLine}"]`);
      if (row) {
        row.scrollIntoView({ block: "center" });
        lastScrolledKey = scrollKey;
      }
    });
  });

  const isLineHighlighted = (lineNumber: number): boolean => {
    const view = fileView();
    if (!view || !view.line) {
      return false;
    }
    const end = view.lineEnd && view.lineEnd >= view.line ? view.lineEnd : view.line;
    return lineNumber >= view.line && lineNumber <= end;
  };

  return (
    <div class="flex-1 min-h-0 flex flex-col batten-fade-in select-text">
      <Show
        when={!battenStore.state.fileViewLoading}
        fallback={
          <div class="p-3.5 flex flex-col gap-2" aria-busy="true" aria-label="Loading file">
            <div class="h-3 w-40 rounded-[4px] batten-skeleton-bar" />
            <div class="h-3 w-full rounded-[4px] batten-skeleton-bar" />
            <div class="h-3 w-3/4 rounded-[4px] batten-skeleton-bar" />
          </div>
        }
      >
        <Show
          when={fileView()}
          fallback={
            <div class="p-3">
              <div class="rounded-card border border-dashed border-line p-4 text-[12.5px] text-subtle text-center">
                Click a file in chat or pick one from the + New Tab hub to inspect it here.
              </div>
            </div>
          }
        >
          {(view) => (
            <>
              <div class="px-3 py-2 min-h-[42px] flex items-center justify-between gap-2 shrink-0 bg-surface-2/30">
                <div class="flex items-center gap-1.5 min-w-0">
                  <FileTypeIcon path={view().path} class="w-3.5 h-3.5 shrink-0" />
                  <span
                    class="text-[12.5px] font-medium text-fg truncate"
                    title={targetPath()}
                  >
                    {displayName()}
                  </span>
                  <Show when={lineRangeLabel()}>
                    <span class="font-mono text-[11px] text-muted tabular-nums shrink-0">
                      {lineRangeLabel()}
                    </span>
                  </Show>
                </div>
                <div class="flex items-center gap-1 shrink-0">
                  <Show when={view().isMarkdown && !view().error}>
                    <div class="flex items-center gap-0.5 p-0.5 rounded-pill bg-surface-2/80 mr-1">
                      <button
                        type="button"
                        aria-pressed={markdownMode() === "preview"}
                        onClick={() => setMarkdownMode("preview")}
                        class={`px-2 py-0.5 rounded-pill text-[11px] font-medium transition-colors whitespace-nowrap ${
                          markdownMode() === "preview"
                            ? "bg-surface text-fg shadow-viewport"
                            : "text-muted hover:text-fg"
                        }`}
                      >
                        Preview
                      </button>
                      <button
                        type="button"
                        aria-pressed={markdownMode() === "source"}
                        onClick={() => setMarkdownMode("source")}
                        class={`px-2 py-0.5 rounded-pill text-[11px] font-medium transition-colors whitespace-nowrap ${
                          markdownMode() === "source"
                            ? "bg-surface text-fg shadow-viewport"
                            : "text-muted hover:text-fg"
                        }`}
                      >
                        Source
                      </button>
                    </div>
                  </Show>
                  <Show when={!view().error && !view().isBinary && !view().isImage && !(view().isMarkdown && markdownMode() === "preview")}>
                    <button
                      type="button"
                      data-file-wrap-toggle="true"
                      aria-label="Toggle word wrap"
                      aria-pressed={wrapLines()}
                      title={wrapLines() ? "Disable word wrap" : "Wrap long lines"}
                      onClick={toggleWrapLines}
                      class={`w-7 h-7 rounded-control flex items-center justify-center transition-colors cursor-pointer ${
                        wrapLines()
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
                    title={`Copy path: ${targetPath()}`}
                    onClick={() => {
                      void navigator.clipboard?.writeText(targetPath());
                      battenStore.showToast("Copied path");
                    }}
                    class="w-7 h-7 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
                  >
                    <CopyIcon class="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label={getRevealLabel()}
                    title={getRevealLabel()}
                    onClick={() => void battenStore.triggerRevealFile(targetPath(), "reveal")}
                    class="w-7 h-7 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
                  >
                    <FolderIcon class="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label="Open in default app"
                    title="Open in default app"
                    onClick={() => void battenStore.triggerRevealFile(targetPath(), "open")}
                    class="w-7 h-7 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
                  >
                    <ExternalIcon class="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label="Close file viewer"
                    title="Close file"
                    onClick={() => battenStore.closeFileView()}
                    class="w-7 h-7 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
                  >
                    <CloseIcon class="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <Show
                when={!view().error && !view().isBinary && !view().isImage && !(view().isMarkdown && markdownMode() === "preview")}
                fallback={
                  <div class="flex-1 overflow-y-auto p-3 flex flex-col gap-2.5 batten-scroll-contain min-h-0">
                    <Show when={view().error}>
                      <div class="rounded-card border border-dashed border-line p-4 flex flex-col gap-2 text-[12.5px]">
                        <div class="font-medium text-fg">{view().error}</div>
                        <div class="font-mono text-[11.5px] text-muted break-all">{targetPath()}</div>
                        <div class="pt-1 flex items-center gap-2">
                          <Show when={view().isDirectory}>
                            <button
                              type="button"
                              onClick={() => void battenStore.triggerRevealFile(targetPath(), "open")}
                              class="rounded-pill bg-action text-action-fg px-3 py-1 text-[11.5px] font-medium hover:opacity-90 transition-opacity"
                            >
                              Open folder
                            </button>
                          </Show>
                          <button
                            type="button"
                            onClick={() => {
                              void navigator.clipboard?.writeText(targetPath());
                              battenStore.showToast("Copied path");
                            }}
                            class="rounded-pill bg-surface-2 hover:bg-surface-hover px-3 py-1 text-[11.5px] font-medium text-fg transition-colors"
                          >
                            Copy path
                          </button>
                        </div>
                      </div>
                    </Show>

                    <Show when={!view().error && view().isImage}>
                      <div class="flex flex-col gap-2 items-start">
                        <button
                          type="button"
                          onClick={() => {
                            const imageUrl = buildRawFileUrl(
                              targetPath(),
                              battenStore.state.activeThreadId,
                            );
                            battenStore.openImageAnnotator({
                              sourceKey: `file-${targetPath()}`,
                              src: imageUrl,
                              name: displayName(),
                            });
                          }}
                          class="rounded-card border border-line bg-surface-2/40 p-2 max-w-full hover:border-fg/30 transition-colors"
                        >
                          <img
                            src={buildRawFileUrl(targetPath(), battenStore.state.activeThreadId)}
                            alt={displayName()}
                            class="max-w-full max-h-[65vh] rounded-control object-contain"
                          />
                        </button>
                        <span class="font-mono text-[11px] text-muted tabular-nums">
                          {[view().mimeType, formatByteSize(view().sizeBytes)].filter(Boolean).join(" | ")}
                        </span>
                      </div>
                    </Show>

                    <Show when={!view().error && view().isBinary && !view().isImage}>
                      <div class="rounded-card border border-dashed border-line p-5 flex flex-col items-center gap-2.5 text-center">
                        <FileTypeIcon path={view().path} class="w-6 h-6 shrink-0" />
                        <div class="flex flex-col gap-0.5">
                          <span class="text-[13px] font-medium text-fg break-all">{displayName()}</span>
                          <span class="font-mono text-[11.5px] text-muted tabular-nums">
                            {formatByteSize(view().sizeBytes) || "Binary file"}
                          </span>
                        </div>
                        <div class="flex items-center gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => void battenStore.triggerRevealFile(targetPath(), "open")}
                            class="rounded-pill bg-action text-action-fg px-3 py-1 text-[12px] font-medium hover:opacity-90 transition-opacity"
                          >
                            Open in default app
                          </button>
                          <button
                            type="button"
                            onClick={() => void battenStore.triggerRevealFile(targetPath(), "reveal")}
                            class="rounded-pill bg-surface-2 hover:bg-surface-hover px-3 py-1 text-[12px] font-medium text-fg transition-colors"
                          >
                            {getRevealLabel()}
                          </button>
                        </div>
                      </div>
                    </Show>

                    <Show when={!view().error && !view().isBinary && !view().isImage && view().isMarkdown && markdownMode() === "preview"}>
                      <MarkdownBlock markdown={view().content} />
                      <Show when={view().truncated}>
                        <div class="flex items-center justify-between gap-2 text-[11.5px] text-muted pt-1">
                          <span>Showing first 256 KB of {formatByteSize(view().sizeBytes)}.</span>
                          <button
                            type="button"
                            onClick={() => void battenStore.triggerRevealFile(targetPath(), "open")}
                            class="text-fg underline underline-offset-2 hover:opacity-80 transition-opacity shrink-0"
                          >
                            Open in default app
                          </button>
                        </div>
                      </Show>
                    </Show>
                  </div>
                }
              >
                <div class="flex-1 min-h-0 flex flex-col p-3 gap-2">
                  <div
                    ref={lineContainerRef}
                    data-file-viewer-code="true"
                    class={`flex-1 min-h-0 overflow-y-auto rounded-card bg-code-bg border border-line text-[12px] font-mono leading-[1.55] py-2 batten-scroll-contain ${
                      wrapLines() ? "overflow-x-hidden" : "overflow-x-auto"
                    }`}
                  >
                    <For each={codeLines()}>
                      {(rawLine, index) => {
                        const lineNumber = index() + 1;
                        const lineTokens = () => tokensByLine()[index()] ?? [{ content: rawLine }];
                        return (
                          <div
                            data-line-number={lineNumber}
                            class={`flex items-start px-3 ${
                              wrapLines() ? "w-full min-w-0" : "min-w-max"
                            } ${
                              isLineHighlighted(lineNumber) ? "bg-info/10" : ""
                            }`}
                          >
                            <span class="w-9 pr-3 text-right text-subtle select-none shrink-0 tabular-nums text-[11px] leading-[1.68]">
                              {lineNumber}
                            </span>
                            <span
                              class={
                                wrapLines()
                                  ? "flex-1 min-w-0 whitespace-pre-wrap break-words"
                                  : "flex-1 whitespace-pre"
                              }
                            >
                              <Show
                                when={rawLine.length > 0}
                                fallback={"\u200b"}
                              >
                                <For each={lineTokens()}>
                                  {(token) => (
                                    <span
                                      style={{
                                        color: token.color,
                                        "font-style": token.fontStyle === 1 ? "italic" : undefined,
                                        "font-weight": token.fontStyle === 2 ? "600" : undefined,
                                      }}
                                    >
                                      {token.content}
                                    </span>
                                  )}
                                </For>
                              </Show>
                            </span>
                          </div>
                        );
                      }}
                    </For>
                  </div>
                  <Show when={view().truncated}>
                    <div class="shrink-0 flex items-center justify-between gap-2 text-[11.5px] text-muted">
                      <span>Showing first 256 KB of {formatByteSize(view().sizeBytes)}.</span>
                      <button
                        type="button"
                        onClick={() => void battenStore.triggerRevealFile(targetPath(), "open")}
                        class="text-fg underline underline-offset-2 hover:opacity-80 transition-opacity shrink-0"
                      >
                        Open in default app
                      </button>
                    </div>
                  </Show>
                </div>
              </Show>
            </>
          )}
        </Show>
      </Show>
    </div>
  );
}
