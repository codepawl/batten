import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { buildRawFileUrl } from "../lib/api";
import { highlightCodeLinesInWorker, type SyntaxToken } from "../lib/markdown-client";
import { isMacPlatform } from "../lib/platform";
import { inferCodeFenceLang } from "../lib/timeline-groups";
import { basenameOfPath, battenStore } from "../state/store";
import { FileQuickEditor } from "./FileQuickEditor";
import { FileTypeIcon } from "./FileTypeIcon";
import { FileViewerHeader } from "./FileViewerHeader";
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
  const [panelMode, setPanelMode] = createSignal<"read" | "edit">("read");
  const [draftsByPath, setDraftsByPath] = createSignal<Record<string, string>>({});
  const [saving, setSaving] = createSignal(false);
  const [conflictError, setConflictError] = createSignal<string | null>(null);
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
  const canQuickEdit = createMemo(() => {
    const view = fileView();
    return Boolean(view && !view.error && !view.isBinary && !view.isImage && !view.truncated);
  });
  const currentDraft = createMemo(() => {
    const view = fileView();
    if (!view) {
      return "";
    }
    const key = view.fullPath || view.path;
    const savedDraft = draftsByPath()[key];
    return savedDraft !== undefined ? savedDraft : view.content;
  });
  const isDirty = createMemo(() => {
    const view = fileView();
    if (!view) {
      return false;
    }
    const key = view.fullPath || view.path;
    const savedDraft = draftsByPath()[key];
    return savedDraft !== undefined && savedDraft !== view.content;
  });
  const updateDraft = (next: string) => {
    const key = targetPath();
    if (!key) {
      return;
    }
    setConflictError(null);
    setDraftsByPath((previous) => ({ ...previous, [key]: next }));
  };
  const clearDraft = (key: string) => {
    setConflictError(null);
    setDraftsByPath((previous) => {
      if (!(key in previous)) {
        return previous;
      }
      const next = { ...previous };
      delete next[key];
      return next;
    });
  };
  const handleSave = async (force = false) => {
    const view = fileView();
    const key = targetPath();
    if (!view || !key || saving()) {
      return;
    }
    setSaving(true);
    setConflictError(null);
    try {
      await battenStore.saveFileView(key, currentDraft(), {
        expectedMtimeMs: view.mtimeMs,
        force,
      });
      clearDraft(key);
      battenStore.showToast("Saved");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to save file";
      if (message === "file_modified_on_disk") {
        setConflictError("File changed on disk since you opened it.");
      } else if (message === "outside_workspace") {
        battenStore.showToast("Cannot edit files outside this workspace");
      } else if (message === "binary_file_not_editable") {
        battenStore.showToast("Binary files cannot be edited");
      } else {
        battenStore.showToast(message);
      }
    } finally {
      setSaving(false);
    }
  };
  const handleReloadFromDisk = async () => {
    const key = targetPath();
    if (!key) {
      return;
    }
    clearDraft(key);
    await battenStore.openFileLink(key, { forceReload: true });
  };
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
      setPanelMode("read");
      setConflictError(null);
      lastScrolledKey = "";
      return;
    }
    void view.fullPath;
    setPanelMode("read");
    setConflictError(null);
    lastScrolledKey = "";
  });

  createEffect(() => {
    const view = fileView();
    const lines = codeLines();
    if (!view || view.isBinary || view.isImage || view.error || lines.length === 0) {
      setTokensByLine([]);
      return;
    }
    if (view.isMarkdown && panelMode() === "read") {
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
    const mode = panelMode();
    if (!view || !view.line || mode === "edit" || view.isMarkdown) {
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

  const activeWorkspaceDir = createMemo(() => {
    const threadId = battenStore.state.activeThreadId;
    if (!threadId) {
      return null;
    }
    return battenStore.state.threads.find((thread) => thread.id === threadId)?.workingDirectory ?? null;
  });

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
              <FileViewerHeader
                displayPath={view().path}
                fullPath={targetPath()}
                workspaceDir={activeWorkspaceDir()}
                isMarkdown={Boolean(view().isMarkdown)}
                canQuickEdit={canQuickEdit()}
                showWrapToggle={
                  !view().error &&
                  !view().isBinary &&
                  !view().isImage &&
                  (panelMode() === "edit" || !view().isMarkdown)
                }
                panelMode={panelMode()}
                isDirty={isDirty()}
                wrapLines={wrapLines()}
                lineRangeLabel={lineRangeLabel()}
                revealLabel={getRevealLabel()}
                onChangeMode={setPanelMode}
                onToggleWrap={toggleWrapLines}
                onCopyPath={() => {
                  void navigator.clipboard?.writeText(targetPath());
                  battenStore.showToast("Copied path");
                }}
                onReveal={() => void battenStore.triggerRevealFile(targetPath(), "reveal")}
                onOpenExternal={() => void battenStore.triggerRevealFile(targetPath(), "open")}
                onClose={() => battenStore.closeFileView()}
              />

              <Show
                when={panelMode() !== "edit" || !canQuickEdit()}
                fallback={
                  <FileQuickEditor
                    value={currentDraft()}
                    wrapLines={wrapLines()}
                    saving={saving()}
                    dirty={isDirty()}
                    conflictError={conflictError()}
                    onInput={updateDraft}
                    onSave={(force) => void handleSave(force)}
                    onDiscard={() => clearDraft(targetPath())}
                    onReloadFromDisk={() => void handleReloadFromDisk()}
                  />
                }
              >
              <Show
                when={!view().error && !view().isBinary && !view().isImage && !view().isMarkdown}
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

                    <Show when={!view().error && !view().isBinary && !view().isImage && view().isMarkdown}>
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
                        const activeWorkspaceDir = createMemo(() => {
    const threadId = battenStore.state.activeThreadId;
    if (!threadId) {
      return null;
    }
    return battenStore.state.threads.find((thread) => thread.id === threadId)?.workingDirectory ?? null;
  });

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
              </Show>
            </>
          )}
        </Show>
      </Show>
    </div>
  );
}
