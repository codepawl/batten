import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { applyBrainImport, scanBrainImport } from "../../lib/api";
import { attachDialogBackdropDismiss } from "../../lib/dismiss";
import type { BrainImportCandidate, BrainScanResult } from "../../lib/types";
import { battenStore } from "../../state/store";
import { AlertTriangleIcon, CloseIcon, RetryIcon, SparkleIcon } from "../Icons";

export interface MemoryImportModalProps {
  open: boolean;
  workingDirectory?: string;
  onClose: () => void;
  onImported?: (appliedCount: number) => void;
}

type ImportTarget = BrainImportCandidate["suggestedTarget"];
type ScopeFilter = "all" | BrainImportCandidate["scope"];

const TARGET_OPTIONS: Array<{ value: ImportTarget; label: string }> = [
  { value: "learning", label: "Lesson" },
  { value: "memory", label: "MEMORY.md" },
  { value: "user", label: "USER.md" },
  { value: "skill", label: "Skill" },
];

const SCOPE_TABS: Array<{ id: ScopeFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "project", label: "Project" },
  { id: "global", label: "Global" },
  { id: "repo-stack", label: "Repo Stack" },
];

const isBlocked = (c: BrainImportCandidate) => c.hasSecretWarning || c.hasInjectionWarning;
const scopeLabel = (scope: BrainImportCandidate["scope"]) =>
  scope === "repo-stack" ? "Repo Stack" : scope === "global" ? "Global" : "Project";

function warningSummary(c: BrainImportCandidate): string {
  const parts: string[] = [];
  if (c.hasSecretWarning) {
    const labels = Array.from(new Set(c.secretFindings.map((item) => item.label)));
    parts.push(labels.length ? `Possible secret (${labels.join(", ")})` : "Possible secret detected");
  }
  if (c.hasInjectionWarning) {
    const matches = c.injectionMatches.slice(0, 2);
    parts.push(matches.length ? `Injection pattern (${matches.join(", ")})` : "Injection pattern detected");
  }
  return parts.join(", ");
}

