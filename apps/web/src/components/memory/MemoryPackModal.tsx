import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { applyMemoryPack, exportMemoryPack, previewMemoryPack } from "../../lib/api";
import { attachDialogBackdropDismiss } from "../../lib/dismiss";
import type { BattenMemoryPack, MemoryPackPreviewResult } from "../../lib/types";
import { battenStore } from "../../state/store";
import { AlertTriangleIcon, CloseIcon, CopyIcon, DatabaseIcon, ExportIcon } from "../Icons";

export interface MemoryPackModalProps {
  open: boolean;
  workingDirectory?: string;
  onClose: () => void;
  onApplied?: () => void;
}

const badgeTone = (status: "new" | "identical" | "conflict") =>
  status === "new" ? "bg-ok/15 text-ok" : status === "conflict" ? "bg-warn/15 text-warn" : "bg-surface-2 text-muted";

function parsePackJson(raw: string): { pack: BattenMemoryPack | null; error: string | null } {
  const trimmed = raw.trim();
  if (!trimmed) return { pack: null, error: "Paste a memory pack JSON or choose a .json file first." };
  try {
    const parsed = JSON.parse(trimmed) as Partial<BattenMemoryPack>;
    if (!parsed || typeof parsed !== "object" || parsed.schemaVersion !== "batten-memory-pack/v1") {
      return { pack: null, error: 'Expected JSON with schemaVersion "batten-memory-pack/v1".' };
    }
    return { pack: parsed as BattenMemoryPack, error: null };
  } catch (error) {
    return { pack: null, error: error instanceof Error ? `Invalid JSON: ${error.message}` : "Invalid JSON" };
  }
}