export function MemoryImportModal(props: MemoryImportModalProps) {
  let dialogRef: HTMLDialogElement | undefined;
  let scanToken = 0;

  const [scanning, setScanning] = createSignal(false);
  const [applying, setApplying] = createSignal(false);
  const [errorText, setErrorText] = createSignal<string | null>(null);
  const [scanResult, setScanResult] = createSignal<BrainScanResult | null>(null);
  const [scopeFilter, setScopeFilter] = createSignal<ScopeFilter>("all");
  const [selectedIds, setSelectedIds] = createSignal<Record<string, boolean>>({});
  const [targets, setTargets] = createSignal<Record<string, ImportTarget>>({});

  const candidates = createMemo(() => scanResult()?.candidates ?? []);
  const filteredCandidates = createMemo(() =>
    scopeFilter() === "all" ? candidates() : candidates().filter((item) => item.scope === scopeFilter()),
  );
  const scopeCount = (scope: ScopeFilter) =>
    scope === "all" ? candidates().length : candidates().filter((item) => item.scope === scope).length;
  const selectedCandidates = createMemo(() => {
    const selected = selectedIds();
    return candidates().filter((item) => !isBlocked(item) && Boolean(selected[item.id]));
  });
  const selectedCount = createMemo(() => selectedCandidates().length);
  const blockedCount = createMemo(() => candidates().filter(isBlocked).length);

  const runScan = async () => {
    const token = ++scanToken;
    setScanning(true);
    setErrorText(null);
    try {
      const result = await scanBrainImport({
        workingDirectory: props.workingDirectory,
        includeGlobal: true,
        includeStack: true,
      });
      if (token !== scanToken) return;
      setScanResult(result);
      const nextSelected: Record<string, boolean> = {};
      const nextTargets: Record<string, ImportTarget> = {};
      for (const candidate of result.candidates) {
        nextTargets[candidate.id] = candidate.suggestedTarget;
        if (!isBlocked(candidate)) nextSelected[candidate.id] = true;
      }
      setTargets(nextTargets);
      setSelectedIds(nextSelected);
    } catch (error) {
      if (token === scanToken) {
        setErrorText(error instanceof Error ? error.message : "Failed to scan AI rules");
      }
    } finally {
      if (token === scanToken) setScanning(false);
    }
  };

  createEffect(() => {
    if (!dialogRef) return;
    if (props.open && !dialogRef.open) {
      setScopeFilter("all");
      setErrorText(null);
      dialogRef.showModal();
      void runScan();
    } else if (!props.open && dialogRef.open) {
      dialogRef.close();
    }
  });

  onMount(() => {
    if (dialogRef) onCleanup(attachDialogBackdropDismiss(dialogRef, () => props.onClose()));
  });

  const toggleCandidate = (candidate: BrainImportCandidate) => {
    if (!isBlocked(candidate)) {
      setSelectedIds((prev) => ({ ...prev, [candidate.id]: !prev[candidate.id] }));
    }
  };

  const setAllSafeVisible = (checked: boolean) => {
    setSelectedIds((prev) => {
      const next = { ...prev };
      for (const candidate of filteredCandidates()) {
        if (!isBlocked(candidate)) next[candidate.id] = checked;
      }
      return next;
    });
  };

  const handleImport = async () => {
    const items = selectedCandidates().map((c) => ({
      candidateId: c.id,
      target: targets()[c.id] ?? c.suggestedTarget,
      title: c.title,
      content: c.content,
      slug: c.slug,
    }));
    if (items.length === 0) return;
    setApplying(true);
    setErrorText(null);
    try {
      const res = await applyBrainImport({ workingDirectory: props.workingDirectory, items });
      const parts = [`Imported ${res.counts.applied}`];
      if (res.counts.skipped > 0) parts.push(`${res.counts.skipped} skipped`);
      if (res.counts.blocked > 0) parts.push(`${res.counts.blocked} blocked`);
      if (res.counts.errors > 0) parts.push(`${res.counts.errors} errors`);
      battenStore.showToast(parts.join(", "));
      props.onImported?.(res.counts.applied);
      if (res.counts.errors === 0) {
        props.onClose();
      } else {
        setErrorText(res.errors[0]?.reason || `${res.counts.errors} item(s) could not be imported.`);
      }
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : "Failed to import selected rules");
    } finally {
      setApplying(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      aria-labelledby="memory-import-modal-title"
      onCancel={(event) => {
        event.preventDefault();
        props.onClose();
      }}
      onClose={() => {
        if (props.open) props.onClose();
      }}
      class="m-auto w-[min(720px,calc(100vw-32px))] max-h-[85vh] rounded-plate border border-line bg-surface p-0 text-fg shadow-glass backdrop:bg-fg/20 backdrop:backdrop-blur-[2px]"
    >
      <div class="p-5 flex flex-col gap-3.5 max-h-[85vh]">
        <div class="flex items-start justify-between gap-3 shrink-0">
          <div class="flex items-center gap-2.5 min-w-0">
            <div class="w-8 h-8 rounded-control bg-surface-2 flex items-center justify-center shrink-0">
              <SparkleIcon class="w-4 h-4 text-fg" />
            </div>
            <div class="flex flex-col gap-0.5 min-w-0">
              <h2 id="memory-import-modal-title" class="text-[15px] font-medium tracking-tight text-fg">
                Import existing AI rules
              </h2>
              <p class="text-[12px] text-muted truncate">
                Scan local agent rules, memory files, and repo stack conventions into batten.
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close Import AI rules"
            onClick={() => props.onClose()}
            class="w-7 h-7 rounded-pill text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors shrink-0"
          >
            <CloseIcon class="w-3.5 h-3.5" />
          </button>
        </div>

        <div class="flex items-center justify-between gap-2 flex-wrap shrink-0">
          <div role="tablist" aria-label="Rule scope filter" class="flex items-center gap-1 flex-wrap">
            <For each={SCOPE_TABS}>
              {(tab) => {
                const active = () => scopeFilter() === tab.id;
                return (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={active()}
                    onClick={() => setScopeFilter(tab.id)}
                    class={`h-7 rounded-pill px-3 text-[12px] font-medium transition-colors inline-flex items-center gap-1.5 ${
                      active()
                        ? "bg-action text-action-fg"
                        : "bg-surface-2 text-muted hover:text-fg hover:bg-surface-hover"
                    }`}
                  >
                    <span>{tab.label}</span>
                    <span class={`text-[11px] ${active() ? "opacity-80" : "text-subtle"}`}>
                      {scopeCount(tab.id)}
                    </span>
                  </button>
                );
              }}
            </For>
          </div>
          <button
            type="button"
            disabled={scanning()}
            onClick={() => void runScan()}
            class="h-7 rounded-pill px-2.5 text-[11.5px] font-medium text-muted hover:text-fg hover:bg-surface-2 inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
          >
            <RetryIcon class="w-3 h-3" />
            <span>{scanning() ? "Scanning..." : "Rescan"}</span>
          </button>
        </div>

        <Show when={errorText()}>
          <div class="rounded-control bg-bad/10 px-3 py-2 text-[12px] text-bad shrink-0">
            {errorText()}
          </div>
        </Show>

        <div class="flex-1 min-h-0 overflow-y-auto flex flex-col gap-2 pr-0.5">
          <Show
            when={!scanning()}
            fallback={
              <div class="rounded-card bg-surface-2/60 p-6 text-center text-[12.5px] text-muted">
                Scanning project, global rules, and repo stack...
              </div>
            }
          >
            <Show
              when={filteredCandidates().length > 0}
              fallback={
                <div class="rounded-card border border-dashed border-line bg-surface-2/40 p-6 text-center flex flex-col gap-1">
                  <span class="text-[13px] font-medium text-fg">No rules found in this view</span>
                  <span class="text-[12px] text-muted">
                    {candidates().length > 0
                      ? "Switch scope filters to inspect other detected files."
                      : "No existing AI instruction files or memory rules were detected."}
                  </span>
                </div>
              }
            >
              <For each={filteredCandidates()}>
                {(candidate) => {
                  const blocked = () => isBlocked(candidate);
                  const checked = () => !blocked() && Boolean(selectedIds()[candidate.id]);
                  return (
                    <div
                      class={`rounded-control border p-3 flex items-start gap-2.5 transition-colors ${
                        blocked()
                          ? "border-bad/35 bg-bad/5"
                          : checked()
                            ? "border-fg/35 bg-surface-2/70"
                            : "border-line bg-surface"
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked()}
                        disabled={blocked()}
                        aria-label={`Select ${candidate.title}`}
                        onChange={() => toggleCandidate(candidate)}
                        class="mt-1 h-4 w-4 shrink-0 accent-fg disabled:opacity-40"
                      />
                      <div class="flex-1 min-w-0 flex flex-col gap-1">
                        <div class="flex items-center gap-1.5 min-w-0">
                          <span class="rounded-pill bg-info/15 text-info px-2 py-0.5 text-[10.5px] font-medium whitespace-nowrap shrink-0">
                            {candidate.toolLabel}
                          </span>
                          <Show when={scopeFilter() === "all"}>
                            <span class="rounded-pill bg-surface-2 text-subtle px-2 py-0.5 text-[10.5px] whitespace-nowrap shrink-0">
                              {scopeLabel(candidate.scope)}
                            </span>
                          </Show>
                          <span class="text-[13px] font-medium text-fg min-w-0 flex-1 truncate" title={candidate.title}>
                            {candidate.title}
                          </span>
                          <span class="text-[11px] text-subtle font-mono whitespace-nowrap shrink-0">
                            {candidate.content.length.toLocaleString()} chars
                          </span>
                          <Show when={candidate.truncated}>
                            <span class="rounded-pill bg-warn/15 text-warn px-2 py-0.5 text-[10.5px] font-medium whitespace-nowrap shrink-0">
                              Truncated
                            </span>
                          </Show>
                        </div>
                        <div class="font-mono text-[11px] text-subtle truncate" title={candidate.sourcePath}>
                          {candidate.sourcePath}
                        </div>
                        <p class="text-[12px] text-muted leading-snug line-clamp-2">{candidate.summary}</p>
                        <Show when={blocked()}>
                          <div class="rounded-control bg-bad/15 px-2.5 py-1.5 flex items-start gap-1.5 text-[11.5px] text-bad">
                            <AlertTriangleIcon class="w-3.5 h-3.5 shrink-0 mt-0.5" />
                            <span>Blocked on apply: {warningSummary(candidate)}</span>
                          </div>
                        </Show>
                      </div>
                      <select
                        aria-label={`Import target for ${candidate.title}`}
                        value={targets()[candidate.id] ?? candidate.suggestedTarget}
                        disabled={blocked()}
                        onChange={(event) =>
                          setTargets((prev) => ({
                            ...prev,
                            [candidate.id]: event.currentTarget.value as ImportTarget,
                          }))
                        }
                        class="h-7 rounded-control border border-line bg-surface px-2 text-[11.5px] text-fg shrink-0 disabled:opacity-45"
                      >
                        <For each={TARGET_OPTIONS}>
                          {(option) => <option value={option.value}>{option.label}</option>}
                        </For>
                      </select>
                    </div>
                  );
                }}
              </For>
            </Show>
          </Show>
        </div>

        <div class="flex items-center justify-between gap-2 pt-1 flex-wrap shrink-0">
          <div class="flex items-center gap-2 text-[11.5px] text-muted flex-wrap">
            <Show when={filteredCandidates().length > 0}>
              <button type="button" onClick={() => setAllSafeVisible(true)} class="hover:text-fg transition-colors">
                Select safe
              </button>
              <button type="button" onClick={() => setAllSafeVisible(false)} class="hover:text-fg transition-colors">
                Clear
              </button>
            </Show>
            <Show when={blockedCount() > 0}>
              <span class="rounded-pill bg-bad/15 text-bad px-2 py-0.5 text-[11px] font-medium">
                {blockedCount()} blocked
              </span>
            </Show>
            <Show when={scanResult()}>
              {(res) => <span class="text-subtle">{res().stats.scannedFiles} files scanned</span>}
            </Show>
          </div>
          <div class="flex items-center gap-2">
            <button
              type="button"
              onClick={() => props.onClose()}
              class="h-8 rounded-pill bg-surface-2 hover:bg-surface-hover px-3.5 text-[12.5px] font-medium text-fg transition-colors"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={applying() || scanning() || selectedCount() === 0}
              onClick={() => void handleImport()}
              class="h-8 rounded-pill bg-action text-action-fg px-4 text-[12.5px] font-medium hover:opacity-90 transition-opacity disabled:opacity-45"
            >
              {applying() ? "Importing..." : `Import selected (${selectedCount()})`}
            </button>
          </div>
        </div>
      </div>
    </dialog>
  );
}