export function MemoryPackModal(props: MemoryPackModalProps) {
  let dialogRef: HTMLDialogElement | undefined;
  let fileInputRef: HTMLInputElement | undefined;
  let exportToken = 0;

  const [tab, setTab] = createSignal<"export" | "import">("export");
  const [loadingExport, setLoadingExport] = createSignal(false);
  const [exportError, setExportError] = createSignal<string | null>(null);
  const [exportedPack, setExportedPack] = createSignal<BattenMemoryPack | null>(null);
  const [redactedCount, setRedactedCount] = createSignal(0);

  const [importText, setImportText] = createSignal("");
  const [parsedPack, setParsedPack] = createSignal<BattenMemoryPack | null>(null);
  const [previewResult, setPreviewResult] = createSignal<MemoryPackPreviewResult | null>(null);
  const [previewing, setPreviewing] = createSignal(false);
  const [applying, setApplying] = createSignal(false);
  const [overwriteConflicts, setOverwriteConflicts] = createSignal(false);
  const [importError, setImportError] = createSignal<string | null>(null);

  const exportedJson = createMemo(() => (exportedPack() ? JSON.stringify(exportedPack(), null, 2) : ""));
  const resetImportPreview = () => {
    setPreviewResult(null);
    setParsedPack(null);
    setImportError(null);
  };

  const loadExportPack = async () => {
    const token = ++exportToken;
    setLoadingExport(true);
    setExportError(null);
    try {
      const res = await exportMemoryPack({});
      if (token !== exportToken) return;
      setExportedPack(res.pack);
      setRedactedCount(res.redactedCount ?? res.pack.redactedCount ?? 0);
    } catch (error) {
      if (token === exportToken) {
        setExportError(error instanceof Error ? error.message : "Failed to export memory pack");
      }
    } finally {
      if (token === exportToken) setLoadingExport(false);
    }
  };

  createEffect(() => {
    if (!dialogRef) return;
    if (props.open && !dialogRef.open) {
      setTab("export");
      setExportError(null);
      resetImportPreview();
      setOverwriteConflicts(false);
      dialogRef.showModal();
      void loadExportPack();
    } else if (!props.open && dialogRef.open) {
      dialogRef.close();
    }
  });

  onMount(() => {
    if (dialogRef) onCleanup(attachDialogBackdropDismiss(dialogRef, () => props.onClose()));
  });

  const handleDownloadJson = () => {
    const json = exportedJson();
    if (!json) return;
    const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "batten-memory-pack.json";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    battenStore.showToast("Downloaded batten-memory-pack.json");
  };

  const handleCopyJson = () => {
    const json = exportedJson();
    if (!json) return;
    void navigator.clipboard?.writeText(json)
      .then(() => battenStore.showToast("Copied memory pack JSON"))
      .catch(() => battenStore.showToast("Failed to copy JSON"));
  };

  const handleFileChange = async (event: Event) => {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    try {
      setImportText(await file.text());
      resetImportPreview();
    } catch (error) {
      setImportError(error instanceof Error ? error.message : "Could not read selected file");
    }
  };

  const handlePreview = async () => {
    const { pack, error } = parsePackJson(importText());
    if (!pack) {
      resetImportPreview();
      setImportError(error);
      return;
    }
    setPreviewing(true);
    setImportError(null);
    try {
      const res = await previewMemoryPack({ pack, workingDirectory: props.workingDirectory });
      setParsedPack(pack);
      setPreviewResult(res);
      if (res.errors.length > 0) setImportError(res.errors[0] ?? "Pack validation reported errors.");
    } catch (err) {
      resetImportPreview();
      setImportError(err instanceof Error ? err.message : "Preview failed");
    } finally {
      setPreviewing(false);
    }
  };

  const handleApply = async () => {
    const pack = parsedPack();
    if (!pack || !previewResult()) return;
    setApplying(true);
    setImportError(null);
    try {
      const res = await applyMemoryPack({
        pack,
        workingDirectory: props.workingDirectory,
        overwriteConflicts: overwriteConflicts(),
      });
      const parts: string[] = [];
      if (res.appliedMemory) parts.push("MEMORY.md");
      if (res.appliedUser) parts.push("USER.md");
      if (res.appliedEntries > 0) parts.push(`${res.appliedEntries} lesson(s)`);
      if (res.appliedSkills > 0) parts.push(`${res.appliedSkills} skill(s)`);
      battenStore.showToast(
        parts.length ? `Applied ${parts.join(", ")}` : `Skipped ${res.skippedCount} item(s)`,
      );
      props.onApplied?.();
      if (res.ok && res.errors.length === 0) props.onClose();
      else setImportError(res.errors[0] ?? "Some items could not be applied.");
    } catch (err) {
      setImportError(err instanceof Error ? err.message : "Apply failed");
    } finally {
      setApplying(false);
    }
  };

  const statItems = createMemo(() => {
    const pack = exportedPack();
    if (!pack) return [];
    return [
      { label: "MEMORY.md", value: `${pack.memoryText.length.toLocaleString()} chars` },
      { label: "USER.md", value: `${pack.userText.length.toLocaleString()} chars` },
      { label: "Lessons", value: String(pack.entries.length) },
      { label: "Skills", value: String(pack.skills.length) },
    ];
  });

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      aria-labelledby="memory-pack-modal-title"
      onCancel={(e) => { e.preventDefault(); props.onClose(); }}
      onClose={() => { if (props.open) props.onClose(); }}
      class="m-auto w-[min(640px,calc(100vw-32px))] max-h-[85vh] rounded-plate border border-line bg-surface p-0 text-fg shadow-glass backdrop:bg-fg/20 backdrop:backdrop-blur-[2px]"
    >
      <div class="p-5 flex flex-col gap-4 max-h-[85vh]">
        <div class="flex items-start justify-between gap-3 shrink-0">
          <div class="flex items-center gap-2.5 min-w-0">
            <div class="w-8 h-8 rounded-control bg-surface-2 flex items-center justify-center shrink-0">
              <DatabaseIcon class="w-4 h-4 text-fg" />
            </div>
            <div class="flex flex-col gap-0.5 min-w-0">
              <h2 id="memory-pack-modal-title" class="text-[15px] font-medium tracking-tight text-fg">
                Portable Memory Pack
              </h2>
              <p class="text-[12px] text-muted truncate">
                Export or import MEMORY.md, USER.md, lessons, and skills as one JSON file.
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close Portable Memory Pack"
            onClick={() => props.onClose()}
            class="w-7 h-7 rounded-pill text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors shrink-0"
          >
            <CloseIcon class="w-3.5 h-3.5" />
          </button>
        </div>

        <div role="tablist" aria-label="Memory pack mode" class="flex items-center gap-1 shrink-0">
          <For each={["export", "import"] as const}>
            {(item) => (
              <button
                type="button"
                role="tab"
                aria-selected={tab() === item}
                onClick={() => {
                  setTab(item);
                  if (item === "export" && !exportedPack() && !loadingExport()) void loadExportPack();
                }}
                class={`h-7 rounded-pill px-3.5 text-[12px] font-medium transition-colors ${
                  tab() === item
                    ? "bg-action text-action-fg"
                    : "bg-surface-2 text-muted hover:text-fg hover:bg-surface-hover"
                }`}
              >
                {item === "export" ? "Export" : "Import"}
              </button>
            )}
          </For>
        </div>

        <Show when={tab() === "export"}>
          <div class="flex flex-col gap-3">
            <Show when={exportError()}>
              <div class="rounded-control bg-bad/10 px-3 py-2 text-[12px] text-bad">{exportError()}</div>
            </Show>
            <Show
              when={!loadingExport() && exportedPack()}
              fallback={
                <div class="rounded-card bg-surface-2/60 p-6 text-center text-[12.5px] text-muted">
                  {loadingExport() ? "Preparing memory pack..." : "No pack loaded yet."}
                </div>
              }
            >
              <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <For each={statItems()}>
                  {(stat) => (
                    <div class="rounded-control bg-surface-2/70 p-3 flex flex-col gap-0.5">
                      <span class="text-[11px] text-subtle">{stat.label}</span>
                      <span class="text-[14px] font-medium text-fg">{stat.value}</span>
                    </div>
                  )}
                </For>
              </div>
              <Show
                when={redactedCount() > 0}
                fallback={
                  <div class="rounded-control bg-surface-2/50 px-3 py-2 text-[12px] text-muted">
                    Secrets are automatically scanned and redacted before export (0 redacted).
                  </div>
                }
              >
                <div class="rounded-control bg-warn/15 px-3 py-2 flex items-center gap-2 text-[12px] text-warn">
                  <AlertTriangleIcon class="w-3.5 h-3.5 shrink-0" />
                  <span>{redactedCount()} potential secret(s) were redacted from this export.</span>
                </div>
              </Show>
              <div class="flex items-center justify-end gap-2 pt-1 flex-wrap">
                <button type="button" onClick={() => props.onClose()} class="h-8 rounded-pill bg-surface-2 hover:bg-surface-hover px-3.5 text-[12.5px] font-medium text-fg transition-colors">
                  Close
                </button>
                <button type="button" onClick={handleCopyJson} class="h-8 rounded-pill bg-surface-2 border border-line hover:bg-surface-hover px-3.5 text-[12.5px] font-medium text-fg inline-flex items-center gap-1.5 transition-colors">
                  <CopyIcon class="w-3.5 h-3.5 text-muted" />
                  <span>Copy JSON</span>
                </button>
                <button type="button" onClick={handleDownloadJson} class="h-8 rounded-pill bg-action text-action-fg hover:opacity-90 px-4 text-[12.5px] font-medium inline-flex items-center gap-1.5 transition-opacity">
                  <ExportIcon class="w-3.5 h-3.5" />
                  <span>Download .json</span>
                </button>
              </div>
            </Show>
          </div>
        </Show>

        <Show when={tab() === "import"}>
          <div class="flex flex-col gap-3 min-h-0 overflow-y-auto">
            <div class="flex items-center justify-between gap-2 flex-wrap">
              <span class="text-[12px] text-muted">Paste pack JSON or choose a .json file.</span>
              <input ref={fileInputRef} type="file" accept=".json,application/json" onChange={(e) => void handleFileChange(e)} class="sr-only" />
              <button type="button" onClick={() => fileInputRef?.click()} class="h-7 rounded-pill bg-surface-2 border border-line hover:bg-surface-hover px-3 text-[11.5px] font-medium text-fg transition-colors">
                Choose .json file
              </button>
            </div>
            <textarea
              value={importText()}
              onInput={(e) => { setImportText(e.currentTarget.value); resetImportPreview(); }}
              placeholder='{"schemaVersion": "batten-memory-pack/v1", ...}'
              rows={5}
              class="w-full rounded-control border border-line bg-surface-2/50 p-2.5 font-mono text-[11.5px] text-fg placeholder:text-subtle resize-y"
            />
            <Show when={importError()}>
              <div class="rounded-control bg-bad/10 px-3 py-2 text-[12px] text-bad">{importError()}</div>
            </Show>
            <Show when={previewResult()}>
              {(preview) => (
                <div class="flex flex-col gap-2.5">
                  <div class="flex items-center gap-1.5 flex-wrap text-[11.5px] font-medium">
                    <span class="rounded-pill bg-ok/15 text-ok px-2.5 py-0.5">{preview().summary.newCount} new</span>
                    <span class="rounded-pill bg-surface-2 text-muted px-2.5 py-0.5">{preview().summary.identicalCount} identical</span>
                    <span class="rounded-pill bg-warn/15 text-warn px-2.5 py-0.5">{preview().summary.conflictCount} conflict</span>
                    <Show when={preview().summary.rejectedCount > 0}>
                      <span class="rounded-pill bg-bad/15 text-bad px-2.5 py-0.5">{preview().summary.rejectedCount} rejected</span>
                    </Show>
                  </div>
                  <Show when={preview().items.length > 0}>
                    <div class="max-h-44 overflow-y-auto flex flex-col gap-1.5 pr-0.5">
                      <For each={preview().items}>
                        {(item) => (
                          <div class="rounded-control bg-surface-2/60 px-3 py-2 flex items-center justify-between gap-2">
                            <div class="flex flex-col min-w-0">
                              <span class="text-[12px] font-medium text-fg truncate">{item.title}</span>
                              <span class="text-[11px] text-subtle font-mono truncate">
                                {item.kind}: {item.key}{item.reason ? ` (${item.reason})` : ""}
                              </span>
                            </div>
                            <span class={`rounded-pill px-2 py-0.5 text-[10.5px] font-medium shrink-0 ${badgeTone(item.status)}`}>
                              {item.status}
                            </span>
                          </div>
                        )}
                      </For>
                    </div>
                  </Show>
                  <label class="inline-flex items-center gap-2 text-[12px] text-fg cursor-pointer select-none">
                    <input type="checkbox" checked={overwriteConflicts()} onChange={(e) => setOverwriteConflicts(e.currentTarget.checked)} class="h-4 w-4 accent-fg" />
                    <span>Overwrite conflicts</span>
                  </label>
                </div>
              )}
            </Show>
            <div class="flex items-center justify-end gap-2 pt-1 flex-wrap shrink-0">
              <button type="button" onClick={() => props.onClose()} class="h-8 rounded-pill bg-surface-2 hover:bg-surface-hover px-3.5 text-[12.5px] font-medium text-fg transition-colors">
                Cancel
              </button>
              <button type="button" disabled={previewing() || !importText().trim()} onClick={() => void handlePreview()} class="h-8 rounded-pill bg-surface-2 border border-line hover:bg-surface-hover px-3.5 text-[12.5px] font-medium text-fg transition-colors disabled:opacity-45">
                {previewing() ? "Previewing..." : "Preview"}
              </button>
              <button type="button" disabled={applying() || !previewResult() || !parsedPack()} onClick={() => void handleApply()} class="h-8 rounded-pill bg-action text-action-fg hover:opacity-90 px-4 text-[12.5px] font-medium transition-opacity disabled:opacity-45">
                {applying() ? "Applying..." : "Apply Pack"}
              </button>
            </div>
          </div>
        </Show>
      </div>
    </dialog>
  );
}
